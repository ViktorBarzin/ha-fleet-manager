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

import { requests } from "#/server/db/schema.server";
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
	if (adminUrl) await t.db.delete(requests);
});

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

	test.each([
		[
			"save-connection",
			{ domain: "example.com", api_token: "secret-token-value-0123456789" },
			{ domain: "example.com" },
		],
		[
			"save-cloudflare-app",
			{ client_id: "client-1", client_secret: "secret-0123456789" },
			{ client_id: "client-1" },
		],
		[
			"connect",
			{
				code: "code-0123",
				code_verifier: "verifier-0123",
				redirect_uri: "https://fleet.example/connections/callback",
				host_prefix: "",
			},
			{
				redirect_uri: "https://fleet.example/connections/callback",
				host_prefix: "",
			},
		],
	])("a finished %s keeps its fields but loses its secrets, done or failed", async (kind, args, kept) => {
		for (const ok of [true, false]) {
			const id = (await queue(kind, null, args)).id;
			const claimed = await claimNext(t.db);
			if (claimed?.id !== id) throw new Error("nothing claimed");
			await finishRequest(t.db, id, { ok, output: "out" });
			const [row] = await t.db
				.select()
				.from(requests)
				.where(eq(requests.id, id));
			expect(row?.args).toEqual(kept);
			expect(row?.state).toBe(ok ? "done" : "failed");
		}
	});

	test("Requests a crashed worker left running fail with 'worker restarted' and lose their secrets", async () => {
		await queue("connect", null, {
			code: "code-0123",
			code_verifier: "verifier-0123",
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
		expect(rows[0]?.args).toEqual({ host_prefix: "" });
		expect(rows[0]?.finishedAt).toBeInstanceOf(Date);
	});
});
