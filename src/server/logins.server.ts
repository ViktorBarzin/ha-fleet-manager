/**
 * Show logins: a Site's HA admin login and Installer login, from Vault
 * `secret/ha-fleet-login/<slug>` (contract 2), each with its TOTP code of
 * this moment. Every reveal is written to `reveals`. The caller checks that
 * the Fleet admin signed in within the last 10 minutes.
 */
import { z } from "zod";

import { SLUG_RE } from "#/lib/fleet";
import { reveals } from "./db/schema.server";
import type { Db } from "./db.server";
import { totp } from "./totp.server";
import type { VaultReader } from "./vault.server";

const loginSecret = z.object({
	ha_admin_username: z.string().min(1),
	ha_admin_password: z.string().min(1),
	ha_admin_totp: z.string().min(1),
	installer_username: z.string().min(1),
	installer_password: z.string().min(1),
	installer_totp: z.string().min(1),
	hostname: z.string(),
});

export interface Login {
	label: "HA admin" | "Installer";
	username: string;
	password: string;
	/** The key an authenticator app takes, for handing a login over. */
	totpSecret: string;
	code: string;
	secondsLeft: number;
}

export interface SiteLogins {
	slug: string;
	hostname: string;
	logins: Login[];
}

export async function revealLogins(
	db: Db,
	vault: VaultReader,
	who: string,
	slug: string,
	nowMs: number,
): Promise<SiteLogins | null> {
	if (!SLUG_RE.test(slug)) throw new Error(`"${slug}" is not a Site`);
	const raw = await vault.readLogin(slug);
	if (raw === null) return null;
	const secret = loginSecret.parse(raw);
	const shown: SiteLogins = {
		slug,
		hostname: secret.hostname,
		logins: [
			{
				label: "HA admin",
				username: secret.ha_admin_username,
				password: secret.ha_admin_password,
				totpSecret: secret.ha_admin_totp,
				...totp(secret.ha_admin_totp, nowMs),
			},
			{
				label: "Installer",
				username: secret.installer_username,
				password: secret.installer_password,
				totpSecret: secret.installer_totp,
				...totp(secret.installer_totp, nowMs),
			},
		],
	};
	await db.insert(reveals).values({ who, slug });
	return shown;
}
