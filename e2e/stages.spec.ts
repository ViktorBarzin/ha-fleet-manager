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

let who = "";
let n = 0;
test.beforeEach(async () => {
	await call("/reset");
	n += 1;
	who = `stages-${n}-${Date.now()}@example.com`;
	await addUser(who, [app.adminsGroup]);
});

const minutesAgo = (m: number) =>
	new Date(Date.now() - m * 60_000).toISOString();

function entry(
	serial: string,
	slug: string,
	over: Record<string, unknown> = {},
) {
	return {
		serial,
		slug,
		location: "Shop",
		profile: "wyse-5070",
		state: "allowed",
		has_bundle: true,
		expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
		created_at: minutesAgo(40),
		last_seen_at: null,
		claimed_at: null,
		ready_at: null,
		not_seen_notified: false,
		...over,
	};
}

test("a Site without a Service tag is planned, then enrolled from its page", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/enroll");
	const errors = collectErrors(page);
	await page.getByLabel("Site").fill("site-5");
	await page.getByLabel("Profile").selectOption("sim-qemu");
	await page.getByLabel("Location").fill("Shop 5");
	await page.getByRole("button", { name: "Save as planned" }).click();
	await expect(page.getByTestId("plan-saved")).toBeVisible();
	expect(await storedRequests()).toEqual([]);

	await page.getByRole("link", { name: "Fleet", exact: true }).click();
	const row = page.getByTestId("site").filter({ hasText: "site-5" });
	await expect(row.getByTestId("stage")).toContainText(
		"Waiting for the Service tag",
	);
	await expect(page.getByTestId("summary")).toContainText("1 waiting");

	await row.getByRole("link", { name: "site-5" }).click();
	await expect(page.getByTestId("stage-title")).toHaveText(
		"Waiting for the Service tag",
	);
	// The plan's profile is preselected; the Enroll may pick another.
	const profile = page.getByLabel("Profile");
	await expect(profile).toHaveValue("sim-qemu");
	await shot(page, "plan-profile");
	await profile.selectOption("wyse-5070");
	await page.getByLabel("Service tag from the label").fill("ab1");
	await page.getByRole("button", { name: "Enroll" }).click();
	await expect(page.getByText("5 to 20 letters and digits")).toBeVisible();
	await page.getByLabel("Service tag from the label").fill("xyz9876");
	await page.getByRole("button", { name: "Enroll" }).click();
	await expect(page.getByTestId("plan-enroll-queued")).toBeVisible();
	await expect(page.getByTestId("stage-title")).toHaveText("Enrolling");
	expect(await storedRequests()).toEqual([
		{
			kind: "enroll",
			slug: "site-5",
			args: {
				service_tag: "XYZ9876",
				profile: "wyse-5070",
				location: "Shop 5",
				timezone: "Europe/Sofia",
			},
			requested_by: who,
			state: "queued",
		},
	]);
	expect(errors).toEqual([]);
});

test("the Fleet shows each Site's Stage, and a Site's page times every step", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	await call("/boot", {
		entries: [
			entry("ABC1234", "site-1", {
				state: "ready",
				claimed_at: minutesAgo(30),
				ready_at: minutesAgo(18),
			}),
			entry("NEW0001", "site-2", { last_seen_at: minutesAgo(6) }),
		],
		events: {
			NEW0001: [
				{ id: 3, kind: "installer-served", detail: null, at: minutesAgo(6) },
				{ id: 2, kind: "allowed", detail: null, at: minutesAgo(40) },
			],
		},
	});
	const page = await signedInPage(browser, who, "/enroll");
	const errors = collectErrors(page);
	await page.getByLabel("Site").fill("site-2");
	await page.getByLabel("Service tag").fill("NEW0001");
	await page.getByRole("button", { name: "Enroll" }).click();
	await expect(page.getByTestId("enroll-queued")).toBeVisible();

	await page.getByRole("link", { name: "Fleet", exact: true }).click();
	const stage = (slug: string) =>
		page.getByTestId("site").filter({ hasText: slug }).getByTestId("stage");
	await expect(stage("site-1")).toContainText("Live");
	await expect(stage("site-2")).toContainText("Installing");
	await expect(page.getByTestId("summary")).toContainText("1 in progress");
	await expect(page.getByTestId("summary")).toContainText("1 live");

	await page.getByRole("link", { name: "site-2" }).click();
	await expect(page.getByTestId("stage-title")).toHaveText("Installing");
	const steps = page.getByTestId("timeline-step");
	await expect(steps).toHaveCount(6);
	await expect(steps.nth(1)).toContainText("Enrolled40 min ago");
	await expect(steps.nth(2)).toContainText("Booted from the stick6 min ago");
	expect(errors).toEqual([]);
});

test("How it works lists the six steps and draws the parts", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/how");
	const errors = collectErrors(page);
	await expect(page.getByTestId("how-steps").locator("li")).toHaveCount(6);
	await expect(page.getByTestId("parts-diagram")).toBeVisible();
	expect(errors).toEqual([]);
});

test("deleting a plan goes back to the Fleet, and the Site is gone", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/enroll");
	const errors = collectErrors(page);
	await page.getByLabel("Site").fill("site-8");
	await page.getByRole("button", { name: "Save as planned" }).click();
	await page.getByRole("link", { name: "its page" }).click();
	await page.getByRole("button", { name: "Delete this plan" }).click();
	await expect(page.getByTestId("no-sites")).toBeVisible();
	expect(await call("/plans")).toEqual({ plans: [] });
	await page.goto("/sites/site-8");
	await expect(page.getByTestId("no-site")).toBeVisible();
	expect(errors).toEqual([]);
});
