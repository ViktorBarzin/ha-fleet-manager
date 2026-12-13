/**
 * A Box's Reset as the Site page shows it (reset.reports), from the newest
 * reset Request and the Box's history. Client safe: no server imports.
 *
 * The Box writes one event per step (data-model.md, "Box events"); they
 * reach the fleet manager with the worker's status poll. A Reset started
 * from Home Assistant has no Request, only its events.
 */
import type { RequestState } from "./fleet";

/** The Box event kinds a Reset and the provisioning after it write. */
export const RESET_EVENT_KINDS = [
	"reset_started",
	"reset_backup",
	"reset_no_backup",
	"reset_wiped",
	"golden_skipped",
	"provisioned",
	"provision_failed",
] as const;

/** One Box event, as the history stores it. */
export interface ResetEvent {
	/** Follows the Box's own order. */
	id: number;
	/** By the Box's clock. */
	at: string;
	/** When the worker stored it, by the fleet manager's clock. */
	receivedAt: string;
	kind: string;
	fields: Record<string, string>;
}

/** The newest reset Request of the Site. */
export interface ResetRequest {
	state: RequestState;
	createdAt: string;
	startedAt: string | null;
	finishedAt: string | null;
	output: string;
}

export interface ResetStep {
	kind: (typeof RESET_EVENT_KINDS)[number];
	label: string;
	at: string;
	/** A reason, a backup's name, or where Home Assistant was provisioned from. */
	detail: string | null;
}

export type ResetPhase =
	| "queued"
	| "running"
	| "stalled"
	| "provisioned"
	| "provision_failed"
	| "failed";

export interface ResetView {
	phase: ResetPhase;
	/** True while a Reset is queued or under way: no second one is asked. */
	running: boolean;
	/** True while the Request waits in the queue: it can be cancelled. */
	withdrawable: boolean;
	/** Who started the Reset the steps belong to. */
	by: "fleet-manager" | "home-assistant" | null;
	/** Oldest first. */
	steps: ResetStep[];
	/** Why the newest Request started no Reset. */
	note: string | null;
}

/** The Reset phases the Site page shows above its tabs. */
export type ResetAboveTabs = Extract<
	ResetPhase,
	"queued" | "running" | "stalled" | "provision_failed"
>;

/**
 * Whether the Site page shows the last Reset above its tabs, and as what
 * (page.reset-above-tabs): while it is queued or runs, when it failed to
 * provision, and when it gave no result until a good apply came after its
 * last step. A Reset that never started touched nothing, so it stays in
 * Settings.
 */
export function resetAboveTabs(
	view: ResetView | null,
	lastGoodApplyAt: string | null,
): ResetAboveTabs | null {
	if (view === null) return null;
	if (view.phase === "queued" || view.phase === "running") return view.phase;
	if (view.phase === "provision_failed") return view.phase;
	if (view.phase !== "stalled") return null;
	const newest = view.steps.at(-1)?.at;
	if (newest === undefined) return null;
	return lastGoodApplyAt !== null &&
		Date.parse(lastGoodApplyAt) > Date.parse(newest)
		? null
		: "stalled";
}

/**
 * A Reset whose Box has been online this long since its last step, with no
 * provisioned or provision_failed, ended without saying so.
 */
export const STALL_MS = 90 * 60 * 1000;
export const ALREADY_RUNNING = "A Reset is already running.";
export const NO_RESULT =
	"No result reported: the Box has been online for 90 minutes since the Reset's last step. Read the Box's history, then press Reset again if it is still needed.";

function shortSha(sha: string): string {
	return sha.slice(0, 12);
}

