/**
 * The GitHub copies and config exports read: `homelab fleet mirror --all
 * --check --json` parsed and stored in repo_status, against a real Postgres
 * (TEST_DATABASE_URL) for the store.
 */
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";

import { repoStatus } from "#/server/db/schema.server";
import { adminUrl, testDb } from "#/test/db";
import {
	type MirrorCheckRow,
	mirrorCheckInvocation,
	parseMirrorCheckOutput,
	storeRepos,
} from "./repos";

function row(over: Partial<MirrorCheckRow> = {}): MirrorCheckRow {
	return {
		repo: "ha-fleet/site-sim1",
		slug: "sim1",
		github: "ExampleOwner/site-sim1",
		last_update: "2026-12-24T08:00:00Z",
		last_error: null,
		export_at: "2026-12-24T02:00:00Z",
		...over,
	};
}

test("mirror.alert-broken: the worker runs mirror --all --check --json with no stdin", () => {
	expect(mirrorCheckInvocation("/bin/homelab")).toEqual({
		argv: ["/bin/homelab", "fleet", "mirror", "--all", "--check", "--json"],
		stdin: null,
	});
});

describe("mirror.alert-broken, config.alert-stale: parseMirrorCheckOutput", () => {
	test("takes the CLI's JSON array, with a repo that is no Site's and one with no copy", () => {
		const rows = [
			row(),
			row({
				repo: "ha-fleet/fleet",
				slug: null,
				github: "ExampleOwner/fleet",
				export_at: null,
			}),
			row({
				repo: "viktor/fleet-boot",
				slug: null,
				github: null,
				last_update: null,
				export_at: null,
			}),
		];
		expect(parseMirrorCheckOutput(JSON.stringify(rows))).toEqual({
			ok: true,
			repos: rows,
			rejected: 0,
		});
	});

	test("an empty last_error is no error: Forgejo answers that way after a sync that worked", () => {
		const parsed = parseMirrorCheckOutput(
			JSON.stringify([row({ last_error: "" })]),
		);
		expect(parsed).toEqual({
			ok: true,
			repos: [row({ last_error: null })],
			rejected: 0,
		});
	});

	test("drops an element in the wrong shape and counts it", () => {
		const out = JSON.stringify([
			row(),
			row({ repo: "<b>/x" }),
			row({ slug: "Bad_Slug" }),
			row({ github: "not a repo" }),
			row({ last_update: "yesterday" }),
			{ ...row(), export_at: undefined },
			"site-sim1",
		]);
		expect(parseMirrorCheckOutput(out)).toEqual({
			ok: true,
			repos: [row()],
			rejected: 6,
		});
	});

	test("anything but a JSON array fails the read", () => {
		for (const out of ["", "did fleet mirror", "{}", "null"])
			expect(parseMirrorCheckOutput(out)).toEqual({
				ok: false,
				reason: "mirror --check --json did not print a JSON array",
			});
	});
});

let t: Awaited<ReturnType<typeof testDb>>;
beforeAll(async () => {
	if (adminUrl) t = await testDb("repos_test");
});
afterAll(async () => {
	if (adminUrl) await t.drop();
});
beforeEach(async () => {
	if (adminUrl) await t.db.delete(repoStatus);
});

const t0 = new Date("2026-12-24T10:00:00Z");
const t1 = new Date("2026-12-24T10:10:00Z");

async function stored() {
	const rows = await t.db.select().from(repoStatus).orderBy(repoStatus.repo);
	return rows.map((r) => ({
		repo: r.repo,
		slug: r.slug,
		github: r.github,
		mirrorOkAt: r.mirrorOkAt?.toISOString() ?? null,
		lastError: r.lastError,
		exportAt: r.exportAt?.toISOString() ?? null,
		readAt: r.readAt.toISOString(),
	}));
}

