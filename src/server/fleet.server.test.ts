/** The web app's reads and its one write, against a real Postgres (TEST_DATABASE_URL). */
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";

import { eq } from "drizzle-orm";

import type { DomainList, SiteStatus } from "#/lib/fleet";
import {
	boxEvents,
	domainList,
	plannedSites,
	requests,
	reveals,
	siteStatus,
} from "#/server/db/schema.server";
import { adminUrl, testDb } from "#/test/db";
import {
	boxHistory,
	deletePlan,
	enqueue,
	enqueueDefaultDomain,
	enqueueEnroll,
	enqueueReset,
	enqueueSiteDomain,
	getPlan,
	getSite,
	latestEnrolls,
	listDomains,
	listPlans,
	listRequests,
	listSites,
	planView,
	resetState,
	savePlan,
	withdrawReset,
} from "./fleet.server";

const ID = "0123456789abcdef0123456789abcdef";

let t: Awaited<ReturnType<typeof testDb>>;
beforeAll(async () => {
	if (adminUrl) t = await testDb("fleet_test");
});
afterAll(async () => {
	if (adminUrl) await t.drop();
});
beforeEach(async () => {
	if (!adminUrl) return;
	await t.db.delete(requests);
	await t.db.delete(siteStatus);
	await t.db.delete(plannedSites);
	await t.db.delete(domainList);
	await t.db.delete(boxEvents);
});

function site(slug: string): SiteStatus {
	return {
		slug,
		serial: "ABC1234",
		hostname: `fleet-${slug}.example.com`,
		domain: "example.com",
		host_prefix: "fleet-",
		follows_default: true,
		online: false,
		last_seen: null,
		run: null,
		error: null,
	};
}

describe.skipIf(!adminUrl)("the web app's data", () => {
	test("enqueue writes one queued Request and nothing else", async () => {
		const id = await enqueue(t.db, "viktor", { kind: "run", slug: null });
		const rows = await t.db.select().from(requests);
		expect(
			rows.map((r) => [r.id, r.kind, r.slug, r.state, r.requestedBy]),
		).toEqual([[id, "run", null, "queued", "viktor"]]);
		expect(await t.db.select().from(siteStatus)).toEqual([]);
		expect(await t.db.select().from(reveals)).toEqual([]);
	});

	test("the History is newest first, by Site, and shows a kind an older release ran", async () => {
		await enqueue(t.db, "viktor", { kind: "rotate", slug: "site-1" });
		await t.db.insert(requests).values({
			kind: "use-domain",
			args: { domain: "example.org", host_prefix: "" },
			requestedBy: "viktor",
		});
		const history = await listRequests(t.db, { limit: 10 });
		expect(history.map((r) => [r.kind, r.args])).toEqual([
			["use-domain", { domain: "example.org", host_prefix: "" }],
			["rotate", {}],
		]);
		const forSite = await listRequests(t.db, { limit: 10, slug: "site-1" });
		expect(forSite.map((r) => r.kind)).toEqual(["rotate"]);
	});

	test("Sites come from site_status by slug", async () => {
		const now = new Date("2026-12-09T10:00:00Z");
		for (const slug of ["site-b", "site-a"])
			await t.db
				.insert(siteStatus)
				.values({ slug, payload: site(slug), changedAt: now, polledAt: now });
		expect((await listSites(t.db)).map((s) => s.status.slug)).toEqual([
			"site-a",
			"site-b",
		]);
		expect((await getSite(t.db, "site-b"))?.status).toEqual(site("site-b"));
		expect(await getSite(t.db, "site-x")).toBeNull();
	});
});

const PLAN = {
	slug: "site-2",
	profile: "wyse-5070",
	location: "Shop 2",
	timezone: "Europe/Sofia",
	own_domain: null,
};

const T0 = new Date("2026-12-11T10:00:00Z");

function zone(domain: string, status: string) {
	return { domain, status, account_id: ID, zone_id: ID };
}

async function storeDomains(
	list: [string, string][],
	fleetDefault: DomainList["default"] = null,
) {
	const payload: DomainList = {
		default: fleetDefault,
		available: list.map(([domain, status]) => zone(domain, status)),
	};
	await t.db
		.insert(domainList)
		.values({ id: 1, payload, refreshedAt: T0 })
		.onConflictDoUpdate({
			target: domainList.id,
			set: { payload, refreshedAt: T0 },
		});
}

