/**
 * The built server over HTTP (`bun run build` first) with a real Postgres
 * (TEST_DATABASE_URL) and the mock Authentik from @viktorbarzin/auth/testing:
 * health and metrics ports, the auth wall, CSRF, the sign-in flow, the
 * Fleet admin check, the guest retry, Site photos, and a prompt exit on
 * SIGTERM.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Blob } from "node:buffer";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
	type BuiltServer,
	CookieJar,
	follow,
	type MockAuthentik,
	startBuiltServer,
	startMockAuthentik,
} from "@viktorbarzin/auth/testing";
import { migratedTestDatabase } from "@viktorbarzin/pg/testing";

import { app } from "#/app.config";
import { PHOTO_MAX_BYTES, THUMB_MAX_BYTES } from "#/lib/photo";

const APP_DIR = resolve(import.meta.dir, "../..");
const ENTRY = resolve(APP_DIR, ".output/server/index.mjs");
const adminUrl = process.env.TEST_DATABASE_URL;
const ready = Boolean(adminUrl) && existsSync(ENTRY);

const INSTALLER_TOKEN = "installer-test-token-0123456789abcdef";

let database: Awaited<ReturnType<typeof migratedTestDatabase>>;
let mock: MockAuthentik;
let server: BuiltServer;

beforeAll(async () => {
	if (!ready) return;
	database = await migratedTestDatabase({
		adminUrl: adminUrl as string,
		migrationsFolder: resolve(APP_DIR, "drizzle"),
		lockKey: app.migrationLockKey,
		prefix: "http_test",
	});
	mock = await startMockAuthentik({
		clientId: app.slug,
		usersGroup: app.usersGroup,
	});
	mock.addUser({ username: "guest", email: null, groups: ["Public Guests"] });
	server = await startBuiltServer({
		entry: ENTRY,
		cwd: APP_DIR,
		env: {
			DATABASE_URL: database.url,
			OIDC_DISCOVERY_URL: mock.discoveryUrl,
			OIDC_CLIENT_ID: mock.clientId,
			OIDC_CLIENT_SECRET: mock.clientSecret,
			BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
			AUTHENTIK_API_URL: mock.apiUrl,
			AUTHENTIK_READER_TOKEN: mock.readerToken,
			AUTHENTIK_APPROVER_TOKEN: mock.approverToken,
			INSTALLER_PAGE_TOKEN: INSTALLER_TOKEN,
		},
		origin: (port) => ({ PUBLIC_ORIGINS: `http://127.0.0.1:${port}` }),
	});
}, 60_000);

afterAll(async () => {
	if (!ready) return;
	await server?.stop();
	await mock?.stop();
	await database?.drop();
});

async function signIn(username: string, path = "/api/auth/start?return=%2F") {
	mock.session = null;
	mock.loginAs = username;
	const jar = new CookieJar();
	const result = await follow(`${server.origin}${path}`, jar, server.origin);
	return { jar, ...result };
}

function get(
	path: string,
	jar: CookieJar | null,
	headers: Record<string, string> = {},
) {
	return fetch(`${server.origin}${path}`, {
		redirect: "manual",
		headers: { ...(jar ? { cookie: jar.header() } : {}), ...headers },
	});
}

/** A picture of `size` bytes that starts with the type's signature; built here, never a real photo. */
function picture(
	type: "jpeg" | "png" | "webp",
	size: number,
	fill = 1,
): Uint8Array<ArrayBuffer> {
	const head = {
		jpeg: [0xff, 0xd8, 0xff, 0xe0],
		png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
		webp: [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50],
	}[type];
	const bytes = new Uint8Array(size).fill(fill);
	bytes.set(head);
	return bytes;
}

/** A signed-in Fleet admin's cookie jar. */
async function photoAdmin(username: string): Promise<CookieJar> {
	mock.addUser({ username, groups: [app.adminsGroup] });
	return (await signIn(username)).jar;
}

/**
 * A request to /api/sites/<slug>/photo from this server's own origin, as the
 * page's fetch is. PUT sends `files` as multipart fields, each named for its
 * field; the declared type is always image/jpeg, so only the bytes decide.
 * Blob comes from node:buffer: the happy-dom preload replaces the global one,
 * which Bun's FormData refuses.
 */
