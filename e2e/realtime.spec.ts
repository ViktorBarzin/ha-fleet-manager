import { expect, test } from "@playwright/test";

import { app } from "../src/app.config";
import { addUser, call, seedSite, signedInPage } from "./fixtures";

test.beforeEach(async () => {
	await call("/reset");
});

test("an Apply config to all asked in one tab shows in another tab's History within 2 s, without a reload", async ({
	browser,
}) => {
	await addUser("twotabs@example.com", [app.adminsGroup]);
	await seedSite({ slug: "site-1" });
	const a = await signedInPage(browser, "twotabs@example.com");
	const b = await signedInPage(browser, "twotabs@example.com", "/history");
	await expect(a.getByTestId("site")).toHaveCount(1);
	await expect(b.getByTestId("no-requests")).toBeVisible();
	// Let B's EventSource open before the write.
	await b.waitForTimeout(500);
	let reloaded = false;
	b.on("framenavigated", () => {
		reloaded = true;
	});

	await a.getByRole("button", { name: "Apply config to all" }).click();
	await expect(b.getByTestId("request")).toContainText("every Site", {
		timeout: 2_000,
	});
	expect(reloaded).toBe(false);
});

test("after the LISTEN connection is killed, the other tab resyncs", async ({
	browser,
}) => {
	await addUser("resync@example.com", [app.adminsGroup]);
	const b = await signedInPage(browser, "resync@example.com", "/history");
	await expect(b.getByTestId("no-requests")).toBeVisible();
	await b.waitForTimeout(500);

	// A write that sends no NOTIFY: only a resync can bring it to the page.
	await call("/silent-request", { slug: "site-quiet" });
	await b.waitForTimeout(500);
	await expect(b.getByTestId("no-requests")).toBeVisible();

	await call("/kill-listen");
	await expect(b.getByTestId("request")).toContainText("site-quiet", {
		timeout: 15_000,
	});
});
