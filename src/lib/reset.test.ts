import { describe, expect, test } from "bun:test";

import {
	ALREADY_RUNNING,
	NO_RESULT,
	type ResetEvent,
	type ResetRequest,
	type ResetView,
	resetAboveTabs,
	resetView,
	STALL_MS,
} from "./reset";

const SHA = "0123456789abcdef".repeat(4);
let nextId = 0;

/**
 * Box events in the order the Box wrote them; resetView takes them newest
 * first. The worker stores each one a minute after the Box wrote it, unless
 * `receivedAt` says otherwise.
 */
function events(
	...list: [
		kind: string,
		at: string,
		fields?: Record<string, string>,
		receivedAt?: string,
	][]
): ResetEvent[] {
	return list
		.map(([kind, at, fields = {}, receivedAt]) => {
			nextId += 1;
			return {
				id: nextId,
				kind,
				at,
				receivedAt:
					receivedAt ?? new Date(Date.parse(at) + 60_000).toISOString(),
				fields,
			};
		})
		.reverse();
}

const QUEUED_AT = "2026-12-12T10:00:00Z";
/** A minute after QUEUED_AT, in the middle of a Reset. */
const NOW = new Date("2026-12-12T10:41:00Z");
const later = (iso: string, ms: number) => new Date(Date.parse(iso) + ms);
/** The Box has been online since long before the Reset. */
const ONLINE = "2026-12-01T00:00:00Z";

function request(
	state: ResetRequest["state"],
	output = "",
	createdAt = QUEUED_AT,
): ResetRequest {
	const ran = state === "done" || state === "failed";
	return {
		state,
		createdAt,
		startedAt: state === "queued" ? null : createdAt,
		finishedAt: ran ? createdAt : null,
		output,
	};
}