function photoRequest(
	method: string,
	slug: string,
	jar: CookieJar | null,
	files: Record<string, Uint8Array<ArrayBuffer>> | null = null,
	query = "",
	origin = server.origin,
) {
	let body: FormData | undefined;
	if (method === "PUT" && files) {
		body = new FormData();
		for (const [name, bytes] of Object.entries(files))
			body.append(
				name,
				new Blob([bytes], { type: "image/jpeg" }),
				`${name}.jpg`,
			);
	}
	return fetch(`${server.origin}/api/sites/${slug}/photo${query}`, {
		method,
		redirect: "manual",
		headers: { origin, ...(jar ? { cookie: jar.header() } : {}) },
		...(body ? { body } : {}),
	});
}

/** The href of the page's "Sign in" link, or null when there is none. */
function signInHref(html: string): string | null {
	return /<a\b[^>]*\bhref="([^"]*)"[^>]*>Sign in<\/a>/.exec(html)?.[1] ?? null;
}

describe.skipIf(!ready)("the built server", () => {
	test("/healthz answers ok", async () => {
		const res = await get("/healthz", null);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "ok" });
	});

	test("/favicon.ico answers with an icon, signed in or not (round 7)", async () => {
		const res = await get("/favicon.ico", null);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type") ?? "").toContain("icon");
		expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
	});

	test("/metrics is served on METRICS_PORT only", async () => {
		await get("/healthz", null);
		const metrics = await fetch(`${server.metricsOrigin}/metrics`);
		expect(metrics.status).toBe(200);
		const text = await metrics.text();
		expect(text).toContain("process_cpu_user_seconds_total");
		expect(text).toMatch(
			/^http_requests_total\{method="GET",handler="\/healthz",status="2xx"\} [1-9]/m,
		);
		const publicRes = await get("/metrics", null);
		expect(publicRes.status).toBe(404);
		expect(await publicRes.text()).not.toContain(
			"process_cpu_user_seconds_total",
		);
	});

	test("backup.alert-near-quota: /metrics carries the backup store's gauges from backup_status", async () => {
		await database.client`insert into backup_status (slug, bytes, quota_bytes, read_at)
			values ('_store', 4096, 10737418240, now())
			on conflict (slug) do nothing`;
		const text = await (await fetch(`${server.metricsOrigin}/metrics`)).text();
		expect(text).toMatch(/^ha_fleet_backup_store_bytes 4096$/m);
		expect(text).toMatch(/^ha_fleet_backup_store_quota_bytes 10737418240$/m);
		expect(text).toMatch(/^ha_fleet_backup_status_read_seconds \d+/m);
		expect(text).toContain("# TYPE ha_fleet_site_backup_newest_seconds gauge");
		await database.client`delete from backup_status`;
	});

	test("the LISTEN connection opens at boot", async () => {
		const deadline = Date.now() + 10_000;
		for (;;) {
			const rows = await database.client`
				select pid from pg_stat_activity
				where datname = current_database() and query ilike ${`listen%${app.realtimeChannel}%`}`;
			const text = await (
				await fetch(`${server.metricsOrigin}/metrics`)
			).text();
			if (rows.length === 1 && /^realtime_listen_connected 1$/m.test(text))
				break;
			if (Date.now() > deadline) throw new Error("no LISTEN at boot");
			await Bun.sleep(100);
		}
	});

	test("/api/sites is 401 without a session, and a forged forward-auth header changes nothing", async () => {
		for (const headers of [{}, { "x-authentik-username": "admin" }] as Record<
			string,
			string
		>[]) {
			const res = await get("/api/sites", null, headers);
			expect(res.status).toBe(401);
			expect((await res.json()).error.code).toBe("unauthorized");
		}
	});

	test("the home page shows a signed-out visitor a sign-in link, with 200", async () => {
		const res = await get("/", null);
		expect(res.status).toBe(200);
		const html = await res.text();
		expect(html).toContain(app.displayName);
		expect(signInHref(html)).toBe("/api/auth/start?return=%2F");
		expect(html).not.toContain('data-testid="username"');
	});

	test("pages and redirects refuse to be framed", async () => {
		for (const path of [
			"/pending",
			"/healthz",
			"/api/sites",
			"/api/auth/finish?return=/",
		]) {
			const res = await get(path, null);
			expect(res.headers.get("content-security-policy")).toBe(
				"frame-ancestors 'none'",
			);
			expect(res.headers.get("x-frame-options")).toBe("DENY");
		}
	});

	test("a cross-origin POST is refused before it reaches a handler", async () => {
		for (const path of ["/_serverFn/anything", "/api/sites"]) {
			const res = await fetch(`${server.origin}${path}`, {
				method: "POST",
				headers: {
					origin: "https://evil.example",
					cookie: `__Host-${app.slug}.session_token=x`,
				},
			});
			expect(res.status).toBe(403);
			expect((await res.json()).error.code).toBe("forbidden");
		}
	});

	test("a Fleet admin signs in, gets a __Host- session cookie and reads /api/sites", async () => {
		mock.addUser({ username: "admin@example.com", groups: [app.adminsGroup] });
		const { jar, hops, response } = await signIn("admin@example.com");
		expect(hops.at(-1)?.url).toBe(`${server.origin}/`);
		expect(response.status).toBe(200);
		const session = jar.raw.find((c) =>
			c.startsWith(`__Host-${app.slug}.session_token=`),
		);
		expect(session?.toLowerCase()).toContain("httponly");
		expect(session?.toLowerCase()).not.toContain("domain=");
		expect(await response.text()).toContain("admin@example.com");
		const sites = await get("/api/sites", jar);
		expect(sites.status).toBe(200);
		expect(await sites.json()).toEqual({ sites: [] });
	});

	test("a member of the users group alone is no Fleet admin: /pending and 403", async () => {
		mock.addUser({ username: "member@example.com", groups: [app.usersGroup] });
		const { jar, hops, response } = await signIn("member@example.com");
		expect(hops.at(-1)?.url).toBe(`${server.origin}/pending`);
		expect(await response.text()).toContain('data-testid="access-pending"');
		const res = await get("/api/sites", jar);
		expect(res.status).toBe(403);
		expect((await res.json()).error.code).toBe("forbidden");
	});

	test("someone in no group gets 403 access_pending; once in the admins group they get in", async () => {
		const user = mock.addUser({ username: "stranger@example.com", groups: [] });
		const { jar, hops } = await signIn("stranger@example.com");
		expect(hops.at(-1)?.url).toBe(`${server.origin}/pending`);
		const res = await get("/api/sites", jar);
		expect(res.status).toBe(403);
		expect((await res.json()).error.code).toBe("access_pending");

		// Fleet admins are added in Terraform (the admins group), never in the app.
		user.groups.push(app.adminsGroup);
		await database.client`update member_checks set checked_at = now() - interval '16 minutes' where sub = ${user.uid}`;
		expect((await get("/api/sites", jar)).status).toBe(200);
	});

	test("a Fleet admin removed from the group is refused within a minute", async () => {
		const user = mock.addUser({
			username: "former@example.com",
			groups: [app.adminsGroup],
		});
		const { jar } = await signIn("former@example.com");
		expect((await get("/api/sites", jar)).status).toBe(200);
		user.groups.splice(0, user.groups.length, app.usersGroup);
		await database.client`update member_checks set checked_at = now() - interval '2 minutes' where sub = ${user.uid}`;
		const res = await get("/api/sites", jar);
		expect(res.status).toBe(403);
		expect((await res.json()).error.code).toBe("forbidden");
	});

	test("bearer tokens work for /api/sites, and a bad one does not fall back to the cookie", async () => {
		const user = mock.addUser({
			username: "cli@example.com",
			groups: [app.adminsGroup],
		});
		const token = await mock.mintAccessToken({
			sub: user.uid,
			preferred_username: user.username,
			groups: user.groups,
		});
		const ok = await get("/api/sites", null, {
			authorization: `Bearer ${token}`,
		});
		expect(ok.status).toBe(200);
		const { jar } = await signIn("cli@example.com");
		expect(
			(await get("/api/sites", jar, { authorization: "Bearer not-a-jwt" }))
				.status,
		).toBe(401);
	});

	test("/api/installer/sites answers its token only, and never a sign-in", async () => {
		expect((await get("/api/installer/sites", null)).status).toBe(401);
		expect(
			(
				await get("/api/installer/sites", null, {
					authorization: `Bearer ${INSTALLER_TOKEN}x`,
				})
			).status,
		).toBe(401);
		mock.addUser({
			username: "admin-only@example.com",
			groups: [app.adminsGroup],
		});
		const { jar } = await signIn("admin-only@example.com");
		expect((await get("/api/installer/sites", jar)).status).toBe(401);
		const ok = await get("/api/installer/sites", null, {
			authorization: `Bearer ${INSTALLER_TOKEN}`,
		});
		expect(ok.status).toBe(200);
		expect(ok.headers.get("cache-control")).toBe("no-store");
		const body = await ok.json();
		expect(Array.isArray(body.sites)).toBe(true);
		expect("polled_at" in body).toBe(true);
	});

	test("photo.admins-only: every photo method is 401 without a session and 403 for a member who is no Fleet admin", async () => {
		mock.addUser({
			username: "photo-member@example.com",
			groups: [app.usersGroup],
		});
		const { jar } = await signIn("photo-member@example.com");
		for (const [who, status] of [
			[null, 401],
			[jar, 403],
		] as const) {
			for (const method of ["GET", "PUT", "DELETE"]) {
				const res = await photoRequest(method, "site-1", who, {
					photo: picture("jpeg", 10),
					thumb: picture("jpeg", 10),
				});
				expect([method, res.status]).toEqual([method, status]);
				expect(res.headers.get("content-type") ?? "").toContain("json");
			}
		}
	});

	test("photo.replace: a Fleet admin adds a photo, reads it and its thumbnail back, and replaces it", async () => {
		const jar = await photoAdmin("photo-admin@example.com");
		expect((await photoRequest("GET", "site-p1", jar)).status).toBe(404);

		const first = await photoRequest("PUT", "site-p1", jar, {
			photo: picture("jpeg", 3000, 1),
			thumb: picture("png", 200, 2),
		});
		expect(first.status).toBe(200);
		const { updatedAt } = (await first.json()) as { updatedAt: number };
		expect(typeof updatedAt).toBe("number");

		const photo = await photoRequest(
			"GET",
			`site-p1`,
			jar,
			null,
			`?v=${updatedAt}`,
		);
		expect(photo.status).toBe(200);
		expect(photo.headers.get("content-type")).toBe("image/jpeg");
		expect(photo.headers.get("cache-control")).toBe(
			"private, max-age=31536000, immutable",
		);
		expect(photo.headers.get("x-content-type-options")).toBe("nosniff");
		expect([...new Uint8Array(await photo.arrayBuffer())]).toEqual([
			...picture("jpeg", 3000, 1),
		]);
		const thumb = await photoRequest(
			"GET",
			"site-p1",
			jar,
			null,
			"?size=thumb",
		);
		expect(thumb.headers.get("content-type")).toBe("image/png");
		// No version in the URL: the browser must ask again after a replace.
		expect(thumb.headers.get("cache-control")).toBe("private, no-cache");
		expect([...new Uint8Array(await thumb.arrayBuffer())]).toEqual([
			...picture("png", 200, 2),
		]);

		await Bun.sleep(5);
		const second = await photoRequest("PUT", "site-p1", jar, {
			photo: picture("webp", 500, 3),
			thumb: picture("jpeg", 100, 4),
		});
		expect(second.status).toBe(200);
		expect(
			((await second.json()) as { updatedAt: number }).updatedAt,
		).toBeGreaterThan(updatedAt);
		const replaced = await photoRequest("GET", "site-p1", jar);
		expect(replaced.headers.get("content-type")).toBe("image/webp");
		expect([...new Uint8Array(await replaced.arrayBuffer())]).toEqual([
			...picture("webp", 500, 3),
		]);
		const rows =
			await database.client`select slug from site_photos where slug = 'site-p1'`;
		expect(rows.length).toBe(1);
	});

	test("photo.accepts-images-only: a refused PUT says why and leaves the photo as it was", async () => {
		const jar = await photoAdmin("photo-refused@example.com");
		const kept = picture("jpeg", 400, 5);
		expect(
			(
				await photoRequest("PUT", "site-p2", jar, {
					photo: kept,
					thumb: picture("jpeg", 40),
				})
			).status,
		).toBe(200);
		const text = new TextEncoder().encode("not a picture at all");
		const cases: [Record<string, Uint8Array<ArrayBuffer>>, number, string][] = [
			[{ photo: text, thumb: picture("jpeg", 40) }, 415, "JPEG, PNG or WebP"],
			[{ photo: picture("jpeg", 40), thumb: text }, 415, "JPEG, PNG or WebP"],
			[
				{
					photo: picture("jpeg", PHOTO_MAX_BYTES + 1),
					thumb: picture("jpeg", 40),
				},
				413,
				"2 MB",
			],
			// Far over: refused by its length, before the form is read.
			[
				{
					photo: picture("jpeg", 3 * PHOTO_MAX_BYTES),
					thumb: picture("jpeg", 40),
				},
				413,
				"2 MB",
			],
			[
				{
					photo: picture("jpeg", 40),
					thumb: picture("jpeg", THUMB_MAX_BYTES + 1),
				},
				413,
				"100 KB",
			],
			[{ photo: picture("jpeg", 40) }, 400, "thumb"],
			[{ thumb: picture("jpeg", 40) }, 400, "photo"],
		];
		for (const [files, status, words] of cases) {
			const res = await photoRequest("PUT", "site-p2", jar, files);
			const body = (await res.json()) as {
				error: { code: string; message: string };
			};
			expect([res.status, body.error.message]).toEqual([
				status,
				expect.stringContaining(words),
			]);
		}
		const after = await photoRequest("GET", "site-p2", jar);
		expect([...new Uint8Array(await after.arrayBuffer())]).toEqual([...kept]);
	});

	test("photo.accepts-images-only: a chunked PUT with no Content-Length is cut off at the limit, not read whole", async () => {
		const jar = await photoAdmin("photo-chunked@example.com");
		const boundary = "photo-chunked-boundary";
		const head = new TextEncoder().encode(
			`--${boundary}\r\ncontent-disposition: form-data; name="photo"; filename="photo.jpg"\r\ncontent-type: image/jpeg\r\n\r\n`,
		);
		const total = 64 * 1024 * 1024;
		const chunk = picture("jpeg", 64 * 1024);
		let sent = 0;
		// A stream body makes fetch send Transfer-Encoding: chunked, no length.
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(head);
			},
			pull(controller) {
				if (sent >= total) controller.close();
				else {
					sent += chunk.byteLength;
					controller.enqueue(chunk);
				}
			},
		});
		const res = await fetch(`${server.origin}/api/sites/site-p6/photo`, {
			method: "PUT",
			redirect: "manual",
			headers: {
				origin: server.origin,
				cookie: jar.header(),
				"content-type": `multipart/form-data; boundary=${boundary}`,
			},
			body,
		});
		const answer = (await res.json()) as {
			error: { code: string; message: string };
		};
		expect([res.status, answer.error.message]).toEqual([
			413,
			expect.stringContaining("2 MB"),
		]);
		// The server stopped reading near the limit, long before the end.
		expect(sent).toBeLessThan(total / 2);
		const rows =
			await database.client`select slug from site_photos where slug = 'site-p6'`;
		expect(rows.length).toBe(0);
	});

	test("photo.admins-only: a slug that is not a Site slug is 400", async () => {
		const jar = await photoAdmin("photo-slug@example.com");
		for (const method of ["GET", "PUT", "DELETE"]) {
			const res = await photoRequest(method, "Not_A_Slug", jar, {
				photo: picture("jpeg", 10),
				thumb: picture("jpeg", 10),
			});
			expect([method, res.status]).toEqual([method, 400]);
		}
	});

	test("photo.delete: DELETE removes the photo, and answers 204 when there is none", async () => {
		const jar = await photoAdmin("photo-delete@example.com");
		await photoRequest("PUT", "site-p3", jar, {
			photo: picture("jpeg", 10),
			thumb: picture("jpeg", 10),
		});
		expect((await photoRequest("DELETE", "site-p3", jar)).status).toBe(204);
		expect((await photoRequest("GET", "site-p3", jar)).status).toBe(404);
		expect((await photoRequest("DELETE", "site-p3", jar)).status).toBe(204);
	});

	test("photo.admins-only: a cross-origin PUT or DELETE is refused before it reaches the handler", async () => {
		const jar = await photoAdmin("photo-csrf@example.com");
		for (const method of ["PUT", "DELETE"]) {
			const res = await photoRequest(
				method,
				"site-p4",
				jar,
				{ photo: picture("jpeg", 10), thumb: picture("jpeg", 10) },
				"",
				"https://evil.example",
			);
			expect([method, res.status]).toEqual([method, 403]);
		}
		const rows =
			await database.client`select slug from site_photos where slug = 'site-p4'`;
		expect(rows.length).toBe(0);
	});

	test("photo.admins-only: the Installer page's API returns no photo and no link to one", async () => {
		const jar = await photoAdmin("photo-installer@example.com");
		await database.client`
			insert into planned_sites (slug, profile, timezone, created_by)
			values ('site-p5', 'wyse-5070', 'Europe/Sofia', 'viktor')
			on conflict do nothing`;
		expect(
			(
				await photoRequest("PUT", "site-p5", jar, {
					photo: picture("jpeg", 10),
					thumb: picture("jpeg", 10),
				})
			).status,
		).toBe(200);
		const ok = await get("/api/installer/sites", null, {
			authorization: `Bearer ${INSTALLER_TOKEN}`,
		});
		const text = await ok.text();
		const body = JSON.parse(text) as { sites: Record<string, unknown>[] };
		// A Site with no Location shows its slug there.
		const site = body.sites.find((s) => s.location === "site-p5");
		expect(site).toBeDefined();
		expect(
			Object.keys(site ?? {}).filter((k) => /photo|thumb/i.test(k)),
		).toEqual([]);
		expect(text).not.toContain("/photo");
	});

	test("the anonymous guest gets prompt=login once", async () => {
		mock.addUser({ username: "real@example.com", groups: [app.adminsGroup] });
		mock.session = "guest";
		mock.loginAs = "real@example.com";
		mock.authorizations.length = 0;
		const jar = new CookieJar();
		const { hops } = await follow(
			`${server.origin}/api/auth/start?return=%2F`,
			jar,
			server.origin,
		);
		expect(mock.authorizations.map((a) => [a.prompt, a.user])).toEqual([
			[null, "guest"],
			["login", "real@example.com"],
		]);
		expect(hops.at(-1)?.url).toBe(`${server.origin}/`);
	});

	test("every log line is JSON", async () => {
		await fetch(`${server.origin}/_serverFn/garbage`, {
			method: "POST",
			headers: { origin: server.origin, "content-type": "application/json" },
			body: "{}",
		});
		await Bun.sleep(200);
		const notJson = server.logs.filter((line) => {
			try {
				const record = JSON.parse(line) as Record<string, unknown>;
				return !(
					record.timestamp &&
					record.severity_text &&
					record["logger.name"] &&
					"body" in record
				);
			} catch {
				return true;
			}
		});
		expect(notJson).toEqual([]);
	});

	test("SIGTERM exits 0 within the drain window, even with an SSE stream open", async () => {
		mock.addUser({
			username: "streamer@example.com",
			groups: [app.adminsGroup],
		});
		const { jar } = await signIn("streamer@example.com");
		const controller = new AbortController();
		const events = await fetch(`${server.origin}/api/events`, {
			signal: controller.signal,
			headers: {
				cookie: jar.header(),
				accept: "text/event-stream",
				"sec-fetch-site": "same-origin",
			},
		});
		expect(events.status).toBe(200);
		await events.body?.getReader().read();
		const started = Date.now();
		server.kill("SIGTERM");
		const code = await Promise.race([
			server.exited,
			Bun.sleep(8_000).then(() => "still running"),
		]);
		expect(code).toBe(0);
		expect(Date.now() - started).toBeLessThan(6_000);
		controller.abort();
	}, 15_000);
});
