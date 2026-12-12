import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { eq } from "drizzle-orm";

import type {
	BoxEvent,
	CloudflareDomain,
	FleetDefault,
	SiteStatus,
} from "#/lib/fleet";
import {
	boxEvents,
	domainList,
	plannedSites,
	siteStatus,
} from "#/server/db/schema.server";
import { adminUrl, testDb } from "#/test/db";
import {
	historyCursors,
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
	await t.db.delete(boxEvents);
});

describe.skipIf(!adminUrl)("storeStatus", () => {
	const t0 = new Date("2026-12-09T10:00:00Z");
	const t1 = new Date("2026-12-09T10:10:00Z");

	test("first sight stores each Site and reports no change", async () => {
		const changes = await storeStatus(t.db, [site("site-1")], t0, true);
		expect(changes).toEqual([]);
		const rows = await t.db.select().from(siteStatus);
		expect(rows).toEqual([
			{
				slug: "site-1",
				payload: site("site-1"),
				changedAt: t0,
				polledAt: t0,
				historyCursor: null,
				offlineSince: null,
				offlineAlerted: false,
				haSeenAt: t0,
			},
		]);
	});

	test("backup.alert-stale: the first poll whose Run names a Home Assistant version is kept as when Home Assistant was first seen", async () => {
		const noHa = site("site-1", {
			run: {
				...(site("site-1").run as NonNullable<SiteStatus["run"]>),
				ha_version: null,
			},
		});
		await storeStatus(t.db, [noHa], t0, true);
		let [row] = await t.db.select().from(siteStatus);
		expect(row?.haSeenAt).toBeNull();
		await storeStatus(t.db, [site("site-1")], t1, true);
		[row] = await t.db.select().from(siteStatus);
		expect(row?.haSeenAt).toEqual(t1);
		// Later polls, with or without a version, keep the first time.
		await storeStatus(t.db, [noHa], new Date("2026-12-09T10:20:00Z"), true);
		await storeStatus(
			t.db,
			[site("site-1")],
			new Date("2026-12-09T10:30:00Z"),
			true,
		);
		[row] = await t.db.select().from(siteStatus);
		expect(row?.haSeenAt).toEqual(t1);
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

	test("an offline Box keeps its last Run; Slack hears once after an hour, and when it is back", async () => {
		await storeStatus(t.db, [site("site-1")], t0, true);
		const offline = site("site-1", {
			online: false,
			run: null,
			error: "offline on the VPN",
		});
		const at = (minutes: number) => new Date(t1.getTime() + minutes * 60_000);
		expect(await storeStatus(t.db, [offline], t1, true)).toEqual([]);
		const [row] = await t.db.select().from(siteStatus);
		expect(row?.payload).toEqual({ ...offline, run: site("site-1").run });
		expect(row?.offlineSince).toEqual(t1);
		// The online state still moves changed_at.
		expect(row?.changedAt).toEqual(t1);
		expect(await storeStatus(t.db, [offline], at(50), true)).toEqual([]);
		expect(await storeStatus(t.db, [offline], at(61), true)).toEqual([
			{ slug: "site-1", changes: ["offline for 1 h 1 min"] },
		]);
		expect(await storeStatus(t.db, [offline], at(71), true)).toEqual([]);
		expect(await storeStatus(t.db, [site("site-1")], at(95), true)).toEqual([
			{ slug: "site-1", changes: ["back online after 1 h 35 min"] },
		]);
		const [back] = await t.db.select().from(siteStatus);
		expect([back?.offlineSince, back?.offlineAlerted]).toEqual([null, false]);
	});

	test("a Box offline for less than an hour tells Slack nothing", async () => {
		await storeStatus(t.db, [site("site-1")], t0, true);
		const offline = site("site-1", { online: false, run: null });
		expect(await storeStatus(t.db, [offline], t1, true)).toEqual([]);
		expect(await storeStatus(t.db, [site("site-1")], t1, true)).toEqual([]);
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

function event(over: Partial<BoxEvent> = {}): BoxEvent {
	return {
		at: "2026-12-09T09:30:00.000Z",
		kind: "cable_out",
		message: "The network cable was pulled out.",
		clock_set: true,
		fields: {},
		...over,
	};
}

describe.skipIf(!adminUrl)("storeStatus and the Box history", () => {
	const t0 = new Date("2026-12-09T10:00:00Z");
	const t1 = new Date("2026-12-09T10:10:00Z");

	async function stored() {
		return (await t.db.select().from(boxEvents).orderBy(boxEvents.id)).map(
			(r) => [r.slug, r.kind, r.message, r.at.toISOString(), r.clockSet],
		);
	}

	test("stores new events in the Box's order, once each, and the cursor", async () => {
		const out = event();
		const back = event({
			at: "2026-12-09T09:35:00.000Z",
			kind: "cable_in",
			message: "The network cable is back in.",
			fields: { seconds: "300" },
		});
		await storeStatus(
			t.db,
			[{ ...site("site-1"), events: [out, back], history_cursor: "s=1;i=2" }],
			t0,
			true,
		);
		// The same events again (a re-read) are stored once.
		await storeStatus(
			t.db,
			[{ ...site("site-1"), events: [back], history_cursor: "s=1;i=3" }],
			t1,
			true,
		);
		expect(await stored()).toEqual([
			["site-1", "cable_out", out.message, out.at, true],
			["site-1", "cable_in", back.message, back.at, true],
		]);
		const [row] = await t.db.select().from(siteStatus);
		expect(row?.historyCursor).toBe("s=1;i=3");
		// The payload carries the status only.
		expect(row?.payload).toEqual(site("site-1"));
		const [first] = await t.db.select().from(boxEvents).orderBy(boxEvents.id);
		expect(first?.receivedAt).toEqual(t0);
		expect(await historyCursors(t.db)).toEqual([["site-1", "s=1;i=3"]]);
	});

	test("a poll without a cursor keeps the one stored; an older CLI passes none at all", async () => {
		await storeStatus(t.db, [site("site-2")], t0, true);
		expect(await historyCursors(t.db)).toEqual([]);
		await storeStatus(
			t.db,
			[{ ...site("site-1"), history_cursor: "s=1;i=2" }, site("site-2")],
			t0,
			true,
		);
		await storeStatus(
			t.db,
			[{ ...site("site-1"), history_cursor: "" }, site("site-2")],
			t1,
			true,
		);
		await storeStatus(
			t.db,
			[{ ...site("site-1"), history_cursor: null }, site("site-2")],
			t1,
			true,
		);
		expect(await historyCursors(t.db)).toEqual([["site-1", "s=1;i=2"]]);
	});

	test("a gap is a row before the events that follow it", async () => {
		await storeStatus(
			t.db,
			[{ ...site("site-1"), events: [event()], history_gap: true }],
			t0,
			true,
		);
		const rows = await stored();
		expect(rows.map((r) => r[1])).toEqual(["history_gap", "cable_out"]);
		expect(rows[0]?.[3]).toBe(t0.toISOString());
	});

	test("an event logged before the clock was set keeps that note", async () => {
		await storeStatus(
			t.db,
			[{ ...site("site-1"), events: [event({ clock_set: false })] }],
			t0,
			true,
		);
		expect((await stored())[0]?.[4]).toBe(false);
	});

	test("keeps 90 days of events, and drops the events of a Site that left the fleet", async () => {
		const old = event({ at: "2026-09-01T00:00:00.000Z", message: "old" });
		await storeStatus(
			t.db,
			[
				{ ...site("site-1"), events: [old, event()] },
				{ ...site("site-2"), events: [event()] },
			],
			t0,
			true,
		);
		expect((await stored()).map((r) => [r[0], r[2]])).toEqual([
			["site-1", event().message],
			["site-2", event().message],
		]);
		// One stored 91 days ago goes on the next poll.
		await t.db
			.update(boxEvents)
			.set({ receivedAt: new Date(t1.getTime() - 91 * 86_400_000) })
			.where(eq(boxEvents.slug, "site-2"));
		await storeStatus(t.db, [site("site-1"), site("site-2")], t1, false);
		expect((await stored()).map((r) => r[0])).toEqual(["site-1"]);
		await storeStatus(
			t.db,
			[{ ...site("site-2"), events: [event()] }],
			t1,
			true,
		);
		expect((await stored()).map((r) => r[0])).toEqual(["site-2"]);
	});

	test("the blocked devices of a Box that answered replace the stored ones; one that did not keeps them", async () => {
		const blocked = [
			{
				ip: "192.168.1.66",
				mac: "aa:bb:cc:dd:ee:ff",
				tier: "scan" as const,
				port: null,
				until: "2026-12-09T10:20:00Z",
			},
		];
		await storeStatus(t.db, [site("site-1", { blocked })], t0, true);
		await storeStatus(
			t.db,
			[site("site-1", { online: false, run: null, blocked: [] })],
			t1,
			true,
		);
		const [kept] = await t.db.select().from(siteStatus);
		expect(kept?.payload.blocked).toEqual(blocked);
		await storeStatus(t.db, [site("site-1", { blocked: [] })], t1, true);
		const [now] = await t.db.select().from(siteStatus);
		expect(now?.payload.blocked).toEqual([]);
	});
});