function step(event: ResetEvent): ResetStep | null {
	const at = event.at;
	const reason = event.fields.reason ?? null;
	switch (event.kind) {
		case "reset_started":
			return { kind: event.kind, label: "Started", at, detail: null };
		case "reset_backup":
			return {
				kind: event.kind,
				label: "Backup made",
				at,
				detail: event.fields.name ?? null,
			};
		case "reset_no_backup":
			return { kind: event.kind, label: "No backup", at, detail: reason };
		case "reset_wiped":
			return { kind: event.kind, label: "Wiped", at, detail: null };
		case "golden_skipped":
			return {
				kind: event.kind,
				label: "Golden backup not used",
				at,
				detail: reason,
			};
		case "provisioned": {
			const sha = event.fields.golden_sha256;
			return {
				kind: event.kind,
				label: "Provisioned",
				at,
				detail: sha
					? `from golden backup ${shortSha(sha)}`
					: "from a fresh Home Assistant",
			};
		}
		case "provision_failed":
			return {
				kind: event.kind,
				label: "Provision failed",
				at,
				detail: reason,
			};
		default:
			return null;
	}
}

/** The last line of a failed Request's output that says something. */
function lastLine(output: string): string {
	const lines = output
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "" && !/^exit code -?\d+$/.test(line));
	return lines.at(-1) ?? "The Reset Request failed.";
}

/**
 * The Reset to show, or null when the Site has none. `events` are the
 * Box's events, newest first. `onlineSince` is when the Box was last seen
 * coming online, or null while it is offline or unknown. Times are
 * compared on the fleet manager's clock (`receivedAt`, the Request's
 * times), so a Box clock that is off changes nothing.
 */
export function resetView(
	request: ResetRequest | null,
	events: readonly ResetEvent[],
	now: Date,
	onlineSince: string | null,
): ResetView | null {
	const startIndex = events.findIndex((e) => e.kind === "reset_started");
	const started = events[startIndex] ?? null;
	const steps: ResetStep[] = [];
	let terminal: ResetPhase | null = null;
	let by: ResetView["by"] = null;
	if (started) {
		const after = events.slice(0, startIndex + 1).reverse();
		for (const event of after) {
			const s = step(event);
			if (s === null) continue;
			steps.push(s);
			if (event.kind === "provisioned") terminal = "provisioned";
			if (event.kind === "provision_failed") terminal = "provision_failed";
		}
		const who = started.fields.by;
		by = who === "fleet-manager" || who === "home-assistant" ? who : null;
	}
	// Online for STALL_MS since `iso` and since it last came online.
	const silentSince = (iso: string) =>
		onlineSince !== null &&
		now.getTime() - Math.max(Date.parse(iso), Date.parse(onlineSince)) >
			STALL_MS;
	const view = (
		phase: ResetPhase,
		rest: Partial<Omit<ResetView, "phase">> = {},
	): ResetView => ({
		phase,
		running: phase === "queued" || phase === "running",
		withdrawable: false,
		by: null,
		steps: [],
		note: null,
		...rest,
	});
	// The Box writes reset_started only after the CLI asked for the Reset.
	const requestIsNewer =
		request !== null &&
		(started === null ||
			Date.parse(started.receivedAt) <
				Date.parse(request.startedAt ?? request.createdAt));

	if (request !== null && requestIsNewer) {
		if (request.state === "queued" || request.state === "running")
			return view("queued", { withdrawable: request.state === "queued" });
		if (request.state === "done")
			return silentSince(request.finishedAt ?? request.createdAt)
				? view("stalled", { note: NO_RESULT })
				: view("queued");
		if (/reset already running/i.test(request.output)) {
			// The Reset that refused it is the one to show.
			const busy =
				started !== null &&
				terminal === null &&
				!silentSince(events[0]?.receivedAt ?? started.receivedAt);
			return busy
				? view("running", { by, steps, note: ALREADY_RUNNING })
				: view("failed", { note: ALREADY_RUNNING });
		}
		return view("failed", { note: lastLine(request.output) });
	}
	if (started === null) return null;
	if (terminal !== null) return view(terminal, { by, steps });
	const lastNews = events[0]?.receivedAt ?? started.receivedAt;
	return silentSince(lastNews)
		? view("stalled", { by, steps, note: NO_RESULT })
		: view("running", { by, steps });
}