describe("resetView", () => {
	test("a Site with no Reset shows none", () => {
		expect(resetView(null, [], NOW, ONLINE)).toBeNull();
		// A first provisioning is no Reset.
		expect(
			resetView(
				null,
				events(["provisioned", "2026-12-01T10:00:00Z"]),
				NOW,
				ONLINE,
			),
		).toBeNull();
	});

	test("reset.reports: a queued, running or finished Request with no step from the Box yet is queued; only a queued one can be cancelled", () => {
		for (const state of ["queued", "running", "done"] as const)
			expect(resetView(request(state), [], NOW, ONLINE)).toEqual({
				phase: "queued",
				running: true,
				withdrawable: state === "queued",
				by: null,
				steps: [],
				note: null,
			});
	});

	test("reset.backup-first, reset.reports: each step in order, ending provisioned from the golden backup", () => {
		const box = events(
			["provisioned", "2026-12-01T10:00:00Z"],
			["reset_started", "2026-12-12T10:00:20Z", { by: "fleet-manager" }],
			[
				"reset_backup",
				"2026-12-12T10:04:00Z",
				{ name: "Pre-Reset 2026-12-12T10:00:21Z" },
			],
			["reset_wiped", "2026-12-12T10:05:00Z"],
		);
		const running = resetView(request("done"), box, NOW, ONLINE);
		expect(running?.phase).toBe("running");
		expect(running?.running).toBe(true);
		expect(running?.withdrawable).toBe(false);
		expect(running?.by).toBe("fleet-manager");
		expect(running?.steps.map((s) => [s.label, s.detail])).toEqual([
			["Started", null],
			["Backup made", "Pre-Reset 2026-12-12T10:00:21Z"],
			["Wiped", null],
		]);

		const done = resetView(
			request("done"),
			[
				...events([
					"provisioned",
					"2026-12-12T10:40:00Z",
					{ golden_sha256: SHA },
				]),
				...box,
			],
			NOW,
			ONLINE,
		);
		expect(done?.phase).toBe("provisioned");
		expect(done?.running).toBe(false);
		expect(done?.steps.at(-1)).toEqual({
			kind: "provisioned",
			label: "Provisioned",
			at: "2026-12-12T10:40:00Z",
			detail: "from golden backup 0123456789ab",
		});
	});

	test("reset.backup-first: no pre-Reset backup says why; a failed provisioning says why", () => {
		const view = resetView(
			null,
			events(
				["reset_started", "2026-12-12T10:00:20Z", { by: "home-assistant" }],
				[
					"reset_no_backup",
					"2026-12-12T10:15:20Z",
					{ reason: "Home Assistant did not answer" },
				],
				["reset_wiped", "2026-12-12T10:16:00Z"],
				[
					"golden_skipped",
					"2026-12-12T10:30:00Z",
					{ reason: "the restore failed" },
				],
				["provision_failed", "2026-12-12T10:31:00Z", { reason: "no answer" }],
			),
			NOW,
			ONLINE,
		);
		expect(view?.by).toBe("home-assistant");
		expect(view?.phase).toBe("provision_failed");
		expect(view?.steps.map((s) => [s.label, s.detail])).toEqual([
			["Started", null],
			["No backup", "Home Assistant did not answer"],
			["Wiped", null],
			["Golden backup not used", "the restore failed"],
			["Provision failed", "no answer"],
		]);
	});

	test("reset.reports: provisioning that succeeds after a failed try ends provisioned from a fresh Home Assistant", () => {
		const view = resetView(
			null,
			events(
				["reset_started", "2026-12-12T10:00:20Z", { by: "fleet-manager" }],
				["reset_wiped", "2026-12-12T10:01:00Z"],
				["provision_failed", "2026-12-12T10:31:00Z", { reason: "x" }],
				["provisioned", "2026-12-12T11:01:00Z"],
			),
			NOW,
			ONLINE,
		);
		expect(view?.phase).toBe("provisioned");
		expect(view?.steps.at(-1)?.detail).toBe("from a fresh Home Assistant");
	});

	test("reset.one-at-a-time: a refused second Reset says one is already running, and shows the running one", () => {
		const box = events([
			"reset_started",
			"2026-12-12T10:00:20Z",
			{ by: "home-assistant" },
		]);
		const view = resetView(
			request(
				"failed",
				"homelab: sim1: reset already running\nexit code 1",
				"2026-12-12T10:10:00Z",
			),
			box,
			NOW,
			ONLINE,
		);
		expect(view).toEqual({
			phase: "running",
			running: true,
			withdrawable: false,
			by: "home-assistant",
			steps: [
				{
					kind: "reset_started",
					label: "Started",
					at: "2026-12-12T10:00:20Z",
					detail: null,
				},
			],
			note: ALREADY_RUNNING,
		});
		// Before the poll brings the running Reset's events, the note alone.
		expect(
			resetView(
				request("failed", "homelab: reset already running\nexit code 1"),
				[],
				NOW,
				ONLINE,
			),
		).toEqual({
			phase: "failed",
			running: false,
			withdrawable: false,
			by: null,
			steps: [],
			note: ALREADY_RUNNING,
		});
	});

	test("reset.reports: a failed or cancelled Request shows the last line written", () => {
		const view = resetView(
			request(
				"failed",
				"homelab: site sim1 is offline on the VPN; no reset started\nexit code 1\n",
			),
			events(
				["reset_started", "2026-12-01T10:00:20Z"],
				["provisioned", "2026-12-01T10:40:00Z"],
			),
			NOW,
			ONLINE,
		);
		expect(view).toEqual({
			phase: "failed",
			running: false,
			withdrawable: false,
			by: null,
			steps: [],
			note: "homelab: site sim1 is offline on the VPN; no reset started",
		});
		expect(
			resetView(request("failed", "Cancelled by anna."), [], NOW, ONLINE)?.note,
		).toBe("Cancelled by anna.");
	});

	test("reset.reports: a Box clock minutes behind still ties the steps to the Request", () => {
		// The Box wrote reset_started 5 minutes before the Request, by its clock.
		const box = events([
			"reset_started",
			"2026-12-12T09:55:00Z",
			{ by: "fleet-manager" },
			"2026-12-12T10:01:00Z",
		]);
		expect(resetView(request("done"), box, NOW, ONLINE)?.phase).toBe("running");
		const done = resetView(
			request("done"),
			[
				...events([
					"provisioned",
					"2026-12-12T10:30:00Z",
					{},
					"2026-12-12T10:36:00Z",
				]),
				...box,
			],
			NOW,
			ONLINE,
		);
		expect(done?.phase).toBe("provisioned");
		expect(done?.running).toBe(false);
	});

	test("reset.reports: a Reset whose Box has been online 90 minutes since its last step reports no result, and Reset can be pressed again", () => {
		const box = events(
			["reset_started", "2026-12-12T10:00:20Z", { by: "fleet-manager" }],
			["reset_no_backup", "2026-12-12T10:15:20Z", { reason: "no answer" }],
		);
		const lastNews = box[0]?.receivedAt ?? "";
		expect(STALL_MS).toBe(90 * 60_000);
		expect(
			resetView(request("done"), box, later(lastNews, STALL_MS - 1000), ONLINE)
				?.phase,
		).toBe("running");
		const stalled = resetView(
			request("done"),
			box,
			later(lastNews, STALL_MS + 1000),
			ONLINE,
		);
		expect(stalled?.phase).toBe("stalled");
		expect(stalled?.running).toBe(false);
		expect(stalled?.note).toBe(NO_RESULT);
		expect(stalled?.steps.map((s) => s.label)).toEqual([
			"Started",
			"No backup",
		]);
		// The same with no step at all after the Request ran.
		expect(
			resetView(request("done"), [], later(QUEUED_AT, STALL_MS + 1000), ONLINE),
		).toEqual({
			phase: "stalled",
			running: false,
			withdrawable: false,
			by: null,
			steps: [],
			note: NO_RESULT,
		});
	});

	test("reset.reports: a Reset of a Box that is offline, or came online less than 90 minutes ago, is still running", () => {
		const box = events([
			"reset_started",
			"2026-12-12T10:00:20Z",
			{ by: "home-assistant" },
		]);
		const lastNews = box[0]?.receivedAt ?? "";
		// Offline for 10 hours: no news is expected.
		expect(
			resetView(null, box, later(lastNews, 10 * 60 * 60_000), null)?.phase,
		).toBe("running");
		// Back online 5 hours after the last step: it counts from then.
		const back = later(lastNews, 5 * 60 * 60_000).toISOString();
		expect(
			resetView(null, box, later(back, STALL_MS - 1000), back)?.phase,
		).toBe("running");
		expect(
			resetView(null, box, later(back, STALL_MS + 1000), back)?.phase,
		).toBe("stalled");
	});

	test("reset.fleet-manager: a Request that waited for an offline Box counts from when it ran", () => {
		const ranAt = "2026-12-13T08:00:00Z";
		const waited: ResetRequest = {
			...request("done"),
			startedAt: ranAt,
			finishedAt: ranAt,
		};
		expect(
			resetView(waited, [], later(ranAt, 10 * 60_000), ONLINE)?.phase,
		).toBe("queued");
	});
});

