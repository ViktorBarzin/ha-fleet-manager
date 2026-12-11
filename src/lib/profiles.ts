/**
 * The hardware profiles a Box can be enrolled with: the `.yml` files under
 * profiles/ in the fleet repo (ha-fleet/fleet, branch main). The server lists
 * them (profiles.server.ts); the pages offer only those. Client safe.
 */
import { z } from "zod";

import { PROFILE_RE } from "./fleet";

/** The real hardware; the forms start on it when it is listed. */
export const PREFERRED_PROFILE = "wyse-5070";

/** The profile list as the pages get it: the names, or why there are none. */
export type ProfileList =
	| { ok: true; profiles: string[] }
	| { ok: false; reason: string };

const listing = z.array(z.object({ name: z.string(), type: z.string() }));

/**
 * Forgejo's contents listing of profiles/ as profile names: each `.yml`
 * file without the extension, sorted. Null when the body is not a listing.
 */
export function parseProfileList(body: unknown): string[] | null {
	const parsed = listing.safeParse(body);
	if (!parsed.success) return null;
	return parsed.data
		.filter((item) => item.type === "file" && item.name.endsWith(".yml"))
		.map((item) => item.name.slice(0, -".yml".length))
		.filter((name) => PROFILE_RE.test(name))
		.sort();
}

/**
 * The profile a form starts on: `current` while it is listed, else
 * wyse-5070 when listed, else the first. Empty for an empty list.
 */
export function preselectProfile(
	profiles: readonly string[],
	current: string | null = null,
): string {
	if (current !== null && profiles.includes(current)) return current;
	if (profiles.includes(PREFERRED_PROFILE)) return PREFERRED_PROFILE;
	return profiles[0] ?? "";
}

/** Why a profile cannot be used, or null when the fleet repo has it. */
export function profileRefusal(
	profile: string,
	profiles: readonly string[],
): string | null {
	if (profiles.includes(profile)) return null;
	return `Profile "${profile}" is not in the fleet repo. Pick one of: ${profiles.join(", ")}.`;
}

/** The line a page shows when the list could not be loaded. */
export function notLoadedMessage(reason: string): string {
	return `The profile list could not be loaded: ${reason}.`;
}
