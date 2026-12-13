/**
 * Where a Site is on its way from a name to a Live Box, from what the app
 * already knows: its plan, its last Enroll Request, the boot server's entry
 * and events for its Service tag, and the worker's last status poll.
 * Client safe: no server imports.
 */
import type { RequestState, SiteStatus } from "./fleet";

/** One boot server entry (GET /api/admin/entries), the fields a Stage needs. */
export interface BootEntry {
	serial: string;
	slug: string;
	state: "allowed" | "claimed" | "ready" | "failed";
	expires_at: string;
	created_at: string;
	last_seen_at: string | null;
	claimed_at: string | null;
	ready_at: string | null;
	/** When the Box sent a Locked report; absent from an older boot server. */
	locked_at?: string | null;
}

export interface BootEvent {
	kind: string;
	detail: string | null;
	at: string;
}

export interface StageInput {
	now: Date;
	plan: { slug: string; serviceTag: string | null; createdAt: string } | null;
	/** The Site's newest Enroll Request: its state and when it last moved. */
	enroll: { state: RequestState; at: string } | null;
	entry: BootEntry | null;
	/** The latest Enrollment's events, newest first; null on the Fleet list. */
	events: BootEvent[] | null;
	status: SiteStatus | null;
	/** When the worker polled `status`; null without a status. */
	polledAt: string | null;
}

export const STEPS = [
	{ id: "tag", label: "Service tag" },
	{ id: "enrolled", label: "Enrolled" },
	{ id: "booted", label: "Booted from the stick" },
	{ id: "installed", label: "Installed" },
	{ id: "configured", label: "Configured" },
	{ id: "live", label: "Live" },
] as const;
export type StepId = (typeof STEPS)[number]["id"];

export interface Step {
	id: StepId;
	label: string;
	done: boolean;
	at: string | null;
}

export type StageState = "waiting" | "working" | "problem" | "done";

export interface Stage {
	/** The first step not done yet, or "live" once every step is. */
	step: StepId;
	state: StageState;
	title: string;
	detail: string;
	/** Since when the Site is in this Stage, when the app knows it. */
	since: string | null;
	/** A failure's log from the Box, after its first line (the detail). */
	log: string | null;
	/** The TPM refused to unlock the disk: a person must type the Recovery key. */
	locked: boolean;
	/** The Box does not answer on the VPN, and nothing else is wrong first. */
	offline: boolean;
	steps: Step[];
}

/** What each PCR the Boot chain is sealed to covers, in plain words. */
export const PCR_MEANINGS: Record<number, string> = {
	4: "boot loader or kernel image",
	7: "Secure Boot",
	8: "kernel command line",
	9: "kernel or initrd files",
};

export interface LockedReport {
	at: string;
	/** The PCRs that changed; null when the Box could not tell. */
	pcrs: number[] | null;
}

/** The newest Locked report in the events (newest first): `PCR 4, 9` or `PCR unknown`. */
export function lockedReport(events: BootEvent[] | null): LockedReport | null {
	const event = events?.find((e) => e.kind === "locked");
	if (!event) return null;
	const match = /^PCR (\d{1,2}(?:, \d{1,2})*)$/.exec(event.detail ?? "");
	const pcrs = match?.[1]?.split(", ").map(Number) ?? null;
	return { at: event.at, pcrs };
}

/**
 * Locked: the boot server has a Locked report, and no status poll since
 * then has seen the Box online.
 */
function isLocked(
	entry: BootEntry | null,
	status: SiteStatus | null,
	polledAt: string | null,
): boolean {
	const lockedAt = entry?.locked_at;
	if (!lockedAt) return false;
	const seenSince =
		status?.online === true &&
		polledAt !== null &&
		Date.parse(polledAt) > Date.parse(lockedAt);
	return !seenSince;
}

/** A cause from the Box: its first line, and the rest as the log. */
function cause(text: string): { detail: string; log: string | null } {
	const [first = "", ...rest] = text.split("\n");
	const log = rest.join("\n").trim();
	return { detail: first.trim(), log: log || null };
}

/** The install-failed event of the latest boot of the installer, if any. */
function installFailure(events: BootEvent[] | null): BootEvent | null {
	for (const e of events ?? []) {
		if (e.kind === "install-failed") return e;
		if (e.kind === "installer-served") return null;
	}
	return null;
}

/** The first time `kind` happened: events come newest first. */
function eventAt(events: BootEvent[] | null, kind: string): string | null {
	return events?.filter((e) => e.kind === kind).at(-1)?.at ?? null;
}

