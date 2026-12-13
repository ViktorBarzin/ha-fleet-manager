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
	enqueueRename,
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
import { siteRename } from "./rename.server";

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

describe.skipIf(!adminUrl)("renaming a Site", () => {
	const STEP7 =
		"site-a: failed at step 7 (apply): exit 1\nrun the same command again to finish";

	async function sites(...slugs: string[]) {
		for (const slug of slugs)
			await t.db
				.insert(siteStatus)
				.values({ slug, payload: site(slug), changedAt: T0, polledAt: T0 });
	}

	async function stored() {
		return (await t.db.select().from(requests).orderBy(requests.id)).map(
			(r) => [r.kind, r.slug, r.args, r.requestedBy],
		);
	}

	async function finish(state: "done" | "failed", output = "") {
		await t.db
			.update(requests)
			.set({ state, output })
			.where(eq(requests.state, "queued"));
	}

	test("rename.request: a rename queues one rename Request with the new slug", async () => {
		await sites("site-a");
		await enqueueRename(t.db, "anna", "site-a", "site-b");
		expect(await stored()).toEqual([
			["rename", "site-a", { to: "site-b" }, "anna"],
		]);
	});

	test("rename.slug-rules, rename.slug-free: a bad, current, used or planned slug is refused and nothing queued", async () => {
		await sites("site-a", "site-b");
		await t.db.insert(plannedSites).values({
			slug: "site-c",
			profile: "wyse-5070",
			timezone: "Europe/Sofia",
			createdBy: "anna",
		});
		const refused: [string, string, string][] = [
			["site-a", "Bad_Name", "The new slug takes 2 to 31 characters"],
			["site-a", "site-a", "site-a is the Site's current slug."],
			["site-a", "site-b", "The slug site-b is in use by another Site."],
			["site-a", "site-c", "The slug site-c is in use by a planned Site."],
			["site-x", "site-y", "site-x is not a Site in the fleet."],
		];
		for (const [slug, to, reason] of refused)
			await expect(enqueueRename(t.db, "anna", slug, to)).rejects.toThrow(
				reason,
			);
		expect(await stored()).toEqual([]);
	});

	test("rename.one-at-a-time: a queued rename refuses another rename and a domain change, and the other way round", async () => {
		await sites("site-a", "site-d");
		await storeDomains([["b.example", "active"]]);
		const queued =
			"A rename of site-a to site-b is already queued. Wait for it to finish";
		const results = await Promise.allSettled([
			enqueueRename(t.db, "anna", "site-a", "site-b"),
			enqueueRename(t.db, "anna", "site-a", "site-b"),
		]);
		expect(results.map((r) => r.status).sort()).toEqual([
			"fulfilled",
			"rejected",
		]);
		await expect(
			enqueueRename(t.db, "boris", "site-d", "site-e"),
		).rejects.toThrow(queued);
		await expect(
			enqueueSiteDomain(t.db, "boris", "site-d", null),
		).rejects.toThrow(queued);
		await expect(
			enqueueDefaultDomain(t.db, "boris", {
				domain: "b.example",
				host_prefix: "",
			}),
		).rejects.toThrow(queued);
		await finish("done");
		await enqueueSiteDomain(t.db, "boris", "site-d", null);
		await expect(
			enqueueRename(t.db, "anna", "site-d", "site-e"),
		).rejects.toThrow("A domain change is already queued");
		expect((await stored()).map((r) => r[0])).toEqual([
			"rename",
			"site-domain",
		]);
	});

	test("rename.mark-blocks-applies: while a rename is queued or running, every change that applies Site settings is refused naming it; apply config is not", async () => {
		await sites("site-a", "site-d");
		await storeDomains([["b.example", "active"]]);
		const id = await enqueueRename(t.db, "anna", "site-a", "site-b");
		const queued =
			"A rename of site-a to site-b is already queued. Wait for it to finish";
		const blocked: (() => Promise<number>)[] = [
			() => enqueue(t.db, "boris", { kind: "rotate", slug: "site-d" }),
			() => enqueue(t.db, "boris", { kind: "remove", slug: "site-d" }),
			() =>
				enqueue(t.db, "boris", {
					kind: "exempt",
					slug: "site-d",
					address: "192.168.1.50",
					action: "add",
				}),
			() =>
				enqueueEnroll(t.db, "boris", {
					...PLAN,
					slug: "site-e",
					service_tag: "ABC1234",
				}),
			() => enqueueSiteDomain(t.db, "boris", "site-d", null),
			() =>
				enqueueDefaultDomain(t.db, "boris", {
					domain: "b.example",
					host_prefix: "",
				}),
			() => enqueueRename(t.db, "boris", "site-d", "site-e"),
		];
		for (const state of ["queued", "running"] as const) {
			await t.db.update(requests).set({ state }).where(eq(requests.id, id));
			for (const queue of blocked)
				await expect(queue()).rejects.toThrow(queued);
		}
		await enqueue(t.db, "boris", { kind: "run", slug: "site-d" });
		expect((await stored()).map((r) => r[0])).toEqual(["rename", "run"]);
	});

	test("rename.mark-blocks-applies: a rename that stopped blocks nothing in the fleet manager, whatever step it stopped at", async () => {
		await sites("site-b", "site-d");
		for (const output of [
			STEP7,
			"site-a: failed at step 1 (box): the Box could not be reached\nrun the same command again to finish",
		]) {
			await t.db.delete(requests);
			await t.db.insert(requests).values({
				kind: "rename",
				slug: "site-a",
				args: { to: "site-b" },
				requestedBy: "anna",
				state: "failed",
				output,
			});
			await enqueue(t.db, "boris", { kind: "rotate", slug: "site-d" });
			await enqueueSiteDomain(t.db, "boris", "site-d", null);
			await finish("done");
		}
	});

	test("rename.resume, rename.pair-checked: Finish rename queues the same pair under either slug; another pair is refused", async () => {
		// The rename stopped after the site list moved: the fleet holds site-b.
		await sites("site-b");
		await t.db.insert(requests).values({
			kind: "rename",
			slug: "site-b",
			args: { to: "site-b", from: "site-a" },
			requestedBy: "anna",
			state: "failed",
			output: STEP7,
		});
		// Only the pair the fleet's record holds passes for the old slug.
		await expect(
			enqueueRename(t.db, "boris", "site-a", "site-c"),
		).rejects.toThrow("site-a is not a Site in the fleet.");
		await enqueueRename(t.db, "boris", "site-a", "site-b");
		expect((await stored()).at(-1)).toEqual([
			"rename",
			"site-a",
			{ to: "site-b" },
			"boris",
		]);
		// It stopped before the site list moved: the fleet still holds site-a.
		await t.db.delete(requests);
		await t.db.delete(siteStatus);
		await sites("site-a");
		await t.db.insert(requests).values({
			kind: "rename",
			slug: "site-a",
			args: { to: "site-b" },
			requestedBy: "anna",
			state: "failed",
			output: "worker restarted",
		});
		await enqueueRename(t.db, "boris", "site-a", "site-b");
	});

	test("rename.resume, rename.reports-step: a failed rename that changed something offers Finish rename on the old page, and on the new one once its rows moved; one that changed nothing shows only on its old page, with its reason", async () => {
		await sites("site-a", "site-b");
		await t.db.insert(requests).values({
			kind: "rename",
			slug: "site-a",
			args: { to: "site-b" },
			requestedBy: "anna",
			state: "failed",
			output:
				"homelab: cannot rename site-a to site-b: the Site has 2 tunnels, so a domain move is unfinished; finish it by running the same homelab fleet domain command again; nothing changed\nexit code 1",
		});
		const refused = await siteRename(t.db, "site-a");
		expect([refused?.unfinished, refused?.reason]).toEqual([
			false,
			"cannot rename site-a to site-b: the Site has 2 tunnels, so a domain move is unfinished; finish it by running the same homelab fleet domain command again; nothing changed",
		]);
		expect(await siteRename(t.db, "site-b")).toBeNull();
		// It blocks nothing: the domain move it names can be finished.
		await enqueueSiteDomain(t.db, "boris", "site-a", null);
		await finish("done");
		await t.db.insert(requests).values({
			kind: "rename",
			slug: "site-a",
			args: { to: "site-c" },
			requestedBy: "anna",
			state: "failed",
			output: `${STEP7}\nexit code 1`,
		});
		const step7 = {
			to: "site-c",
			unfinished: true,
			reason: "site-a: failed at step 7 (apply): exit 1",
		};
		const view = async (slug: string) => {
			const v = await siteRename(t.db, slug);
			return v && { to: v.to, unfinished: v.unfinished, reason: v.reason };
		};
		expect(await view("site-a")).toEqual(step7);
		// Until a poll shows site-c holds the renamed Site, its page does not show it.
		expect(await view("site-c")).toBeNull();
		await t.db
			.update(requests)
			.set({ slug: "site-c", args: { to: "site-c", from: "site-a" } })
			.where(eq(requests.output, `${STEP7}\nexit code 1`));
		await t.db.delete(siteStatus).where(eq(siteStatus.slug, "site-a"));
		expect(await view("site-a")).toEqual(step7);
		expect(await view("site-c")).toEqual(step7);
	});

	test("rename.resume, rename.reports-step: a Finish rename that changed nothing keeps Finish rename on the old page, with its own reason", async () => {
		// Stopped at step 4: the mark is set and the fleet still lists site-a.
		await sites("site-a");
		await t.db.insert(requests).values({
			kind: "rename",
			slug: "site-a",
			args: { to: "site-b" },
			requestedBy: "anna",
			state: "failed",
			output:
				"site-a: failed at step 4 (rename the tailnet node): Headscale answered 500\nrun the same command again to finish\nexit code 1",
		});
		const retries = [
			[
				"site-a: failed at step 1 (find the Box): the Box could not be reached\nrun the same command again to finish\nexit code 1",
				"site-a: failed at step 1 (find the Box): the Box could not be reached",
			],
			[
				"not run: the infra checkout could not be updated",
				"not run: the infra checkout could not be updated",
			],
		];
		for (const [output, reason] of retries) {
			await enqueueRename(t.db, "boris", "site-a", "site-b");
			await finish("failed", output);
			const view = await siteRename(t.db, "site-a");
			expect([view?.from, view?.to, view?.unfinished, view?.reason]).toEqual([
				"site-a",
				"site-b",
				true,
				reason,
			]);
			// The site list never moved to site-b, so its page shows none of it.
			expect(await siteRename(t.db, "site-b")).toBeNull();
		}
		// Finish rename stays possible.
		await enqueueRename(t.db, "boris", "site-a", "site-b");
	});

	test("rename.resume, rename.old-page: a Finish rename the CLI found already through shows the rename as done", async () => {
		// Stopped at step 7; then the rename was finished at the devvm.
		await sites("site-b");
		await t.db.insert(requests).values({
			kind: "rename",
			slug: "site-b",
			args: { to: "site-b", from: "site-a" },
			requestedBy: "anna",
			state: "failed",
			output: STEP7,
		});
		await enqueueRename(t.db, "boris", "site-a", "site-b");
		await finish(
			"failed",
			"homelab: cannot rename site-a to site-b: site site-b is already in the site list and the list does not record it as renamed from site-a; pick a slug no Site uses; nothing changed\nexit code 1",
		);
		for (const slug of ["site-a", "site-b"]) {
			const view = await siteRename(t.db, slug);
			expect([view?.state, view?.unfinished, view?.reason]).toEqual([
				"done",
				false,
				null,
			]);
		}
		// The pair is no longer unfinished: a rename of site-a is refused again.
		await expect(
			enqueueRename(t.db, "boris", "site-a", "site-b"),
		).rejects.toThrow("site-a is not a Site in the fleet.");
	});

	test("rename.slug-free: a plan or an enroll of the new slug of a queued rename, or of one that stopped before its Site moved, is refused naming it", async () => {
		await sites("site-a");
		const plan = {
			slug: "site-b",
			profile: "wyse-5070",
			location: "",
			timezone: "Europe/Sofia",
			own_domain: null,
		};
		const enroll = { ...plan, service_tag: "XYZ9876" };
		await enqueueRename(t.db, "anna", "site-a", "site-b");
		await expect(savePlan(t.db, "boris", plan)).rejects.toThrow(
			"The slug site-b is the new slug of the rename of site-a, which is queued. Wait for it to finish; follow it in History.",
		);
		await expect(enqueueEnroll(t.db, "boris", enroll)).rejects.toThrow(
			"site-a",
		);
		await finish("failed", "worker restarted");
		const stopped =
			"The slug site-b is the new slug of the unfinished rename of site-a. Finish that rename on site-a's page first.";
		await expect(savePlan(t.db, "boris", plan)).rejects.toThrow(stopped);
		await expect(enqueueEnroll(t.db, "boris", enroll)).rejects.toThrow(stopped);
		expect(await t.db.select().from(plannedSites)).toEqual([]);
		// Once site-a has left the fleet, the rename can no longer take site-b.
		await t.db.delete(siteStatus);
		await savePlan(t.db, "boris", plan);
		await enqueueEnroll(t.db, "boris", enroll);
	});

	test("rename.old-page: the old slug's page points to the new one until a new Site or plan takes the old slug", async () => {
		await sites("site-b");
		await t.db.insert(requests).values({
			kind: "rename",
			slug: "site-b",
			args: { to: "site-b", from: "site-a" },
			requestedBy: "anna",
			state: "done",
		});
		expect((await siteRename(t.db, "site-a"))?.to).toBe("site-b");
		await t.db.insert(plannedSites).values({
			slug: "site-a",
			profile: "wyse-5070",
			timezone: "Europe/Sofia",
			createdBy: "boris",
		});
		expect(await siteRename(t.db, "site-a")).toBeNull();
		expect((await siteRename(t.db, "site-b"))?.from).toBe("site-a");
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
