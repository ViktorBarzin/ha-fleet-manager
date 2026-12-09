/**
 * Slack #alerts: one message per Site whose last Run result, Release, online
 * state or HA version changed since the last status poll. Every text is
 * escaped, so nothing a Box reports can mention a channel or form a link.
 */
import { type SiteStatus, shortRelease } from "#/lib/fleet";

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

/** What changed between two polls of one Site; empty for a first sight. */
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
	if (previous.online !== next.online)
		changes.push(next.online ? "offline -> online" : "online -> offline");
	if (before?.ha_version !== after?.ha_version)
		changes.push(
			`HA ${shown(before?.ha_version)} -> ${shown(after?.ha_version)}`,
		);
	return changes;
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