export function siteStage(input: StageInput): Stage {
	const { now, plan, enroll, entry, events, status, polledAt } = input;
	const locked = isLocked(entry, status, polledAt);
	// A status means the fleet has the Site; with a Run (an apply), its install is behind it.
	const installedBefore = status?.run != null;
	const live = status?.online === true && status.run?.result === "ok";

	const enrolledAt = eventAt(events, "allowed") ?? entry?.created_at ?? null;
	const bootedAt = eventAt(events, "installer-served");
	const installedAt = entry?.claimed_at ?? eventAt(events, "claimed");
	const configuredAt = entry?.ready_at ?? eventAt(events, "ready");

	const done: Record<StepId, boolean> = {
		tag: Boolean(plan?.serviceTag) || entry !== null || status !== null,
		enrolled: entry !== null || status !== null || enroll?.state === "done",
		booted:
			installedBefore ||
			bootedAt !== null ||
			entry?.last_seen_at != null ||
			entry?.state === "claimed" ||
			entry?.state === "ready" ||
			entry?.state === "failed",
		installed:
			installedBefore ||
			installedAt !== null ||
			entry?.state === "claimed" ||
			entry?.state === "ready" ||
			entry?.state === "failed",
		configured: installedBefore || entry?.state === "ready",
		live: installedBefore || live,
	};
	const at: Record<StepId, string | null> = {
		tag: null,
		enrolled: enrolledAt,
		booted: bootedAt,
		installed: installedAt,
		configured: configuredAt,
		live: null,
	};
	const steps = STEPS.map(({ id, label }) => ({
		id,
		label,
		done: done[id],
		at: at[id],
	}));
	const step = steps.find((s) => !s.done)?.id ?? "live";
	const of = (
		state: StageState,
		title: string,
		detail: string,
		since: string | null,
		log: string | null = null,
		offline = false,
	): Stage => ({
		step,
		state,
		title,
		detail,
		since,
		log,
		locked,
		offline,
		steps,
	});

	if (!done.tag)
		return of(
			"waiting",
			"Waiting for the Service tag",
			"Ask the Installer for a photo of the label on the Box, then enter its Service tag.",
			plan?.createdAt ?? null,
		);
	if (!done.enrolled) {
		if (enroll?.state === "failed")
			return of(
				"problem",
				"Enroll failed",
				"Read its output under Requests below, fix the cause and enroll again.",
				enroll.at,
			);
		return of(
			"working",
			"Enrolling",
			"The worker makes the tunnel, the VPN key and the boot entry. This takes about 2 minutes.",
			enroll?.at ?? null,
		);
	}
	if (locked)
		return of(
			"problem",
			"Locked",
			"The Box's disk did not unlock by itself, because its Boot chain changed. Reveal the Recovery key and give it to the person at the Box.",
			entry?.locked_at ?? null,
		);
	if (entry?.state === "failed") {
		const failed = events?.find((e) => e.kind === "failed");
		const why = cause(
			failed?.detail ||
				"The Box reported a failure. Its events have the reason.",
		);
		return of(
			"problem",
			"The configuration failed",
			why.detail,
			failed?.at ?? entry.last_seen_at,
			why.log,
		);
	}
	if (!done.booted) {
		if (entry !== null && new Date(entry.expires_at) <= now)
			return of(
				"problem",
				"The install window ended",
				"The Box did not boot in time. Enroll the Site again to open a new window.",
				entry.expires_at,
			);
		return of(
			"waiting",
			"Waiting for the Box to boot from the stick",
			"The Installer sets the BIOS, plugs in the stick, the network cable and power, and turns the Box on.",
			enrolledAt,
		);
	}
	const installFailed = done.installed ? null : installFailure(events);
	if (installFailed) {
		const why = cause(
			installFailed.detail || "The installer reported a failure.",
		);
		return of(
			"problem",
			"The install failed",
			why.detail,
			installFailed.at,
			why.log,
		);
	}
	if (!done.installed)
		return of(
			"working",
			"Installing",
			"Ubuntu and Home Assistant install by themselves. On the test Box this took 12 to 24 minutes.",
			bootedAt ?? entry?.last_seen_at ?? null,
		);
	if (!done.configured)
		return of(
			"working",
			"First boot and configuration",
			"The Box boots from its disk and applies the fleet configuration. On the test Box this took about 12 minutes.",
			installedAt,
		);
	if (!live && !installedBefore)
		return of(
			"working",
			"Joining the VPN",
			"The Box is configured. Its status shows here after the next poll, within 10 minutes.",
			configuredAt,
		);
	if (status !== null && !status.online)
		return of(
			"problem",
			"Offline",
			"The Box does not answer on the VPN. Check its power and network cable.",
			status.last_seen,
			null,
			true,
		);
	if (status?.run?.result === "failed")
		return of(
			"problem",
			"The last apply failed",
			"Apply the config again to see why: its output shows in History.",
			status.run.finished_at,
		);
	return of(
		"done",
		"Live",
		"The Box is online and its last apply was good.",
		status?.run?.finished_at ?? null,
	);
}
