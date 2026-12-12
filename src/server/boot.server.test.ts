import { afterAll, beforeAll, expect, test } from "bun:test";

import { bootEntries, enrollmentEvents } from "./boot.server";

let boot: ReturnType<typeof Bun.serve>;
const auth: string[] = [];

beforeAll(() => {
	boot = Bun.serve({
		port: 0,
		fetch(request) {
			auth.push(request.headers.get("authorization") ?? "");
			const { pathname } = new URL(request.url);
			if (pathname === "/api/admin/entries")
				return Response.json({
					entries: [
						{
							serial: "ABC1234",
							slug: "site-1",
							location: "Shop 1",
							profile: "wyse-5070",
							state: "allowed",
							has_bundle: true,
							expires_at: "2027-01-08T10:00:00.000Z",
							created_at: "2026-12-09T10:00:00.000Z",
							last_seen_at: null,
							claimed_at: null,
							ready_at: null,
							not_seen_notified: false,
						},
						{
							serial: "LOCK123",
							slug: "site-2",
							state: "ready",
							expires_at: "2027-01-08T10:00:00.000Z",
							created_at: "2026-12-09T10:00:00.000Z",
							last_seen_at: "2026-12-09T11:00:00.000Z",
							claimed_at: "2026-12-09T10:30:00.000Z",
							ready_at: "2026-12-09T10:45:00.000Z",
							locked_at: "2026-12-09T11:55:00.000Z",
						},
						{ serial: "BAD", slug: "x", state: "weird" },
					],
				});
			if (pathname === "/api/admin/entries/ABC1234/events")
				return Response.json({
					events: [
						{
							id: 2,
							serial: "ABC1234",
							slug: "site-1",
							kind: "claimed",
							detail: null,
							at: "2026-12-09T10:00:00.000Z",
						},
					],
				});
			if (pathname === "/api/admin/entries/AGAIN1/events")
				return Response.json({
					events: [
						{
							id: 9,
							kind: "claimed",
							detail: null,
							at: "2026-12-09T12:30:00.000Z",
						},
						{
							id: 8,
							kind: "allowed",
							detail: null,
							at: "2026-12-09T12:00:00.000Z",
						},
						{
							id: 7,
							kind: "removed",
							detail: null,
							at: "2026-12-09T09:00:00.000Z",
						},
						{
							id: 6,
							kind: "ready",
							detail: null,
							at: "2026-12-09T08:00:00.000Z",
						},
						{
							id: 5,
							kind: "allowed",
							detail: null,
							at: "2026-12-09T07:00:00.000Z",
						},
					],
				});
			if (pathname === "/api/admin/entries/LONG1/events")
				return Response.json({
					events: [
						{
							id: 4,
							kind: "failed",
							detail: `ansible-pull exited 2\n${"x".repeat(7990)}`,
							at: "2026-12-09T10:00:00.000Z",
						},
					],
				});
			if (pathname === "/api/admin/entries/DOWN1/events")
				return new Response("no", { status: 502 });
			return Response.json({ events: [] });
		},
	});
});
afterAll(() => boot.stop(true));

const settings = () => ({
	url: `http://127.0.0.1:${boot.port}`,
	readToken: "read-token",
});

test("reads a Box's enrollment events with the read token", async () => {
	expect(await enrollmentEvents(settings(), "ABC1234")).toEqual({
		ok: true,
		events: [
			{ id: 2, kind: "claimed", detail: null, at: "2026-12-09T10:00:00.000Z" },
		],
	});
	expect(auth.at(-1)).toBe("Bearer read-token");
});

test("keeps a failure's whole log", async () => {
	const result = await enrollmentEvents(settings(), "LONG1");
	expect(result.ok && result.events[0]?.detail?.length).toBe(8012);
});

test("says why when it cannot", async () => {
	expect(await enrollmentEvents(null, "ABC1234")).toEqual({
		ok: false,
		reason: "the boot server is not configured",
	});
	expect(await enrollmentEvents(settings(), "DOWN1")).toEqual({
		ok: false,
		reason: "the boot server answered 502",
	});
	const before = auth.length;
	expect((await enrollmentEvents(settings(), "../x")).ok).toBe(false);
	expect(auth.length).toBe(before);
});

test("shows only the events of the latest enrollment of a Service tag", async () => {
	const result = await enrollmentEvents(settings(), "AGAIN1");
	expect(result).toEqual({
		ok: true,
		events: [
			{ id: 9, kind: "claimed", detail: null, at: "2026-12-09T12:30:00.000Z" },
			{ id: 8, kind: "allowed", detail: null, at: "2026-12-09T12:00:00.000Z" },
		],
	});
});

test("bootEntries keeps each well-formed entry, by Service tag, with only the Stage's fields", async () => {
	const result = await bootEntries({
		url: `http://localhost:${boot.port}`,
		readToken: "read-token",
	});
	if (!result.ok) throw new Error(result.reason);
	expect([...result.entries.keys()]).toEqual(["ABC1234", "LOCK123"]);
	expect(result.entries.get("ABC1234")).toEqual({
		serial: "ABC1234",
		slug: "site-1",
		state: "allowed",
		expires_at: "2027-01-08T10:00:00.000Z",
		created_at: "2026-12-09T10:00:00.000Z",
		last_seen_at: null,
		claimed_at: null,
		ready_at: null,
	});
	expect(auth.at(-1)).toBe("Bearer read-token");
});

test("bootEntries keeps the Locations apart, by Service tag, and skips an entry without one", async () => {
	const result = await bootEntries(settings());
	if (!result.ok) throw new Error(result.reason);
	expect([...result.locations]).toEqual([["ABC1234", "Shop 1"]]);
});

test("bootEntries reads locked_at, and an entry from an older boot server has none", async () => {
	const result = await bootEntries(settings());
	if (!result.ok) throw new Error(result.reason);
	expect(result.entries.get("LOCK123")?.locked_at).toBe(
		"2026-12-09T11:55:00.000Z",
	);
	expect(result.entries.get("ABC1234")?.locked_at ?? null).toBeNull();
});

test("bootEntries says why when there is no boot server", async () => {
	expect(await bootEntries(null)).toEqual({
		ok: false,
		reason: "the boot server is not configured",
	});
});
