import { describe, expect, test } from "bun:test";

import type { SiteStatus } from "./fleet";
import {
	type BootEntry,
	lockedReport,
	PCR_MEANINGS,
	type StageInput,
	siteStage,
} from "./stages";

const NOW = new Date("2026-12-09T12:00:00Z");
const RUN = {
	result: "ok" as const,
	rc: 0,
	finished_at: "2026-12-09T11:50:00Z",
	release: "a".repeat(40),
	ha_version: "2026.12.1",
	secure_boot: null,
	encrypted: null,
	sealed: null,
};

function entry(over: Partial<BootEntry> = {}): BootEntry {
	return {
		serial: "ABC1234",
		slug: "site-1",
		state: "allowed",
		expires_at: "2027-01-08T10:00:00Z",
		created_at: "2026-12-09T10:00:00Z",
		last_seen_at: null,
		claimed_at: null,
		ready_at: null,
		...over,
	};
}

function status(over: Partial<SiteStatus> = {}): SiteStatus {
	return {
		slug: "site-1",
		serial: "ABC1234",
		hostname: "fleet-site-1.example.com",
		domain: "example.com",
		host_prefix: "fleet-",
		follows_default: true,
		online: true,
		last_seen: "2026-12-09T11:59:00Z",
		run: RUN,
		error: null,
		...over,
	};
}

function stage(over: Partial<StageInput>) {
	return siteStage({
		now: NOW,
		plan: null,
		enroll: null,
		entry: null,
		events: null,
		status: null,
		polledAt: "2026-12-09T11:59:30Z",
		...over,
	});
}

const plan = (serviceTag: string | null) => ({
	slug: "site-1",
	serviceTag,
	createdAt: "2026-12-09T09:00:00Z",
});

