/**
 * The hardware profiles, read from the fleet repo on Forgejo (public, no
 * token) and kept in memory for a few minutes. A failed read is not kept, so
 * the next page load asks again.
 */
import {
	notLoadedMessage,
	type ProfileList,
	parseProfileList,
	profileRefusal,
} from "#/lib/profiles";
import type { ProfileSettings } from "./env.server";

export interface ProfileSource {
	list(): Promise<ProfileList>;
}

async function fetchProfiles(url: string): Promise<ProfileList> {
	try {
		const response = await fetch(url, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(5_000),
		});
		if (!response.ok)
			return { ok: false, reason: `Forgejo answered HTTP ${response.status}` };
		const profiles = parseProfileList(await response.json());
		if (profiles === null)
			return { ok: false, reason: "Forgejo answered something else" };
		if (profiles.length === 0)
			return { ok: false, reason: "the fleet repo has no profiles" };
		return { ok: true, profiles };
	} catch (err) {
		return { ok: false, reason: `Forgejo did not answer: ${String(err)}` };
	}
}

export function profileSource(
	settings: ProfileSettings,
	now: () => number = Date.now,
): ProfileSource {
	let kept: { at: number; profiles: string[] } | null = null;
	return {
		async list() {
			if (kept !== null && now() - kept.at < settings.cacheMs)
				return { ok: true, profiles: kept.profiles };
			const result = await fetchProfiles(settings.url);
			if (result.ok) kept = { at: now(), profiles: result.profiles };
			return result;
		},
	};
}

/** Throws unless the fleet repo has `profile`; while the list cannot be loaded, every profile is refused. */
export async function checkProfile(
	source: ProfileSource,
	profile: string,
): Promise<void> {
	const result = await source.list();
	if (!result.ok) throw new Error(notLoadedMessage(result.reason));
	const refused = profileRefusal(profile, result.profiles);
	if (refused !== null) throw new Error(refused);
}
