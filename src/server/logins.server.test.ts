/** Show logins against a fake Vault and a real Postgres (TEST_DATABASE_URL). */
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
import { revealLogins } from "./logins.server";
import { totp } from "./totp.server";
import { createVaultReader } from "./vault.server";

const SA_TOKEN = "service-account-jwt";
const ADMIN_TOTP = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const INSTALLER_TOTP = "MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U";
const SECRET = {
	ha_admin_username: "fleet-admin",
	ha_admin_password: "admin-pass",
	ha_admin_totp: ADMIN_TOTP,
	installer_username: "installer-site-1",
	installer_password: "installer-pass",
	installer_totp: INSTALLER_TOTP,
	console_username: "fleet",
	console_password: "console-pass",
	backup_key: "backup-key-example",
	store_username: "site-site-1-v1",
	store_password: "store-pass",
	hostname: "fleet-site-1.example.com",
};
/** A Site whose secret predates the console login and the backup store. */
const {
	console_username: _u,
	console_password: _p,
	backup_key: _k,
	store_username: _su,
	store_password: _sp,
	...OLD_SECRET
} = SECRET;
const STORE = "https://store.example.com";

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
				const body = (await request.json()) as { role: string; jwt: string };
				if (body.role !== "ha-fleet-web" || body.jwt !== SA_TOKEN)
					return new Response("{}", { status: 403 });
				logins++;
				return Response.json({
					auth: { client_token: "vault-token", lease_duration: 3600 },
				});
			}
			if (request.headers.get("x-vault-token") !== "vault-token")
				return new Response("{}", { status: 403 });
			if (url.pathname === "/v1/secret/data/ha-fleet-login/site-1")
				return Response.json({ data: { data: SECRET } });
			if (url.pathname === "/v1/secret/data/ha-fleet-login/old-site")
				return Response.json({ data: { data: OLD_SECRET } });
			if (url.pathname === "/v1/secret/data/ha-fleet-login/broken")
				return Response.json({ data: { data: { hostname: "x" } } });
			return new Response("{}", { status: 404 });
		},
	});
	const dir = mkdtempSync(join(tmpdir(), "fleet-vault-"));
	tokenFile = join(dir, "token");
	writeFileSync(tokenFile, `${SA_TOKEN}\n`);
	if (adminUrl) t = await testDb("logins_test");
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

describe.skipIf(!adminUrl)("revealLogins", () => {
	const now = 1_765_274_400_000;

	test("shows both logins with the current codes, the store login and the backup key, and writes a reveals row (backup.settings-shown)", async () => {
		const shown = await revealLogins(
			t.db,
			reader(),
			"viktor",
			"site-1",
			now,
			STORE,
		);
		expect(shown).toEqual({
			slug: "site-1",
			hostname: "fleet-site-1.example.com",
			logins: [
				{
					label: "HA admin",
					username: "fleet-admin",
					password: "admin-pass",
					totpSecret: ADMIN_TOTP,
					...totp(ADMIN_TOTP, now),
				},
				{
					label: "Installer",
					username: "installer-site-1",
					password: "installer-pass",
					totpSecret: INSTALLER_TOTP,
					...totp(INSTALLER_TOTP, now),
				},
			],
			console: { username: "fleet", password: "console-pass" },
			store: {
				url: "https://store.example.com/sites/",
				username: "site-site-1-v1",
				password: "store-pass",
				key: "backup-key-example",
			},
		});
		const rows = await t.db.select().from(reveals);
		expect(rows.map((r) => [r.who, r.slug, r.kind])).toEqual([
			["viktor", "site-1", "login"],
		]);
	});

	test("backup.settings-shown: a Site made before the console login and the store shows the other logins, no console and no store", async () => {
		const shown = await revealLogins(
			t.db,
			reader(),
			"viktor",
			"old-site",
			now,
			STORE,
		);
		expect(shown?.logins.map((l) => l.label)).toEqual([
			"HA admin",
			"Installer",
		]);
		expect(shown?.console).toBeNull();
		expect(shown?.store).toBeNull();
	});

	test("logs in to Vault once and reuses the token", async () => {
		const vaultReader = reader();
		await revealLogins(t.db, vaultReader, "viktor", "site-1", now, STORE);
		await revealLogins(t.db, vaultReader, "viktor", "site-1", now, STORE);
		expect(logins).toBe(1);
	});

	test("a Site with no logins in Vault shows nothing and writes no row", async () => {
		expect(
			await revealLogins(t.db, reader(), "viktor", "site-9", now, STORE),
		).toBeNull();
		expect(await t.db.select().from(reveals)).toEqual([]);
	});

	test("reads only under the login prefix: a bad slug never reaches Vault", async () => {
		await expect(
			revealLogins(t.db, reader(), "viktor", "../ha-fleet/site-1", now, STORE),
		).rejects.toThrow("not a Site");
		expect(seen).toEqual([]);
	});

	test("a secret in the wrong shape is an error, not half a login", async () => {
		await expect(
			revealLogins(t.db, reader(), "viktor", "broken", now, STORE),
		).rejects.toThrow();
		expect(await t.db.select().from(reveals)).toEqual([]);
	});
});
