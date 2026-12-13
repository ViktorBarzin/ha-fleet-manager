import { expect, test } from "@playwright/test";

import { app } from "../src/app.config";
import {
	addUser,
	call,
	collectErrors,
	openRarelyNeeded,
	seedDomains,
	seedEvents,
	seedSite,
	shot,
	signedInPage,
	storedRequests,
	zone,
} from "./fixtures";

let who = "";
let n = 0;
test.beforeEach(async () => {
	await call("/reset");
	// One account per test: the mock gives a re-added user a new sub.
	n += 1;
	who = `fleet-${n}-${Date.now()}@example.com`;
	await addUser(who, [app.adminsGroup]);
});

test("Add Site checks each field like the CLI, then queues one Request", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/enroll");
	const errors = collectErrors(page);
	await expect(page.getByLabel("Time zone")).toHaveValue("Europe/Sofia");
	// Before the worker reads the domain list, the Box follows the default.
	await expect(page.getByTestId("not-loaded")).toBeVisible();
	await expect(page.getByLabel("Domain", { exact: true })).toHaveValue("");
	// Profile offers only the fleet repo's profiles, on the real hardware first.
	const profile = page.getByLabel("Profile");
	await expect(profile.locator("option")).toHaveText(["sim-qemu", "wyse-5070"]);
	await expect(profile).toHaveValue("wyse-5070");
	await shot(page, "enroll-profile");
	await page.getByLabel("Site").fill("Client Name");
	await page.getByLabel("Service tag").fill("ab1");
	await page.getByRole("button", { name: "Add Site" }).click();
	await expect(page.getByTestId("slug-error")).toBeVisible();
	await expect(page.getByTestId("service_tag-error")).toBeVisible();
	await expect(page.getByTestId("profile-error")).toHaveCount(0);
	expect(await storedRequests()).toEqual([]);

	await page.getByLabel("Site").fill("site-7");
	await page.getByLabel("Service tag").fill("abc1234");
	await page.getByLabel("Location").fill("Street 1, flat 2");
	await page.getByRole("button", { name: "Add Site" }).click();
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

test("Add Site picks another profile, and the server refuses one the fleet repo no longer has", async ({
	browser,
}) => {
	await call("/profiles", { names: ["wyse-5070.yml", "nuc-12.yml"] });
	const page = await signedInPage(browser, who, "/enroll");
	const errors = collectErrors(page);
	const profile = page.getByLabel("Profile");
	await expect(profile.locator("option")).toHaveText(["nuc-12", "wyse-5070"]);
	await profile.selectOption("nuc-12");
	await page.getByLabel("Site").fill("site-3");
	await page.getByLabel("Service tag").fill("abc1234");
	// The file goes from the fleet repo after the page loaded.
	await call("/profiles", { names: ["wyse-5070.yml"] });
	await page.getByRole("button", { name: "Add Site" }).click();
	await expect(page.getByRole("alert")).toHaveText(
		'Profile "nuc-12" is not in the fleet repo. Pick one of: wyse-5070.',
	);
	expect(await storedRequests()).toEqual([]);
	expect(await call("/plans")).toEqual({ plans: [] });
	// A Site with no Service tag is checked the same way.
	await page.getByLabel("Service tag").fill("");
	await page.getByRole("button", { name: "Save as planned" }).click();
	await expect(page.getByRole("alert")).toHaveText(
		'Profile "nuc-12" is not in the fleet repo. Pick one of: wyse-5070.',
	);
	expect(await call("/plans")).toEqual({ plans: [] });
	expect(errors).toEqual([]);
});

test("Add Site shows the form with an error when the profile list cannot be loaded", async ({
	browser,
}) => {
	await call("/profiles", { status: 503 });
	const page = await signedInPage(browser, who, "/enroll");
	const errors = collectErrors(page);
	await expect(page.getByTestId("profile-error")).toHaveText(
		"The profile list could not be loaded: Forgejo answered HTTP 503.",
	);
	await expect(page.getByLabel("Profile")).toBeDisabled();
	await expect(page.getByLabel("Site")).toBeEditable();
	await expect(
		page.getByRole("button", { name: "Save as planned" }),
	).toBeDisabled();
	await shot(page, "enroll-profile-not-loaded");
	expect(errors).toEqual([]);
});

test("a click anywhere in a Fleet row opens its Box, but not a click on the row's button", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1", error: "ssh: connect timed out" });
	await seedSite({ slug: "site-2" });
	const page = await signedInPage(browser, who);
	const errors = collectErrors(page);
	const rows = page.getByTestId("site");
	await expect(rows).toHaveCount(2);
	// The slug stays a real link, for the keyboard and a middle-click.
	await expect(
		rows.first().getByRole("link", { name: "site-1" }),
	).toHaveAttribute("href", "/sites/site-1");

	const apply = rows.first().getByRole("button", { name: "Apply config now" });
	await expect(apply).toHaveAttribute(
		"title",
		"Applies the latest configuration now. Boxes also do this on their own every 30 minutes.",
	);
	await apply.click();
	await expect(page.getByTestId("queued")).toBeVisible();
	await expect(page).toHaveURL(/\/$/);
	expect((await storedRequests()).map((r) => [r.kind, r.slug])).toEqual([
		["run", "site-1"],
	]);
	await rows.nth(1).hover();
	await shot(page, "fleet-row");

	await page.getByText("ssh: connect timed out").click();
	await expect(page).toHaveURL(/\/sites\/site-1$/);
	await expect(page.getByTestId("site-slug")).toHaveText("site-1");

	await page.goBack();
	await expect(rows).toHaveCount(2);
	// The Stage cell, which holds no link.
	await rows.nth(1).getByRole("cell").nth(1).click();
	await expect(page).toHaveURL(/\/sites\/site-2$/);
	await expect(page.getByTestId("site-slug")).toHaveText("site-2");

	await page.goto("/history");
	await expect(page.getByTestId("request")).toContainText("Apply config");
	expect(errors).toEqual([]);
});

