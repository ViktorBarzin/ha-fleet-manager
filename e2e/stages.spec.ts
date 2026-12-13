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
	await page.getByRole("button", { name: "Add Site" }).click();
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

/** Enroll a Site from the form, then open its page. */
async function enrolledSitePage(
	browser: Parameters<typeof signedInPage>[0],
	slug: string,
	tag: string,
) {
	const page = await signedInPage(browser, who, "/enroll");
	await page.getByLabel("Site").fill(slug);
	await page.getByLabel("Service tag").fill(tag);
	await page.getByRole("button", { name: "Add Site" }).click();
	await expect(page.getByTestId("enroll-queued")).toBeVisible();
	await page.goto(`/sites/${slug}`);
	return page;
}

const ev = (id: number, kind: string, minutes: number, detail?: string) => ({
	id,
	kind,
	detail: detail ?? null,
	at: minutesAgo(minutes),
});

test("an installing Box shows a progress bar from its own reports", async ({
	browser,
}) => {
	await call("/boot", {
		entries: [entry("INST001", "site-3", { last_seen_at: minutesAgo(9) })],
		events: {
			INST001: [
				ev(6, "install-stage", 2, "installing-system"),
				ev(5, "install-stage", 4, "preparing"),
				ev(4, "installer-started", 5),
				ev(3, "installer-served", 9),
				ev(2, "allowed", 40),
			],
		},
	});
	const page = await enrolledSitePage(browser, "site-3", "INST001");
	const errors = collectErrors(page);
	await expect(page.getByTestId("install-label")).toHaveText(
		"Installing Ubuntu",
	);
	const bar = page.getByRole("progressbar", { name: "Install progress" });
	const percent = Number(await bar.getAttribute("aria-valuenow"));
	expect(percent).toBeGreaterThan(20);
	expect(percent).toBeLessThan(50);
	await expect(page.getByTestId("install-left")).toContainText(
		/^\d+%, about \d+ minutes left$/,
	);
	await expect(page.getByTestId("install-note")).toContainText(
		"From the Box's own reports",
	);
	await expect(page.getByTestId("stage-title")).toHaveText("Installing");
	await expect(page.getByTestId("timeline-step")).toHaveCount(6);
	await shot(page, "install-progress-installing");
	expect(errors).toEqual([]);
});

test("the installer download has no signal, so its bar is an estimate", async ({
	browser,
}) => {
	await call("/boot", {
		entries: [entry("DOWN002", "site-4", { last_seen_at: minutesAgo(1) })],
		events: {
			DOWN002: [ev(3, "installer-served", 1), ev(2, "allowed", 40)],
		},
	});
	const page = await enrolledSitePage(browser, "site-4", "DOWN002");
	await expect(page.getByTestId("install-label")).toHaveText(
		"Downloading the installer",
	);
	await expect(page.getByTestId("install-note")).toContainText(
		"Estimated from time",
	);
	await shot(page, "install-progress-download");
});

test("the first configuration shows the role the Box is on", async ({
	browser,
}) => {
	await call("/boot", {
		entries: [
			entry("CONF003", "site-6", {
				state: "claimed",
				last_seen_at: minutesAgo(8),
				claimed_at: minutesAgo(9),
			}),
		],
		events: {
			CONF003: [
				ev(9, "configuring", 1, "haos"),
				ev(8, "configuring", 5, "base"),
				ev(7, "local-boot", 8, "claimed"),
				ev(6, "claimed", 9),
				ev(4, "installer-started", 22),
				ev(3, "installer-served", 25),
				ev(2, "allowed", 60),
			],
		},
	});
	const page = await enrolledSitePage(browser, "site-6", "CONF003");
	await expect(page.getByTestId("install-label")).toHaveText(
		"Installing Home Assistant",
	);
	const percent = Number(
		await page.getByRole("progressbar").getAttribute("aria-valuenow"),
	);
	expect(percent).toBeGreaterThan(60);
	await expect(page.getByTestId("stage-title")).toHaveText(
		"First boot and configuration",
	);
	await shot(page, "install-progress-configuring");
});

test("a failed configuration shows its cause and log under the failed step", async ({
	browser,
}) => {
	const log = [
		"TASK [base : Install the box's packages] ***",
		'fatal: [localhost]: FAILED! => {"changed": false, "msg": "Failed to update apt cache: unknown reason"}',
		"PLAY RECAP ***",
		"localhost : ok=3 changed=0 unreachable=0 failed=1",
	].join("\n");
	await call("/boot", {
		entries: [
			entry("FAIL004", "site-7", {
				state: "failed",
				last_seen_at: minutesAgo(10),
				claimed_at: minutesAgo(12),
			}),
		],
		events: {
			FAIL004: [
				ev(
					8,
					"failed",
					3,
					`ansible-pull exited 2 in TASK [base : Install the box's packages]\n${log}`,
				),
				ev(7, "configuring", 8, "base"),
				ev(6, "claimed", 12),
				ev(3, "installer-served", 30),
				ev(2, "allowed", 60),
			],
		},
	});
	const page = await enrolledSitePage(browser, "site-7", "FAIL004");
	const errors = collectErrors(page);
	await expect(page.getByTestId("stage-title")).toHaveText(
		"The configuration failed",
	);
	await expect(page.getByTestId("stage-detail")).toHaveText(
		"ansible-pull exited 2 in TASK [base : Install the box's packages]",
	);
	await expect(page.getByTestId("stage-log")).toContainText(
		"Failed to update apt cache: unknown reason",
	);
	await expect(page.getByTestId("install-bar")).toHaveCount(0);
	await shot(page, "install-failed-log");
	expect(errors).toEqual([]);
});

test("a Locked Box shows Locked on the Fleet, and its page names the changed parts", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1", online: false, result: "failed" });
	await call("/boot", {
		entries: [
			entry("ABC1234", "site-1", {
				state: "ready",
				last_seen_at: minutesAgo(10),
				claimed_at: minutesAgo(30),
				ready_at: minutesAgo(20),
				locked_at: minutesAgo(3),
			}),
		],
		events: {
			ABC1234: [
				{ id: 5, kind: "locked", detail: "PCR 4, 9", at: minutesAgo(3) },
				{ id: 4, kind: "ready", detail: null, at: minutesAgo(20) },
				{ id: 3, kind: "claimed", detail: null, at: minutesAgo(30) },
				{ id: 1, kind: "allowed", detail: null, at: minutesAgo(40) },
			],
		},
	});
	const page = await signedInPage(browser, who, "/");
	const errors = collectErrors(page);
	await expect(page.getByTestId("site").getByTestId("stage")).toContainText(
		"Locked",
	);
	await shot(page, "fleet-locked");

	await page.getByRole("link", { name: "site-1" }).click();
	// page.locked-above-tabs: the notice and the key come before the tabs.
	await expect(
		page.getByTestId("site-header").getByTestId("stage-title"),
	).toHaveText("Locked");
	const notice = page.getByTestId("locked");
	await expect(notice.getByRole("listitem")).toHaveText([
		"PCR 4: boot loader or kernel image",
		"PCR 9: kernel or initrd files",
	]);
	await expect(notice).toContainText(
		"Reveal the Recovery key below and give it to the person at the Box",
	);
	await expect(
		page.getByRole("button", { name: "Show Recovery key" }),
	).toBeVisible();
	await shot(page, "box-locked");
	expect(errors).toEqual([]);
});
