import { expect, type Page, test } from "@playwright/test";

import { app } from "../src/app.config";
import {
	addUser,
	call,
	collectErrors,
	openRarelyNeeded,
	type SeedEvent,
	seedDomains,
	seedEvents,
	seedSite,
	shot,
	signedInPage,
	zone,
} from "./fixtures";

let who = "";
let n = 0;
test.beforeEach(async () => {
	await call("/reset");
	n += 1;
	who = `site-page-${n}-${Date.now()}@example.com`;
	await addUser(who, [app.adminsGroup]);
});

/** 30 restarts, a minute apart, newest last. */
function restarts(): SeedEvent[] {
	return Array.from({ length: 30 }, (_, i) => ({
		at: new Date(Date.UTC(2026, 11, 12, 6, i)).toISOString(),
		kind: "restart",
		message: `The Box restarted after an orderly shutdown (${i + 1}).`,
		clock_set: true,
	}));
}

const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

async function busySite(): Promise<void> {
	await seedSite({
		slug: "site-1",
		blocked: [
			{
				ip: "192.168.1.66",
				mac: "aa:bb:cc:dd:ee:ff",
				tier: "strict",
				port: 22,
				until: inAnHour(),
			},
		],
	});
	await seedEvents("site-1", restarts());
}

async function shots(page: Page, name: string): Promise<void> {
	await shot(page, `${name}-desktop`);
	await page.setViewportSize({ width: 390, height: 844 });
	await shot(page, `${name}-phone`);
	await page.setViewportSize({ width: 1280, height: 900 });
}

test("page.header, page.logins-toggle, page.progress-until-live: the header says how the Box is and holds only Show logins and Apply config now", async ({
	browser,
}) => {
	await busySite();
	const page = await signedInPage(browser, who, "/sites/site-1");
	const errors = collectErrors(page);
	const header = page.getByTestId("site-header");
	await expect(header.getByTestId("site-slug")).toHaveText("site-1");
	await expect(header.getByTestId("site-address")).toHaveAttribute(
		"href",
		"https://fleet-site-1.example.com",
	);
	await expect(header.getByTestId("stage-title")).toBeVisible();
	await expect(header.getByTestId("site-health")).toContainText(
		"Home Assistant 2026.12.1",
	);
	await expect(header.getByRole("button")).toHaveText([
		"Show logins",
		"Apply config now",
	]);
	// A Live Site needs no install steps.
	await expect(page.getByTestId("timeline")).toHaveCount(0);
	// The rare actions are not on the first screen.
	for (const name of ["Rotate tunnel", "Reset", "Rename", "Remove"])
		await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
			0,
		);
	await shots(page, "site-overview");

	// Show logins opens them in the header; Hide logins closes them.
	await header.getByRole("button", { name: "Show logins" }).click();
	await expect(header.getByTestId("logins")).toBeVisible();
	await shot(page, "site-logins-desktop");
	await header.getByRole("button", { name: "Hide logins" }).click();
	await expect(header.getByTestId("logins")).toHaveCount(0);
	expect(errors).toEqual([]);
});

test("page.tabs: each tab has its own address, and a reload keeps it", async ({
	browser,
}) => {
	await busySite();
	const page = await signedInPage(browser, who, "/sites/site-1");
	const errors = collectErrors(page);
	const tabs = page.getByTestId("site-tabs");
	await expect(tabs.getByRole("link")).toHaveText([
		"Overview",
		"Activity",
		"Settings",
	]);
	await expect(tabs.getByRole("link", { name: "Overview" })).toHaveAttribute(
		"aria-current",
		"page",
	);
	await tabs.getByRole("link", { name: "Activity" }).click();
	await expect(page).toHaveURL(/\/sites\/site-1\?tab=activity$/);
	await page.reload();
	await expect(tabs.getByRole("link", { name: "Activity" })).toHaveAttribute(
		"aria-current",
		"page",
	);
	await expect(page.getByTestId("install-log")).toBeVisible();
	await tabs.getByRole("link", { name: "Overview" }).click();
	await expect(page).toHaveURL(/\/sites\/site-1$/);
	expect(errors).toEqual([]);
});

test("page.blocked-when-any: Overview shows blocked devices only while one is blocked", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1", blocked: [] });
	const page = await signedInPage(browser, who, "/sites/site-1");
	const errors = collectErrors(page);
	await expect(page.getByTestId("history")).toHaveCount(0);
	await expect(page.getByTestId("no-history")).toBeVisible();
	await expect(
		page.getByRole("heading", { name: "Blocked devices" }),
	).toHaveCount(0);

	await busySite();
	await page.reload();
	await expect(page.getByTestId("blocked")).toContainText(
		"Too many connections to the Box's SSH (port 22)",
	);
	expect(errors).toEqual([]);
});

