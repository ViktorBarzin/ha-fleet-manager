import { describe, expect, test } from "bun:test";

import {
	installInProgress,
	installProgress,
	PHASES,
	TOTAL_SECONDS,
} from "./progress";
import type { BootEvent } from "./stages";

const T0 = Date.parse("2026-12-11T20:00:00Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const now = (minutes: number) => new Date(T0 + minutes * 60_000);

/** Newest first, as the boot server sends them. */
function events(...list: [number, string, string?][]): BootEvent[] {
	return list
		.map(([m, kind, detail]) => ({ kind, detail: detail ?? null, at: at(m) }))
		.reverse();
}

const seconds = (id: string) => PHASES.find((p) => p.id === id)?.seconds ?? 0;
const before = (id: string) =>
	PHASES.slice(
		0,
		PHASES.findIndex((p) => p.id === id),
	).reduce((sum, p) => sum + p.seconds, 0);

describe("installProgress", () => {
	test("no bar before the Box boots the installer, and none once it is ready", () => {
		expect(installProgress(events([0, "allowed"]), now(5))).toBeNull();
		expect(
			installProgress(
				events([0, "allowed"], [1, "installer-served"], [30, "ready"]),
				now(31),
			),
		).toBeNull();
		expect(installProgress(null, now(1))).toBeNull();
	});

	test("the download has no signal: it is estimated from time and says so", () => {
		const p = installProgress(
			events([0, "allowed"], [1, "installer-served"]),
			now(2),
		);
		expect(p).toMatchObject({
			phase: "download",
			label: "Downloading the installer",
			estimated: true,
			since: at(1),
		});
		expect(p?.percent).toBe(Math.round((60 / TOTAL_SECONDS) * 100));
		expect(p?.minutesLeft).toBe(
			Math.round((TOTAL_SECONDS - before("download") - 60) / 60),
		);
	});

	test("a real stage moves the bar, and the time left counts what remains", () => {
		const p = installProgress(
			events(
				[0, "allowed"],
				[1, "installer-served"],
				[4, "installer-started"],
				[5, "install-stage", "preparing"],
				[6, "install-stage", "installing-system"],
			),
			now(7),
		);
		expect(p).toMatchObject({
			phase: "installing-system",
			label: "Installing Ubuntu",
			estimated: false,
			since: at(6),
		});
		expect(p?.percent).toBe(
			Math.round(((before("installing-system") + 60) / TOTAL_SECONDS) * 100),
		);
		const left = TOTAL_SECONDS - before("installing-system") - 60;
		expect(p?.minutesLeft).toBe(Math.round(left / 60));
	});

	test("each role of the first configuration has its own label", () => {
		const p = installProgress(
			events(
				[1, "installer-served"],
				[15, "claimed"],
				[16, "local-boot", "claimed"],
				[18, "configuring", "base"],
				[21, "configuring", "haos"],
			),
			now(22),
		);
		expect(p).toMatchObject({
			phase: "haos",
			label: "Installing Home Assistant",
			estimated: false,
		});
	});

	test("an overdue stage holds below its end and keeps a minute left", () => {
		const p = installProgress(
			events(
				[1, "installer-served"],
				[15, "claimed"],
				[16, "local-boot"],
				[18, "configuring", "ha_bootstrap"],
			),
			now(60),
		);
		const cap = Math.round(
			((before("ha_bootstrap") + seconds("ha_bootstrap") * 0.95) /
				TOTAL_SECONDS) *
				100,
		);
		expect(p?.percent).toBe(cap);
		expect(p?.minutesLeft).toBe(1);
		expect(p?.slow).toBe(true);
	});

	test("an early stage reported late never moves the bar back", () => {
		const p = installProgress(
			events(
				[1, "installer-served"],
				[5, "install-stage", "installing-system"],
				[6, "install-stage", "preparing"],
			),
			now(7),
		);
		expect(p?.phase).toBe("installing-system");
		expect(p?.since).toBe(at(5));
	});

	test("a new boot of the installer starts the bar again", () => {
		const p = installProgress(
			events(
				[1, "installer-served"],
				[5, "install-stage", "finishing"],
				[9, "installer-served"],
			),
			now(10),
		);
		expect(p?.phase).toBe("download");
	});

	test("a failure ends the bar: the timeline shows the cause", () => {
		expect(
			installProgress(
				events([1, "installer-served"], [9, "install-failed", "x"]),
				now(10),
			),
		).toBeNull();
		expect(
			installProgress(
				events([1, "installer-served"], [15, "claimed"], [30, "failed", "x"]),
				now(31),
			),
		).toBeNull();
	});
});

describe("installInProgress", () => {
	test("is true from the installer's boot until ready or a failure", () => {
		expect(installInProgress(events([0, "allowed"]))).toBe(false);
		expect(installInProgress(events([0, "installer-served"]))).toBe(true);
		expect(
			installInProgress(events([0, "installer-served"], [1, "ready"])),
		).toBe(false);
	});
});

test("the phases add up to the baseline install of about 30 minutes", () => {
	expect(TOTAL_SECONDS / 60).toBeGreaterThan(27);
	expect(TOTAL_SECONDS / 60).toBeLessThan(33);
});
