import { expect, type Page, test } from "@playwright/test";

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

test("Connections has no app form, waits for the infra app and offers the Connect as a link", async ({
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
	await expect(page.getByTestId("client-id")).toHaveText("not set up yet");
	await expect(
		page.getByRole("button", { name: "Sign in with Cloudflare" }),
	).toBeDisabled();
	await expect(
		page.getByText(
			"The fleet's Cloudflare app is not set up yet (infra stacks/cloudflared).",
		),
	).toBeVisible();
	await expect(page.getByLabel("Client ID")).toHaveCount(0);
	await expect(page.getByLabel("Client secret")).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Save app" })).toHaveCount(0);
	await expect(page.getByLabel("API token")).toHaveCount(0);

	// The worker's next app show refreshes the page.
	await call("/cloudflare-app", { client_id: "e2e-client-1" });
	await page.reload();
	await expect(page.getByTestId("client-id")).toHaveText("e2e-client-1");
	await expect(page.getByLabel("Host prefix")).toHaveValue("");
	const origin = new URL(page.url()).origin;
	const link = page.getByTestId("connect-link");
	await expect(link).toHaveText(`${origin}/connections/connect?host_prefix=`);
	await page.getByLabel("Host prefix").fill("fleetb-");
	await page.getByLabel("Domain").fill("example.org");
	await expect(link).toHaveText(
		`${origin}/connections/connect?host_prefix=fleetb-&domain=example.org`,
	);
	await expect(
		page.getByRole("link", { name: "Sign in with Cloudflare" }),
	).toHaveAttribute(
		"href",
		"/connections/connect?host_prefix=fleetb-&domain=example.org",
	);
	await page.getByLabel("Domain").fill("example");
	await expect(link).toHaveCount(0);
	expect(await storedRequests()).toEqual([]);
	expect(errors).toEqual([]);
});

/**
 * Follow `path`'s redirects one by one with the page's cookies, and stop
 * before Cloudflare: a route handler misses a navigation that follows a
 * redirect, so the browser must never follow our 302 there.
 */
async function hopsFrom(page: Page, path: string): Promise<URL[]> {
	const hops = [new URL(path, page.url())];
	for (let i = 0; i < 12; i += 1) {
		const at = hops[hops.length - 1] as URL;
		if (at.hostname === "dash.cloudflare.com") return hops;
		const res = await page.request.get(at.href, { maxRedirects: 0 });
		const location = res.headers().location;
		if (res.status() < 300 || res.status() >= 400 || !location) return hops;
		hops.push(new URL(location, at));
	}
	throw new Error("too many redirects");
}

test("after a stale sign-in, Sign in with Cloudflare comes back to the same Connect and goes on to Cloudflare", async ({
	browser,
}) => {
	await call("/cloudflare-app", { client_id: "e2e-client-1" });
	const page = await signedInPage(browser, who, "/connections");
	await page
		.context()
		.route("https://dash.cloudflare.com/**", (route) => route.abort());
	await call("/age-sessions");
	const connect = "/connections/connect?host_prefix=fleetb-&domain=example.org";
	const hops = await hopsFrom(page, connect);
	const first = hops[1];
	expect(first?.pathname).toBe("/api/auth/start");
	expect(first?.searchParams.get("return")).toBe(connect);
	expect(first?.searchParams.get("login")).toBe("1");
	const origin = new URL(page.url()).origin;
	const back = hops.slice(2).filter((u) => u.origin === origin);
	expect(back.map((u) => `${u.pathname}${u.search}`)).toContain(connect);
	const last = hops[hops.length - 1];
	expect(`${last?.origin}${last?.pathname}`).toBe(
		"https://dash.cloudflare.com/oauth2/auth",
	);
	const state = last?.searchParams.get("state") ?? "";
	expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);

	// The pending sign-in kept the fields: the callback queues them.
	await page.goto(`/connections/callback?code=e2e-code-1&state=${state}`);
	await expect(page.getByTestId("connect-queued")).toBeVisible();
	const [queued] = await storedRequests();
	expect(queued?.args).toMatchObject({
		host_prefix: "fleetb-",
		domain: "example.org",
	});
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