describe.skipIf(!adminUrl)("planned Sites", () => {
	test("a plan without a Service tag is listed and queues nothing", async () => {
		await savePlan(t.db, "viktor", PLAN);
		const plans = await listPlans(t.db);
		expect(plans.map((p) => [p.slug, p.serviceTag, p.createdBy])).toEqual([
			["site-2", null, "viktor"],
		]);
		expect(await t.db.select().from(requests)).toEqual([]);
	});

	test("a slug that is planned or already in the fleet cannot be planned again", async () => {
		await savePlan(t.db, "viktor", PLAN);
		await expect(savePlan(t.db, "emo", PLAN)).rejects.toThrow(
			"site-2 is already planned",
		);
		await t.db.insert(siteStatus).values({
			slug: "site-1",
			payload: site("site-1"),
			changedAt: new Date(),
			polledAt: new Date(),
		});
		await expect(
			savePlan(t.db, "viktor", { ...PLAN, slug: "site-1" }),
		).rejects.toThrow("site-1 is already in the fleet");
	});

	test("enrolling keeps the plan with its Service tag and queues one Enroll", async () => {
		await savePlan(t.db, "viktor", PLAN);
		const id = await enqueueEnroll(t.db, "emo", {
			...PLAN,
			service_tag: "ABC1234",
		});
		expect((await getPlan(t.db, "site-2"))?.serviceTag).toBe("ABC1234");
		const [row] = await t.db.select().from(requests);
		expect([row?.id, row?.kind, row?.slug, row?.args.service_tag]).toEqual([
			id,
			"enroll",
			"site-2",
			"ABC1234",
		]);
		const enrolls = await latestEnrolls(t.db, ["site-2", "site-9"]);
		expect(enrolls.get("site-2")?.state).toBe("queued");
		expect(enrolls.has("site-9")).toBe(false);
	});

	test("enrolling a Site already in the fleet makes no plan", async () => {
		await t.db.insert(siteStatus).values({
			slug: "site-1",
			payload: site("site-1"),
			changedAt: new Date(),
			polledAt: new Date(),
		});
		await enqueueEnroll(t.db, "viktor", {
			...PLAN,
			slug: "site-1",
			service_tag: "ABC1234",
		});
		expect(await listPlans(t.db)).toEqual([]);
	});

	test("a plan and its Enroll keep an own domain; the default needs no domain list", async () => {
		await savePlan(t.db, "viktor", PLAN);
		expect(
			(await getPlan(t.db, "site-2").then((p) => p && planView(p)))?.ownDomain,
		).toBeNull();

		const own = { domain: "b.example", host_prefix: "" };
		await expect(
			savePlan(t.db, "viktor", { ...PLAN, slug: "site-3", own_domain: own }),
		).rejects.toThrow("The domain list is not loaded yet");
		await storeDomains([
			["a.example", "pending"],
			["b.example", "active"],
		]);
		await savePlan(t.db, "viktor", {
			...PLAN,
			slug: "site-3",
			own_domain: own,
		});
		const plan = await getPlan(t.db, "site-3");
		expect(plan && planView(plan).ownDomain).toEqual(own);

		await enqueueEnroll(t.db, "viktor", {
			...PLAN,
			slug: "site-3",
			service_tag: "ABC1234",
			own_domain: own,
		});
		const [row] = await t.db.select().from(requests);
		expect(row?.args).toMatchObject({ domain: "b.example", host_prefix: "" });
		await expect(
			enqueueEnroll(t.db, "viktor", {
				...PLAN,
				slug: "site-4",
				service_tag: "ABC1234",
				own_domain: { domain: "a.example", host_prefix: "" },
			}),
		).rejects.toThrow("a.example is not active on Cloudflare yet");
	});

	test("a deleted plan is gone", async () => {
		await savePlan(t.db, "viktor", PLAN);
		await deletePlan(t.db, "site-2");
		expect(await getPlan(t.db, "site-2")).toBeNull();
	});
});

