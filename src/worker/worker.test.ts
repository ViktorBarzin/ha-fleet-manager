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

import type { CloudflareDomain, ConnectionView, SiteStatus } from "#/lib/fleet";
import {
	cloudflareDomains,
	connections,
	requests,
	siteStatus,
} from "#/server/db/schema.server";
import { adminUrl, testDb } from "#/test/db";
import { childEnv } from "./cli";
import { createWorker, type WorkerConfig } from "./worker";

const FAKE = resolve(import.meta.dir, "testdata/fake-homelab");
const ID = "0123456789abcdef0123456789abcdef";
const TOKEN = "cf-token-0123456789abcdefghij";
const SECRET = "cf-client-secret-0123456789abcdef";
const CODE = "cf-code.0123456789abcdef";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CALLBACK = "https://fleet.example/connections/callback";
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
		connection: "example.com",
		online: true,
		last_seen: "2026-12-09T10:00:00Z",
		run: {
			result: "ok",
			rc: 0,
			finished_at: "2026-12-09T09:58:00Z",
			release: A,
			ha_version: "2026.12.1",
		},
		error: null,
		...over,
	};
}

const current: ConnectionView = {
	slot: "a",
	state: "current",
	domain: "example.com",
	host_prefix: "fleet-",
	account_id: ID,
	zone_id: ID,
};

const activeZone: CloudflareDomain = {
	domain: "example.com",
	status: "active",
	account_id: ID,
	zone_id: ID,
};
const zones: CloudflareDomain[] = [
	{ ...activeZone, domain: "a.example", status: "pending" },
	activeZone,
];

function setDomains(text: string) {
	writeFileSync(join(dir, "domains.json"), text);
}

async function storedDomains() {
	return (
		await t.db
			.select()
			.from(cloudflareDomains)
			.orderBy(cloudflareDomains.domain)
	).map((r) => ({
		domain: r.domain,
		status: r.status,
		account_id: r.accountId,
		zone_id: r.zoneId,
	}));
}

function setStatus(sites: SiteStatus[]) {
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
			FAKE_STDIN: join(dir, "stdin"),
			FAKE_STATUS: join(dir, "status.json"),
			FAKE_CONNECTIONS: join(dir, "connections.json"),
			FAKE_DOMAINS: join(dir, "domains.json"),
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
	writeFileSync(join(dir, "connections.json"), JSON.stringify([current]));
	setDomains(JSON.stringify(zones));
	await t.db.delete(requests);
	await t.db.delete(cloudflareDomains);
	await t.db.delete(siteStatus);
	await t.db.delete(connections);
});