describe("siteStage", () => {
	test("a planned Site waits for its Service tag", () => {
		const s = stage({ plan: plan(null) });
		expect(s.step).toBe("tag");
		expect(s.state).toBe("waiting");
		expect(s.title).toBe("Waiting for the Service tag");
		expect(s.since).toBe("2026-12-09T09:00:00Z");
		expect(s.steps.every((step) => !step.done)).toBe(true);
	});

	test("an Enroll in the queue is working; a failed one is a problem", () => {
		const queued = stage({
			plan: plan("ABC1234"),
			enroll: { state: "running", at: "2026-12-09T09:30:00Z" },
		});
		expect([queued.step, queued.state, queued.title]).toEqual([
			"enrolled",
			"working",
			"Enrolling",
		]);
		const failed = stage({
			plan: plan("ABC1234"),
			enroll: { state: "failed", at: "2026-12-09T09:31:00Z" },
		});
		expect([failed.step, failed.state, failed.title]).toEqual([
			"enrolled",
			"problem",
			"Enroll failed",
		]);
	});

	test("an enrolled Box that has not booted waits, until its install window ends", () => {
		const waiting = stage({ plan: plan("ABC1234"), entry: entry() });
		expect([waiting.step, waiting.state, waiting.title]).toEqual([
			"booted",
			"waiting",
			"Waiting for the Box to boot from the stick",
		]);
		expect(waiting.steps.map((s) => [s.id, s.done])).toEqual([
			["tag", true],
			["enrolled", true],
			["booted", false],
			["installed", false],
			["configured", false],
			["live", false],
		]);
		const late = stage({
			entry: entry({ expires_at: "2026-12-09T11:00:00Z" }),
		});
		expect([late.state, late.title]).toEqual([
			"problem",
			"The install window ended",
		]);
	});

	test("a Box that booted the installer is installing, then configuring", () => {
		const installing = stage({
			entry: entry({ last_seen_at: "2026-12-09T11:40:00Z" }),
		});
		expect([installing.step, installing.state, installing.title]).toEqual([
			"installed",
			"working",
			"Installing",
		]);
		const configuring = stage({
			entry: entry({
				state: "claimed",
				last_seen_at: "2026-12-09T11:55:00Z",
				claimed_at: "2026-12-09T11:54:00Z",
			}),
		});
		expect([configuring.step, configuring.state, configuring.since]).toEqual([
			"configured",
			"working",
			"2026-12-09T11:54:00Z",
		]);
	});

	test("events give each step its own time", () => {
		const s = stage({
			entry: entry({ state: "claimed", claimed_at: "2026-12-09T11:30:11Z" }),
			events: [
				{ kind: "local-boot", at: "2026-12-09T11:30:33Z", detail: "claimed" },
				{ kind: "claimed", at: "2026-12-09T11:30:11Z", detail: null },
				{ kind: "installer-served", at: "2026-12-09T11:16:45Z", detail: null },
				{ kind: "allowed", at: "2026-12-09T11:15:52Z", detail: null },
			],
		});
		expect(s.steps.map((step) => [step.id, step.at])).toEqual([
			["tag", null],
			["enrolled", "2026-12-09T11:15:52Z"],
			["booted", "2026-12-09T11:16:45Z"],
			["installed", "2026-12-09T11:30:11Z"],
			["configured", null],
			["live", null],
		]);
	});

	test("a failed configuration is a problem with the Box's cause and log", () => {
		const s = stage({
			entry: entry({ state: "failed", last_seen_at: "2026-12-09T11:40:00Z" }),
			events: [
				{
					kind: "failed",
					at: "2026-12-09T11:45:00Z",
					detail:
						"ansible-pull exited 2 in TASK [base : Install the box's packages]\nfatal: [localhost]: FAILED! => {}\nPLAY RECAP",
				},
			],
		});
		expect([s.step, s.state, s.title, s.detail, s.log]).toEqual([
			"configured",
			"problem",
			"The configuration failed",
			"ansible-pull exited 2 in TASK [base : Install the box's packages]",
			"fatal: [localhost]: FAILED! => {}\nPLAY RECAP",
		]);
		const short = stage({
			entry: entry({ state: "failed" }),
			events: [
				{
					kind: "failed",
					at: "2026-12-09T11:45:00Z",
					detail: "ansible-pull exited 2",
				},
			],
		});
		expect([short.detail, short.log]).toEqual(["ansible-pull exited 2", null]);
	});

	test("a failed install is a problem under Installed, until the installer boots again", () => {
		const failed = stage({
			entry: entry({ last_seen_at: "2026-12-09T11:00:00Z" }),
			events: [
				{
					kind: "install-failed",
					at: "2026-12-09T11:20:00Z",
					detail: "autoinstall failed\n--- installer output\nE: apt failed",
				},
				{ kind: "installer-served", at: "2026-12-09T11:00:00Z", detail: null },
				{ kind: "allowed", at: "2026-12-09T10:00:00Z", detail: null },
			],
		});
		expect([
			failed.step,
			failed.state,
			failed.title,
			failed.detail,
			failed.log,
		]).toEqual([
			"installed",
			"problem",
			"The install failed",
			"autoinstall failed",
			"--- installer output\nE: apt failed",
		]);
		const again = stage({
			entry: entry({ last_seen_at: "2026-12-09T11:30:00Z" }),
			events: [
				{ kind: "installer-served", at: "2026-12-09T11:30:00Z", detail: null },
				{ kind: "install-failed", at: "2026-12-09T11:20:00Z", detail: "x" },
				{ kind: "installer-served", at: "2026-12-09T11:00:00Z", detail: null },
			],
		});
		expect([again.state, again.title]).toEqual(["working", "Installing"]);
	});

	test("a configured Box is live once it is online with a good apply", () => {
		const ready = entry({
			state: "ready",
			claimed_at: "2026-12-09T11:30:00Z",
			ready_at: "2026-12-09T11:42:00Z",
		});
		const joining = stage({
			entry: ready,
			status: status({ online: false, run: null }),
		});
		expect([joining.step, joining.state, joining.title]).toEqual([
			"live",
			"working",
			"Joining the VPN",
		]);
		const live = stage({ entry: ready, status: status() });
		expect([live.step, live.state, live.title]).toEqual([
			"live",
			"done",
			"Live",
		]);
		expect(live.steps.every((step) => step.done)).toBe(true);
	});

	test("a live Box that goes offline or fails an apply is a problem", () => {
		const offline = stage({ status: status({ online: false }) });
		expect([offline.state, offline.title, offline.since]).toEqual([
			"problem",
			"Offline",
			"2026-12-09T11:59:00Z",
		]);
		const failed = stage({
			status: status({ run: { ...RUN, result: "failed", rc: 2 } }),
		});
		expect([failed.state, failed.title]).toEqual([
			"problem",
			"The last apply failed",
		]);
	});

	test("a Site with a status but no boot entry counts its install as done", () => {
		const s = stage({ status: status() });
		expect(s.steps.every((step) => step.done)).toBe(true);
	});

	describe("Locked", () => {
		const ready = entry({
			state: "ready",
			claimed_at: "2026-12-09T10:30:00Z",
			ready_at: "2026-12-09T10:45:00Z",
		});
		const LOCKED_AT = "2026-12-09T11:55:00Z";
		const locked = { ...ready, locked_at: LOCKED_AT };

		test("a Box whose TPM refused is Locked until the status poll sees it online again", () => {
			const s = stage({
				entry: locked,
				status: status({ online: false, last_seen: "2026-12-09T11:50:00Z" }),
			});
			expect([s.state, s.title, s.since, s.locked]).toEqual([
				"problem",
				"Locked",
				LOCKED_AT,
				true,
			]);
			expect(s.detail).toContain("Recovery key");
			expect(s.steps.every((step) => step.done)).toBe(true);
		});

		test("Locked comes before a failed configuration and a failed apply", () => {
			const failedEntry = stage({
				entry: { ...locked, state: "failed" },
				status: status({ online: false }),
			});
			expect(failedEntry.title).toBe("Locked");
			const failedRun = stage({
				entry: locked,
				status: status({
					online: false,
					run: { ...RUN, result: "failed", rc: 2 },
				}),
			});
			expect(failedRun.title).toBe("Locked");
		});

		test("a poll from before the lock that saw the Box online does not clear it", () => {
			const s = stage({
				entry: locked,
				status: status({ online: true }),
				polledAt: "2026-12-09T11:50:00Z",
			});
			expect(s.title).toBe("Locked");
		});

		test("a poll after the lock that sees the Box online clears it", () => {
			const s = stage({
				entry: locked,
				status: status({ online: true }),
				polledAt: "2026-12-09T11:59:30Z",
			});
			expect([s.title, s.locked]).toEqual(["Live", false]);
		});

		test("a Box polled offline after the lock is still Locked, not Offline", () => {
			const s = stage({
				entry: locked,
				status: status({ online: false }),
				polledAt: "2026-12-09T11:59:30Z",
			});
			expect(s.title).toBe("Locked");
		});

		test("a Locked Box with no status poll yet is Locked", () => {
			const s = stage({
				plan: plan("ABC1234"),
				entry: locked,
				status: null,
				polledAt: null,
			});
			expect(s.title).toBe("Locked");
		});

		test("an entry from a boot server without locked_at is never Locked", () => {
			expect(stage({ entry: ready, status: status() }).locked).toBe(false);
			expect(
				stage({ entry: { ...ready, locked_at: null }, status: status() })
					.locked,
			).toBe(false);
		});
	});
});