test("page.recent-activity and page.activity-tab: Overview shows the newest 5 events, Activity 15 and then the rest", async ({
	browser,
}) => {
	await busySite();
	const page = await signedInPage(browser, who, "/sites/site-1");
	const errors = collectErrors(page);
	const history = page.getByTestId("history");
	await expect(history.locator("li")).toHaveCount(5);
	await expect(history.locator("li").first()).toContainText("(30)");
	await page.getByRole("link", { name: "All events" }).click();
	await expect(page).toHaveURL(/tab=activity/);
	await expect(history.locator("li")).toHaveCount(15);
	await shots(page, "site-activity");
	await page.getByRole("button", { name: "Show 15 older" }).click();
	await expect(history.locator("li")).toHaveCount(30);
	expect(errors).toEqual([]);
});

test("page.settings-tab, page.rare-actions-folded: Settings shows Address, Rename and Remove as one button each until pressed", async ({
	browser,
}) => {
	await busySite();
	await seedDomains({ domain: "example.com", host_prefix: "fleet-" }, [
		zone("example.com"),
	]);
	const page = await signedInPage(browser, who, "/sites/site-1?tab=settings");
	const errors = collectErrors(page);
	await expect(page.getByTestId("box-follows")).toBeVisible();
	await expect(page.getByLabel("Domain", { exact: true })).toHaveCount(0);
	// Rarely needed is one closed line until opened.
	await expect(
		page.getByRole("button", { name: "Rename", exact: true }),
	).toBeHidden();
	await shots(page, "site-settings");
	await openRarelyNeeded(page);
	await expect(page.getByLabel("New name")).toHaveCount(0);
	await expect(page.getByLabel("Type the slug to confirm")).toHaveCount(0);
	await shot(page, "site-settings-open-desktop");

	await page.getByRole("button", { name: "Change address" }).click();
	await expect(page.getByLabel("Domain", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Rename", exact: true }).click();
	await expect(page.getByLabel("New name")).toBeVisible();
	// Removal is refused while the Box is online, so the button waits for it to be off.
	await expect(
		page.getByRole("button", { name: "Remove", exact: true }),
	).toBeDisabled();
	await expect(page.getByText("Power the Box off first")).toBeVisible();
	expect(errors).toEqual([]);
});

test("page.apply-note: Apply config now says when the Box applies it, links to History, and waits before another", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	await seedSite({ slug: "site-2", online: false });
	const page = await signedInPage(browser, who, "/sites/site-1");
	const errors = collectErrors(page);
	const apply = page.getByRole("button", { name: "Apply config now" });
	await apply.click();
	const note = page.getByTestId("queued");
	await expect(note).toContainText(
		"The Box applies the config within a few minutes.",
	);
	await expect(apply).toBeDisabled();
	await note.getByRole("link", { name: "Follow it in History" }).click();
	await expect(page).toHaveURL(/\/history$/);

	await page.goto("/sites/site-2");
	await page.getByRole("button", { name: "Apply config now" }).click();
	await expect(page.getByTestId("queued")).toContainText(
		"The Box applies the config once it is back online.",
	);
	expect(errors).toEqual([]);
});

test("outcome.overview-one-screen, page.recent-activity: a Live Site with nothing blocked fits one screen and says nothing needs attention", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1", blocked: [] });
	await seedEvents("site-1", restarts().slice(0, 8));
	const page = await signedInPage(browser, who, "/sites/site-1");
	const errors = collectErrors(page);
	await expect(page.getByTestId("all-well")).toHaveText(
		"Nothing needs attention.",
	);
	await expect(page.getByTestId("history").locator("li")).toHaveCount(5);
	const height = await page.evaluate(
		() => document.documentElement.scrollHeight,
	);
	expect(height).toBeLessThanOrEqual(900);
	expect(errors).toEqual([]);
});

test("page.recent-activity: an offline Box, a failed apply or a Box warning is never called fine", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1", online: false, blocked: [] });
	await seedSite({ slug: "site-2", result: "failed", blocked: [] });
	await seedSite({
		slug: "site-3",
		blocked: [],
		disk: { secure_boot: false, encrypted: true, sealed: true },
	});
	const page = await signedInPage(browser, who, "/sites/site-1");
	const errors = collectErrors(page);
	await expect(page.getByTestId("site-header")).toBeVisible();
	await expect(page.getByTestId("all-well")).toHaveCount(0);
	await page.goto("/sites/site-2");
	await expect(page.getByTestId("site-header")).toBeVisible();
	await expect(page.getByTestId("all-well")).toHaveCount(0);
	await page.goto("/sites/site-3");
	await expect(page.getByTestId("box-warning")).toHaveText(
		"Secure Boot is off",
	);
	await expect(page.getByTestId("all-well")).toHaveCount(0);
	expect(errors).toEqual([]);
});