test("Remove waits for the slug to be typed", async ({ browser }) => {
	await seedSite({ slug: "site-1", online: false });
	const page = await signedInPage(browser, who, "/sites/site-1?tab=settings");
	await openRarelyNeeded(page);
	await page.getByRole("button", { name: "Remove", exact: true }).click();
	await expect(
		page.getByText("Removal deletes the Site's tunnel, VPN access"),
	).toBeVisible();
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

test("Show logins needs a fresh sign-in, shows the logins with codes and is recorded", async ({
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
	// No 2FA for now (fleet ha-bootstrap): the page shows no code or TOTP key.
	await expect(logins).not.toContainText(/Code \d{6}/);
	await expect(logins).not.toContainText("TOTP");
	const consoleLogin = page.getByTestId("console-login");
	await expect(consoleLogin).toContainText("fleet");
	await expect(consoleLogin).toContainText("e2e-console-password");
	expect(await call("/reveals")).toEqual({
		reveals: [{ who, slug: "site-1", kind: "login" }],
	});
});

test("Show Recovery key needs a fresh sign-in, shows the key for the Box's Service tag and is recorded", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	const page = await signedInPage(browser, who, "/sites/site-1?tab=settings");
	const errors = collectErrors(page);
	await openRarelyNeeded(page);
	await call("/age-sessions");
	await page.getByRole("button", { name: "Show Recovery key" }).click();
	const again = page.getByTestId("recovery-sign-in-again");
	await expect(again).toBeVisible();
	expect((await call("/reveals")) as unknown).toEqual({ reveals: [] });

	await again.getByRole("link", { name: "Sign in again" }).click();
	await expect(page).toHaveURL(/\/sites\/site-1\?tab=settings$/);
	await openRarelyNeeded(page);
	await page.getByRole("button", { name: "Show Recovery key" }).click();
	const key = page.getByTestId("recovery-key");
	await expect(key).toContainText(
		"cbdefghi-jklnrtuv-cbdefghi-jklnrtuv-cbdefghi-jklnrtuv-cbdefghi-jklnrtuv",
	);
	await expect(key).toContainText("ABC1234");
	await expect(key).not.toContainText("cccccccc");
	expect(await call("/reveals")).toEqual({
		reveals: [{ who, slug: "site-1", kind: "recovery" }],
	});
	expect(errors).toEqual([]);
});

test("Show Recovery key says so when the Box has none, or Vault refuses the read", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	await call("/vault-recovery", { state: "absent" });
	const page = await signedInPage(browser, who, "/sites/site-1?tab=settings");
	const errors = collectErrors(page);
	await openRarelyNeeded(page);
	const button = page.getByRole("button", { name: "Show Recovery key" });
	await button.click();
	const note = page.getByTestId("recovery-unavailable");
	await expect(note).toHaveText("No Recovery key for this Box.");

	await call("/vault-recovery", { state: "denied" });
	await button.click();
	await expect(note).toContainText("Vault refused");
	await expect(page.getByTestId("recovery-key")).toHaveCount(0);
	expect(await call("/reveals")).toEqual({ reveals: [] });
	expect(errors).toEqual([]);
});

test("a Box with Secure Boot off or an unencrypted disk is warned about on the Fleet and its page", async ({
	browser,
}) => {
	await seedSite({
		slug: "site-1",
		disk: { secure_boot: false, encrypted: false, sealed: null },
	});
	await seedSite({
		slug: "site-2",
		disk: { secure_boot: true, encrypted: true, sealed: true },
	});
	await seedSite({ slug: "site-3" });
	const page = await signedInPage(browser, who, "/");
	const errors = collectErrors(page);
	const rows = page.getByTestId("site");
	await expect(rows.nth(0).getByTestId("box-warning")).toHaveText([
		"Secure Boot is off",
		"Disk not encrypted",
	]);
	await expect(rows.nth(1).getByTestId("box-warning")).toHaveCount(0);
	await expect(rows.nth(2).getByTestId("box-warning")).toHaveCount(0);
	await shot(page, "fleet-warnings");

	await rows.nth(0).getByRole("link", { name: "site-1" }).click();
	await expect(page.getByTestId("box-warning")).toHaveText([
		"Secure Boot is off",
		"Disk not encrypted",
	]);
	expect(errors).toEqual([]);
});

test("Add Site starts on the fleet default and can give the Box its own domain and prefix", async ({
	browser,
}) => {
	await seedDomains({ domain: "example.com", host_prefix: "fleet-" }, [
		zone("a.example"),
		zone("example.com"),
		zone("pending.example", "pending"),
	]);
	const page = await signedInPage(browser, who, "/enroll");
	const errors = collectErrors(page);
	const select = page.getByLabel("Domain", { exact: true });
	const preview = page.getByTestId("box-preview");
	await expect(select).toHaveValue("");
	await expect(select.locator("option")).toHaveText([
		"Fleet default (example.com)",
		"a.example",
		"example.com",
	]);
	await expect(page.getByLabel("Host prefix")).toHaveCount(0);
	await page.getByLabel("Site").fill("site-7");
	await expect(select.locator("option").first()).toHaveText(
		"Fleet default (example.com)",
	);
	await expect(preview).toHaveText(
		"The Box will be reached at fleet-site-7.example.com",
	);

	await select.selectOption("a.example");
	const prefix = page.getByLabel("Host prefix");
	await expect(prefix).toHaveValue("");
	await expect(preview).toHaveText(
		"The Box will be reached at site-7.a.example",
	);
	await prefix.fill("ha-");
	await expect(preview).toHaveText(
		"The Box will be reached at ha-site-7.a.example",
	);
	await page.getByLabel("Service tag").fill("abc1234");
	await shot(page, "enroll-domain");
	await page.getByRole("button", { name: "Add Site" }).click();
	await expect(page.getByTestId("enroll-queued")).toBeVisible();
	expect(await storedRequests()).toEqual([
		{
			kind: "enroll",
			slug: "site-7",
			args: {
				service_tag: "ABC1234",
				profile: "wyse-5070",
				location: "",
				timezone: "Europe/Sofia",
				domain: "a.example",
				host_prefix: "ha-",
			},
			requested_by: who,
			state: "queued",
		},
	]);
	// The form starts again on the fleet default.
	await expect(select).toHaveValue("");

	// A planned Site keeps its own domain for the Enroll its page makes later.
	await page.getByLabel("Site").fill("site-8");
	await select.selectOption("example.com");
	await page.getByRole("button", { name: "Save as planned" }).click();
	await expect(page.getByTestId("plan-saved")).toBeVisible();
	expect(await call("/plans")).toEqual({
		plans: [
			{
				slug: "site-7",
				service_tag: "ABC1234",
				domain: "a.example",
				host_prefix: "ha-",
			},
			{
				slug: "site-8",
				service_tag: null,
				domain: "example.com",
				host_prefix: "",
			},
		],
	});
	await page.goto("/sites/site-8");
	await expect(page.getByTestId("plan-domain")).toHaveText(
		"site-8.example.com, its own domain",
	);
	expect(errors).toEqual([]);
});

test("Domains waits for the domain list, then says how a domain gets there, and shows the picker once the worker stores some", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/connections");
	const errors = collectErrors(page);
	await expect(page.getByTestId("not-loaded")).toHaveText(
		"The domain list is not loaded yet. The worker reads it from Cloudflare within 10 minutes.",
	);
	await shot(page, "connections-not-loaded");

	// The worker's refresh reaches the open page without a reload.
	await seedDomains(null, []);
	await expect(page.getByTestId("current-default")).toHaveText(
		"No fleet default yet.",
	);
	await expect(page.getByTestId("no-domains")).toHaveText(
		"No domains yet. A client adds their domain to their Cloudflare account and invites Viktor's Cloudflare login as an Administrator; it shows up here.",
	);
	await expect(page.getByTestId("pick-default")).toHaveCount(0);

	await seedDomains(null, [zone("a.example", "pending"), zone("b.example")]);
	const select = page.getByLabel("Domain", { exact: true });
	await expect(select).toHaveValue("b.example");
	await expect(page.getByTestId("no-domains")).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: "Set fleet default" }),
	).toBeEnabled();
	expect(errors).toEqual([]);
});