describe("lockedReport", () => {
	test("the newest locked event names the changed PCRs", () => {
		expect(
			lockedReport([
				{ kind: "ready", detail: null, at: "2026-12-09T12:00:00Z" },
				{ kind: "locked", detail: "PCR 4, 9", at: "2026-12-09T11:55:00Z" },
				{ kind: "locked", detail: "PCR 7", at: "2026-12-08T11:55:00Z" },
			]),
		).toEqual({ at: "2026-12-09T11:55:00Z", pcrs: [4, 9] });
	});

	test("a report that could not tell gives no PCRs", () => {
		expect(
			lockedReport([
				{ kind: "locked", detail: "PCR unknown", at: "2026-12-09T11:55:00Z" },
			]),
		).toEqual({ at: "2026-12-09T11:55:00Z", pcrs: null });
		expect(
			lockedReport([
				{ kind: "locked", detail: "<b>junk</b>", at: "2026-12-09T11:55:00Z" },
			]),
		).toEqual({ at: "2026-12-09T11:55:00Z", pcrs: null });
	});

	test("no locked event, or no events, is no report", () => {
		expect(
			lockedReport([
				{ kind: "ready", detail: null, at: "2026-12-09T12:00:00Z" },
			]),
		).toBeNull();
		expect(lockedReport(null)).toBeNull();
	});

	test("each sealed PCR has a plain meaning", () => {
		expect(PCR_MEANINGS).toEqual({
			4: "boot loader or kernel image",
			7: "Secure Boot",
			8: "kernel command line",
			9: "kernel or initrd files",
		});
	});
});
