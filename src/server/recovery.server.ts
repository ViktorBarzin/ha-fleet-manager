/**
 * Show Recovery key: the key a person types at a Locked Box, from Vault
 * `secret/ha-fleet/_recovery/<slug>`, which holds one key per Service tag
 * the Site has had. Only the key of the Box's current Service tag is shown.
 * Every reveal is written to `reveals` as kind `recovery`. The caller checks
 * that the Fleet admin signed in within the last 10 minutes.
 */
import { RECOVERY_KEY_RE, SERVICE_TAG_RE, SLUG_RE } from "#/lib/fleet";
import { reveals } from "./db/schema.server";
import type { Db } from "./db.server";
import { VaultDeniedError, type VaultReader } from "./vault.server";

export type RecoveryAnswer =
	| { kind: "done"; serviceTag: string; key: string }
	/** No key for this Service tag. */
	| { kind: "none" }
	/** Vault refused the read: the web role lacks the grant. */
	| { kind: "denied" };

export async function revealRecovery(
	db: Db,
	vault: VaultReader,
	who: string,
	slug: string,
	serviceTag: string,
): Promise<RecoveryAnswer> {
	if (!SLUG_RE.test(slug)) throw new Error(`"${slug}" is not a Site`);
	if (!SERVICE_TAG_RE.test(serviceTag))
		throw new Error(`"${serviceTag}" is not a Service tag`);
	let keys: Record<string, unknown> | null;
	try {
		keys = await vault.readRecovery(slug);
	} catch (err) {
		if (err instanceof VaultDeniedError) return { kind: "denied" };
		throw err;
	}
	const key = keys?.[serviceTag];
	if (key === undefined) return { kind: "none" };
	if (typeof key !== "string" || !RECOVERY_KEY_RE.test(key))
		throw new Error(
			`the Recovery key in Vault for ${slug} is not in the expected format`,
		);
	await db.insert(reveals).values({ who, slug, kind: "recovery" });
	return { kind: "done", serviceTag, key };
}