test("the fleet default picker starts on the default, lists pending domains disabled, and queues one default-domain", async ({
	browser,
}) => {
	await seedDomains({ domain: "example.com", host_prefix: "fleet-" }, [
		zone("a.example"),
		zone("example.com"),
		zone("ranina.example", "pending"),
	]);
	const page = await signedInPage(browser, who, "/connections");
	const errors = collectErrors(page);
	const select = page.getByLabel("Domain", { exact: true });
	const prefix = page.getByLabel("Host prefix");
	const set = page.getByRole("button", { name: "Set fleet default" });
	await expect(page.getByTestId("current-default")).toHaveText(
		"Boxes that follow the default are reached at fleet-<site>.example.com",
	);
	await expect(page.getByText(/sign in/i)).toHaveCount(0);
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
		page.getByText(
			"Boxes that follow the default move to the new address. Boxes with their own domain stay where they are.",
		),
	).toBeVisible();
	await expect(page.getByTestId("preview")).toHaveText(
		"Boxes that follow the default will be reached at fleet-<site>.example.com",
	);
	await expect(set).toBeDisabled();
	await shot(page, "connections");

	// The default's domain with another prefix is a change.
	await prefix.fill("");
	await expect(set).toBeEnabled();
	await prefix.fill("fleet-");
	await expect(set).toBeDisabled();

	// Another domain starts with no prefix.
	await select.selectOption("a.example");
	await expect(prefix).toHaveValue("");
	await expect(page.getByTestId("preview")).toHaveText(
		"Boxes that follow the default will be reached at <site>.a.example",
	);
	await prefix.fill("-bad");
	await expect(page.getByTestId("host_prefix-error")).toBeVisible();
	await expect(set).toBeDisabled();
	await prefix.fill("fleetb-");
	await set.click();
	await expect(page.getByTestId("queued")).toHaveText(
		"Fleet default change queued. Follow it in History.",
	);
	await expect(page.getByTestId("pick-default")).toHaveCount(0);
	expect((await storedRequests()).map((r) => [r.kind, r.slug, r.args])).toEqual(
		[["default-domain", null, { domain: "a.example", host_prefix: "fleetb-" }]],
	);

	// A second change while one waits is refused by the server.
	await page.reload();
	await select.selectOption("a.example");
	await set.click();
	await expect(page.getByRole("alert")).toHaveText(
		"A domain change is already queued. Follow it in History.",
	);
	expect(await storedRequests()).toHaveLength(1);

	await page.goto("/history");
	await expect(page.getByTestId("request").first()).toContainText(
		"Set fleet default",
	);
	await expect(page.getByTestId("request").first()).toContainText(
		"to fleetb-<site>.a.example",
	);
	expect(errors).toEqual([]);
});

