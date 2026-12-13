/**
 * The e2e stack, run by Playwright's webServer with Bun: a migrated throwaway
 * database (TEST_DATABASE_URL), the mock Authentik, the built server on
 * E2E_PORT, and a control API on E2E_CONTROL_PORT that the specs (which run
 * under Node) use to drive the mock and the database.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startMockAuthentik } from "@viktorbarzin/auth/testing";
import { migratedTestDatabase } from "@viktorbarzin/pg/testing";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";

import { app } from "../src/app.config";
import type { PolledSite } from "../src/lib/fleet";
import * as schema from "../src/server/db/schema.server";
import { storeStatus } from "../src/worker/status";

const APP_DIR = resolve(import.meta.dir, "..");
const adminUrl = process.env.TEST_DATABASE_URL;
if (!adminUrl)
	throw new Error("TEST_DATABASE_URL must point at a Postgres for e2e");
const port = Number(process.env.E2E_PORT);
const controlPort = Number(process.env.E2E_CONTROL_PORT);
const origin = `http://127.0.0.1:${port}`;

const database = await migratedTestDatabase({
	adminUrl,
	migrationsFolder: resolve(APP_DIR, "drizzle"),
	lockKey: app.migrationLockKey,
	prefix: "e2e_test",
});
// The worker's own status store, for /poll: it moves a renamed Site's rows.
const workerDb = drizzle({
	client: new SQL({ url: database.url, max: 1 }),
	schema,
});
const mock = await startMockAuthentik({
	clientId: app.slug,
	usersGroup: app.usersGroup,
});
mock.addUser({ username: "guest", email: null, groups: ["Public Guests"] });

// A fake Vault for Show logins: Kubernetes-auth login, then one KV v2 read.
const vaultDir = mkdtempSync(join(tmpdir(), "e2e-vault-"));
const saTokenFile = join(vaultDir, "token");
writeFileSync(saTokenFile, "e2e-service-account-jwt");
const E2E_LOGINS = {
	ha_admin_username: "fleet-admin",
	ha_admin_password: "e2e-admin-password",
	ha_admin_totp: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
	installer_username: "installer-site-1",
	installer_password: "e2e-installer-password",
	installer_totp: "MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U",
	console_username: "fleet",
	console_password: "e2e-console-password",
	hostname: "fleet-site-1.example.com",
};
// sim1's logins with its backup store login and key (backup.settings-shown).
const E2E_SIM1_LOGINS = {
	...E2E_LOGINS,
	installer_username: "installer-sim1",
	hostname: "fleet-sim1.example.com",
	backup_key: "e2e-backup-key",
	store_username: "site-sim1-v1",
	store_password: "e2e-store-password",
};
// The Recovery keys at secret/ha-fleet/_recovery/site-1, or the answer a
// spec sets through /vault-recovery: "absent" (404) or "denied" (403, the web
// role without its read grant).
const E2E_RECOVERY = {
	OLDTAG1:
		"cccccccc-bbbbbbbb-dddddddd-eeeeeeee-ffffffff-gggggggg-hhhhhhhh-iiiiiiii",
	ABC1234:
		"cbdefghi-jklnrtuv-cbdefghi-jklnrtuv-cbdefghi-jklnrtuv-cbdefghi-jklnrtuv",
};
let recoveryState: "ok" | "absent" | "denied" = "ok";
const vault = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	async fetch(request) {
		const { pathname } = new URL(request.url);
		if (pathname === "/v1/auth/kubernetes/login")
			return Response.json({
				auth: { client_token: "e2e-vault-token", lease_duration: 3600 },
			});
		if (request.headers.get("x-vault-token") !== "e2e-vault-token")
			return new Response("{}", { status: 403 });
		if (pathname === "/v1/secret/data/ha-fleet-login/site-1")
			return Response.json({ data: { data: E2E_LOGINS } });
		if (pathname === "/v1/secret/data/ha-fleet-login/sim1")
			return Response.json({ data: { data: E2E_SIM1_LOGINS } });
		if (pathname === "/v1/secret/data/ha-fleet/_recovery/site-1") {
			if (recoveryState === "denied")
				return Response.json(
					{ errors: ["permission denied"] },
					{ status: 403 },
				);
			if (recoveryState === "ok")
				return Response.json({ data: { data: E2E_RECOVERY } });
		}
		return new Response("{}", { status: 404 });
	},
});

// A fake boot server: the entries and events a spec sets through /boot.
let bootState: { entries: unknown[]; events: Record<string, unknown[]> } = {
	entries: [],
	events: {},
};
const boot = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch(request) {
		if (request.headers.get("authorization") !== "Bearer e2e-read-token")
			return new Response("{}", { status: 401 });
		const { pathname } = new URL(request.url);
		if (pathname === "/api/admin/entries")
			return Response.json({ entries: bootState.entries });
		const events = pathname.match(
			/^\/api\/admin\/entries\/([A-Z0-9]+)\/events$/,
		);
		if (events?.[1])
			return Response.json({ events: bootState.events[events[1]] ?? [] });
		return new Response("{}", { status: 404 });
	},
});

// A fake Forgejo for the Profile dropdown: the contents listing of the fleet
// repo's profiles/, or the HTTP status a spec sets through /profiles.
const PROFILES = ["sim-qemu.yml", "wyse-5070.yml", "README.md"];
let profilesState: { names: string[]; status: number } = {
	names: PROFILES,
	status: 200,
};
const forgejo = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch(request) {
		const { pathname, searchParams } = new URL(request.url);
		if (
			pathname !== "/api/v1/repos/ha-fleet/fleet/contents/profiles" ||
			searchParams.get("ref") !== "main"
		)
			return new Response("{}", { status: 404 });
		if (profilesState.status !== 200)
			return Response.json({}, { status: profilesState.status });
		return Response.json(
			profilesState.names.map((name) => ({
				name,
				path: `profiles/${name}`,
				type: "file",
			})),
		);
	},
});

// This stack runs the Authentik mode: no Cloud variables from the shell.
const inherited: Record<string, string | undefined> = { ...process.env };
for (const key of Object.keys(inherited))
	if (key.startsWith("CLOUD_")) delete inherited[key];
const server = Bun.spawn(
	[process.execPath, resolve(APP_DIR, ".output/server/index.mjs")],
	{
		cwd: APP_DIR,
		env: {
			...inherited,
			NODE_ENV: "test",
			HOST: "127.0.0.1",
			PORT: String(port),
			METRICS_PORT: "0",
			PUBLIC_ORIGINS: origin,
			DATABASE_URL: database.url,
			OIDC_DISCOVERY_URL: mock.discoveryUrl,
			OIDC_CLIENT_ID: mock.clientId,
			OIDC_CLIENT_SECRET: mock.clientSecret,
			BETTER_AUTH_SECRET: "e2e-secret-0123456789abcdef0123456789abcdef",
			AUTHENTIK_API_URL: mock.apiUrl,
			AUTHENTIK_READER_TOKEN: mock.readerToken,
			AUTHENTIK_APPROVER_TOKEN: mock.approverToken,
			VAULT_ADDR: `http://127.0.0.1:${vault.port}`,
			VAULT_K8S_TOKEN_FILE: saTokenFile,
			HA_FLEET_BACKUPS_URL: "https://store.example.com",
			FLEET_BOOT_URL: `http://127.0.0.1:${boot.port}`,
			FLEET_READ_TOKEN: "e2e-read-token",
			FLEET_PROFILES_URL: `http://127.0.0.1:${forgejo.port}/api/v1/repos/ha-fleet/fleet/contents/profiles?ref=main`,
			// Read the list on every call, so a spec's change shows at once.
			FLEET_PROFILES_CACHE_SECONDS: "0",
		},
		stdout: "inherit",
		stderr: "inherit",
	},
);

async function listenPid(): Promise<number | null> {
	const rows = await database.client`
		select pid from pg_stat_activity
		where datname = current_database() and query ilike ${`listen%${app.realtimeChannel}%`}`;
	return (rows[0] as { pid: number } | undefined)?.pid ?? null;
}

const control = Bun.serve({
	hostname: "127.0.0.1",
	port: controlPort,
	async fetch(request) {
		const { pathname } = new URL(request.url);
		const body =
			request.method === "POST"
				? ((await request.json()) as Record<string, unknown>)
				: {};
		if (pathname === "/user") {
			const user = mock.addUser({
				username: String(body.username),
				groups: (body.groups as string[] | undefined) ?? [],
			});
			return Response.json({ uid: user.uid });
		}
		if (pathname === "/login-as") {
			mock.session = null;
			mock.loginAs = String(body.username);
			return Response.json({ ok: true });
		}
		if (pathname === "/groups") {
			// Change a person's groups at the provider and forget the app's
			// last answer, so the next check asks again.
			const user = mock.users.get(String(body.username));
			if (!user) return new Response("no such user", { status: 404 });
			user.groups.splice(0, user.groups.length, ...(body.groups as string[]));
			await database.client`update member_checks set checked_at = now() - interval '1 hour' where sub = ${user.uid}`;
			return Response.json({ ok: true });
		}
		if (pathname === "/age-sessions") {
			await database.client`update auth_session set created_at = now() - interval '11 minutes'`;
			return Response.json({ ok: true });
		}
		if (pathname === "/site") {
			// A row as the worker writes it after a status poll.
			const payload = body.payload as Record<string, unknown>;
			const changedAt = (body.changed_at as string | null | undefined) ?? null;
			await database.client`insert into site_status (slug, payload, changed_at, polled_at)
				values (${String(payload.slug)}, ${payload}, coalesce(${changedAt}::timestamptz, now()), now())
				on conflict (slug) do update set payload = excluded.payload, changed_at = excluded.changed_at`;
			return Response.json({ ok: true });
		}
		if (pathname === "/box-events") {
			// Box events as the worker stores them from a status poll, oldest first.
			for (const event of body.events as Record<string, unknown>[])
				await database.client`insert into box_events (slug, at, kind, message, clock_set, fields, received_at)
					values (${String(body.slug)}, ${String(event.at)}, ${String(event.kind)}, ${String(event.message)}, ${Boolean(event.clock_set)}, ${(event.fields as Record<string, string> | undefined) ?? {}}, coalesce(${(event.received_at as string | undefined) ?? null}::timestamptz, now()))`;
			return Response.json({ ok: true });
		}
		if (pathname === "/backup-status") {
			// The worker's read of the backup store: one row per slug.
			for (const row of body.rows as Record<string, unknown>[])
				await database.client`insert into backup_status (slug, newest_at, bytes, quota_bytes, golden, read_at)
					values (${String(row.slug)}, ${(row.newest_at as string | undefined) ?? null}, ${Number(row.bytes ?? 0)}, ${(row.quota_bytes as number | undefined) ?? null}, ${(row.golden as Record<string, string> | undefined) ?? null}, now())
					on conflict (slug) do update set newest_at = excluded.newest_at, bytes = excluded.bytes, quota_bytes = excluded.quota_bytes, golden = excluded.golden, read_at = excluded.read_at`;
			return Response.json({ ok: true });
		}
		if (pathname === "/domains") {
			// The worker storing `domain list --json`, and telling the pages.
			await database.client.begin(async (tx) => {
				await tx`insert into domain_list (id, payload, refreshed_at)
					values (1, ${body.list as Record<string, unknown>}, now())
					on conflict (id) do update set payload = excluded.payload, refreshed_at = excluded.refreshed_at`;
				const payload = JSON.stringify({
					to: null,
					event: { type: "invalidate", keys: [["domains"]], source: null },
				});
				await tx`select pg_notify(${app.realtimeChannel}, ${payload})`;
			});
			return Response.json({ ok: true });
		}
		if (pathname === "/finish-requests") {
			// The worker running every queued Request, done or failed with an output, and telling the pages.
			const state = body.state === "failed" ? "failed" : "done";
			const output = String(body.output ?? "");
			await database.client.begin(async (tx) => {
				await tx`update requests set state = ${state}, output = ${output}, finished_at = now() where state in ('queued', 'running')`;
				const payload = JSON.stringify({
					to: null,
					event: { type: "invalidate", keys: [["requests"]], source: null },
				});
				await tx`select pg_notify(${app.realtimeChannel}, ${payload})`;
			});
			return Response.json({ ok: true });
		}
		if (pathname === "/poll") {
			// The worker storing a complete status poll, as storeStatus does.
			await storeStatus(workerDb, body.sites as PolledSite[], new Date(), true);
			return Response.json({ ok: true });
		}
		if (pathname === "/fail-requests") {
			// The worker failing every queued Request with the CLI's output.
			await database.client`update requests set state = 'failed', output = ${String(body.output ?? "")}, finished_at = now() where state in ('queued', 'running')`;
			return Response.json({ ok: true });
		}
		if (pathname === "/reset-requests") {
			await database.client`delete from requests`;
			return Response.json({ ok: true });
		}
		if (pathname === "/silent-request") {
			// A row written without NOTIFY: only a resync can show it.
			await database.client`insert into requests (kind, slug, requested_by) values ('rotate', ${String(body.slug)}, 'nobody')`;
			return Response.json({ ok: true });
		}
		if (pathname === "/requests") {
			const rows =
				await database.client`select kind, slug, args, requested_by, state from requests order by id`;
			return Response.json({ requests: rows });
		}
		if (pathname === "/boot") {
			bootState = body as typeof bootState;
			return Response.json({ ok: true });
		}
		if (pathname === "/vault-recovery") {
			recoveryState = body.state as typeof recoveryState;
			return Response.json({ ok: true });
		}
		if (pathname === "/profiles") {
			// The profiles/ files Forgejo lists, or the status it answers.
			profilesState = {
				names: (body.names as string[] | undefined) ?? PROFILES,
				status: Number(body.status ?? 200),
			};
			return Response.json({ ok: true });
		}
		if (pathname === "/plans") {
			const rows =
				await database.client`select slug, service_tag, domain, host_prefix from planned_sites order by slug`;
			return Response.json({ plans: rows });
		}
		if (pathname === "/reset") {
			bootState = { entries: [], events: {} };
			recoveryState = "ok";
			profilesState = { names: PROFILES, status: 200 };
			await database.client`delete from planned_sites`;
			await database.client`delete from requests`;
			await database.client`delete from site_status`;
			await database.client`delete from reveals`;
			await database.client`delete from domain_list`;
			await database.client`delete from box_events`;
			await database.client`delete from site_photos`;
			await database.client`delete from backup_status`;
			return Response.json({ ok: true });
		}
		if (pathname === "/photos") {
			const rows =
				await database.client`select slug, photo_type, thumb_type, octet_length(photo) as photo_bytes, updated_by from site_photos order by slug`;
			return Response.json({ photos: rows });
		}
		if (pathname === "/reveals") {
			const rows =
				await database.client`select who, slug, kind from reveals order by id`;
			return Response.json({ reveals: rows });
		}
		if (pathname === "/kill-listen") {
			const pid = await listenPid();
			if (pid === null) return new Response("no LISTEN", { status: 409 });
			await database.client`select pg_terminate_backend(${pid})`;
			return Response.json({ pid });
		}
		if (pathname === "/listen-pid")
			return Response.json({ pid: await listenPid() });
		return new Response("not found", { status: 404 });
	},
});

let stopping = false;
async function stop() {
	if (stopping) return;
	stopping = true;
	server.kill("SIGTERM");
	await Promise.race([server.exited, Bun.sleep(3_000)]);
	server.kill(9);
	await control.stop(true);
	vault.stop(true);
	boot.stop(true);
	forgejo.stop(true);
	await mock.stop();
	await database.drop();
	process.exit(0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
void server.exited.then((code) => {
	if (!stopping) {
		console.error(`server exited with ${code}`);
		void stop();
	}
});
