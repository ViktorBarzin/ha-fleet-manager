/**
 * Show logins: a Site's HA admin login, Installer login and the Box's
 * console login (the `fleet` user at a keyboard on the Box), from Vault
 * `secret/ha-fleet-login/<slug>` (contract 2), each with its TOTP code of
 * this moment, and the Site's backup store login and backup key
 * (backup.settings-shown). Every reveal is written to `reveals`. The caller
 * checks that the Fleet admin signed in within the last 10 minutes.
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
	// Absent on a Site whose secret predates the console login.
	console_username: z.string().min(1).optional(),
	console_password: z.string().min(1).optional(),
	// Absent on a Site whose secret predates the backup store.
	backup_key: z.string().min(1).optional(),
	store_username: z.string().min(1).optional(),
	store_password: z.string().min(1).optional(),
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

/** The Box's own operating system login: at the console only, no TOTP. */
export interface ConsoleLogin {
	username: string;
	password: string;
}

/** What Home Assistant's backup location takes for this Site, and the key its backups are encrypted with. */
export interface StoreLogin {
	/** The webdav URL Home Assistant uses: `<store>/sites/`, with backup path `/`. */
	url: string;
	username: string;
	password: string;
	key: string;
}

export interface SiteLogins {
	slug: string;
	hostname: string;
	logins: Login[];
	console: ConsoleLogin | null;
	store: StoreLogin | null;
}

export async function revealLogins(
	db: Db,
	vault: VaultReader,
	who: string,
	slug: string,
	nowMs: number,
	/** The backup store's base URL (backupStoreUrl). */
	storeUrl: string,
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
		console:
			secret.console_username && secret.console_password
				? {
						username: secret.console_username,
						password: secret.console_password,
					}
				: null,
		store:
			secret.store_username && secret.store_password && secret.backup_key
				? {
						url: `${storeUrl}/sites/`,
						username: secret.store_username,
						password: secret.store_password,
						key: secret.backup_key,
					}
				: null,
	};
	await db.insert(reveals).values({ who, slug, kind: "login" });
	return shown;
}