describe.skipIf(!adminUrl)("storeRepos", () => {
	test("mirror.alert-broken, config.alert-stale: each repo's last good push and newest export", async () => {
		await storeRepos(
			t.db,
			[
				row(),
				row({
					repo: "viktor/fleet-boot",
					slug: null,
					github: null,
					last_update: null,
					export_at: null,
				}),
			],
			t0,
			true,
		);
		expect(await stored()).toEqual([
			{
				repo: "ha-fleet/site-sim1",
				slug: "sim1",
				github: "ExampleOwner/site-sim1",
				mirrorOkAt: "2026-12-24T08:00:00.000Z",
				lastError: null,
				exportAt: "2026-12-24T02:00:00.000Z",
				readAt: t0.toISOString(),
			},
			// No GitHub copy: no good push.
			{
				repo: "viktor/fleet-boot",
				slug: null,
				github: null,
				mirrorOkAt: null,
				lastError: null,
				exportAt: null,
				readAt: t0.toISOString(),
			},
		]);
	});

	test("mirror.alert-broken: a failed newest push keeps the last good push's time, and the next good one moves it", async () => {
		await storeRepos(t.db, [row()], t0, true);
		// Forgejo moves last_update on a failed push too.
		await storeRepos(
			t.db,
			[
				row({
					last_update: "2026-12-24T10:05:00Z",
					last_error: "remote: Invalid username or token.",
				}),
			],
			t1,
			true,
		);
		const [failed] = await stored();
		expect([failed?.mirrorOkAt, failed?.lastError, failed?.readAt]).toEqual([
			"2026-12-24T08:00:00.000Z",
			"remote: Invalid username or token.",
			t1.toISOString(),
		]);
		await storeRepos(
			t.db,
			[row({ last_update: "2026-12-24T10:20:00Z", last_error: "" })],
			t1,
			true,
		);
		const [ok] = await stored();
		expect([ok?.mirrorOkAt, ok?.lastError]).toEqual([
			"2026-12-24T10:20:00.000Z",
			null,
		]);
	});

	test("mirror.alert-broken: a repo whose first read already failed has no good push", async () => {
		await storeRepos(t.db, [row({ last_error: "push failed" })], t0, true);
		expect((await stored())[0]?.mirrorOkAt).toBeNull();
	});

	test("mirror.alert-broken, config.alert-stale: a repo the CLI could not read keeps its copy, last good push and export", async () => {
		await storeRepos(t.db, [row()], t0, true);
		await storeRepos(
			t.db,
			[
				row({
					github: null,
					last_update: null,
					last_error: "reading push mirrors: 502 Bad Gateway",
					export_at: null,
				}),
			],
			t1,
			true,
		);
		expect(await stored()).toEqual([
			{
				repo: "ha-fleet/site-sim1",
				slug: "sim1",
				github: "ExampleOwner/site-sim1",
				mirrorOkAt: "2026-12-24T08:00:00.000Z",
				lastError: "reading push mirrors: 502 Bad Gateway",
				exportAt: "2026-12-24T02:00:00.000Z",
				readAt: t1.toISOString(),
			},
		]);
	});

	test("mirror.alert-broken: a removed GitHub copy has no good push", async () => {
		await storeRepos(t.db, [row()], t0, true);
		await storeRepos(
			t.db,
			[row({ github: null, last_update: null })],
			t1,
			true,
		);
		const [gone] = await stored();
		expect([gone?.github, gone?.mirrorOkAt]).toEqual([null, null]);
	});

	test("mirror.alert-broken: a complete read prunes repos the CLI no longer lists; one with a dropped element prunes nothing", async () => {
		const sim2 = row({ repo: "ha-fleet/site-sim2", slug: "sim2" });
		await storeRepos(t.db, [row(), sim2], t0, true);
		await storeRepos(t.db, [row()], t1, false);
		expect((await stored()).map((r) => r.repo)).toEqual([
			"ha-fleet/site-sim1",
			"ha-fleet/site-sim2",
		]);
		await storeRepos(t.db, [row()], t1, true);
		expect((await stored()).map((r) => r.repo)).toEqual(["ha-fleet/site-sim1"]);
		await storeRepos(t.db, [], t1, true);
		expect(await stored()).toEqual([]);
	});
});
