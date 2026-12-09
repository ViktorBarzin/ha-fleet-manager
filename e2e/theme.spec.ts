import { expect, test } from "@playwright/test";

import { app } from "../src/app.config";
import { addUser, call, collectErrors, signedInPage } from "./fixtures";

let who = "";
test.beforeEach(async () => {
	await call("/reset");
	who = `theme-${Date.now()}@example.com`;
	await addUser(who, [app.adminsGroup]);
});

const background = (page: import("@playwright/test").Page) =>
	page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test("the app is light even on a dark system, until Dark is picked, and remembers it", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/how");
	const errors = collectErrors(page);
	await page.emulateMedia({ colorScheme: "dark" });
	await page.reload();
	await expect.poll(() => background(page)).toBe("rgb(255, 255, 255)");

	await page.getByRole("button", { name: "Dark" }).click();
	await expect.poll(() => background(page)).toBe("rgb(9, 9, 11)");
	await page.reload();
	await expect.poll(() => background(page)).toBe("rgb(9, 9, 11)");

	await page.getByRole("button", { name: "Light" }).click();
	await expect.poll(() => background(page)).toBe("rgb(255, 255, 255)");
	await page.reload();
	await expect.poll(() => background(page)).toBe("rgb(255, 255, 255)");
	expect(errors).toEqual([]);
});
