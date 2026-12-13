import { expect, test } from "@playwright/test";

import { app } from "../src/app.config";
import {
	addUser,
	call,
	collectErrors,
	openRarelyNeeded,
	seedBackupStatus,
	seedEvents,
	seedSite,
	shot,
	signedInPage,
	storedRequests,
} from "./fixtures";

let who = "";
let n = 0;
test.beforeEach(async () => {
	await call("/reset");
	n += 1;
	who = `reset-${n}-${Date.now()}@example.com`;
	await addUser(who, [app.adminsGroup]);
});

const minutesAgo = (m: number) =>
	new Date(Date.now() - m * 60_000).toISOString();
const SHA = "0123456789abcdef".repeat(4);

test("reset.fleet-manager, page.reset-above-tabs: Reset asks for the slug before it queues one Request, then shows it queued above the tabs", async ({
	browser,
}) => {
	await seedSite({ slug: "sim1" });
	const page = await signedInPage(browser, who, "/sites/sim1?tab=settings");
	await openRarelyNeeded(page);
	const errors = collectErrors(page);
	await page.getByRole("button", { name: "Reset", exact: true }).click();
	const dialog = page.getByRole("alertdialog");
	await expect(dialog).toContainText("Reset sim1?");
	const confirm = dialog.getByRole("button", { name: "Reset sim1" });
	await expect(confirm).toBeDisabled();
	await dialog.getByLabel("Type the slug to confirm the Reset").fill("sim");
	await expect(confirm).toBeDisabled();
	await shot(page, "reset-dialog");
	await dialog.getByRole("button", { name: "Cancel" }).click();
	await expect(dialog).toBeHidden();
	expect(await storedRequests()).toEqual([]);

	await page.getByRole("button", { name: "Reset", exact: true }).click();
	await page
		.getByRole("alertdialog")
		.getByLabel("Type the slug to confirm the Reset")
		.fill("sim1");
	await page
		.getByRole("alertdialog")
		.getByRole("button", { name: "Reset sim1" })
		.click();
	await expect(page.getByRole("alertdialog")).toBeHidden();
	await expect(page.getByTestId("reset-phase")).toHaveText("Queued");
	// reset.one-at-a-time: no second Reset while one is queued.
	await expect(
		page.getByRole("button", { name: "Reset", exact: true }),
	).toBeDisabled();
	await shot(page, "reset-queued");
	// page.reset-above-tabs: Overview shows the queued Reset too, and the header says so.
	await page
		.getByTestId("site-tabs")
		.getByRole("link", { name: "Overview" })
		.click();
	await expect(page.getByTestId("reset-phase")).toHaveText("Queued");
	await expect(
		page.getByTestId("site-header").getByTestId("stage-title"),
	).toHaveText("Reset queued");
	await expect(page.getByTestId("all-well")).toHaveCount(0);
	expect(await storedRequests()).toEqual([
		{
			kind: "reset",
			slug: "sim1",
			args: {},
			requested_by: who,
			state: "queued",
		},
	]);
	expect(errors).toEqual([]);
});

test("reset.fleet-manager: a Reset of an offline Box says it waits for the Box", async ({
	browser,
}) => {
	await seedSite({ slug: "sim1", online: false });
	const page = await signedInPage(browser, who, "/sites/sim1?tab=settings");
	await openRarelyNeeded(page);
	await page.getByRole("button", { name: "Reset", exact: true }).click();
	await page
		.getByRole("alertdialog")
		.getByLabel("Type the slug to confirm the Reset")
		.fill("sim1");
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("reset-state")).toContainText(
		"Waiting for the Box to come online",
	);
});

