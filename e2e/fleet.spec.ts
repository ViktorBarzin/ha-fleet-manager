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

const ID = "0123456789abcdef0123456789abcdef";

let who = "";
let n = 0;
test.beforeEach(async () => {
	await call("/reset");
	// One account per test: the mock gives a re-added user a new sub.
	n += 1;
	who = `fleet-${n}-${Date.now()}@example.com`;
	await addUser(who, [app.adminsGroup]);
});

test("Enroll checks each field like the CLI, then queues one Request", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/enroll");
	const errors = collectErrors(page);
	await expect(page.getByLabel("Time zone")).toHaveValue("Europe/Sofia");
	await page.getByLabel("Site").fill("Client Name");
	await page.getByLabel("Service tag").fill("ab1");
	await page.getByLabel("Profile").fill("../x");
	await page.getByRole("button", { name: "Enroll" }).click();
	await expect(page.getByTestId("slug-error")).toBeVisible();
	await expect(page.getByTestId("service_tag-error")).toBeVisible();
	await expect(page.getByTestId("profile-error")).toBeVisible();
	expect(await storedRequests()).toEqual([]);

	await page.getByLabel("Site").fill("site-7");
	await page.getByLabel("Service tag").fill("abc1234");
	await page.getByLabel("Profile").fill("wyse-5070");
	await page.getByLabel("Location").fill("Street 1, flat 2");
	await page.getByRole("button", { name: "Enroll" }).click();
	await expect(page.getByTestId("enroll-queued")).toBeVisible();
	expect(await storedRequests()).toEqual([
		{
			kind: "enroll",
			slug: "site-7",
			args: {
				service_tag: "ABC1234",
				profile: "wyse-5070",
				location: "Street 1, flat 2",
				timezone: "Europe/Sofia",
			},
			requested_by: who,
			state: "queued",
		},
	]);
	expect(errors).toEqual([]);
});

test("Remove waits for the slug to be typed", async ({ browser }) => {
	await seedSite({ slug: "site-1", online: false });
	const page = await signedInPage(browser, who, "/sites/site-1");
	await expect(page.getByText("Power the Box off first.")).toBeVisible();
	const remove = page.getByRole("button", { name: "Remove site-1" });
	await expect(remove).toBeDisabled();
	await page.getByLabel("Type the slug to confirm").fill("site-");
	await expect(remove).toBeDisabled();
	await page.getByLabel("Type the slug to confirm").fill("site-1");
	await remove.click();
	await expect(page.getByText("Removal queued.")).toBeVisible();
	expect((await storedRequests()).map((r) => [r.kind, r.slug])).toEqual([
		["remove", "site-1"],
	]);
});

test("Show logins needs a fresh sign-in, shows both logins with codes and is recorded", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	const page = await signedInPage(browser, who, "/sites/site-1");
	await call("/age-sessions");
	await page.getByRole("button", { name: "Show logins" }).click();
	const again = page.getByTestId("sign-in-again");
	await expect(again).toBeVisible();
	expect((await call("/reveals")) as unknown).toEqual({ reveals: [] });

	await again.getByRole("link", { name: "Sign in again" }).click();
	await expect(page).toHaveURL(/\/sites\/site-1$/);
	await page.getByRole("button", { name: "Show logins" }).click();
	const logins = page.getByTestId("logins");
	await expect(logins).toContainText("fleet-admin");
	await expect(logins).toContainText("e2e-admin-password");
	await expect(logins).toContainText("installer-site-1");
	await expect(logins).toContainText(/Code \d{6}/);
	expect(await call("/reveals")).toEqual({
		reveals: [{ who, slug: "site-1" }],
	});
});

test("Save connection needs a fresh sign-in and never shows the token again", async ({
	browser,
}) => {
	await call("/connection", {
		payload: {
			slot: "a",
			state: "current",
			domain: "example.com",
			host_prefix: "fleet-",
			account_id: ID,
			zone_id: ID,
		},
	});
	const page = await signedInPage(browser, who, "/connections");
	await expect(page.getByTestId("connections")).toContainText("example.com");
	const token = "cf-e2e-token-0123456789abcdef";
	async function fill() {
		await page.getByLabel("Domain").fill("example.org");
		await page.getByLabel("Host prefix").fill("fleetb-");
		await page.getByLabel("Account ID").fill(ID);
		await page.getByLabel("Zone ID").fill(ID);
		await page.getByLabel("API token").fill(token);
		await page.getByRole("button", { name: "Save connection" }).click();
	}
	await call("/age-sessions");
	await fill();
	await expect(page.getByTestId("sign-in-again")).toBeVisible();
	expect(await storedRequests()).toEqual([]);

	await page.getByRole("link", { name: "Sign in again" }).click();
	await expect(page).toHaveURL(/\/connections$/);
	await fill();
	await expect(page.getByText("Queued. The worker checks")).toBeVisible();
	const [saved] = await storedRequests();
	expect(saved?.kind).toBe("save-connection");
	expect(saved?.args.domain).toBe("example.org");

	await page.goto("/history");
	await expect(page.getByTestId("request")).toContainText("Save connection");
	expect(await page.content()).not.toContain(token);
});
