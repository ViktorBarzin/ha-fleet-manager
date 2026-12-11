import { expect, test } from "@playwright/test";

import { app } from "../src/app.config";
import {
	addUser,
	call,
	collectErrors,
	seedSite,
	shot,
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

const zone = (domain: string, status = "active") => ({
	domain,
	status,
	account_id: ID,
	zone_id: ID,
});

test("Domain shows where Boxes are reached, with no ids, and finishes a switch that stopped half way", async ({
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
	await call("/domains", { domains: [zone("example.com")] });
	const page = await signedInPage(browser, who, "/connections");
	const errors = collectErrors(page);
	await expect(page.getByTestId("current-domain")).toHaveText(
		"Boxes are reached at fleet-<site>.example.com",
	);
	await expect(page.getByText(ID)).toHaveCount(0);
	await expect(page.getByTestId("half-way")).toHaveCount(0);
	await expect(page.getByText(/sign in/i)).toHaveCount(0);
	expect((await page.request.get("/connections/connect")).status()).toBe(404);

	await call("/connection", {
		payload: {
			slot: "b",
			state: "next",
			domain: "example.org",
			host_prefix: "",
			account_id: ID,
			zone_id: ID,
		},
	});
	await page.reload();
	await expect(page.getByTestId("half-way")).toContainText(
		"Switching to example.org stopped half way.",
	);
	await expect(page.getByTestId("pick-domain")).toBeVisible();
	await shot(page, "connections-half-way");
	await page.getByRole("button", { name: "Finish switching" }).click();
	await expect(page.getByTestId("queued")).toContainText(
		"Finish switching queued.",
	);
	expect((await storedRequests()).map((r) => [r.kind, r.slug, r.args])).toEqual(
		[
			["move", null, { domain: "example.org" }],
			["promote-connection", null, {}],
		],
	);
	expect(errors).toEqual([]);
});

test("with no domains the page says how one gets there, and shows the picker once the worker stores some", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/connections");
	const errors = collectErrors(page);
	await expect(page.getByTestId("current-domain")).toHaveText("No domain yet.");
	await expect(page.getByTestId("no-domains")).toHaveText(
		"No domains yet. A client adds their domain to their Cloudflare account and invites Viktor's Cloudflare login as an Administrator; it shows up here.",
	);
	await expect(page.getByTestId("pick-domain")).toHaveCount(0);
	await shot(page, "connections-empty");

	// The worker's refresh reaches the open page without a reload.
	await call("/domains", {
		domains: [zone("a.example", "pending"), zone("b.example")],
	});
	const select = page.getByLabel("Domain", { exact: true });
	await expect(select).toHaveValue("b.example");
	await expect(page.getByTestId("no-domains")).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: "Use this domain" }),
	).toBeEnabled();
	expect(errors).toEqual([]);
});

test("the picker starts on the current domain, lists pending ones disabled, and queues one use-domain", async ({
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
	await call("/domains", {
		domains: [
			zone("a.example"),
			zone("example.com"),
			zone("ranina.example", "pending"),
		],
	});
	const page = await signedInPage(browser, who, "/connections");
	const errors = collectErrors(page);
	const select = page.getByLabel("Domain", { exact: true });
	const prefix = page.getByLabel("Host prefix");
	const use = page.getByRole("button", { name: "Use this domain" });
	await expect(select).toHaveValue("example.com");
	await expect(select.locator("option")).toHaveText([
		"a.example",
		"example.com",
		"ranina.example (waiting for nameservers)",
	]);
	await expect(
		select.locator("option", { hasText: "ranina.example" }),
	).toBeDisabled();
	await expect(prefix).toHaveValue("fleet-");
	await expect(
		page.getByText("Optional. Put before the site name, for example fleet-"),
	).toBeVisible();
	await expect(page.getByTestId("preview")).toHaveText(
		"Boxes will be reached at fleet-<site>.example.com",
	);
	await expect(use).toBeDisabled();
	await shot(page, "connections-ready");

	// The current domain with another prefix is a change.
	await prefix.fill("");
	await expect(use).toBeEnabled();
	await prefix.fill("fleet-");
	await expect(use).toBeDisabled();

	// Another domain starts with no prefix.
	await select.selectOption("a.example");
	await expect(prefix).toHaveValue("");
	await expect(page.getByTestId("preview")).toHaveText(
		"Boxes will be reached at <site>.a.example",
	);
	await prefix.fill("-bad");
	await expect(page.getByTestId("host_prefix-error")).toBeVisible();
	await expect(use).toBeDisabled();
	await prefix.fill("fleetb-");
	await expect(page.getByTestId("preview")).toHaveText(
		"Boxes will be reached at fleetb-<site>.a.example",
	);
	await select.selectOption("example.com");
	await expect(prefix).toHaveValue("fleet-");
	await select.selectOption("a.example");
	await prefix.fill("fleetb-");
	await use.click();
	await expect(page.getByTestId("queued")).toHaveText(
		"Switch queued. Follow it in History.",
	);
	await expect(page.getByTestId("pick-domain")).toHaveCount(0);
	await shot(page, "connections-queued");
	expect((await storedRequests()).map((r) => [r.kind, r.slug, r.args])).toEqual(
		[["use-domain", null, { domain: "a.example", host_prefix: "fleetb-" }]],
	);

	// A second switch while one waits is refused by the server.
	await page.reload();
	await select.selectOption("a.example");
	await use.click();
	await expect(page.getByRole("alert")).toHaveText(
		"A domain switch is already queued. Follow it in History.",
	);
	expect(await storedRequests()).toHaveLength(1);

	await page.goto("/history");
	await expect(page.getByTestId("request").first()).toContainText("Use domain");
	expect(errors).toEqual([]);
});
