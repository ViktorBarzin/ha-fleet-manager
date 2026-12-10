import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";

import type { ConnectionView, SiteStatus } from "#/lib/fleet";
import {
	cloudflareApp,
	connections,
	plannedSites,
	siteStatus,
} from "#/server/db/schema.server";
import { adminUrl, testDb } from "#/test/db";
import {
	parseCloudflareAppOutput,
	parseConnectionOutput,
	parseStatusOutput,
	storeCloudflareApp,
	storeConnections,
	storeStatus,
} from "./status";

const A = "a".repeat(40);
const B = "b".repeat(40);
const ID = "0123456789abcdef0123456789abcdef";

function site(slug: string, over: Partial<SiteStatus> = {}): SiteStatus {
	return {
		slug,
		serial: "ABC1234",
		hostname: `fleet-${slug}.example.com`,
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

describe("parseStatusOutput", () => {
	test("takes the CLI's JSON array", () => {
		const out = JSON.stringify([site("site-1"), site("site-2")]);
		expect(parseStatusOutput(out)).toEqual({
			ok: true,
			sites: [site("site-1"), site("site-2")],
			rejected: 0,
		});
	});

	test("drops an element in the wrong shape and counts it", () => {
		const out = JSON.stringify([
			site("site-1"),
			{ ...site("site-2"), run: { result: "<!here>" } },
		]);
		const parsed = parseStatusOutput(out);
		expect(parsed.ok && parsed.sites.map((s) => s.slug)).toEqual(["site-1"]);
		expect(parsed.ok && parsed.rejected).toBe(1);
	});

	test.each([
		["not JSON", "homelab fleet: vault sealed"],
		["not an array", '{"slug":"x"}'],
	])("refuses %s", (_name, out) => {
		expect(parseStatusOutput(out).ok).toBe(false);
	});
});

test("parseConnectionOutput keeps only well-formed slots", () => {
	const good: ConnectionView = {
		slot: "a",
		state: "current",
		domain: "example.com",
		host_prefix: "fleet-",
		account_id: ID,
		zone_id: ID,
	};
	const out = JSON.stringify([good, { slot: "c" }]);
	expect(parseConnectionOutput(out)).toEqual({ ok: true, connections: [good] });
	expect(parseConnectionOutput("oops").ok).toBe(false);
});

test("parseCloudflareAppOutput takes the saved client ID or none", () => {
	expect(parseCloudflareAppOutput('{"client_id": "client-1"}')).toEqual({
		ok: true,
		clientId: "client-1",
	});
	expect(parseCloudflareAppOutput('{"client_id": null}')).toEqual({
		ok: true,
		clientId: null,
	});
	expect(parseCloudflareAppOutput('{"client_id": "a b"}').ok).toBe(false);
	expect(parseCloudflareAppOutput("[]").ok).toBe(false);
	expect(parseCloudflareAppOutput("oops").ok).toBe(false);
});

let t: Awaited<ReturnType<typeof testDb>>;
beforeAll(async () => {
	if (adminUrl) t = await testDb("status_test");
});
afterAll(async () => {
	if (adminUrl) await t.drop();
});
beforeEach(async () => {
	if (!adminUrl) return;
	await t.db.delete(siteStatus);
	await t.db.delete(connections);
	await t.db.delete(plannedSites);
	await t.db.delete(cloudflareApp);
});

describe.skipIf(!adminUrl)("storeStatus", () => {
	const t0 = new Date("2026-12-09T10:00:00Z");
	const t1 = new Date("2026-12-09T10:10:00Z");

	test("first sight stores each Site and reports no change", async () => {
		const changes = await storeStatus(t.db, [site("site-1")], t0, true);
		expect(changes).toEqual([]);
		const rows = await t.db.select().from(siteStatus);
		expect(rows).toEqual([
			{ slug: "site-1", payload: site("site-1"), changedAt: t0, polledAt: t0 },
		]);
	});

	test("a changed Release is reported and moves changed_at; a quiet Site only moves polled_at", async () => {
		await storeStatus(t.db, [site("site-1"), site("site-2")], t0, true);
		const next = site("site-1", {
			run: {
				result: "ok",
				rc: 0,
				finished_at: "2026-12-09T10:08:00Z",
				release: B,
				ha_version: "2026.12.1",
			},
		});
		const changes = await storeStatus(t.db, [next, site("site-2")], t1, true);
		expect(changes).toEqual([
			{ slug: "site-1", changes: ["Release aaaaaaa -> bbbbbbb"] },
		]);
		const rows = await t.db.select().from(siteStatus).orderBy(siteStatus.slug);
		expect(rows.map((r) => [r.slug, r.changedAt, r.polledAt])).toEqual([
			["site-1", t1, t1],
			["site-2", t0, t1],
		]);
		expect(rows[0]?.payload).toEqual(next);
	});

	test("a Site the poll returns is no longer planned; another plan stays", async () => {
		const plan = {
			profile: "wyse-5070",
			timezone: "Europe/Sofia",
			createdBy: "viktor",
		};
		await t.db.insert(plannedSites).values([
			{ slug: "site-1", serviceTag: "ABC1234", ...plan },
			{ slug: "site-2", serviceTag: null, ...plan },
		]);
		await storeStatus(t.db, [site("site-1")], t0, true);
		const rows = await t.db.select().from(plannedSites);
		expect(rows.map((r) => r.slug)).toEqual(["site-2"]);
	});

	test("an offline Box keeps its last Run and reports only that it went offline", async () => {
		await storeStatus(t.db, [site("site-1")], t0, true);
		const offline = site("site-1", {
			online: false,
			run: null,
			error: "offline on the VPN",
		});
		const changes = await storeStatus(t.db, [offline], t1, true);
		expect(changes).toEqual([
			{ slug: "site-1", changes: ["online -> offline"] },
		]);
		const [row] = await t.db.select().from(siteStatus);
		expect(row?.payload).toEqual({ ...offline, run: site("site-1").run });
	});

	test("a Site gone from a complete answer is dropped; from a partial one it stays", async () => {
		await storeStatus(t.db, [site("site-1"), site("site-2")], t0, true);
		await storeStatus(t.db, [site("site-1")], t1, false);
		expect((await t.db.select().from(siteStatus)).length).toBe(2);
		await storeStatus(t.db, [site("site-1")], t1, true);
		const rows = await t.db.select().from(siteStatus);
		expect(rows.map((r) => r.slug)).toEqual(["site-1"]);
	});
});

describe.skipIf(!adminUrl)("storeConnections", () => {
	test("replaces the cached list", async () => {
		const now = new Date("2026-12-09T10:00:00Z");
		const a: ConnectionView = {
			slot: "a",
			state: "current",
			domain: "example.com",
			host_prefix: "",
			account_id: ID,
			zone_id: ID,
		};
		const b: ConnectionView = { ...a, slot: "b", state: "empty", domain: "" };
		await storeConnections(t.db, [a, b], now);
		await storeConnections(
			t.db,
			[{ ...b, state: "next", domain: "example.org" }],
			now,
		);
		const rows = await t.db.select().from(connections);
		expect(rows.map((r) => r.payload)).toEqual([
			{ ...b, state: "next", domain: "example.org" },
		]);
	});
});

describe.skipIf(!adminUrl)("storeCloudflareApp", () => {
	test("keeps one row with the newest client ID", async () => {
		const t0 = new Date("2026-12-09T10:00:00Z");
		const t1 = new Date("2026-12-09T10:10:00Z");
		await storeCloudflareApp(t.db, null, t0);
		await storeCloudflareApp(t.db, "client-1", t1);
		const rows = await t.db.select().from(cloudflareApp);
		expect(rows.map((r) => [r.clientId, r.polledAt])).toEqual([
			["client-1", t1],
		]);
	});
});