describe("resetAboveTabs (page.reset-above-tabs)", () => {
	const step = (at: string) => ({
		kind: "reset_started" as const,
		label: "Started",
		at,
		detail: null,
	});
	const view = (
		phase: ResetView["phase"],
		steps: ResetView["steps"] = [],
	): ResetView => ({
		phase,
		running: phase === "queued" || phase === "running",
		withdrawable: false,
		by: null,
		steps,
		note: null,
	});

	test("a queued, running or failed-to-provision Reset goes above the tabs", () => {
		expect(resetAboveTabs(view("queued"), null)).toBe("queued");
		expect(resetAboveTabs(view("running"), null)).toBe("running");
		expect(
			resetAboveTabs(
				view("provision_failed", [step("2026-12-13T08:00:00Z")]),
				"2026-12-13T09:00:00Z",
			),
		).toBe("provision_failed");
	});

	test("a Reset with no result stays above the tabs only until a later good apply", () => {
		const stalled = view("stalled", [step("2026-12-13T08:00:00Z")]);
		expect(resetAboveTabs(stalled, null)).toBe("stalled");
		expect(resetAboveTabs(stalled, "2026-12-13T07:00:00Z")).toBe("stalled");
		expect(resetAboveTabs(stalled, "2026-12-13T09:00:00Z")).toBeNull();
	});

	test("a Reset that never started, one with no steps, a done one or none stays in Settings", () => {
		expect(resetAboveTabs(view("failed"), null)).toBeNull();
		expect(resetAboveTabs(view("stalled"), null)).toBeNull();
		expect(resetAboveTabs(view("provisioned"), null)).toBeNull();
		expect(resetAboveTabs(null, null)).toBeNull();
	});
});
