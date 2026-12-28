import { expect, test } from "@playwright/test";

import { app } from "../src/app.config";
import {
	addUser,
	call,
	collectErrors,
	pickColourMode,
	signedInPage,
} from "./fixtures";

let who = "";
test.beforeEach(async () => {
	await call("/reset");
	who = `theme-${Date.now()}@example.com`;
	await addUser(who, [app.adminsGroup]);
});

const background = (page: import("@playwright/test").Page) =>
	page.evaluate(() => getComputedStyle(document.body).backgroundColor);

// The library's neutral theme (@viktorbarzin/ui/theme.css).
const LIGHT = "oklch(1 0 0)";
const DARK = "oklch(0.145 0 0)";

test("the app follows the device until a mode is picked, and remembers the pick", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/how");
	const errors = collectErrors(page);
	await page.emulateMedia({ colorScheme: "dark" });
	await page.reload();
	await expect.poll(() => background(page)).toBe(DARK);
	await page.emulateMedia({ colorScheme: "light" });
	await expect.poll(() => background(page)).toBe(LIGHT);

	await pickColourMode(page, "Dark");
	await expect.poll(() => background(page)).toBe(DARK);
	await page.reload();
	await expect.poll(() => background(page)).toBe(DARK);

	await page.emulateMedia({ colorScheme: "dark" });
	await pickColourMode(page, "Light");
	await expect.poll(() => background(page)).toBe(LIGHT);
	await page.reload();
	await expect.poll(() => background(page)).toBe(LIGHT);

	await pickColourMode(page, "Device");
	await expect.poll(() => background(page)).toBe(DARK);
	expect(errors).toEqual([]);
});
