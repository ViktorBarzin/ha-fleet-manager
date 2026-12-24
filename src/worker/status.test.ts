import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { eq, inArray } from "drizzle-orm";

import type {
	BoxEvent,
	CloudflareDomain,
	FleetDefault,
	SiteStatus,
} from "#/lib/fleet";
import {
	backupStatus,
	boxEvents,
	domainList,
	plannedSites,
	repoStatus,
	requests,
	reveals,
	sitePhotos,
	siteStatus,
} from "#/server/db/schema.server";
import { siteRename } from "#/server/rename.server";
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

	test("rename.history-kept: keeps renaming_to and renamed_from, and drops a row whose value is not a slug", () => {
		const out = JSON.stringify([
			{ ...site("site-1"), renaming_to: "site-2" },
			{ ...site("site-3"), renamed_from: "site-0" },
			{ ...site("site-4"), renamed_from: "Bad_Name" },
		]);
		const parsed = parseStatusOutput(out);
		expect(parsed).toEqual({
			ok: true,
			sites: [
				{ ...site("site-1"), renaming_to: "site-2" },
				{ ...site("site-3"), renamed_from: "site-0" },
			],
			rejected: 1,
		});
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
	await t.db.delete(requests);
	await t.db.delete(reveals);
	await t.db.delete(sitePhotos);
	await t.db.delete(backupStatus);
	await t.db.delete(repoStatus);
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

	test("a needs_person event tells Slack once, even when it is read again", async () => {
		const stuck = event({
			kind: "needs_person",
			message: "The network chip is still stuck after 2 reboots.",
		});
		const first = await storeStatus(
			t.db,
			[{ ...site("site-1"), events: [event(), stuck] }],
			t0,
			true,
		);
		expect(first).toEqual([
			{
				slug: "site-1",
				changes: [
					"needs a person: The network chip is still stuck after 2 reboots.",
				],
			},
		]);
		const again = await storeStatus(
			t.db,
			[{ ...site("site-1"), events: [stuck] }],
			t1,
			true,
		);
		expect(again).toEqual([]);
	});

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

describe.skipIf(!adminUrl)("storeStatus after a rename", () => {
	const t0 = new Date("2026-12-09T10:00:00Z");
	const t1 = new Date("2026-12-09T10:10:00Z");
	const STEP7 =
		"site-a: failed at step 7 (apply): exit 1\nrun the same command again to finish";
	const moved = event({ at: "2026-12-09T09:40:00.000Z", message: "later" });

	async function rename(
		from: string,
		to: string,
		state = "done",
		output = "",
	): Promise<number> {
		const [row] = await t.db
			.insert(requests)
			.values({
				kind: "rename",
				slug: from,
				args: { to },
				requestedBy: "anna",
				state,
				output,
			})
			.returning({ id: requests.id });
		if (!row) throw new Error("no row");
		return row.id;
	}

	async function photo(slug: string, by: string) {
		await t.db.insert(sitePhotos).values({
			slug,
			photo: new Uint8Array([1]),
			photoType: "image/jpeg",
			thumb: new Uint8Array([1]),
			thumbType: "image/jpeg",
			updatedBy: by,
			updatedAt: t0,
		});
	}

	/** The old Site with its history, a Request, a reveal and a photo. */
	async function oldSite(slug: string) {
		await storeStatus(
			t.db,
			[
				{
					...site(slug),
					events: [event(), moved],
					history_cursor: "s=1;i=2",
				},
			],
			t0,
			true,
		);
		await t.db
			.insert(requests)
			.values({ kind: "run", slug, requestedBy: "anna", state: "done" });
		await t.db.insert(reveals).values({ who: "anna", slug });
		await photo(slug, "anna");
	}

	async function where() {
		const [status, events, reqs, shown, photos] = await Promise.all([
			t.db.select().from(siteStatus).orderBy(siteStatus.slug),
			t.db.select().from(boxEvents).orderBy(boxEvents.id),
			t.db.select().from(requests).orderBy(requests.id),
			t.db.select().from(reveals),
			t.db.select().from(sitePhotos),
		]);
		return {
			status: status.map((r) => [r.slug, r.historyCursor]),
			events: events.map((r) => [r.slug, r.message]),
			requests: reqs.map((r) => [r.kind, r.slug, r.args]),
			reveals: shown.map((r) => r.slug),
			photos: photos.map((r) => [r.slug, r.updatedBy]),
		};
	}

	test("rename.history: a poll with the new slug and not the old moves every row of the Site first", async () => {
		await oldSite("site-a");
		await t.db
			.insert(backupStatus)
			.values({ slug: "site-a", bytes: 7, readAt: t0 });
		const lastPush = new Date("2026-12-09T08:00:00Z");
		await t.db.insert(repoStatus).values([
			{
				repo: "ha-fleet/site-site-a",
				slug: "site-a",
				github: "ExampleOwner/site-site-a",
				mirrorOkAt: lastPush,
				readAt: t0,
			},
			// A row left by an earlier Site of the new slug gives way.
			{ repo: "ha-fleet/site-site-b", slug: "site-b", readAt: t0 },
		]);
		await rename("site-a", "site-b");
		// The Box answers under its new slug with one event already stored and one new.
		await storeStatus(
			t.db,
			[{ ...site("site-b"), events: [moved, event({ message: "new" })] }],
			t1,
			true,
		);
		expect(await where()).toEqual({
			status: [["site-b", "s=1;i=2"]],
			events: [
				["site-b", event().message],
				["site-b", "later"],
				["site-b", "new"],
			],
			requests: [
				["run", "site-b", {}],
				["rename", "site-b", { to: "site-b", from: "site-a" }],
			],
			reveals: ["site-b"],
			photos: [["site-b", "anna"]],
		});
		// Its status is the new poll's, its changed_at the old row's.
		const [row] = await t.db.select().from(siteStatus);
		expect(row?.payload).toEqual(site("site-b"));
		expect(row?.changedAt).toEqual(t0);
		// The backup row follows until the next store read rewrites it.
		const backups = await t.db.select().from(backupStatus);
		expect(backups.map((b) => [b.slug, b.bytes])).toEqual([["site-b", 7]]);
		// mirror.on-rename: the repo row follows under the renamed repo, with
		// its last good push, so the mirror alert's timer does not restart.
		const repos = await t.db.select().from(repoStatus);
		expect(repos.map((r) => [r.repo, r.slug, r.mirrorOkAt])).toEqual([
			["ha-fleet/site-site-b", "site-b", lastPush],
		]);
	});

	test("rename.history: the move is idempotent and runs once per rename", async () => {
		await oldSite("site-a");
		await rename("site-a", "site-b");
		await storeStatus(t.db, [site("site-b")], t1, true);
		const once = await where();
		await storeStatus(t.db, [site("site-b")], t1, true);
		expect(await where()).toEqual(once);
	});

	test("rename.history: a new Site under a done rename's old slug keeps its plan, photo and enroll", async () => {
		await oldSite("site-a");
		await rename("site-a", "site-b");
		await storeStatus(t.db, [site("site-b")], t1, true);
		const renamed = await where();
		// The freed slug is planned again, with a photo and a queued enroll.
		await t.db.insert(plannedSites).values({
			slug: "site-a",
			profile: "wyse-5070",
			timezone: "Europe/Sofia",
			createdBy: "boris",
		});
		await photo("site-a", "boris");
		await t.db.insert(requests).values({
			kind: "enroll",
			slug: "site-a",
			args: { service_tag: "ABC1234" },
			requestedBy: "boris",
		});
		await storeStatus(t.db, [site("site-b")], t1, true);
		const after = await where();
		expect(after.photos).toEqual([...renamed.photos, ["site-a", "boris"]]);
		expect(after.requests.at(-1)).toEqual([
			"enroll",
			"site-a",
			{ service_tag: "ABC1234" },
		]);
		expect((await t.db.select().from(plannedSites)).map((r) => r.slug)).toEqual(
			["site-a"],
		);
		// Enrolled and then removed again: its rows go as a removed Site's do.
		await storeStatus(t.db, [site("site-a"), site("site-b")], t1, true);
		await storeStatus(t.db, [site("site-b")], t1, true);
		expect((await where()).status).toEqual([["site-b", "s=1;i=2"]]);
	});

	test("rename.history: a rename that changed nothing moves nothing, even when a later Site takes its new slug", async () => {
		const nothing = [
			"refused: The slug site-b is in use by a planned Site.",
			"site-a: failed at step 1 (find the Box): the Box could not be reached\nrun the same command again to finish\nexit code 1",
			"homelab: cannot rename site-a to site-b: the Site has 2 tunnels, so a domain move is unfinished; finish it by running the same homelab fleet domain command again; nothing changed\nexit code 1",
		];
		for (const output of nothing) {
			await t.db.delete(requests);
			await t.db.delete(siteStatus);
			await t.db.delete(boxEvents);
			await t.db.delete(reveals);
			await t.db.delete(sitePhotos);
			await oldSite("site-a");
			await rename("site-a", "site-b", "failed", output);
			// site-a is removed and a new Box is enrolled as site-b.
			await storeStatus(
				t.db,
				[site("site-b", { serial: "XYZ9876" })],
				t1,
				true,
			);
			const after = await where();
			expect(after.status).toEqual([["site-b", null]]);
			expect(after.events).toEqual([]);
			expect(after.requests.map((r) => r.slice(0, 2))).toEqual([
				["run", "site-a"],
				["rename", "site-a"],
			]);
			expect(after.reveals).toEqual(["site-a"]);
			expect(after.photos).toEqual([["site-a", "anna"]]);
		}
	});

	test("rename.history: where a key collides the old slug's rows win: its status cursor and its photo; a shared event is kept once", async () => {
		await oldSite("site-a");
		// A poll stored the new slug before the rename was marked failed.
		await t.db.insert(siteStatus).values({
			slug: "site-b",
			payload: site("site-b"),
			changedAt: t1,
			polledAt: t1,
			historyCursor: "s=1;i=9",
		});
		await t.db.insert(boxEvents).values({
			slug: "site-b",
			at: new Date(moved.at),
			kind: moved.kind,
			message: moved.message,
			clockSet: true,
			receivedAt: t1,
		});
		await photo("site-b", "boris");
		await rename("site-a", "site-b", "failed", STEP7);
		await storeStatus(
			t.db,
			[{ ...site("site-b"), renamed_from: "site-a" }],
			t1,
			true,
		);
		const after = await where();
		expect(after.status).toEqual([["site-b", "s=1;i=2"]]);
		expect(after.events).toEqual([
			["site-b", event().message],
			["site-b", "later"],
		]);
		// The photo a removed site-b left gives way to the renamed Site's own.
		expect(after.photos).toEqual([["site-b", "anna"]]);
	});

	test("rename.history: a Finish rename of a pair whose rows moved moves only its own Request; a Site planned under the freed slug keeps its rows", async () => {
		await oldSite("site-a");
		await rename("site-a", "site-b", "failed", STEP7);
		await storeStatus(
			t.db,
			[{ ...site("site-b"), renamed_from: "site-a" }],
			t1,
			true,
		);
		const renamed = await where();
		// A new Site is planned under the freed slug, with a photo.
		await t.db.insert(plannedSites).values({
			slug: "site-a",
			profile: "wyse-5070",
			timezone: "Europe/Sofia",
			createdBy: "boris",
		});
		await photo("site-a", "boris");
		const step1 = await rename(
			"site-a",
			"site-b",
			"failed",
			"site-a: failed at step 1 (find the Box): the Box could not be reached\nrun the same command again to finish\nexit code 1",
		);
		const finish = await rename("site-a", "site-b", "done");
		await storeStatus(t.db, [site("site-b")], t1, true);
		const after = await where();
		expect(after.photos).toEqual([...renamed.photos, ["site-a", "boris"]]);
		expect((await t.db.select().from(plannedSites)).map((r) => r.slug)).toEqual(
			["site-a"],
		);
		expect(after.status).toEqual(renamed.status);
		expect(after.events).toEqual(renamed.events);
		const finishes = await t.db
			.select()
			.from(requests)
			.where(inArray(requests.id, [step1, finish]))
			.orderBy(requests.id);
		expect(finishes.map((r) => [r.slug, r.args])).toEqual([
			["site-b", { to: "site-b", from: "site-a" }],
			["site-b", { to: "site-b", from: "site-a" }],
		]);
		await storeStatus(t.db, [site("site-b")], t1, true);
		expect(await where()).toEqual(after);
	});

	test("rename.history-kept: a poll after a failed rename deletes the history of neither slug, and a queued Finish rename keeps its pair", async () => {
		await oldSite("site-a");
		await rename("site-a", "site-b", "failed", STEP7);
		const finish = await rename("site-a", "site-b", "queued");
		await storeStatus(
			t.db,
			[
				{ ...site("site-b"), renamed_from: "site-a" },
				site("site-c", { serial: "XYZ9876" }),
			],
			t1,
			true,
		);
		const after = await where();
		expect(after.events.map((e) => e[0])).toEqual(["site-b", "site-b"]);
		expect(after.status).toEqual([
			["site-b", "s=1;i=2"],
			["site-c", null],
		]);
		const [queued] = await t.db
			.select()
			.from(requests)
			.where(eq(requests.id, finish));
		expect([queued?.slug, queued?.args]).toEqual(["site-a", { to: "site-b" }]);
		// While the rename stopped before the site list moved, the old slug stays.
		await t.db.delete(requests);
		await t.db.delete(siteStatus);
		await t.db.delete(boxEvents);
		await oldSite("site-a");
		await rename("site-a", "site-b", "failed", STEP7);
		await storeStatus(t.db, [site("site-a")], t1, true);
		expect((await where()).events.map((e) => e[0])).toEqual([
			"site-a",
			"site-a",
		]);
	});

	test("rename.history: a Site renamed twice between polls moves to its last slug; a rename back moves it home", async () => {
		await oldSite("site-a");
		await rename("site-a", "site-b");
		await rename("site-b", "site-c");
		await storeStatus(t.db, [site("site-c")], t1, true);
		let after = await where();
		expect(after.status).toEqual([["site-c", "s=1;i=2"]]);
		expect(after.events.map((e) => e[0])).toEqual(["site-c", "site-c"]);
		expect(after.requests.map((r) => r.slice(0, 2))).toEqual([
			["run", "site-c"],
			["rename", "site-c"],
			["rename", "site-c"],
		]);
		// Renamed back to its first slug: the rows go home, each rename keeps its pair.
		await rename("site-c", "site-a");
		await storeStatus(t.db, [site("site-a")], t1, true);
		after = await where();
		expect(after.status).toEqual([["site-a", "s=1;i=2"]]);
		expect(after.requests).toEqual([
			["run", "site-a", {}],
			["rename", "site-a", { to: "site-b", from: "site-a" }],
			["rename", "site-a", { to: "site-c", from: "site-b" }],
			["rename", "site-a", { to: "site-a", from: "site-c" }],
		]);
	});

	const OTHER_BOX = "XYZ9876";

	test("rename.history-kept: a failed rename moves rows only when the poll confirms the pair; another Box under the new slug keeps its own rows", async () => {
		await oldSite("site-a");
		await rename("site-a", "site-b", "failed", "worker restarted");
		// Nothing moved in the fleet; later a new Box takes site-b, with a
		// plan and a photo, and site-a is removed.
		await t.db.insert(plannedSites).values({
			slug: "site-b",
			profile: "wyse-5070",
			timezone: "Europe/Sofia",
			createdBy: "boris",
		});
		await photo("site-b", "boris");
		await storeStatus(t.db, [site("site-a")], t1, true);
		await storeStatus(
			t.db,
			[site("site-a"), site("site-b", { serial: OTHER_BOX })],
			t1,
			true,
		);
		await storeStatus(t.db, [site("site-b", { serial: OTHER_BOX })], t1, true);
		const after = await where();
		expect(after.status).toEqual([["site-b", null]]);
		expect(after.events).toEqual([]);
		expect(after.photos).toEqual([
			["site-a", "anna"],
			["site-b", "boris"],
		]);
		expect(after.requests.map((r) => r.slice(0, 2))).toEqual([
			["run", "site-a"],
			["rename", "site-a"],
		]);
		expect(await siteRename(t.db, "site-b")).toBeNull();
	});

	test("rename.history-kept: a rename run with homelab fleet rename outside the fleet manager keeps the Site's history and is recorded once", async () => {
		await oldSite("site-a");
		// Polled while the rename is between step 6 and its last step.
		const between = [{ ...site("site-b"), renamed_from: "site-a" }];
		await storeStatus(t.db, between, t1, true);
		const first = await where();
		expect(first.status).toEqual([["site-b", "s=1;i=2"]]);
		expect(first.events.map((e) => e[0])).toEqual(["site-b", "site-b"]);
		expect(first.reveals).toEqual(["site-b"]);
		expect(first.photos).toEqual([["site-b", "anna"]]);
		expect(first.requests).toEqual([
			["run", "site-b", {}],
			["rename", "site-b", { to: "site-b", from: "site-a" }],
		]);
		let view = await siteRename(t.db, "site-b");
		expect([view?.state, view?.unfinished, view?.requestedBy]).toEqual([
			"failed",
			true,
			"homelab fleet",
		]);
		await storeStatus(t.db, between, t1, true);
		expect(await where()).toEqual(first);
		// Its last step drops renamed_from: the rename is finished.
		await storeStatus(t.db, [site("site-b")], t1, true);
		await storeStatus(t.db, [site("site-b")], t1, true);
		const states = await t.db
			.select({ state: requests.state })
			.from(requests)
			.where(eq(requests.kind, "rename"))
			.orderBy(requests.id);
		expect(states.map((r) => r.state)).toEqual(["failed", "done"]);
		view = await siteRename(t.db, "site-b");
		expect([view?.state, view?.unfinished]).toEqual(["done", false]);
		view = await siteRename(t.db, "site-a");
		expect([view?.to, view?.state]).toEqual(["site-b", "done"]);
	});

	test("rename.history-kept: a Box retired and enrolled again under another slug keeps each Site's own rows and records no rename", async () => {
		// site-a was removed at the devvm and its Box enrolled as site-b
		// before the next poll: the same Service tag, no renamed_from.
		await oldSite("site-a");
		await t.db.insert(requests).values({
			kind: "remove",
			slug: "site-a",
			requestedBy: "anna",
			state: "done",
		});
		await t.db.insert(requests).values({
			kind: "enroll",
			slug: "site-b",
			requestedBy: "anna",
			state: "done",
		});
		await storeStatus(t.db, [site("site-b")], t1, true);
		const after = await where();
		// A removed Site's status and events go, as for any removal; site-b
		// gets none of them.
		expect(after.status).toEqual([["site-b", null]]);
		expect(after.events).toEqual([]);
		expect(after.reveals).toEqual(["site-a"]);
		expect(after.photos).toEqual([["site-a", "anna"]]);
		expect(after.requests).toEqual([
			["run", "site-a", {}],
			["remove", "site-a", {}],
			["enroll", "site-b", {}],
		]);
		expect(await siteRename(t.db, "site-a")).toBeNull();
		expect(await siteRename(t.db, "site-b")).toBeNull();
		await storeStatus(t.db, [site("site-b")], t1, true);
		expect((await where()).requests).toEqual(after.requests);
	});

	test("rename.resume: a stopped rename finished at the devvm no longer offers Finish rename", async () => {
		await oldSite("site-a");
		await rename(
			"site-a",
			"site-b",
			"failed",
			"site-a: failed at step 9 (wait for the address): it answers 530\nrun the same command again to finish\nexit code 1",
		);
		await storeStatus(
			t.db,
			[{ ...site("site-b"), renamed_from: "site-a" }],
			t1,
			true,
		);
		expect((await siteRename(t.db, "site-b"))?.unfinished).toBe(true);
		// Finished with homelab fleet rename: the next poll no longer names site-a.
		await storeStatus(t.db, [site("site-b")], t1, true);
		const view = await siteRename(t.db, "site-b");
		expect([view?.state, view?.unfinished]).toEqual(["done", false]);
		expect((await where()).status).toEqual([["site-b", "s=1;i=2"]]);
		// While the rename is still between its steps 2 and 6, nothing moves.
		await t.db.delete(requests);
		await t.db.delete(siteStatus);
		await t.db.delete(boxEvents);
		await oldSite("site-c");
		await storeStatus(
			t.db,
			[{ ...site("site-c"), renaming_to: "site-d" }],
			t1,
			true,
		);
		expect((await where()).requests.map((r) => r[1])).toEqual(["site-c"]);
	});

	test("rename.history-kept: the poll's rename fields are read but not stored in the Site's status", async () => {
		await storeStatus(
			t.db,
			[{ ...site("site-c"), renaming_to: "site-d" }],
			t1,
			true,
		);
		const [row] = await t.db.select().from(siteStatus);
		expect(row?.payload).toEqual(site("site-c"));
	});
});
