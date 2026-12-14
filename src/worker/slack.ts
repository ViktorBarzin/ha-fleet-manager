/**
 * Slack #alerts: one message per Site whose last Run result, Release or HA
 * version changed since the last status poll, that has been offline for an
 * hour or is back after such an hour, or whose Box wrote a needs_person
 * event (status.ts storeStatus). Every text is escaped, so nothing a Box
 * reports can mention a channel or form a link.
 */
import { type SiteStatus, shortRelease } from "#/lib/fleet";
import { formatDuration } from "#/lib/guard";

/** Slack's three control characters (api.slack.com, "Escaping text"). */
export function escapeSlack(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

function shown(value: string | null | undefined): string {
	return value ? value : "none";
}

/**
 * What changed between two polls of one Site; empty for a first sight.
 * Online and offline are offlineStep's: a short drop says nothing.
 */
export function statusChanges(
	previous: SiteStatus | null,
	next: SiteStatus,
): string[] {
	if (previous === null) return [];
	const changes: string[] = [];
	const before = previous.run;
	const after = next.run;
	if (before?.result !== after?.result)
		changes.push(
			`last Run ${shown(before?.result)} -> ${shown(after?.result)}`,
		);
	if (before?.release !== after?.release)
		changes.push(
			`Release ${shown(shortRelease(before?.release))} -> ${shown(shortRelease(after?.release))}`,
		);
	if (before?.ha_version !== after?.ha_version)
		changes.push(
			`HA ${shown(before?.ha_version)} -> ${shown(after?.ha_version)}`,
		);
	return changes;
}

/** Slack says a Box is offline only once it has been offline this long. */
export const OFFLINE_ALERT_MS = 60 * 60 * 1000;

/** Since when a Box is offline, and whether Slack was told. */
export interface OfflineState {
	since: Date | null;
	alerted: boolean;
}

/**
 * One poll's step of the offline alert. The clock starts at the first poll
 * that sees the Box offline; a Box never on the VPN yet is installing and
 * has no clock. Slack hears once, after an hour offline, and hears that it
 * is back only after that.
 */
export function offlineStep(
	before: OfflineState | null,
	site: SiteStatus,
	now: Date,
): OfflineState & { change: string | null } {
	if (site.online) {
		const change =
			before?.alerted && before.since
				? `back online after ${formatDuration(now.getTime() - before.since.getTime())}`
				: null;
		return { since: null, alerted: false, change };
	}
	const since = before?.since ?? (site.last_seen !== null ? now : null);
	const alerted = before?.alerted ?? false;
	if (since === null || alerted) return { since, alerted, change: null };
	const gone = now.getTime() - since.getTime();
	if (gone < OFFLINE_ALERT_MS) return { since, alerted, change: null };
	return {
		since,
		alerted: true,
		change: `offline for ${formatDuration(gone)}`,
	};
}

export function statusMessage(slug: string, changes: string[]): string {
	return `HA fleet: ${slug}: ${changes.join("; ")}`;
}

export interface SlackDeps {
	fetch: (url: string, init?: RequestInit) => Promise<Response>;
}

/** Post `text`, escaped. False when there is no webhook or the post failed. */
export async function postSlack(
	webhookUrl: string | null,
	text: string,
	deps: SlackDeps = { fetch },
): Promise<boolean> {
	if (!webhookUrl) return false;
	try {
		const response = await deps.fetch(webhookUrl, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ text: escapeSlack(text) }),
			signal: AbortSignal.timeout(10_000),
		});
		return response.ok;
	} catch {
		return false;
	}
}
