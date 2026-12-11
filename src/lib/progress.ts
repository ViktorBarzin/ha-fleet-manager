/**
 * The install progress bar of one Box, from the boot server's events of its
 * latest Enrollment. Each phase starts at a real signal from the Box, except
 * the download of the installer, which has none: the initramfs fetches the
 * ISO into RAM before anything can report. Within a phase the bar moves with
 * time against the phase's usual length. Client safe: no server imports.
 *
 * Signals (fleet-boot events):
 *   installer-served          iPXE got the installer            -> download (estimate)
 *   installer-started         the live system fetched its seed   -> starting
 *   install-stage <stage>     the installer's reporting webhook  -> preparing ... finishing
 *   claimed                   the install claimed the bundle     -> restart
 *   local-boot                the Box booted its disk            -> waiting
 *   configuring <role>        fleet-pull's first run, per role   -> that role
 *   ready / failed / install-failed end the bar.
 */
import type { BootEvent } from "./stages";

export interface Phase {
	id: string;
	label: string;
	/** The usual length, from the test Box and ha1 on 2026-12-11. */
	seconds: number;
	/** The event kind (and detail) that starts it. */
	starts: { kind: string; detail?: string };
}

const install = (
	id: string,
	label: string,
	seconds: number,
	kind: string,
	detail?: string,
): Phase => ({ id, label, seconds, starts: { kind, detail } });

const role = (id: string, label: string, seconds: number): Phase =>
	install(id, label, seconds, "configuring", id);

/** In order. About 16 minutes to install and 14 to configure. */
export const PHASES: readonly Phase[] = [
	install("download", "Downloading the installer", 210, "installer-served"),
	install("starting", "Starting the installer", 60, "installer-started"),
	install(
		"preparing",
		"Preparing the install",
		60,
		"install-stage",
		"preparing",
	),
	install(
		"partitioning",
		"Partitioning the disk",
		30,
		"install-stage",
		"partitioning",
	),
	install(
		"installing-system",
		"Installing Ubuntu",
		360,
		"install-stage",
		"installing-system",
	),
	install(
		"installing-packages",
		"Installing packages",
		120,
		"install-stage",
		"installing-packages",
	),
	install(
		"finishing",
		"Finishing the install",
		150,
		"install-stage",
		"finishing",
	),
	install("restart", "Restarting from the disk", 60, "claimed"),
	install("waiting", "Starting the configuration", 90, "local-boot"),
	role("base", "Installing the base packages", 150),
	role("network", "Setting up the network", 20),
	role("firewall", "Setting up the firewall", 10),
	role("bootorder", "Setting the boot order", 5),
	role("tailscale", "Joining the VPN", 45),
	role("kvm", "Setting up the virtual machine host", 15),
	role("haos", "Installing Home Assistant", 150),
	role("cloudflared", "Connecting the tunnel", 40),
	role("admin_proxy", "Setting up admin access", 10),
	role("ha_bootstrap", "Creating the Home Assistant logins", 240),
];

export const TOTAL_SECONDS = PHASES.reduce((sum, p) => sum + p.seconds, 0);

const ENDS = new Set(["ready", "failed", "install-failed"]);

export interface InstallProgress {
	phase: string;
	label: string;
	/** 0 to 99. */
	percent: number;
	minutesLeft: number;
	/** True while the phase has no signal of its own, so time drives it. */
	estimated: boolean;
	/** The phase took half again its usual length. */
	slow: boolean;
	/** When the current phase started. */
	since: string;
}

function phaseOf(event: BootEvent): number {
	return PHASES.findIndex(
		(p) =>
			p.starts.kind === event.kind &&
			(p.starts.detail === undefined || p.starts.detail === event.detail),
	);
}

/** The events of the latest boot of the installer, oldest first; null before one. */
function sinceInstallerBoot(events: BootEvent[] | null): BootEvent[] | null {
	if (!events) return null;
	const start = events.findIndex((e) => e.kind === "installer-served");
	if (start === -1) return null;
	return events.slice(0, start + 1).reverse();
}

/** True from the installer's boot until ready or a failure: the page polls faster. */
export function installInProgress(events: BootEvent[] | null): boolean {
	const run = sinceInstallerBoot(events);
	return run !== null && !run.some((e) => ENDS.has(e.kind));
}

export function installProgress(
	events: BootEvent[] | null,
	now: Date,
): InstallProgress | null {
	const run = sinceInstallerBoot(events);
	if (run === null || run.some((e) => ENDS.has(e.kind))) return null;
	let index = 0;
	let since = run[0]?.at ?? now.toISOString();
	for (const event of run) {
		const i = phaseOf(event);
		if (i > index) {
			index = i;
			since = event.at;
		}
	}
	const phase = PHASES[index] ?? PHASES[0];
	if (!phase) return null;
	const done = PHASES.slice(0, index).reduce((sum, p) => sum + p.seconds, 0);
	const after = TOTAL_SECONDS - done - phase.seconds;
	const elapsed = Math.max(0, (now.getTime() - Date.parse(since)) / 1000);
	const inPhase = Math.min(elapsed, phase.seconds * 0.95);
	const left = Math.max(phase.seconds - elapsed, 30) + after;
	return {
		phase: phase.id,
		label: phase.label,
		percent: Math.min(99, Math.round(((done + inPhase) / TOTAL_SECONDS) * 100)),
		minutesLeft: Math.max(1, Math.round(left / 60)),
		estimated: phase.id === "download",
		slow: elapsed > phase.seconds * 1.5,
		since,
	};
}
