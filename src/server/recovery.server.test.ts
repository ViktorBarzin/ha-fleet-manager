/** Show Recovery key against a fake Vault and a real Postgres (TEST_DATABASE_URL). */
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { reveals } from "#/server/db/schema.server";
import { adminUrl, testDb } from "#/test/db";
import { revealRecovery } from "./recovery.server";
import { createVaultReader } from "./vault.server";

const SA_TOKEN = "service-account-jwt";
const KEY =
	"cbdefghi-jklnrtuv-cbdefghi-jklnrtuv-cbdefghi-jklnrtuv-cbdefghi-jklnrtuv";
const OLD_KEY =
	"cccccccc-bbbbbbbb-dddddddd-eeeeeeee-ffffffff-gggggggg-hhhhhhhh-iiiiiiii";

let vault: ReturnType<typeof Bun.serve>;
let logins = 0;
const seen: string[] = [];
let t: Awaited<ReturnType<typeof testDb>>;
let tokenFile: string;

beforeAll(async () => {
	vault = Bun.serve({
		port: 0,
		async fetch(request) {
			const url = new URL(request.url);
			seen.push(`${request.method} ${url.pathname}`);
			if (url.pathname === "/v1/auth/kubernetes/login") {
				logins++;
				return Response.json({
					auth: { client_token: "vault-token", lease_duration: 3600 },
				});
			}
			if (request.headers.get("x-vault-token") !== "vault-token")
				return new Response("{}", { status: 403 });
			const base = "/v1/secret/data/ha-fleet/_recovery";
			if (url.pathname === `${base}/site-1`)
				return Response.json({
					data: { data: { OLDTAG1: OLD_KEY, ABC1234: KEY } },
				});
			// The web role without its read grant yet.
			if (url.pathname === `${base}/denied`)
				return Response.json(
					{ errors: ["permission denied"] },
					{ status: 403 },
				);
			if (url.pathname === `${base}/broken`)
				return Response.json({ data: { data: { ABC1234: "not-a-key" } } });
			return new Response("{}", { status: 404 });
		},
	});
	const dir = mkdtempSync(join(tmpdir(), "fleet-vault-"));
	tokenFile = join(dir, "token");
	writeFileSync(tokenFile, `${SA_TOKEN}\n`);
	if (adminUrl) t = await testDb("recovery_test");
});
afterAll(async () => {
	vault.stop(true);
	if (adminUrl) await t.drop();
});
beforeEach(async () => {
	if (adminUrl) await t.db.delete(reveals);
	seen.length = 0;
	logins = 0;
});

function reader() {
	return createVaultReader({
		addr: `http://127.0.0.1:${vault.port}`,
		role: "ha-fleet-web",
		authPath: "kubernetes",
		tokenFile,
		loginPrefix: "ha-fleet-login",
		recoveryPrefix: "ha-fleet/_recovery",
	});
}

describe.skipIf(!adminUrl)("revealRecovery", () => {
	test("shows the key of the Box's current Service tag and records a recovery reveal", async () => {
		expect(
			await revealRecovery(t.db, reader(), "viktor", "site-1", "ABC1234"),
		).toEqual({ kind: "done", serviceTag: "ABC1234", key: KEY });
		const rows = await t.db.select().from(reveals);
		expect(rows.map((r) => [r.who, r.slug, r.kind])).toEqual([
			["viktor", "site-1", "recovery"],
		]);
		expect(seen).toContain("GET /v1/secret/data/ha-fleet/_recovery/site-1");
	});

	test("a Site with no Recovery keys in Vault has none, and nothing is recorded", async () => {
		expect(
			await revealRecovery(t.db, reader(), "viktor", "site-9", "ABC1234"),
		).toEqual({ kind: "none" });
		expect(await t.db.select().from(reveals)).toEqual([]);
	});

	test("a key for an earlier Service tag only is no key for this Box", async () => {
		expect(
			await revealRecovery(t.db, reader(), "viktor", "site-1", "NEWTAG9"),
		).toEqual({ kind: "none" });
		expect(await t.db.select().from(reveals)).toEqual([]);
	});

	test("a 403 from Vault says the read is not allowed, after one fresh login", async () => {
		expect(
			await revealRecovery(t.db, reader(), "viktor", "denied", "ABC1234"),
		).toEqual({ kind: "denied" });
		expect(logins).toBe(2);
		expect(await t.db.select().from(reveals)).toEqual([]);
	});

	test("a key in the wrong shape is an error, not a key", async () => {
		await expect(
			revealRecovery(t.db, reader(), "viktor", "broken", "ABC1234"),
		).rejects.toThrow("Recovery key");
		expect(await t.db.select().from(reveals)).toEqual([]);
	});

	test("a bad slug or Service tag never reaches Vault", async () => {
		await expect(
			revealRecovery(t.db, reader(), "viktor", "../site-1", "ABC1234"),
		).rejects.toThrow("not a Site");
		await expect(
			revealRecovery(t.db, reader(), "viktor", "site-1", "abc/../x"),
		).rejects.toThrow("not a Service tag");
		expect(seen).toEqual([]);
	});
});
