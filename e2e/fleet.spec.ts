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

test("Save Cloudflare app needs a fresh sign-in and never shows the secret again", async ({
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
	const errors = collectErrors(page);
	await expect(page.getByTestId("connections")).toContainText("example.com");
	await expect(page.getByTestId("callback-url")).toHaveText(
		/^http:\/\/127\.0\.0\.1:\d+\/connections\/callback$/,
	);
	await expect(page.getByTestId("client-id")).toHaveText("none yet");
	await expect(
		page.getByRole("button", { name: "Sign in with Cloudflare" }),
	).toBeDisabled();
	await expect(page.getByText("Save the Cloudflare app first.")).toBeVisible();
	await expect(page.getByLabel("API token")).toHaveCount(0);

	const secret = "cf-e2e-client-secret-0123456789";
	async function fill() {
		await page.getByLabel("Client ID").fill("e2e-client-1");
		await page.getByLabel("Client secret").fill(secret);
		await page.getByRole("button", { name: "Save app" }).click();
	}
	await call("/age-sessions");
	await fill();
	await expect(page.getByTestId("sign-in-again")).toBeVisible();
	expect(await storedRequests()).toEqual([]);

	await page.getByRole("link", { name: "Sign in again" }).click();
	await expect(page).toHaveURL(/\/connections$/);
	await fill();
	await expect(page.getByText("Queued. The worker saves it")).toBeVisible();
	expect(await storedRequests()).toEqual([
		{
			kind: "save-cloudflare-app",
			slug: null,
			args: { client_id: "e2e-client-1", client_secret: secret },
			requested_by: who,
			state: "queued",
		},
	]);

	// The worker's next app show refreshes the page.
	await call("/cloudflare-app", { client_id: "e2e-client-1" });
	await page.reload();
	await expect(page.getByTestId("client-id")).toHaveText("e2e-client-1");

	await page.goto("/history");
	await expect(page.getByTestId("request")).toContainText(
		"Save Cloudflare app",
	);
	expect(await page.content()).not.toContain(secret);
	expect(errors).toEqual([]);
});

test("Sign in with Cloudflare sends PKCE to Cloudflare, and the callback queues one connect, once", async ({
	browser,
}) => {
	await call("/cloudflare-app", { client_id: "e2e-client-1" });
	const page = await signedInPage(browser, who, "/connections");
	const errors = collectErrors(page);
	// Never reach the real Cloudflare. A route handler does not see a
	// navigation that comes from a redirect, so read our own 302 instead of
	// following it, and refuse anything bound for Cloudflare as well.
	let authorize: URL | null = null;
	await page
		.context()
		.route("https://dash.cloudflare.com/**", (route) => route.abort());
	await page.context().route("**/connections/connect?**", async (route) => {
		const response = await route.fetch({ maxRedirects: 0 });
		authorize = new URL(response.headers().location ?? "");
		return route.fulfill({ status: 200, body: "stopped before Cloudflare" });
	});
	await page.getByLabel("Host prefix").fill("-bad");
	await expect(
		page.getByRole("button", { name: "Sign in with Cloudflare" }),
	).toBeDisabled();
	await page.getByLabel("Host prefix").fill("fleetb-");
	await page.getByRole("link", { name: "Sign in with Cloudflare" }).click();
	await expect.poll(() => authorize?.pathname).toBe("/oauth2/auth");
	const sent = authorize as URL | null;
	if (!sent) throw new Error("Cloudflare was not asked");
	const origin = new URL(page.url()).origin;
	const params = Object.fromEntries(sent.searchParams);
	expect(params).toMatchObject({
		response_type: "code",
		client_id: "e2e-client-1",
		redirect_uri: `${origin}/connections/callback`,
		scope:
			"account-api-tokens.write argotunnel.write dns.write zone-waf.write zone.read",
		code_challenge_method: "S256",
	});
	expect(params.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
	expect(params.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);

	const code = "e2e-cloudflare-code-0123456789";
	const callback = `/connections/callback?code=${code}&state=${params.state}`;
	await page.goto(callback);
	await expect(page).toHaveURL(/\/connections\?connect=queued$/);
	await expect(page.getByTestId("connect-queued")).toContainText(
		"Connect queued.",
	);
	const [queued, ...rest] = await storedRequests();
	expect(rest).toEqual([]);
	expect(queued).toMatchObject({
		kind: "connect",
		slug: null,
		requested_by: who,
		state: "queued",
		args: {
			code,
			redirect_uri: `${origin}/connections/callback`,
			host_prefix: "fleetb-",
		},
	});
	const verifier = queued?.args.code_verifier ?? "";
	expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);

	// The state is good once only.
	await page.goto(callback);
	await expect(page.getByTestId("connect-error")).toContainText(
		"unknown or was used already",
	);
	expect(await storedRequests()).toHaveLength(1);

	await page.goto("/connections/callback?error=access_denied&state=x");
	await expect(page.getByTestId("connect-error")).toHaveText(
		"Cloudflare answered access_denied",
	);

	await page.goto("/history");
	await expect(page.getByTestId("request")).toContainText("Connect Cloudflare");
	const html = await page.content();
	expect(html).not.toContain(code);
	expect(html).not.toContain(verifier);
	expect(errors).toEqual([]);
});
