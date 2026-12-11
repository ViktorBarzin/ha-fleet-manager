import { expect, test } from "@playwright/test";

import { app } from "../src/app.config";
import {
	addUser,
	call,
	collectErrors,
	seedSite,
	signedInPage,
	storedRequests,
} from "./fixtures";

test.beforeEach(async () => {
	await call("/reset");
});

test("a signed-out visitor sees the home page with a sign-in link", async ({
	page,
}) => {
	const errors = collectErrors(page);
	await addUser("newcomer@example.com", [app.adminsGroup]);
	await call("/login-as", { username: "newcomer@example.com" });
	const home = await page.goto("/");
	expect(home?.status()).toBe(200);
	await expect(
		page.getByRole("heading", { name: app.displayName }),
	).toBeVisible();
	const signIn = page.getByRole("link", { name: "Sign in" });
	await expect(signIn).toHaveAttribute("href", "/api/auth/start?return=%2F");
	await signIn.click();
	await expect(page.getByTestId("username")).toHaveText("newcomer@example.com");
	expect(errors).toEqual([]);
});

test("a Fleet admin sees the Fleet and queues a Run", async ({ browser }) => {
	await addUser("admin@example.com", [app.adminsGroup]);
	await seedSite({ slug: "site-1" });
	await seedSite({ slug: "site-2", online: false, result: "failed" });
	const page = await signedInPage(browser, "admin@example.com");
	const errors = collectErrors(page);
	const rows = page.getByTestId("site");
	await expect(rows).toHaveCount(2);
	await expect(rows.first()).toContainText("site-1");
	await expect(rows.first()).toContainText("4f1c2d3");
	await expect(rows.nth(1)).toContainText("offline");
	await expect(rows.nth(1)).toContainText("failed");
	await rows.nth(1).getByRole("button", { name: "Apply config now" }).click();
	await expect(page.getByTestId("queued")).toBeVisible();
	expect(await storedRequests()).toEqual([
		{
			kind: "run",
			slug: "site-2",
			args: {},
			requested_by: "admin@example.com",
			state: "queued",
		},
	]);
	expect(errors).toEqual([]);
});

test("the header keeps the title and a long email apart on a phone", async ({
	browser,
}) => {
	const email = "a-long-fleet-admin-name@example.com";
	await addUser(email, [app.adminsGroup]);
	const page = await signedInPage(browser, email);
	await page.setViewportSize({ width: 390, height: 800 });
	const user = page.getByTestId("username");
	await expect(user).toHaveText(email);
	const title = await page
		.getByRole("heading", { name: app.displayName })
		.boundingBox();
	const name = await user.boundingBox();
	if (!title || !name) throw new Error("header not laid out");
	const apart =
		name.x >= title.x + title.width + 8 || name.y >= title.y + title.height;
	expect(apart).toBe(true);
	expect(name.x + name.width).toBeLessThanOrEqual(390);
});

test("a member of the users group alone lands on /pending", async ({
	browser,
}) => {
	await addUser("plain@example.com", [app.usersGroup]);
	const page = await signedInPage(browser, "plain@example.com");
	await expect(page).toHaveURL(/\/pending$/);
	await expect(page.getByTestId("access-pending")).toContainText(
		"Only Fleet admins",
	);
	await page.goto("/history");
	await expect(page).toHaveURL(/\/pending$/);
});

test("a Fleet admin removed from the group cannot queue anything from an open page", async ({
	browser,
}) => {
	await addUser("leaving@example.com", [app.adminsGroup]);
	await seedSite({ slug: "site-1" });
	const page = await signedInPage(browser, "leaving@example.com");
	await expect(page.getByTestId("site")).toHaveCount(1);
	await call("/groups", {
		username: "leaving@example.com",
		groups: [app.usersGroup],
	});
	await page.getByRole("button", { name: "Apply config to all" }).click();
	await expect(page.getByRole("alert")).toContainText("admins only");
	expect(await storedRequests()).toEqual([]);
});
