/**
 * The worker loop against a real Postgres (TEST_DATABASE_URL) and a fake
 * `homelab` (testdata/fake-homelab) that logs every call.
 */
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { eq } from "drizzle-orm";

import type { DomainList, PolledSite, SiteStatus } from "#/lib/fleet";
import {
	backupStatus,
	boxEvents,
	domainList,
	plannedSites,
	repoStatus,
	requests,
	siteStatus,
} from "#/server/db/schema.server";
import { adminUrl, testDb } from "#/test/db";
import { FAKE_ADMIN_PASSWORD, startFakeWebdav } from "#/test/fake-webdav";
import { childEnv } from "./cli";
import { createWorker, type WorkerConfig } from "./worker";

const FAKE = resolve(import.meta.dir, "testdata/fake-homelab");
const ID = "0123456789abcdef0123456789abcdef";
const A = "a".repeat(40);
const B = "b".repeat(40);

let t: Awaited<ReturnType<typeof testDb>>;
let dir: string;
let slack: string[];

function site(over: Partial<SiteStatus> = {}): SiteStatus {
	return {
		slug: "site-1",
		serial: "ABC1234",
		hostname: "fleet-site-1.example.com",
		domain: "example.com",
		host_prefix: "fleet-",
		follows_default: true,
		online: true,
		last_seen: "2026-12-09T10:00:00Z",
		run: {
			result: "ok",
			rc: 0,
			finished_at: "2026-12-09T09:58:00Z",
			release: A,
			ha_version: "2026.12.1",
			secure_boot: null,
			encrypted: null,
			sealed: null,
		},
		error: null,
		...over,
	};
}

const activeZone = {
	domain: "example.com",
	status: "active",
	account_id: ID,
	zone_id: ID,
};
const domains: DomainList = {
	default: {
		domain: "example.com",
		host_prefix: "fleet-",
		account_id: ID,
		zone_id: ID,
	},
	available: [
		{ ...activeZone, domain: "a.example", status: "pending" },
		activeZone,
	],
};

function setDomains(text: string) {
	writeFileSync(join(dir, "domains.json"), text);
}

async function storedDomains(): Promise<DomainList | null> {
	const [row] = await t.db.select().from(domainList);
	return row?.payload ?? null;
}

function setMirror(text: string) {
	writeFileSync(join(dir, "mirror.json"), text);
}

function setStatus(sites: PolledSite[]) {
	writeFileSync(join(dir, "status.json"), JSON.stringify(sites));
}

function calls(): string[] {
	try {
		return readFileSync(join(dir, "log"), "utf8").trim().split("\n");
	} catch {
		return [];
	}
}

function worker(
	env: Record<string, string> = {},
	statusIntervalMs = 600_000,
	extra: Partial<WorkerConfig> = {},
) {
	return createWorker({
		db: t.db,
		bin: FAKE,
		env: {
			PATH: process.env.PATH ?? "/usr/bin:/bin",
			FAKE_LOG: join(dir, "log"),
			FAKE_STATUS: join(dir, "status.json"),
			FAKE_DOMAINS: join(dir, "domains.json"),
			FAKE_MIRROR: join(dir, "mirror.json"),
			...env,
		},
		slackWebhookUrl: "https://hooks.example/x",
		statusIntervalMs,
		idleMs: 20,
		fetch: async (_url, init) => {
			slack.push(JSON.parse(String(init?.body)).text);
			return new Response("ok");
		},
		...extra,
	});
}

async function queue(kind: string, slug: string | null, args = {}) {
	const [row] = await t.db
		.insert(requests)
		.values({ kind, slug, args, requestedBy: "admin" })
		.returning();
	if (!row) throw new Error("no row");
	return row.id;
}

async function request(id: number) {
	const [row] = await t.db.select().from(requests).where(eq(requests.id, id));
	if (!row) throw new Error("no row");
	return row;
}

