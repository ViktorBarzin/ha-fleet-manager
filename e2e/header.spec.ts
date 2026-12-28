import { expect, test } from "@playwright/test";

import { app } from "../src/app.config";
import {
	addUser,
	call,
	collectErrors,
	openMenu,
	shot,
	sidebar,
	signedInPage,
} from "./fixtures";

let who = "";
test.beforeEach(async () => {
	await call("/reset");
	who = `header-${Date.now()}@example.com`;
	await addUser(who, [app.adminsGroup]);
});

test("on a phone the tab bar holds five pages and the Menu opens the rest, the account and the colour mode, and closes after a pick", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/", {
		viewport: { width: 390, height: 844 },
	});
	const errors = collectErrors(page);
	const tabs = page.getByRole("navigation", { name: "Main" });
	await expect(tabs.getByRole("link")).toHaveText([
		"Fleet",
		"Add Site",
		"Domains",
		"History",
		"Template",
	]);
	await expect(page.getByRole("link", { name: "How it works" })).toHaveCount(0);
	await shot(page, "header-phone-closed");

	const menu = await openMenu(page);
	await expect(menu.getByText(who)).toBeVisible();
	await expect(menu.getByRole("button", { name: "Colour mode" })).toBeVisible();
	await shot(page, "header-phone-open");
	await menu.getByRole("link", { name: "How it works" }).click();
	await expect(page).toHaveURL(/\/how$/);
	await expect(page.getByRole("dialog")).toHaveCount(0);
	expect(errors).toEqual([]);
});

test("on a desktop the sidebar shows every page link and the account, and no Menu", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/");
	for (const name of [
		"Fleet",
		"Add Site",
		"Domains",
		"History",
		"Template",
		"USB stick",
		"How it works",
	])
		await expect(
			sidebar(page).getByRole("link", { name, exact: true }),
		).toBeVisible();
	await expect(page.getByRole("button", { name: "Menu" })).toBeHidden();
	await expect(page.getByTestId("username")).toHaveText(who);
});
