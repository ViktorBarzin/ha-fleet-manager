import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";

import type { CloudflareDomain, FleetDefault, SiteStatus } from "#/lib/fleet";
import {
	domainList,
	plannedSites,
	siteStatus,
} from "#/server/db/schema.server";
import { adminUrl, testDb } from "#/test/db";
import {
	parseDomainListOutput,
	parseStatusOutput,
	storeDomainList,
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

const pending: CloudflareDomain = {
	domain: "ranina.example",
	status: "pending",
	account_id: ID,
	zone_id: ID,
};
const active: CloudflareDomain = {
	...pending,
	domain: "example.com",
	status: "active",
};
const fleetDefault: FleetDefault = {
	domain: "example.com",
	host_prefix: "fleet-",
	account_id: ID,
	zone_id: ID,
};

describe("parseDomainListOutput", () => {
	test("takes the CLI's object, with or without a default", () => {
		const out = JSON.stringify({
			default: fleetDefault,
			available: [active, pending],
		});
		expect(parseDomainListOutput(out)).toEqual({
			ok: true,
			list: { default: fleetDefault, available: [active, pending] },
			rejected: 0,
		});
		expect(parseDomainListOutput('{"default": null, "available": []}')).toEqual(
			{
				ok: true,
				list: { default: null, available: [] },
				rejected: 0,
			},
		);
	});

	test("drops an available domain in the wrong shape, or a repeated one, counts them and sorts the rest", () => {
		const out = JSON.stringify({
			default: null,
			available: [
				pending,
				{ ...pending, domain: "<script>" },
				active,
				{ ...active, status: "pending" },
				{ ...pending, zone_id: "x" },
			],
		});
		expect(parseDomainListOutput(out)).toEqual({
			ok: true,
			list: { default: null, available: [active, pending] },
			rejected: 3,
		});
	});

	test.each([
		["not JSON", "oops"],
		["nothing", ""],
		["the old array", JSON.stringify([active])],
		["no default", JSON.stringify({ available: [] })],
		[
			"a default in the wrong shape",
			JSON.stringify({
				default: { ...fleetDefault, host_prefix: "-x" },
				available: [],
			}),
		],
		["no available list", JSON.stringify({ default: null })],
	])("fails on %s", (_name, out) => {
		expect(parseDomainListOutput(out).ok).toBe(false);
	});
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
	await t.db.delete(plannedSites);
	await t.db.delete(domainList);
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

describe.skipIf(!adminUrl)("storeDomainList", () => {
	test("replaces the one row, with the time it was read", async () => {
		const t0 = new Date("2026-12-09T10:00:00Z");
		const t1 = new Date("2026-12-09T10:10:00Z");
		await storeDomainList(
			t.db,
			{ default: null, available: [active, pending] },
			t0,
		);
		const next = {
			default: fleetDefault,
			available: [active, { ...pending, status: "active" }],
		};
		await storeDomainList(t.db, next, t1);
		expect(await t.db.select().from(domainList)).toEqual([
			{ id: 1, payload: next, refreshedAt: t1 },
		]);
	});
});
