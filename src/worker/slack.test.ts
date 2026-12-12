import { describe, expect, test } from "bun:test";

import type { SiteStatus } from "#/lib/fleet";
import {
	escapeSlack,
	OFFLINE_ALERT_MS,
	offlineStep,
	postSlack,
	statusChanges,
	statusMessage,
} from "./slack";

const A = "a".repeat(40);
const B = "b".repeat(40);

function site(over: Partial<SiteStatus> = {}): SiteStatus {
	return {
		slug: "site-1",
		serial: "ABC1234",
		hostname: "fleet-site-1.example.com",
		domain: "example.com",
		host_prefix: "fleet-",
		follows_default: true,
		online: true,
		last_seen: "2026-12-09T10:00:00Z",
		run: {
			result: "ok",
			rc: 0,
			finished_at: "2026-12-09T09:58:00Z",
			release: A,
			ha_version: "2026.12.1",
		},
		error: null,
		...over,
	};
}

describe("statusChanges", () => {
	test("a Site seen for the first time is no change", () => {
		expect(statusChanges(null, site())).toEqual([]);
	});

	test("a new last seen or finish time alone is no change", () => {
		const next = site({
			last_seen: "2026-12-09T10:10:00Z",
			run: {
				result: "ok",
				rc: 0,
				finished_at: "2026-12-09T10:08:00Z",
				release: A,
				ha_version: "2026.12.1",
			},
		});
		expect(statusChanges(site(), next)).toEqual([]);
	});

	test("names each change: result, Release and HA version; going offline is offlineStep's", () => {
		const next = site({
			online: false,
			run: {
				result: "failed",
				rc: 2,
				finished_at: "2026-12-09T10:08:00Z",
				release: B,
				ha_version: "2026.12.2",
			},
		});
		expect(statusChanges(site(), next)).toEqual([
			"last Run ok -> failed",
			"Release aaaaaaa -> bbbbbbb",
			"HA 2026.12.1 -> 2026.12.2",
		]);
	});

	test("a first Run after none is a change", () => {
		expect(statusChanges(site({ run: null }), site())).toEqual([
			"last Run none -> ok",
			"Release none -> aaaaaaa",
			"HA none -> 2026.12.1",
		]);
	});
});

describe("offlineStep", () => {
	const t0 = new Date("2026-12-12T10:00:00Z");
	const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
	const offline = site({ online: false });

	test("going offline starts the clock and says nothing", () => {
		expect(offlineStep({ since: null, alerted: false }, offline, t0)).toEqual({
			since: t0,
			alerted: false,
			change: null,
		});
	});

	test("under an hour offline says nothing", () => {
		expect(offlineStep({ since: t0, alerted: false }, offline, at(59))).toEqual(
			{ since: t0, alerted: false, change: null },
		);
	});

	test("an hour offline says so once", () => {
		expect(OFFLINE_ALERT_MS).toBe(3_600_000);
		expect(offlineStep({ since: t0, alerted: false }, offline, at(61))).toEqual(
			{ since: t0, alerted: true, change: "offline for 1 h 1 min" },
		);
		expect(offlineStep({ since: t0, alerted: true }, offline, at(71))).toEqual({
			since: t0,
			alerted: true,
			change: null,
		});
	});

	test("back after an alert says how long it was gone, and resets", () => {
		expect(offlineStep({ since: t0, alerted: true }, site(), at(130))).toEqual({
			since: null,
			alerted: false,
			change: "back online after 2 h 10 min",
		});
	});

	test("back within the hour says nothing", () => {
		expect(offlineStep({ since: t0, alerted: false }, site(), at(40))).toEqual({
			since: null,
			alerted: false,
			change: null,
		});
	});

	test("first sight offline starts the clock if the Box was ever on the VPN", () => {
		expect(offlineStep(null, offline, t0)).toEqual({
			since: t0,
			alerted: false,
			change: null,
		});
		// Never on the VPN yet: still installing, which its Stage shows.
		expect(
			offlineStep(null, site({ online: false, last_seen: null }), t0),
		).toEqual({
			since: null,
			alerted: false,
			change: null,
		});
	});
});

describe("statusMessage", () => {
	test("is one line per Site", () => {
		expect(statusMessage("site-1", ["online -> offline", "HA 1 -> 2"])).toBe(
			"HA fleet: site-1: online -> offline; HA 1 -> 2",
		);
	});
});

test("escapeSlack escapes &, < and >", () => {
	expect(escapeSlack("<!channel> & <@U1>")).toBe(
		"&lt;!channel&gt; &amp; &lt;@U1&gt;",
	);
});

describe("postSlack", () => {
	test("posts the escaped text as JSON", async () => {
		const calls: { url: string; body: string }[] = [];
		const ok = await postSlack("https://hooks.example/x", "a <b> & c", {
			fetch: async (url, init) => {
				calls.push({ url: String(url), body: String(init?.body) });
				return new Response("ok");
			},
		});
		expect(ok).toBe(true);
		expect(calls).toEqual([
			{
				url: "https://hooks.example/x",
				body: JSON.stringify({ text: "a &lt;b&gt; &amp; c" }),
			},
		]);
	});

	test("without a webhook it sends nothing", async () => {
		let called = false;
		const ok = await postSlack(null, "x", {
			fetch: async () => {
				called = true;
				return new Response("ok");
			},
		});
		expect(ok).toBe(false);
		expect(called).toBe(false);
	});

	test("a failed post is false, not a throw", async () => {
		const ok = await postSlack("https://hooks.example/x", "x", {
			fetch: async () => new Response("no", { status: 500 }),
		});
		expect(ok).toBe(false);
	});
});