beforeAll(async () => {
	if (adminUrl) t = await testDb("worker_test");
});
afterAll(async () => {
	if (adminUrl) await t.drop();
});
beforeEach(async () => {
	if (!adminUrl) return;
	dir = mkdtempSync(join(tmpdir(), "fleet-worker-"));
	slack = [];
	setStatus([site()]);
	setDomains(JSON.stringify(domains));
	setMirror("[]");
	await t.db.delete(requests);
	await t.db.delete(domainList);
	await t.db.delete(siteStatus);
	await t.db.delete(boxEvents);
	await t.db.delete(plannedSites);
	await t.db.delete(repoStatus);
});

describe.skipIf(!adminUrl)("the worker", () => {
	test("at start it fails orphans, caches the domain list, polls status and reads the GitHub copies, with no Slack", async () => {
		const orphan = await queue("run", "site-1");
		await t.db
			.update(requests)
			.set({ state: "running" })
			.where(eq(requests.id, orphan));
		const w = worker();
		await w.init();
		expect((await request(orphan)).state).toBe("failed");
		expect((await request(orphan)).output).toBe("worker restarted");
		expect(calls()).toEqual([
			"fleet domain list --json",
			"fleet status --json",
			"fleet mirror --all --check --json",
		]);
		expect(await storedDomains()).toEqual(domains);
		expect(
			(await t.db.select().from(siteStatus)).map((r) => r.payload),
		).toEqual([site()]);
		expect(slack).toEqual([]);
	});

	test("a Run now runs the CLI, stores its output, then polls status", async () => {
		const w = worker();
		await w.init();
		const id = await queue("run", "site-1");
		expect(await w.processNext()).toBe(true);
		const row = await request(id);
		expect(row.state).toBe("done");
		expect(row.output).toContain(`did fleet run site-1`);
		expect(row.output).toContain("homelab fleet: progress");
		expect(calls().slice(3)).toEqual([
			"fleet run site-1",
			"fleet status --json",
		]);
		expect(await w.processNext()).toBe(false);
	});

	test("a changed status posts one escaped Slack line per changed Site", async () => {
		const w = worker();
		await w.init();
		setStatus([
			site({
				online: false,
				run: {
					...site().run,
					release: B,
					result: "ok",
					rc: 0,
					finished_at: null,
					ha_version: "2026.12.1",
				},
			}),
		]);
		await queue("run", null);
		await w.processNext();
		expect(calls().slice(3, 4)).toEqual(["fleet run --all"]);
		expect(slack).toEqual(["HA fleet: site-1: Release aaaaaaa -&gt; bbbbbbb"]);
	});

	test("Slack hears that a Box is offline only after an hour, once, and when it is back", async () => {
		let now = new Date("2026-12-12T10:00:00Z");
		const later = (minutes: number) => {
			now = new Date(now.getTime() + minutes * 60_000);
		};
		const w = worker({}, 600_000, { now: () => now });
		await w.init();
		setStatus([site({ online: false, run: null })]);
		// The first poll that sees it offline starts the clock, at 10:10.
		for (const minutes of [10, 49, 10]) {
			later(minutes);
			await w.pollStatus();
		}
		expect(slack).toEqual([]);
		later(2);
		await w.pollStatus();
		expect(slack).toEqual(["HA fleet: site-1: offline for 1 h 1 min"]);
		later(10);
		await w.pollStatus();
		expect(slack.length).toBe(1);
		setStatus([site()]);
		later(10);
		await w.pollStatus();
		expect(slack.at(-1)).toBe("HA fleet: site-1: back online after 1 h 21 min");
	});

	test("the status poll passes each stored history cursor and stores the new events", async () => {
		setStatus([
			{
				...site(),
				history_cursor: "s=1;i=2",
				events: [
					{
						at: "2026-12-12T08:37:03Z",
						kind: "power_cut",
						message: "The power was cut.",
						clock_set: true,
						fields: { since: "2026-12-12T08:20:00Z" },
					},
				],
			},
		]);
		const w = worker();
		await w.init();
		setStatus([{ ...site(), history_cursor: "s=1;i=3", events: [] }]);
		await w.pollStatus();
		expect(calls()).toEqual([
			"fleet domain list --json",
			"fleet status --json",
			"fleet mirror --all --check --json",
			"fleet status --json --history-cursor site-1=s=1;i=2",
		]);
		const events = await t.db.select().from(boxEvents);
		expect(events.map((e) => [e.slug, e.kind, e.message])).toEqual([
			["site-1", "power_cut", "The power was cut."],
		]);
		await w.pollStatus();
		expect(calls().at(-1)).toBe(
			"fleet status --json --history-cursor site-1=s=1;i=3",
		);
	});

	test("an exempt Request runs fleet exempt, and its removal passes --remove", async () => {
		const w = worker();
		await w.init();
		const add = await queue("exempt", "site-1", {
			address: "192.168.1.50",
			action: "add",
		});
		await w.processNext();
		await queue("exempt", "site-1", {
			address: "fd00:1::/64",
			action: "remove",
		});
		await w.processNext();
		expect((await request(add)).state).toBe("done");
		expect(calls().slice(3)).toEqual([
			"fleet exempt site-1 192.168.1.50",
			"fleet exempt site-1 fd00:1::/64 --remove",
		]);
	});

	test("a removed kind is refused and runs nothing", async () => {
		const w = worker();
		await w.init();
		const id = await queue("use-domain", null, {
			domain: "example.org",
			host_prefix: "",
		});
		expect(await w.processNext()).toBe(true);
		const row = await request(id);
		expect(row.state).toBe("failed");
		expect(row.output).toBe('refused: unknown kind "use-domain"');
		expect(calls().slice(3)).toEqual([]);
		expect(slack).toEqual([]);
	});

	test("the domain list replaces the stored one; a failed or garbled read keeps it", async () => {
		const w = worker();
		await w.init();
		const next: DomainList = { default: null, available: [activeZone] };
		setDomains(JSON.stringify(next));
		await w.refreshDomains();
		expect(await storedDomains()).toEqual(next);

		setDomains("not json");
		await w.refreshDomains();
		expect(await storedDomains()).toEqual(next);

		setDomains(JSON.stringify(domains));
		await worker({ FAKE_FAIL: "list" }).refreshDomains();
		expect(await storedDomains()).toEqual(next);

		// One element in the wrong shape is dropped; the rest are stored.
		setDomains(
			JSON.stringify({
				...domains,
				available: [...domains.available, { domain: "<b>" }],
			}),
		);
		await w.refreshDomains();
		expect(await storedDomains()).toEqual(domains);
	});

	test("Set fleet default runs domain default, then refreshes status and the domain list, and tells Slack", async () => {
		const w = worker();
		await w.init();
		const id = await queue("default-domain", null, {
			domain: "example.org",
			host_prefix: "fleet-",
		});
		await w.processNext();
		expect((await request(id)).state).toBe("done");
		expect(calls().slice(3)).toEqual([
			"fleet domain default example.org --host-prefix=fleet-",
			"fleet status --json",
			"fleet domain list --json",
		]);
		expect(slack).toEqual([
			"HA fleet: fleet default set to fleet-&lt;site&gt;.example.org by admin",
		]);

		const failing = worker({ FAKE_FAIL: "default" });
		await queue("default-domain", null, {
			domain: "example.org",
			host_prefix: "",
		});
		await failing.processNext();
		expect(slack.at(-1)).toBe(
			"HA fleet: setting the fleet default to example.org failed (asked by admin)",
		);
	});

	test("Set Box domain runs domain set for that Box, then refreshes status and the domain list, and tells Slack", async () => {
		const w = worker();
		await w.init();
		await queue("site-domain", "site-1", {
			domain: "example.org",
			host_prefix: "",
		});
		await w.processNext();
		await queue("site-domain", "site-1");
		await w.processNext();
		expect(calls().slice(3)).toEqual([
			"fleet domain set site-1 example.org --host-prefix=",
			"fleet status --json",
			"fleet domain list --json",
			"fleet domain set site-1 --default",
			"fleet status --json",
			"fleet domain list --json",
		]);
		expect(slack).toEqual([
			"HA fleet: site-1 moved to site-1.example.org by admin",
			"HA fleet: site-1 moved to the fleet default by admin",
		]);

		const failing = worker({ FAKE_FAIL: "set" });
		await queue("site-domain", "site-1");
		await failing.processNext();
		expect(slack.at(-1)).toBe(
			"HA fleet: moving site-1 failed (asked by admin)",
		);
	});

	test("an enroll on an own domain passes the domain and prefix", async () => {
		const w = worker();
		await w.init();
		await queue("enroll", "site-2", {
			service_tag: "ABC1234",
			profile: "wyse-5070",
			location: "",
			timezone: "Europe/Sofia",
			domain: "example.org",
			host_prefix: "ha-",
		});
		await w.processNext();
		expect(calls().slice(3)).toEqual([
			"fleet add site-2 ABC1234 --profile=wyse-5070 --timezone=Europe/Sofia --no-vaultwarden --domain=example.org --host-prefix=ha-",
			"fleet status --json",
		]);
	});

	test("rename.request: a rename runs fleet rename with the old and new slug, then polls and moves the Site's rows", async () => {
		const w = worker();
		await w.init();
		const id = await queue("rename", "site-1", { to: "site-2" });
		setStatus([site({ slug: "site-2", hostname: "fleet-site-2.example.com" })]);
		expect(await w.processNext()).toBe(true);
		expect(calls().slice(3)).toEqual([
			"fleet rename site-1 site-2",
			"fleet status --json",
		]);
		const row = await request(id);
		expect([row.state, row.slug, row.args]).toEqual([
			"done",
			"site-2",
			{ to: "site-2", from: "site-1" },
		]);
		expect((await t.db.select().from(siteStatus)).map((r) => r.slug)).toEqual([
			"site-2",
		]);
	});

	test("rename.slug-free, rename.slug-rules: the worker refuses a rename to a planned Site's slug or a bad slug and runs nothing", async () => {
		const w = worker();
		await w.init();
		await t.db.insert(plannedSites).values({
			slug: "site-2",
			profile: "wyse-5070",
			timezone: "Europe/Sofia",
			createdBy: "admin",
		});
		const planned = await queue("rename", "site-1", { to: "site-2" });
		const bad = await queue("rename", "site-1", { to: "Bad_Name" });
		await w.processNext();
		await w.processNext();
		expect((await request(planned)).output).toBe(
			"refused: The slug site-2 is in use by a planned Site.",
		);
		expect((await request(bad)).output).toContain(
			"refused: bad arguments for rename",
		);
		expect((await request(bad)).state).toBe("failed");
		expect(calls().slice(3)).toEqual([]);
	});

	test("reset.fleet-manager: a Reset runs fleet reset with no stdin, then polls status so its first steps show", async () => {
		const w = worker();
		await w.init();
		const id = await queue("reset", "sim1");
		await w.processNext();
		const row = await request(id);
		expect(row.state).toBe("done");
		expect(row.output).toContain("did fleet reset sim1");
		expect(calls().slice(3)).toEqual([
			"fleet reset sim1",
			"fleet status --json",
		]);
	});

	test("reset.one-at-a-time: a refused Reset fails the Request with the CLI's reason", async () => {
		const w = worker({ FAKE_FAIL: "reset" });
		await w.init();
		const id = await queue("reset", "sim1");
		await w.processNext();
		const row = await request(id);
		expect(row.state).toBe("failed");
		expect(row.output).toContain("homelab fleet: reset failed on purpose");
	});

	test("a failed command fails the Request with its stderr", async () => {
		const w = worker({ FAKE_FAIL: "rotate" });
		await w.init();
		const id = await queue("rotate", "site-1");
		await w.processNext();
		const row = await request(id);
		expect(row.state).toBe("failed");
		expect(row.output).toContain("homelab fleet: rotate failed on purpose");
		expect(row.output).toContain("exit code 1");
		expect(calls().slice(3)).toEqual([
			"fleet tunnel rotate site-1",
			"fleet status --json",
		]);
	});

	test("a row in the wrong shape is refused without running anything", async () => {
		const w = worker();
		const id = await queue("enroll", "site-1", { profile: "x;reboot" });
		await w.processNext();
		const row = await request(id);
		expect(row.state).toBe("failed");
		expect(row.output).toStartWith("refused: bad arguments for enroll");
		expect(calls()).toEqual([]);
	});

	test("the loop polls status on its interval, and stop waits for the running Request", async () => {
		const w = worker({ FAKE_SLOW: "run", FAKE_SLEEP: "1" }, 150);
		await w.start();
		const id = await queue("run", "site-1");
		const deadline = Date.now() + 5_000;
		while ((await request(id)).state !== "running") {
			if (Date.now() > deadline) throw new Error("never claimed");
			await Bun.sleep(20);
		}
		await w.stop();
		expect((await request(id)).state).toBe("done");
		const statusCalls = calls().filter((c) => c === "fleet status --json");
		expect(statusCalls.length).toBeGreaterThanOrEqual(2);
	}, 10_000);

	test("backup.alert-stale: with a backup store, start-up and each poll read it into backup_status", async () => {
		const store = startFakeWebdav();
		try {
			await t.db.delete(backupStatus);
			const settings = {
				url: store.url,
				adminPassword: FAKE_ADMIN_PASSWORD,
				quotaBytes: 1000,
			};
			const w = worker({}, 100, { store: settings });
			await w.init();
			const rows = await t.db.select().from(backupStatus);
			expect(rows.map((r) => r.slug).sort()).toEqual(["_golden", "_store"]);
			const reads = () =>
				store.seen.filter((line) => line === "PROPFIND /all/sites/").length;
			expect(reads()).toBe(1);
			await w.start();
			await Bun.sleep(350);
			await w.stop();
			expect(reads()).toBeGreaterThanOrEqual(3);
		} finally {
			store.stop();
		}
	}, 10_000);

	test("backup.alert-stale: Requests that poll status after them do not hold back the store read", async () => {
		const store = startFakeWebdav();
		try {
			await t.db.delete(backupStatus);
			const settings = {
				url: store.url,
				adminPassword: FAKE_ADMIN_PASSWORD,
				quotaBytes: 1000,
			};
			const w = worker({}, 300, { store: settings });
			await w.start();
			const reads = () =>
				store.seen.filter((line) => line === "PROPFIND /all/sites/").length;
			const atStart = reads();
			// A Run every 100 ms polls status after each, inside the 300 ms interval.
			for (let i = 0; i < 12; i++) {
				await queue("run", "site-1");
				await Bun.sleep(100);
			}
			await w.stop();
			expect(reads() - atStart).toBeGreaterThanOrEqual(2);
		} finally {
			store.stop();
		}
	}, 10_000);

	test("mirror.alert-broken, config.alert-stale: start-up reads the GitHub copies and exports into repo_status; a failed or garbled read keeps them", async () => {
		const sim1 = {
			repo: "ha-fleet/site-sim1",
			slug: "sim1",
			github: "ExampleOwner/site-sim1",
			last_update: "2026-12-24T08:00:00Z",
			last_error: "",
			export_at: "2026-12-24T02:00:00Z",
		};
		setMirror(JSON.stringify([sim1]));
		const w = worker();
		await w.init();
		const stored = async () =>
			(await t.db.select().from(repoStatus)).map((r) => [
				r.repo,
				r.mirrorOkAt?.toISOString(),
				r.exportAt?.toISOString(),
			]);
		const first = [
			[
				"ha-fleet/site-sim1",
				"2026-12-24T08:00:00.000Z",
				"2026-12-24T02:00:00.000Z",
			],
		];
		expect(await stored()).toEqual(first);
		setMirror("not json");
		await w.readRepos();
		await worker({ FAKE_FAIL: "mirror" }).readRepos();
		expect(await stored()).toEqual(first);
		// One element in the wrong shape is dropped and prunes nothing.
		setMirror(JSON.stringify([{ repo: "<b>" }]));
		await w.readRepos();
		expect(await stored()).toEqual(first);
		setMirror("[]");
		await w.readRepos();
		expect(await stored()).toEqual([]);
	});

	test("mirror.alert-broken: on its interval the loop reads the GitHub copies again", async () => {
		const w = worker({}, 100);
		await w.start();
		await Bun.sleep(450);
		await w.stop();
		const reads = calls().filter(
			(c) => c === "fleet mirror --all --check --json",
		);
		expect(reads.length).toBeGreaterThanOrEqual(3);
	}, 10_000);

	test("on its interval the loop also re-reads the domain list", async () => {
		const w = worker({}, 100);
		await w.start();
		await Bun.sleep(450);
		await w.stop();
		const lists = calls().filter((c) => c === "fleet domain list --json");
		expect(lists.length).toBeGreaterThanOrEqual(3);
	}, 10_000);
});

