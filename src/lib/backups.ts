/**
 * The fleet backup store as the pages see it. Client safe: no server
 * imports. The worker reads the store every 10 minutes into backup_status.
 */

/** The current golden backup from `golden/current.json`, without its key or owner login. */
export interface GoldenInfo {
	sha256: string;
	/** When Home Assistant made the backup (UTC RFC 3339); absent when the CLI did not know. */
	made_at?: string | undefined;
	saved_at: string;
	/** The devvm user who saved it. */
	saved_by: string;
}

/**
 * The backup settings provisioning gives every Home Assistant
 * (backup.set-at-provisioning), in the words of Home Assistant's backup
 * settings page: a full backup (backup.weekly-full).
 */
export const BACKUP_SETTINGS =
	"Every Sunday at 02:00 Site time, keep 4. Back up Home Assistant settings, history, all add-ons and the folders Share, SSL and Local add-ons. Media is left out for size. Encrypted with the backup key.";

/**
 * How a Box gets the settings above. Home Assistant's backup settings page
 * cannot take a typed key (only websocket backup/config/update can), so a
 * Box set up there by hand would encrypt with a key that is not in Vault.
 */
export const STORE_SETUP_HINT =
	"Provisioning sets these in Home Assistant. A Box provisioned before the store gets them by a Reset: Home Assistant's backup settings page cannot take this backup key.";

/** The command that replaces the golden backup; it asks for the key and the owner login. */
export const GOLDEN_SAVE_COMMAND = "homelab fleet golden save <file>";

/** A size as people read it: "512 B", "1.5 MiB", "2.3 GiB". */
export function formatBytes(bytes: number): string {
	const units = ["B", "KiB", "MiB", "GiB", "TiB"];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit += 1;
	}
	return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${units[unit]}`;
}