describe.skipIf(!adminUrl)("the domains", () => {
	const fleetDefault = {
		domain: "b.example",
		host_prefix: "fleet-",
		account_id: ID,
		zone_id: ID,
	};

	test("are null until the worker reads them, then the default and the available ones", async () => {
		expect(await listDomains(t.db)).toBeNull();
		await storeDomains(
			[
				["a.example", "pending"],
				["b.example", "active"],
			],
			fleetDefault,
		);
		expect(await listDomains(t.db)).toEqual({
			default: fleetDefault,
			available: [zone("a.example", "pending"), zone("b.example", "active")],
			refreshedAt: T0.toISOString(),
		});
	});

	test("Set fleet default queues one default-domain for an active listed domain", async () => {
		await storeDomains([["b.example", "active"]]);
		const id = await enqueueDefaultDomain(t.db, "anna", {
			domain: "b.example",
			host_prefix: "fleet-",
		});
		const [row] = await t.db.select().from(requests).where(eq(requests.id, id));
		expect(row).toMatchObject({
			kind: "default-domain",
			slug: null,
			args: { domain: "b.example", host_prefix: "fleet-" },
			requestedBy: "anna",
			state: "queued",
		});
	});

	test("one Box gets an own domain, or goes back to the default", async () => {
		await storeDomains([["b.example", "active"]]);
		await t.db.insert(siteStatus).values({
			slug: "site-1",
			payload: site("site-1"),
			changedAt: T0,
			polledAt: T0,
		});
		await enqueueSiteDomain(t.db, "anna", "site-1", {
			domain: "b.example",
			host_prefix: "",
		});
		await t.db.update(requests).set({ state: "done" });
		await enqueueSiteDomain(t.db, "anna", "site-1", null);
		const rows = await t.db.select().from(requests).orderBy(requests.id);
		expect(rows.map((r) => [r.kind, r.slug, r.args])).toEqual([
			["site-domain", "site-1", { domain: "b.example", host_prefix: "" }],
			["site-domain", "site-1", {}],
		]);
		await t.db.update(requests).set({ state: "done" });
		await expect(
			enqueueSiteDomain(t.db, "anna", "site-9", null),
		).rejects.toThrow("site-9 is not in the fleet");
	});

	test.each([
		[
			"a domain not listed",
			{ domain: "c.example", host_prefix: "" },
			"c.example is not a domain the fleet's Cloudflare key sees",
		],
		[
			"a domain still waiting for its nameservers",
			{ domain: "a.example", host_prefix: "" },
			"a.example is not active on Cloudflare yet",
		],
		[
			"a host prefix that starts with a dash",
			{ domain: "b.example", host_prefix: "-x" },
			"The host prefix takes letters",
		],
	])("the default and one Box refuse %s and queue nothing", async (_name, input, reason) => {
		await storeDomains([
			["a.example", "pending"],
			["b.example", "active"],
		]);
		await t.db.insert(siteStatus).values({
			slug: "site-1",
			payload: site("site-1"),
			changedAt: T0,
			polledAt: T0,
		});
		await expect(enqueueDefaultDomain(t.db, "anna", input)).rejects.toThrow(
			reason,
		);
		await expect(
			enqueueSiteDomain(t.db, "anna", "site-1", input),
		).rejects.toThrow(reason);
		expect(await t.db.select().from(requests)).toEqual([]);
	});

	test("before the worker reads the list, no domain can be chosen", async () => {
		await expect(
			enqueueDefaultDomain(t.db, "anna", {
				domain: "b.example",
				host_prefix: "",
			}),
		).rejects.toThrow("The domain list is not loaded yet");
	});

	test("a double click, or a second admin while a domain change waits, queues one", async () => {
		await storeDomains([["b.example", "active"]]);
		await t.db.insert(siteStatus).values({
			slug: "site-1",
			payload: site("site-1"),
			changedAt: T0,
			polledAt: T0,
		});
		const input = { domain: "b.example", host_prefix: "" };
		const results = await Promise.allSettled([
			enqueueDefaultDomain(t.db, "anna", input),
			enqueueDefaultDomain(t.db, "anna", input),
		]);
		expect(results.map((r) => r.status).sort()).toEqual([
			"fulfilled",
			"rejected",
		]);
		await expect(enqueueDefaultDomain(t.db, "boris", input)).rejects.toThrow(
			"A domain change is already queued",
		);
		// One lock for the fleet: a Box waits for the default change too.
		await expect(
			enqueueSiteDomain(t.db, "boris", "site-1", null),
		).rejects.toThrow("A domain change is already queued");
		await t.db.update(requests).set({ state: "done" });
		await enqueueSiteDomain(t.db, "boris", "site-1", input);
		await expect(enqueueDefaultDomain(t.db, "anna", input)).rejects.toThrow(
			"A domain change is already queued",
		);
		expect(
			(await t.db.select().from(requests)).map((r) => r.requestedBy).sort(),
		).toEqual(["anna", "boris"]);
	});
});

