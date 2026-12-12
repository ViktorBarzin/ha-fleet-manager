/** Claiming and finishing Requests against a real Postgres (TEST_DATABASE_URL). */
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
import { requests, siteStatus } from "#/server/db/schema.server";
import { adminUrl, testDb } from "#/test/db";
import { claimNext, failOrphans, finishRequest } from "./queue";

let t: Awaited<ReturnType<typeof testDb>>;

beforeAll(async () => {
	if (adminUrl) t = await testDb("queue_test");
});
afterAll(async () => {
	if (adminUrl) await t.drop();
});
beforeEach(async () => {
	if (!adminUrl) return;
	await t.db.delete(requests);
	await t.db.delete(siteStatus);
});

/** A Site as the last status poll stored it, online or not. */
async function polled(slug: string, online: boolean) {
	const payload: SiteStatus = {
		slug,
		serial: "ABC1234",
		hostname: `fleet-${slug}.example.com`,
		domain: "example.com",
		host_prefix: "fleet-",
		follows_default: true,
		online,
		last_seen: null,
		run: null,
		error: null,
	};
	const now = new Date();
	await t.db
		.insert(siteStatus)
		.values({ slug, payload, changedAt: now, polledAt: now })
		.onConflictDoUpdate({ target: siteStatus.slug, set: { payload } });
}

async function queue(kind: string, slug: string | null = "site-1", args = {}) {
	const [row] = await t.db
		.insert(requests)
		.values({ kind, slug, args, requestedBy: "admin" })
		.returning();
	if (!row) throw new Error("no row");
	return row;
}

describe.skipIf(!adminUrl)("the Request queue", () => {
	test("claims the oldest queued Request and marks it running", async () => {
		const first = await queue("run");
		await queue("rotate");
		const claimed = await claimNext(t.db);
		expect(claimed?.id).toBe(first.id);
		expect(claimed?.state).toBe("running");
		expect(claimed?.startedAt).toBeInstanceOf(Date);
	});

	test("returns null when nothing is queued, and skips running and finished rows", async () => {
		expect(await claimNext(t.db)).toBeNull();
		const row = await queue("run");
		await t.db
			.update(requests)
			.set({ state: "done" })
			.where(eq(requests.id, row.id));
		expect(await claimNext(t.db)).toBeNull();
	});

	test("two workers claiming at once never get the same Request", async () => {
		for (let i = 0; i < 6; i++) await queue("run");
		const claims = await Promise.all(
			Array.from({ length: 6 }, () => claimNext(t.db)),
		);
		const ids = claims.map((c) => c?.id).filter((id) => id !== undefined);
		expect(new Set(ids).size).toBe(ids.length);
		expect(ids.length).toBeGreaterThan(0);
	});

	test("finishing stores the output and the end time", async () => {
		await queue("run");
		const claimed = await claimNext(t.db);
		if (!claimed) throw new Error("nothing claimed");
		await finishRequest(t.db, claimed.id, {
			ok: false,
			output: "homelab fleet: no such site\n",
		});
		const [row] = await t.db
			.select()
			.from(requests)
			.where(eq(requests.id, claimed.id));
		expect(row?.state).toBe("failed");
		expect(row?.output).toBe("homelab fleet: no such site\n");
		expect(row?.finishedAt).toBeInstanceOf(Date);
	});

	test("a finished Request keeps its arguments, done or failed", async () => {
		const args = { domain: "example.com", host_prefix: "" };
		for (const ok of [true, false]) {
			const id = (await queue("site-domain", "site-1", args)).id;
			const claimed = await claimNext(t.db);
			if (claimed?.id !== id) throw new Error("nothing claimed");
			await finishRequest(t.db, id, { ok, output: "out" });
			const [row] = await t.db
				.select()
				.from(requests)
				.where(eq(requests.id, id));
			expect(row?.args).toEqual(args);
			expect(row?.state).toBe(ok ? "done" : "failed");
		}
	});

	test("reset.fleet-manager: a Reset of an offline Box waits, and runs once a poll sees it online", async () => {
		await polled("sim1", false);
		const reset = await queue("reset", "sim1");
		const run = await queue("run", "sim1");
		// Other Requests go on past it; a Run on an offline Box is not held.
		expect((await claimNext(t.db))?.id).toBe(run.id);
		expect(await claimNext(t.db)).toBeNull();
		await polled("sim1", true);
		expect((await claimNext(t.db))?.id).toBe(reset.id);
	});

	test("reset.fleet-manager: a Reset waits for an offline Box with no time limit", async () => {
		await polled("sim1", false);
		const reset = await queue("reset", "sim1");
		// Queued 30 hours ago, after a weekend power cut.
		await t.db
			.update(requests)
			.set({ createdAt: new Date(Date.now() - 30 * 60 * 60 * 1000) })
			.where(eq(requests.id, reset.id));
		expect(await claimNext(t.db)).toBeNull();
		expect((await t.db.select().from(requests)).map((r) => r.state)).toEqual([
			"queued",
		]);
		await polled("sim1", true);
		expect((await claimNext(t.db))?.id).toBe(reset.id);
	});

	test("reset.fleet-manager: a Reset of a Site no poll has seen is claimed, and the CLI says why it fails", async () => {
		const reset = await queue("reset", "sim1");
		expect((await claimNext(t.db))?.id).toBe(reset.id);
	});

	test("Requests a crashed worker left running fail with 'worker restarted'", async () => {
		await queue("default-domain", null, {
			domain: "example.com",
			host_prefix: "",
		});
		await queue("rotate");
		const claimed = await claimNext(t.db);
		if (!claimed) throw new Error("nothing claimed");
		expect(await failOrphans(t.db)).toBe(1);
		const rows = await t.db.select().from(requests).orderBy(requests.id);
		expect(rows.map((r) => [r.state, r.output])).toEqual([
			["failed", "worker restarted"],
			["queued", ""],
		]);
		expect(rows[0]?.args).toEqual({ domain: "example.com", host_prefix: "" });
		expect(rows[0]?.finishedAt).toBeInstanceOf(Date);
	});
});
