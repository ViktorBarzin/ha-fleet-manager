/** The web app's reads and its one write, against a real Postgres (TEST_DATABASE_URL). */
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";

import type { SiteStatus } from "#/lib/fleet";
import {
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
	getPlan,
	getSite,
	latestEnrolls,
	listConnections,
	listPlans,
	listRequests,
	listSites,
	savePlan,
} from "./fleet.server";

const ID = "0123456789abcdef0123456789abcdef";
const TOKEN = "cf-token-0123456789abcdefghij";
const SECRET = "cf-client-secret-0123456789abcdef";
const CODE = "cf-code.0123456789abcdef";
const VERIFIER = "dBjftJeZ4CVP-mpw0ZzQdfOkUU9pXHO6Hj8d5O0vA8M";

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
		await enqueue(t.db, "viktor", {
			kind: "connect",
			code: CODE,
			code_verifier: VERIFIER,
			redirect_uri: "https://fleet.example/connections/callback",
			host_prefix: "",
			domain: null,
		});
		const later = await listRequests(t.db, { limit: 2 });
		const shown = JSON.stringify(later);
		for (const secret of [SECRET, CODE, VERIFIER])
			expect(shown).not.toContain(secret);
		expect(later.map((r) => r.args)).toEqual([
			{
				redirect_uri: "https://fleet.example/connections/callback",
				host_prefix: "",
			},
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