describe.skipIf(!adminUrl)("a Box's history", () => {
	const now = new Date("2026-12-12T10:00:00Z");
	const block = {
		ip: "192.168.1.66",
		mac: "aa:bb:cc:dd:ee:ff",
		tier: "strict" as const,
		port: 22,
		until: "2026-12-12T10:30:00Z",
	};

	test("events newest first, the blocks still in force, and the exempt addresses from the Requests", async () => {
		await t.db.insert(siteStatus).values({
			slug: "site-1",
			payload: {
				...site("site-1"),
				online: true,
				blocked: [
					block,
					{ ...block, ip: "192.168.1.67", until: "2026-12-12T09:59:00Z" },
				],
			},
			changedAt: now,
			polledAt: now,
		});
		const event = {
			slug: "site-1",
			kind: "cable_out",
			message: "The network cable was pulled out.",
			clockSet: true,
			receivedAt: now,
		};
		await t.db.insert(boxEvents).values([
			{ ...event, at: new Date("2026-12-12T08:00:00Z") },
			{
				...event,
				at: new Date("2026-12-12T08:05:00Z"),
				kind: "cable_in",
				message: "The network cable is back in.",
				clockSet: false,
			},
			{ ...event, slug: "site-2", at: new Date("2026-12-12T08:06:00Z") },
		]);
		const exempt = (address: string, action: "add" | "remove") =>
			enqueue(t.db, "anna", {
				kind: "exempt",
				slug: "site-1",
				address,
				action,
			});
		await exempt("192.168.1.50", "add");
		await exempt("192.168.1.51", "add");
		await t.db.update(requests).set({ state: "done" });
		await exempt("192.168.1.51", "remove");

		const view = await boxHistory(t.db, "site-1", now);
		expect(view.events.map((e) => [e.kind, e.clockSet])).toEqual([
			["cable_in", false],
			["cable_out", true],
		]);
		expect(view.events[0]?.at).toBe("2026-12-12T08:05:00.000Z");
		expect(view.blocked).toEqual([block]);
		expect(view.online).toBe(true);
		expect(view.exempt).toEqual([
			{ address: "192.168.1.50", state: "exempt" },
			{ address: "192.168.1.51", state: "removing" },
		]);
	});

	test("a Box whose CLI reports no blocked devices has null, and a Site with no status has nothing", async () => {
		await t.db.insert(siteStatus).values({
			slug: "site-1",
			payload: site("site-1"),
			changedAt: now,
			polledAt: now,
		});
		expect((await boxHistory(t.db, "site-1", now)).blocked).toBeNull();
		expect(await boxHistory(t.db, "site-9", now)).toEqual({
			events: [],
			blocked: null,
			online: null,
			polledAt: null,
			exempt: [],
		});
	});
});

