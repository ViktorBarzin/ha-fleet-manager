import { expect, test } from "@playwright/test";

import { app } from "../src/app.config";
import { addUser, call, collectErrors, shot, signedInPage } from "./fixtures";

let who = "";
test.beforeEach(async () => {
	await call("/reset");
	who = `header-${Date.now()}@example.com`;
	await addUser(who, [app.adminsGroup]);
});

test("on a phone the header is one line with a Menu that opens the pages and closes after a pick", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/", {
		viewport: { width: 390, height: 844 },
	});
	const errors = collectErrors(page);
	const header = page.locator("header");
	await expect(page.getByRole("button", { name: "Menu" })).toBeVisible();
	// The name and the Menu button share one line: no wrapped links.
	expect((await header.boundingBox())?.height ?? 999).toBeLessThan(60);
	await expect(page.getByRole("link", { name: "History" })).toHaveCount(0);
	await shot(page, "header-phone-closed");

	await page.getByRole("button", { name: "Menu" }).click();
	const menu = page.getByTestId("menu");
	await expect(menu.getByText(who)).toBeVisible();
	await expect(menu.getByRole("button", { name: "Colour mode" })).toBeVisible();
	await shot(page, "header-phone-open");
	await menu.getByRole("link", { name: "History" }).click();
	await expect(page).toHaveURL(/\/history$/);
	await expect(page.getByRole("link", { name: "History" })).toHaveCount(0);
	expect(errors).toEqual([]);
});

test("on a desktop the header shows every page link and no Menu", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/");
	await expect(page.getByRole("link", { name: "How it works" })).toBeVisible();
	await expect(page.getByRole("button", { name: "Menu" })).toBeHidden();
	await expect(page.getByTestId("username")).toHaveText(who);
});
