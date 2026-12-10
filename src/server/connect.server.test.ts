/** Sign in with Cloudflare: the pending sign-ins and the callback's checks, against a real Postgres (TEST_DATABASE_URL). */
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";

import { pkceChallenge } from "#/lib/cloudflare";
import { parseRequest } from "#/lib/fleet";
import { cloudflareSignIns, requests } from "#/server/db/schema.server";
import { adminUrl, testDb } from "#/test/db";
import {
	type CallbackParams,
	callbackParams,
	finishConnect,
	startConnect,
} from "./connect.server";

const ORIGIN = "https://fleet.example";
const CALLBACK = `${ORIGIN}/connections/callback`;
const T0 = new Date("2026-12-10T10:00:00Z");
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);

describe("callbackParams", () => {
	test.each<[string, CallbackParams]>([
		["?code=abc&state=xyz", { kind: "code", code: "abc", state: "xyz" }],
		[
			"?error=access_denied&state=xyz",
			{
				kind: "error",
				text: "Cloudflare answered access_denied",
				state: "xyz",
			},
		],
		[
			"?error=%3Cscript%3E",
			{ kind: "error", text: "Cloudflare refused the sign-in", state: null },
		],
		[
			"?code=abc",
			{ kind: "error", text: "Cloudflare sent no state", state: null },
		],
		[
			"?state=xyz",
			{ kind: "error", text: "Cloudflare sent no code", state: "xyz" },
		],
	])("%s", (search, parsed) => {
		expect(callbackParams(new URL(`${CALLBACK}${search}`))).toEqual(parsed);
	});
});

let t: Awaited<ReturnType<typeof testDb>>;
beforeAll(async () => {
	if (adminUrl) t = await testDb("connect_test");
});
afterAll(async () => {
	if (adminUrl) await t.drop();
});
beforeEach(async () => {
	if (!adminUrl) return;
	await t.db.delete(requests);
	await t.db.delete(cloudflareSignIns);
});

async function start(who: string, now = T0, domain: string | null = null) {
	const url = new URL(
		await startConnect(t.db, {
			who,
			clientId: "client-1",
			origin: ORIGIN,
			hostPrefix: "fleet-",
			domain,
			now,
		}),
	);
	const state = url.searchParams.get("state");
	if (!state) throw new Error("no state");
	return { url, state };
}

describe.skipIf(!adminUrl)("Sign in with Cloudflare", () => {
	test("start keeps a 32-byte state and verifier for the admin and sends the verifier's challenge", async () => {
		const { url, state } = await start("anna", T0, "example.org");
		const rows = await t.db.select().from(cloudflareSignIns);
		expect(rows).toHaveLength(1);
		const [row] = rows;
		expect(row?.state).toBe(state);
		expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(row?.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(row?.codeVerifier).not.toBe(state);
		expect(row).toMatchObject({
			who: "anna",
			hostPrefix: "fleet-",
			domain: "example.org",
			createdAt: T0,
		});
		expect(url.searchParams.get("code_challenge")).toBe(
			await pkceChallenge(row?.codeVerifier ?? ""),
		);
		expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
		expect(url.searchParams.get("client_id")).toBe("client-1");
	});

	test("the callback queues one connect with the code, the verifier and the same return address", async () => {
		const { state } = await start("anna", T0, "example.org");
		const [row] = await t.db.select().from(cloudflareSignIns);
		const done = await finishConnect(t.db, {
			who: "anna",
			state,
			code: "cf-code-1",
			origin: ORIGIN,
			now: minutes(2),
		});
		expect(done.ok).toBe(true);
		const stored = await t.db.select().from(requests);
		expect(stored).toHaveLength(1);
		const [queued] = stored;
		expect(queued?.requestedBy).toBe("anna");
		expect(
			parseRequest(queued?.kind ?? "", queued?.slug ?? null, queued?.args),
		).toEqual({
			ok: true,
			request: {
				kind: "connect",
				code: "cf-code-1",
				code_verifier: row?.codeVerifier ?? "",
				redirect_uri: CALLBACK,
				host_prefix: "fleet-",
				domain: "example.org",
			},
		});
		expect(await t.db.select().from(cloudflareSignIns)).toEqual([]);
	});

	test("a state is good once only", async () => {
		const { state } = await start("anna");
		const finish = () =>
			finishConnect(t.db, {
				who: "anna",
				state,
				code: "cf-code-1",
				origin: ORIGIN,
				now: minutes(1),
			});
		expect((await finish()).ok).toBe(true);
		expect(await finish()).toEqual({
			ok: false,
			reason: "This sign-in is unknown or was used already. Start again.",
		});
		expect(await t.db.select().from(requests)).toHaveLength(1);
	});

	test("another admin cannot finish it, and the first one still can", async () => {
		const { state } = await start("anna");
		const other = await finishConnect(t.db, {
			who: "boris",
			state,
			code: "cf-code-1",
			origin: ORIGIN,
			now: minutes(1),
		});
		expect(other.ok).toBe(false);
		expect(await t.db.select().from(requests)).toEqual([]);
		const own = await finishConnect(t.db, {
			who: "anna",
			state,
			code: "cf-code-1",
			origin: ORIGIN,
			now: minutes(1),
		});
		expect(own.ok).toBe(true);
	});

	test("a sign-in older than 10 minutes is refused and gone", async () => {
		const { state } = await start("anna");
		expect(
			await finishConnect(t.db, {
				who: "anna",
				state,
				code: "cf-code-1",
				origin: ORIGIN,
				now: minutes(11),
			}),
		).toEqual({
			ok: false,
			reason: "This sign-in is older than 10 minutes. Start again.",
		});
		expect(await t.db.select().from(requests)).toEqual([]);
		expect(await t.db.select().from(cloudflareSignIns)).toEqual([]);
	});

	test("a new start deletes every expired sign-in", async () => {
		await start("anna", T0);
		await start("boris", minutes(5));
		await start("anna", minutes(12));
		const rows = await t.db
			.select()
			.from(cloudflareSignIns)
			.orderBy(cloudflareSignIns.createdAt);
		expect(rows.map((r) => [r.who, r.createdAt])).toEqual([
			["boris", minutes(5)],
			["anna", minutes(12)],
		]);
	});
});
