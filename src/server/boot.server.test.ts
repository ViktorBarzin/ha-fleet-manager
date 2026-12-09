import { afterAll, beforeAll, expect, test } from "bun:test";

import { enrollmentEvents } from "./boot.server";

let boot: ReturnType<typeof Bun.serve>;
const auth: string[] = [];

beforeAll(() => {
	boot = Bun.serve({
		port: 0,
		fetch(request) {
			auth.push(request.headers.get("authorization") ?? "");
			const { pathname } = new URL(request.url);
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