test("a Box page moves only that Box to its own domain, or back to the fleet default", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	await seedSite({
		slug: "site-2",
		own: { domain: "b.example", host_prefix: "ha-" },
	});
	await seedDomains({ domain: "example.com", host_prefix: "fleet-" }, [
		zone("b.example"),
		zone("example.com"),
		zone("pending.example", "pending"),
	]);
	const page = await signedInPage(browser, who, "/sites/site-1?tab=settings");
	const errors = collectErrors(page);
	const select = page.getByLabel("Domain", { exact: true });
	const preview = page.getByTestId("box-preview");
	const move = page.getByRole("button", { name: "Move this Box" });
	const change = page.getByRole("button", { name: "Change address" });
	await expect(page.getByTestId("site-address")).toHaveText(
		"fleet-site-1.example.com",
	);
	await expect(page.getByTestId("box-follows")).toHaveText(
		"The Box follows the fleet default domain.",
	);
	await change.click();
	await expect(select).toHaveValue("");
	await expect(select.locator("option")).toHaveText([
		"Fleet default (example.com)",
		"b.example",
		"example.com",
	]);
	await expect(move).toBeDisabled();
	await shot(page, "box-domain-default");

	await select.selectOption("b.example");
	await expect(page.getByLabel("Host prefix")).toHaveValue("");
	await expect(preview).toHaveText(
		"The Box will be reached at site-1.b.example",
	);
	await page.getByLabel("Host prefix").fill("ha-");
	await expect(preview).toHaveText(
		"The Box will be reached at ha-site-1.b.example",
	);
	await expect(
		page.getByText(
			"Only this Box moves. It gets a new tunnel, and its old address works until the new one answers.",
		),
	).toBeVisible();
	await shot(page, "box-domain");
	await move.click();
	await expect(page.getByTestId("queued")).toHaveText(
		"Move queued. Follow it in History.",
	);

	// The Box with its own domain starts on it, and can go back to the default.
	await call("/reset-requests");
	await page.goto("/sites/site-2?tab=settings");
	await expect(page.getByTestId("box-follows")).toHaveText(
		"The Box has its own domain.",
	);
	await change.click();
	await expect(select).toHaveValue("b.example");
	await expect(page.getByLabel("Host prefix")).toHaveValue("ha-");
	await expect(move).toBeDisabled();
	await shot(page, "box-domain-own");
	await select.selectOption("");
	await expect(page.getByLabel("Host prefix")).toHaveCount(0);
	await expect(preview).toHaveText(
		"The Box will be reached at fleet-site-2.example.com",
	);
	await move.click();
	await expect(page.getByTestId("queued")).toBeVisible();
	expect((await storedRequests()).map((r) => [r.kind, r.slug, r.args])).toEqual(
		[["site-domain", "site-2", {}]],
	);
	expect(errors).toEqual([]);
});