describe.skipIf(!adminUrl)("a Reset", () => {
	const now = new Date("2026-12-12T10:00:00Z");

	async function inFleet(slug: string) {
		await t.db
			.insert(siteStatus)
			.values({ slug, payload: site(slug), changedAt: now, polledAt: now });
	}

	test("reset.fleet-manager: queues one reset Request for a Site in the fleet, and refuses a Site that is not", async () => {
		await expect(enqueueReset(t.db, "anna", "sim1")).rejects.toThrow(
			"sim1 is not in the fleet",
		);
		await inFleet("sim1");
		await enqueueReset(t.db, "anna", "sim1");
		expect(
			(await t.db.select().from(requests)).map((r) => [
				r.kind,
				r.slug,
				r.args,
				r.state,
				r.requestedBy,
			]),
		).toEqual([["reset", "sim1", {}, "queued", "anna"]]);
	});

	test("reset.one-at-a-time: a double click, or a second admin while one waits or runs, queues one", async () => {
		await inFleet("sim1");
		await inFleet("site-2");
		const results = await Promise.allSettled([
			enqueueReset(t.db, "anna", "sim1"),
			enqueueReset(t.db, "anna", "sim1"),
		]);
		expect(results.map((r) => r.status).sort()).toEqual([
			"fulfilled",
			"rejected",
		]);
		await t.db.update(requests).set({ state: "running" });
		await expect(enqueueReset(t.db, "boris", "sim1")).rejects.toThrow(
			"A Reset of sim1 is already queued",
		);
		// Another Site's Reset is its own.
		await enqueueReset(t.db, "boris", "site-2");
		await t.db
			.update(requests)
			.set({ state: "done" })
			.where(eq(requests.slug, "sim1"));
		await enqueueReset(t.db, "boris", "sim1");
		expect(await t.db.select().from(requests)).toHaveLength(3);
	});

	test("reset.fleet-manager: a queued Reset can be cancelled; one already started cannot", async () => {
		await inFleet("sim1");
		await expect(withdrawReset(t.db, "boris", "sim1")).rejects.toThrow(
			"No Reset of sim1 is waiting",
		);
		await enqueueReset(t.db, "anna", "sim1");
		await withdrawReset(t.db, "boris", "sim1");
		const [row] = await t.db.select().from(requests);
		expect([row?.state, row?.output]).toEqual([
			"failed",
			"Cancelled by boris.",
		]);
		expect(row?.finishedAt).toBeInstanceOf(Date);
		expect((await resetState(t.db, "sim1"))?.note).toBe("Cancelled by boris.");

		// The worker took it first: it runs.
		await enqueueReset(t.db, "anna", "sim1");
		await t.db
			.update(requests)
			.set({ state: "running" })
			.where(eq(requests.state, "queued"));
		await expect(withdrawReset(t.db, "boris", "sim1")).rejects.toThrow(
			"No Reset of sim1 is waiting",
		);
	});

	test("reset.reports: the newest Request and the Box's Reset events, other events left out", async () => {
		await inFleet("sim1");
		const online = { ...site("sim1"), online: true };
		await t.db.update(siteStatus).set({ payload: online });
		expect(await resetState(t.db, "sim1")).toBeNull();
		await t.db.insert(requests).values({
			kind: "reset",
			slug: "sim1",
			requestedBy: "anna",
			state: "done",
			createdAt: now,
			startedAt: now,
			finishedAt: now,
		});
		const minutes = (m: number) => new Date(now.getTime() + m * 60_000);
		expect((await resetState(t.db, "sim1", minutes(5)))?.phase).toBe("queued");
		const event = (kind: string, m: number, fields = {}) => ({
			slug: "sim1",
			at: minutes(m),
			kind,
			message: kind,
			clockSet: true,
			fields,
			receivedAt: minutes(m + 1),
		});
		await t.db
			.insert(boxEvents)
			.values([
				event("reset_started", 1, { by: "fleet-manager" }),
				event("power_cut", 2),
				event("reset_no_backup", 16, { reason: "no answer" }),
				event("reset_wiped", 17),
			]);
		const view = await resetState(t.db, "sim1", minutes(30));
		expect(view?.phase).toBe("running");
		expect(view?.by).toBe("fleet-manager");
		expect(view?.steps.map((s) => s.label)).toEqual([
			"Started",
			"No backup",
			"Wiped",
		]);
		// Online 90 minutes since the last step reached us: no result.
		expect((await resetState(t.db, "sim1", minutes(18 + 89)))?.phase).toBe(
			"running",
		);
		expect((await resetState(t.db, "sim1", minutes(18 + 91)))?.phase).toBe(
			"stalled",
		);
		// While the Box is offline, the Reset still runs.
		await t.db.update(siteStatus).set({ payload: site("sim1") });
		expect((await resetState(t.db, "sim1", minutes(18 + 300)))?.phase).toBe(
			"running",
		);
		// Back online: 90 minutes count from the poll that saw it.
		await t.db.update(siteStatus).set({
			payload: online,
			changedAt: minutes(18 + 300),
		});
		expect(
			(await resetState(t.db, "sim1", minutes(18 + 300 + 89)))?.phase,
		).toBe("running");
		expect(
			(await resetState(t.db, "sim1", minutes(18 + 300 + 91)))?.phase,
		).toBe("stalled");
	});
});
