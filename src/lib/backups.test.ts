import { expect, test } from "bun:test";

import { BACKUP_SETTINGS, formatBytes, STORE_SETUP_HINT } from "./backups";

test("golden.shown: sizes read in binary units", () => {
	expect(formatBytes(0)).toBe("0 B");
	expect(formatBytes(512)).toBe("512 B");
	expect(formatBytes(1536)).toBe("1.5 KiB");
	expect(formatBytes(10_737_418_240)).toBe("10.0 GiB");
});

test("backup.settings-shown, backup.weekly-full: the settings name every part of a full backup, and media left out", () => {
	for (const part of [
		"Every Sunday at 02:00 Site time",
		"keep 4",
		"history",
		"all add-ons",
		"Share",
		"SSL",
		"Local add-ons",
		"Media is left out",
		"backup key",
	])
		expect(BACKUP_SETTINGS).toContain(part);
});

test("backup.encrypted-per-site, backup.settings-shown: a Box from before the store gets its settings by a Reset, not by hand", () => {
	// Home Assistant's backup settings page cannot take a typed key, so a
	// hand set-up would encrypt with a key that is not in Vault.
	expect(STORE_SETUP_HINT).toContain("Reset");
	expect(STORE_SETUP_HINT).not.toContain("by hand in Home Assistant");
});