test("a Box page shows its hostname before the domain list is loaded", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	const page = await signedInPage(browser, who, "/sites/site-1?tab=settings");
	const errors = collectErrors(page);
	await expect(page.getByTestId("site-address")).toHaveText(
		"fleet-site-1.example.com",
	);
	await page.getByRole("button", { name: "Change address" }).click();
	await expect(page.getByTestId("not-loaded")).toBeVisible();
	await expect(page.getByTestId("move-box")).toHaveCount(0);
	expect(errors).toEqual([]);
});

test("a Box page shows its History, its blocked devices, and queues an exemption and its removal", async ({
	browser,
}) => {
	const inAnHour = new Date(Date.now() + 3_600_000).toISOString();
	await seedSite({
		slug: "site-1",
		blocked: [
			{
				ip: "192.168.1.66",
				mac: "aa:bb:cc:dd:ee:ff",
				tier: "strict",
				port: 22,
				until: inAnHour,
			},
			{
				ip: "2001:db8:aa:bb:1:2:3:4",
				mac: "",
				tier: "scan",
				port: null,
				until: inAnHour,
			},
		],
	});
	await seedEvents("site-1", [
		{
			at: "2026-12-12T06:00:00Z",
			kind: "history_gap",
			message: "",
			clock_set: true,
		},
		{
			at: "2026-12-12T07:58:00Z",
			kind: "power_cut",
			message: "The power was cut at 07:41 and came back at 07:58.",
			clock_set: false,
		},
		{
			at: "2026-12-12T08:37:03Z",
			kind: "cable_in",
			message: "The network cable is back in.",
			clock_set: true,
		},
	]);
	const page = await signedInPage(browser, who, "/sites/site-1");
	const errors = collectErrors(page);

	const history = page.getByTestId("history");
	await expect(history.locator("li")).toHaveCount(3);
	await expect(history.locator("li").first()).toContainText(
		"The network cable is back in.",
	);
	await expect(page.getByTestId("clock-not-set")).toHaveCount(1);
	await expect(history.locator("li").nth(1)).toContainText("The power was cut");
	await expect(page.getByTestId("history-gap")).toBeVisible();

	const blocked = page.getByTestId("blocked");
	await expect(blocked).toContainText(
		"Too many connections to the Box's SSH (port 22)",
	);
	await expect(blocked).toContainText("Scanned Home Assistant for open ports");
	await shot(page, "box-history");

	await blocked
		.getByRole("listitem")
		.filter({ hasText: "2001:db8:aa:bb:1:2:3:4" })
		.getByRole("button", { name: "Never block" })
		.click();
	await expect(
		blocked
			.getByRole("listitem")
			.filter({ hasText: "2001:db8:aa:bb:1:2:3:4" })
			.getByRole("button", { name: "Never blocked" }),
	).toBeDisabled();
	// The Never blocked list is on the Settings tab.
	await page.goto("/sites/site-1?tab=settings");
	await expect(page.getByTestId("exempt")).toContainText("2001:db8:aa:bb::/64");
	await expect(page.getByTestId("exempt")).toContainText("being added");
	expect(await storedRequests()).toEqual([
		{
			kind: "exempt",
			slug: "site-1",
			args: { address: "2001:db8:aa:bb::/64", action: "add" },
			requested_by: who,
			state: "queued",
		},
	]);

	// The worker ran it: Remove queues the removal.
	await call("/finish-requests");
	// The section polls every 15 s for Requests the worker finished.
	await expect(
		page
			.getByTestId("exempt")
			.getByRole("button", { name: "Remove", exact: true }),
	).toBeEnabled({ timeout: 20_000 });
	await page
		.getByTestId("exempt")
		.getByRole("button", { name: "Remove", exact: true })
		.click();
	await expect(page.getByTestId("exempt")).toContainText("being removed");
	expect((await storedRequests()).at(-1)).toEqual({
		kind: "exempt",
		slug: "site-1",
		args: { address: "2001:db8:aa:bb::/64", action: "remove" },
		requested_by: who,
		state: "queued",
	});
	await shot(page, "box-history-exempt");
	expect(errors).toEqual([]);
});

test("a Box page from an older CLI says it has no history yet, and shows no blocked devices", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	const page = await signedInPage(browser, who, "/sites/site-1");
	const errors = collectErrors(page);
	await expect(page.getByTestId("no-history")).toBeVisible();
	await expect(
		page.getByRole("heading", { name: "Blocked devices" }),
	).toHaveCount(0);
	expect(errors).toEqual([]);
});