test("reset.reports, reset.backup-first: the steps from the Box's history, with why no backup was made", async ({
	browser,
}) => {
	await seedSite({ slug: "sim1" });
	await seedEvents("sim1", [
		{
			at: minutesAgo(50),
			kind: "reset_started",
			message: "A Reset started.",
			clock_set: true,
			fields: { by: "home-assistant" },
		},
		{
			at: minutesAgo(35),
			kind: "reset_no_backup",
			message: "No pre-Reset backup was made.",
			clock_set: true,
			fields: { reason: "Home Assistant did not answer" },
		},
		{
			at: minutesAgo(34),
			kind: "reset_wiped",
			message: "Home Assistant was wiped.",
			clock_set: true,
		},
		{
			at: minutesAgo(5),
			kind: "provisioned",
			message: "Home Assistant is provisioned.",
			clock_set: true,
			fields: { golden_sha256: SHA },
		},
	]);
	const page = await signedInPage(browser, who, "/sites/sim1?tab=settings");
	await openRarelyNeeded(page);
	const errors = collectErrors(page);
	const state = page.getByTestId("reset-state");
	await expect(page.getByTestId("reset-phase")).toHaveText("Provisioned");
	await expect(state).toContainText("started from Home Assistant");
	await expect(state).toContainText("No backup");
	await expect(state).toContainText("Home Assistant did not answer");
	await expect(state).toContainText("Wiped");
	await expect(state).toContainText("from golden backup 0123456789ab");
	await expect(
		page.getByRole("button", { name: "Reset", exact: true }),
	).toBeEnabled();
	await shot(page, "reset-steps");
	expect(errors).toEqual([]);
});

test("reset.fleet-manager: a Reset that waits for an offline Box can be cancelled", async ({
	browser,
}) => {
	await seedSite({ slug: "sim1", online: false });
	const page = await signedInPage(browser, who, "/sites/sim1?tab=settings");
	await openRarelyNeeded(page);
	const errors = collectErrors(page);
	await page.getByRole("button", { name: "Reset", exact: true }).click();
	await page
		.getByRole("alertdialog")
		.getByLabel("Type the slug to confirm the Reset")
		.fill("sim1");
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("reset-phase")).toHaveText("Queued");
	await page.getByRole("button", { name: "Cancel the Reset" }).click();
	await expect(page.getByTestId("reset-note")).toHaveText(
		`Cancelled by ${who}.`,
	);
	await expect(
		page.getByRole("button", { name: "Reset", exact: true }),
	).toBeEnabled();
	await expect(
		page.getByRole("button", { name: "Cancel the Reset" }),
	).toBeHidden();
	await shot(page, "reset-cancelled");
	expect((await storedRequests()).map((r) => r.state)).toEqual(["failed"]);
	expect(errors).toEqual([]);
});

test("reset.reports: a Reset whose Box has been online 90 minutes since its last step reports no result, and Reset can be pressed again", async ({
	browser,
}) => {
	await seedSite({ slug: "sim1", changedAt: minutesAgo(6 * 60) });
	await seedEvents("sim1", [
		{
			at: minutesAgo(5 * 60),
			kind: "reset_started",
			message: "A Reset started.",
			clock_set: true,
			fields: { by: "home-assistant" },
			received_at: minutesAgo(5 * 60),
		},
		{
			at: minutesAgo(4 * 60),
			kind: "reset_wiped",
			message: "Home Assistant was wiped.",
			clock_set: true,
			received_at: minutesAgo(4 * 60),
		},
	]);
	const page = await signedInPage(browser, who, "/sites/sim1?tab=settings");
	await openRarelyNeeded(page);
	const errors = collectErrors(page);
	await expect(page.getByTestId("reset-phase")).toHaveText(
		"No result reported",
	);
	await expect(page.getByTestId("reset-note")).toContainText(
		"No result reported: the Box has been online for 90 minutes",
	);
	await expect(page.getByTestId("reset-state")).toContainText("Wiped");
	await expect(
		page.getByRole("button", { name: "Reset", exact: true }),
	).toBeEnabled();
	await shot(page, "reset-stalled");
	expect(errors).toEqual([]);
});

test("config.failure-shown: History shows why the export failed and why the golden backup was not used", async ({
	browser,
}) => {
	await seedSite({ slug: "sim1" });
	await seedEvents("sim1", [
		{
			at: minutesAgo(120),
			kind: "golden_skipped",
			message: "The golden backup was not used.",
			clock_set: true,
			fields: {
				reason: "Home Assistant refused to restore it: password_incorrect",
			},
		},
		{
			at: minutesAgo(110),
			kind: "provisioned",
			message: "Home Assistant is provisioned.",
			clock_set: true,
		},
		{
			at: minutesAgo(10),
			kind: "config_export_failed",
			message: "The nightly config export failed",
			clock_set: true,
			fields: { reason: "pushing to the Site repo failed: timeout" },
		},
	]);
	const page = await signedInPage(browser, who, "/sites/sim1");
	const errors = collectErrors(page);
	const history = page.getByTestId("history");
	await expect(history.locator("li").first()).toContainText(
		"The nightly config export failed",
	);
	await expect(history.locator("li").first()).toContainText(
		"pushing to the Site repo failed: timeout",
	);
	await expect(history.locator("li").nth(2)).toContainText(
		"Home Assistant refused to restore it: password_incorrect",
	);
	// A first provisioning is no Reset: only the History says it.
	await expect(page.getByTestId("reset-state")).toBeHidden();
	await expect(page.getByTestId("event-detail")).toHaveCount(2);
	await shot(page, "history-reasons");
	expect(errors).toEqual([]);
});

