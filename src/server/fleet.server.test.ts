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

import type { SiteStatus } from "#/lib/fleet";
import {
	cloudflareDomains,
	connections,
	plannedSites,
	requests,
	reveals,
	siteStatus,
} from "#/server/db/schema.server";
import { adminUrl, testDb } from "#/test/db";
import {
	deletePlan,
	enqueue,
	enqueueEnroll,
	enqueueUseDomain,
	getPlan,
	getSite,
	latestEnrolls,
	listConnections,
	listDomains,
	listPlans,
	listRequests,
	listSites,
	savePlan,
} from "./fleet.server";

const ID = "0123456789abcdef0123456789abcdef";
const TOKEN = "cf-token-0123456789abcdefghij";
const SECRET = "cf-client-secret-0123456789abcdef";
const CODE = "cf-code.0123456789abcdef";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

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
	await t.db.delete(connections);
	await t.db.delete(plannedSites);
	await t.db.delete(cloudflareDomains);
});

function site(slug: string): SiteStatus {
	return {
		slug,
		serial: "ABC1234",
		hostname: `fleet-${slug}.example.com`,
		connection: "example.com",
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

	test("the History is newest first and never shows a token, client secret, code or verifier", async () => {
		await enqueue(t.db, "viktor", { kind: "rotate", slug: "site-1" });
		await enqueue(t.db, "viktor", {
			kind: "save-connection",
			domain: "example.org",
			host_prefix: "",
			account_id: ID,
			zone_id: ID,
			api_token: TOKEN,
		});
		const history = await listRequests(t.db, { limit: 10 });
		expect(history.map((r) => r.kind)).toEqual(["save-connection", "rotate"]);
		expect(JSON.stringify(history)).not.toContain(TOKEN);
		expect(history[0]?.args).toEqual({
			domain: "example.org",
			host_prefix: "",
			account_id: ID,
			zone_id: ID,
		});
		// An old row, queued before the app could no longer make one.
		await t.db.insert(requests).values({
			kind: "save-cloudflare-app",
			args: { client_id: "client-1", client_secret: SECRET },
			requestedBy: "viktor",
		});
		await t.db.insert(requests).values({
			kind: "connect",
			args: {
				code: CODE,
				code_verifier: VERIFIER,
				redirect_uri: "https://fleet.example/connections/callback",
			},
			requestedBy: "viktor",
		});
		const later = await listRequests(t.db, { limit: 2 });
		const shown = JSON.stringify(later);
		for (const secret of [SECRET, CODE, VERIFIER])
			expect(shown).not.toContain(secret);
		expect(later.map((r) => r.args)).toEqual([
			{ redirect_uri: "https://fleet.example/connections/callback" },
			{ client_id: "client-1" },
		]);
		const forSite = await listRequests(t.db, { limit: 10, slug: "site-1" });
		expect(forSite.map((r) => r.kind)).toEqual(["rotate"]);
	});

	test("Sites come from site_status by slug, Connections by slot", async () => {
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

		await t.db.insert(connections).values({
			slot: "b",
			payload: {
				slot: "b",
				state: "next",
				domain: "example.org",
				host_prefix: "",
				account_id: ID,
				zone_id: ID,
			},
			polledAt: now,
		});
		expect((await listConnections(t.db)).map((c) => c.domain)).toEqual([
			"example.org",
		]);
	});
});

const PLAN = {
	slug: "site-2",
	profile: "wyse-5070",
	location: "Shop 2",
	timezone: "Europe/Sofia",
};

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

	test("a deleted plan is gone", async () => {
		await savePlan(t.db, "viktor", PLAN);
		await deletePlan(t.db, "site-2");
		expect(await getPlan(t.db, "site-2")).toBeNull();
	});
});

const T0 = new Date("2026-12-11T10:00:00Z");

async function storeDomains(list: [string, string][], at = T0) {
	await t.db.delete(cloudflareDomains);
	for (const [domain, status] of list)
		await t.db
			.insert(cloudflareDomains)
			.values({ domain, status, accountId: ID, zoneId: ID, refreshedAt: at });
}

describe.skipIf(!adminUrl)("the domains", () => {
	test("are listed by domain with when the worker stored them", async () => {
		expect(await listDomains(t.db)).toEqual({ domains: [], refreshedAt: null });
		await storeDomains([
			["b.example", "active"],
			["a.example", "pending"],
		]);
		expect(await listDomains(t.db)).toEqual({
			domains: [
				{
					domain: "a.example",
					status: "pending",
					account_id: ID,
					zone_id: ID,
				},
				{ domain: "b.example", status: "active", account_id: ID, zone_id: ID },
			],
			refreshedAt: T0.toISOString(),
		});
	});

	test("Use domain queues one use-domain for an active listed domain", async () => {
		await storeDomains([["b.example", "active"]]);
		const id = await enqueueUseDomain(t.db, "anna", {
			domain: "b.example",
			host_prefix: "fleet-",
		});
		const [row] = await t.db.select().from(requests).where(eq(requests.id, id));
		expect(row).toMatchObject({
			kind: "use-domain",
			slug: null,
			args: { domain: "b.example", host_prefix: "fleet-" },
			requestedBy: "anna",
			state: "queued",
		});
	});

	test.each([
		[
			"a domain not listed",
			{ domain: "c.example", host_prefix: "" },
			"c.example is not a domain the fleet's Cloudflare login sees",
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
	])("Use domain refuses %s and queues nothing", async (_name, input, reason) => {
		await storeDomains([
			["a.example", "pending"],
			["b.example", "active"],
		]);
		await expect(enqueueUseDomain(t.db, "anna", input)).rejects.toThrow(reason);
		expect(await t.db.select().from(requests)).toEqual([]);
	});

	test("a double click, or a second admin while a switch waits, queues one", async () => {
		await storeDomains([["b.example", "active"]]);
		const input = { domain: "b.example", host_prefix: "" };
		const results = await Promise.allSettled([
			enqueueUseDomain(t.db, "anna", input),
			enqueueUseDomain(t.db, "anna", input),
		]);
		expect(results.map((r) => r.status).sort()).toEqual([
			"fulfilled",
			"rejected",
		]);
		await expect(enqueueUseDomain(t.db, "boris", input)).rejects.toThrow(
			"A domain switch is already queued",
		);
		await t.db.update(requests).set({ state: "done" });
		await enqueueUseDomain(t.db, "boris", input);
		expect(
			(await t.db.select().from(requests)).map((r) => r.requestedBy).sort(),
		).toEqual(["anna", "boris"]);
	});
});