describe.skipIf(!adminUrl)("the worker", () => {
	test("at start it fails orphans, caches connections and the domains, and polls status, with no Slack", async () => {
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
			"fleet connection list --json",
			"fleet connection domains --json",
			"fleet status --json",
		]);
		expect(
			(await t.db.select().from(connections)).map((r) => r.payload),
		).toEqual([current]);
		expect(await storedDomains()).toEqual(zones);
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
		expect(slack).toEqual([
			"HA fleet: site-1: Release aaaaaaa -&gt; bbbbbbb; online -&gt; offline",
		]);
	});

	test("Save connection sends the token on stdin, erases it, refreshes connections and tells Slack", async () => {
		const w = worker();
		await w.init();
		const id = await queue("save-connection", null, {
			domain: "example.org",
			host_prefix: "",
			account_id: ID,
			zone_id: ID,
			api_token: TOKEN,
		});
		await w.processNext();
		const row = await request(id);
		expect(row.state).toBe("done");
		expect(row.args).toEqual({
			domain: "example.org",
			host_prefix: "",
			account_id: ID,
			zone_id: ID,
		});
		expect(readFileSync(join(dir, "stdin"), "utf8")).toBe(TOKEN);
		expect(calls().join("\n")).not.toContain(TOKEN);
		expect(calls().slice(3)).toEqual([
			`fleet connection save --domain=example.org --host-prefix= --account-id=${ID} --zone-id=${ID}`,
			"fleet connection list --json",
			"fleet connection domains --json",
		]);
		expect(slack).toEqual(["HA fleet: connection example.org saved by admin"]);
	});

	test("a leftover Save Cloudflare app is refused, runs nothing and loses its secret", async () => {
		const w = worker();
		await w.init();
		const id = await queue("save-cloudflare-app", null, {
			client_id: "client-2",
			client_secret: SECRET,
		});
		expect(await w.processNext()).toBe(true);
		const row = await request(id);
		expect(row.state).toBe("failed");
		expect(row.output).toBe(
			"refused: Save Cloudflare app no longer runs: infra sets the fleet's Cloudflare app (stacks/cloudflared)",
		);
		expect(row.args).toEqual({ client_id: "client-2" });
		expect(calls().slice(3)).toEqual([]);
	});

	test("a leftover connect is refused, runs nothing and loses its code and verifier", async () => {
		const w = worker();
		await w.init();
		const id = await queue("connect", null, {
			code: CODE,
			code_verifier: VERIFIER,
			redirect_uri: CALLBACK,
		});
		expect(await w.processNext()).toBe(true);
		const row = await request(id);
		expect(row.state).toBe("failed");
		expect(row.output).toBe(
			"refused: Cloudflare sign-in was removed; pick the domain on Connections",
		);
		expect(row.args).toEqual({ redirect_uri: CALLBACK });
		expect(calls().slice(3)).toEqual([]);
		expect(slack).toEqual([]);
	});

	test("the domains replace the stored ones; a failed or garbled read keeps them", async () => {
		const w = worker();
		await w.init();
		setDomains(JSON.stringify([activeZone]));
		await w.refreshConnections();
		expect(await storedDomains()).toEqual([activeZone]);

		setDomains("not json");
		await w.refreshConnections();
		expect(await storedDomains()).toEqual([activeZone]);

		setDomains(JSON.stringify(zones));
		await worker({ FAKE_FAIL: "domains" }).refreshConnections();
		expect(await storedDomains()).toEqual([activeZone]);

		// One element in the wrong shape is dropped; the rest are stored.
		setDomains(JSON.stringify([...zones, { domain: "<b>" }]));
		await w.refreshConnections();
		expect(await storedDomains()).toEqual(zones);

		setDomains("[]");
		await w.refreshConnections();
		expect(await storedDomains()).toEqual([]);
	});

	test("Use domain runs connection use, then refreshes connections and status, and tells Slack", async () => {
		const w = worker();
		await w.init();
		const id = await queue("use-domain", null, {
			domain: "example.org",
			host_prefix: "fleet-",
		});
		await w.processNext();
		expect((await request(id)).state).toBe("done");
		expect(calls().slice(3)).toEqual([
			"fleet connection use example.org --host-prefix=fleet-",
			"fleet status --json",
			"fleet connection list --json",
			"fleet connection domains --json",
		]);
		expect(slack).toEqual(["HA fleet: domain example.org chosen by admin"]);

		const failing = worker({ FAKE_FAIL: "use" });
		await queue("use-domain", null, { domain: "example.org", host_prefix: "" });
		await failing.processNext();
		expect(slack.at(-1)).toBe(
			"HA fleet: switching to example.org failed (asked by admin)",
		);
	});

	test("a failed command fails the Request with its stderr, and a failed save-connection loses its token too", async () => {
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

		const failing = worker({ FAKE_FAIL: "save" });
		const save = await queue("save-connection", null, {
			domain: "example.org",
			host_prefix: "",
			account_id: ID,
			zone_id: ID,
			api_token: TOKEN,
		});
		await failing.processNext();
		expect((await request(save)).state).toBe("failed");
		expect((await request(save)).args).not.toHaveProperty("api_token");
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

	test("on its interval the loop also re-reads the connections and the domains", async () => {
		const w = worker({}, 100);
		await w.start();
		await Bun.sleep(450);
		await w.stop();
		const lists = calls().filter((c) => c === "fleet connection list --json");
		const domains = calls().filter(
			(c) => c === "fleet connection domains --json",
		);
		expect(lists.length).toBeGreaterThanOrEqual(3);
		expect(domains.length).toBeGreaterThanOrEqual(3);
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
			"fleet connection list --json",
			"fleet connection domains --json",
			"fleet status --json",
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

test("childEnv hands the CLI no database or Slack settings", () => {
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
		}),
	).toEqual({ PATH: "/bin", VAULT_ADDR: "https://vault" });
});