test("reset.one-at-a-time: a refused Reset says a Reset is already running", async ({
	browser,
}) => {
	await seedSite({ slug: "sim1" });
	const page = await signedInPage(browser, who, "/sites/sim1?tab=settings");
	await openRarelyNeeded(page);
	await page.getByRole("button", { name: "Reset", exact: true }).click();
	await page
		.getByRole("alertdialog")
		.getByLabel("Type the slug to confirm the Reset")
		.fill("sim1");
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("reset-phase")).toHaveText("Queued");
	await call("/fail-requests", {
		output: "homelab: sim1: reset already running\nexit code 1",
	});
	await page.reload();
	await expect(page.getByTestId("reset-note")).toHaveText(
		"A Reset is already running.",
	);
});

test("backup.settings-shown: Show logins reveals the store URL, the Site's store login and its backup key", async ({
	browser,
}) => {
	await seedSite({ slug: "sim1" });
	const page = await signedInPage(browser, who, "/sites/sim1?tab=settings");
	await openRarelyNeeded(page);
	const errors = collectErrors(page);
	await page.getByRole("button", { name: "Show logins" }).click();
	const store = page.getByTestId("store-login");
	await expect(store).toContainText("https://store.example.com/sites/");
	await expect(store).toContainText("site-sim1-v1");
	await expect(store).toContainText("e2e-store-password");
	await expect(store).toContainText("e2e-backup-key");
	await expect(store).toContainText("Every Sunday at 02:00 Site time, keep 4");
	// backup.weekly-full: what a full backup holds.
	await expect(store).toContainText(
		"all add-ons and the folders Share, SSL and Local add-ons",
	);
	// backup.encrypted-per-site: a Box from before the store gets the key by a Reset.
	await expect(store).toContainText(
		"A Box provisioned before the store gets them by a Reset",
	);
	await shot(page, "store-login");
	expect(await call("/reveals")).toEqual({
		reveals: [{ who, slug: "sim1", kind: "login" }],
	});
	expect(errors).toEqual([]);
});

test("backup.settings-shown: a Site from before the store shows its logins and says it has no store login", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	const page = await signedInPage(browser, who, "/sites/site-1");
	await page.getByRole("button", { name: "Show logins" }).click();
	await expect(page.getByTestId("logins")).toContainText("fleet-admin");
	await expect(page.getByTestId("no-store-login")).toBeVisible();
});

test("golden.shown: /base says the store is not read, then none saved, then the golden backup with when and by whom", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/base");
	const errors = collectErrors(page);
	await expect(page.getByTestId("golden-not-read")).toBeVisible();
	await expect(page.getByTestId("golden-command")).toHaveText(
		"homelab fleet golden save <file>",
	);

	await seedBackupStatus([{ slug: "_golden" }]);
	await page.reload();
	await expect(page.getByTestId("golden-none")).toBeVisible();

	await seedBackupStatus([
		{
			slug: "_golden",
			bytes: 1_572_864,
			golden: {
				sha256: SHA,
				made_at: minutesAgo(3 * 60),
				saved_at: minutesAgo(60),
				saved_by: "fleet-admin-1",
			},
		},
	]);
	await page.reload();
	const golden = page.getByTestId("golden");
	await expect(golden).toContainText(SHA);
	await expect(golden).toContainText("1.5 MiB");
	await expect(golden).toContainText("by fleet-admin-1");
	await expect(golden).not.toContainText("unknown");
	await shot(page, "golden");
	await expect(page.getByRole("link", { name: "Golden backup" })).toBeVisible();
	expect(errors).toEqual([]);
});