describe.skipIf(!adminUrl)("the worker's checkout and Vault token", () => {
	function log(line: string) {
		writeFileSync(join(dir, "log"), `${line}\n`, { flag: "a" });
	}

	test("before each Request, and only then, it brings the checkout to the newest commit", async () => {
		const w = worker({}, 600_000, {
			syncCheckout: async () => log("sync"),
		});
		await w.init();
		await queue("run", "site-1");
		await w.processNext();
		expect(calls()).toEqual([
			"fleet domain list --json",
			"fleet status --json",
			"fleet mirror --all --check --json",
			"sync",
			"fleet run site-1",
			"fleet status --json",
		]);
	});

	test("a failed sync fails the Request and runs nothing", async () => {
		const w = worker({}, 600_000, {
			syncCheckout: async () => {
				throw new Error("git fetch origin master failed: no route");
			},
		});
		const id = await queue("rotate", "site-1");
		await w.processNext();
		const row = await request(id);
		expect(row.state).toBe("failed");
		expect(row.output).toBe(
			"not run: the infra checkout could not be updated: git fetch origin master failed: no route",
		);
		expect(calls()).toEqual([]);
	});

	test("every CLI run gets its own Vault token, revoked once it ends", async () => {
		let issued = 0;
		const revoked: string[] = [];
		const w = worker({ FAKE_TOKENS: join(dir, "tokens") }, 600_000, {
			vaultToken: async () => {
				issued += 1;
				const value = `hvs.t${issued}`;
				return {
					value,
					revoke: async () => {
						revoked.push(value);
					},
				};
			},
		});
		await w.init();
		await queue("run", "site-1");
		await w.processNext();
		const used = readFileSync(join(dir, "tokens"), "utf8").trim().split("\n");
		expect(used).toEqual(["hvs.t1", "hvs.t2", "hvs.t3", "hvs.t4", "hvs.t5"]);
		expect(revoked).toEqual(used);
	});

	test("a failed Vault login fails the Request and runs nothing", async () => {
		const w = worker({}, 600_000, {
			vaultToken: async () => {
				throw new Error("Vault login as ha-fleet-ops answered 403");
			},
		});
		const id = await queue("run", "site-1");
		await w.processNext();
		const row = await request(id);
		expect(row.state).toBe("failed");
		expect(row.output).toBe(
			"not run: no Vault token: Vault login as ha-fleet-ops answered 403",
		);
		expect(calls()).toEqual([]);
	});
});

test("childEnv hands the CLI no database, Slack or backup store settings", () => {
	expect(
		childEnv({
			PATH: "/bin",
			VAULT_ADDR: "https://vault",
			DATABASE_URL: "postgres://x",
			DATABASE_PASSWORD_FILE: "/secrets/db/password",
			SLACK_WEBHOOK_URL: "https://hooks",
			SLACK_WEBHOOK_URL_FILE: "/secrets/slack",
			HOMELAB_BIN: "/usr/local/bin/homelab",
			HOMELAB_SYNC_BRANCH: "master",
			HA_FLEET_BACKUPS_ADMIN_PASSWORD: "pw-example",
			HA_FLEET_BACKUPS_ADMIN_PASSWORD_FILE: "/secrets/store",
		}),
	).toEqual({ PATH: "/bin", VAULT_ADDR: "https://vault" });
});
