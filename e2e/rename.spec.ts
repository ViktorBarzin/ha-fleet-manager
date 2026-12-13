import { expect, type Page, test } from "@playwright/test";

import { app } from "../src/app.config";
import {
	addUser,
	call,
	collectErrors,
	finishRequests,
	openRarelyNeeded,
	poll,
	seedEvents,
	seedSite,
	shot,
	signedInPage,
	storedRequests,
} from "./fixtures";

let who = "";
let n = 0;
test.beforeEach(async () => {
	await call("/reset");
	// One account per test: the mock gives a re-added user a new sub.
	n += 1;
	who = `rename-${n}-${Date.now()}@example.com`;
	await addUser(who, [app.adminsGroup]);
});

const STEP7 =
	"site-a: failed at step 7 (apply): exit 1\nrun the same command again to finish";

function requestKinds(page: Page) {
	return page.getByRole("listitem").filter({ hasText: "Rename" });
}

test("rename.request, rename.slug-rules, rename.slug-free, rename.old-page, rename.recorded: a Site page renames the Site, refuses bad slugs, and opens the new page by itself", async ({
	browser,
}) => {
	await seedSite({ slug: "site-a" });
	await seedSite({ slug: "site-b" });
	await seedEvents("site-a", [
		{
			at: "2026-12-12T08:37:03Z",
			kind: "power_cut",
			message: "The power was cut.",
			clock_set: true,
		},
	]);
	const page = await signedInPage(browser, who, "/sites/site-a?tab=settings");
	await openRarelyNeeded(page);
	const errors = collectErrors(page);
	const to = page.getByLabel("New name");
	const confirm = page.getByLabel("Type site-a to confirm");
	const rename = page.getByRole("button", { name: "Rename", exact: true });
	const refusal = page.getByTestId("rename-to-error");

	await rename.click();
	await to.fill("Bad_Name");
	await expect(refusal).toHaveText(
		"The new slug takes 2 to 31 characters: a-z, 0-9 and -, starting with a letter or digit.",
	);
	await expect(rename).toBeDisabled();
	await to.fill("site-a");
	await expect(refusal).toHaveText("site-a is the Site's current slug.");
	// Another Site's slug passes the rules; the server says it is in use.
	await to.fill("site-b");
	await confirm.fill("site-a");
	await rename.click();
	await expect(refusal).toHaveText(
		"The slug site-b is in use by another Site.",
	);
	await shot(page, "rename-refused");
	expect(await storedRequests()).toEqual([]);

	await to.fill("site-c");
	await expect(refusal).toHaveCount(0);
	await confirm.fill("site");
	await expect(rename).toBeDisabled();
	await confirm.fill("site-a");
	await rename.click();
	await expect(page.getByTestId("rename-progress")).toContainText(
		"Renaming site-a to site-c",
	);
	await expect(to).toHaveCount(0);
	// Where the admin pressed Rename, the card says it is under way, and the
	// Site's Requests list shows it without waiting for a refetch.
	await expect(page.getByTestId("rename-card-progress")).toBeInViewport();
	await expect(page.getByTestId("rename-card-progress")).toContainText(
		"Renaming site-a to site-c",
	);
	await shot(page, "rename-queued");
	// History names both slugs of a queued rename (rename.recorded).
	const history = await page.context().newPage();
	await history.goto("/history");
	const queuedRow = history
		.getByTestId("request")
		.filter({ hasText: "Rename" });
	await expect(queuedRow.getByTestId("rename-slugs")).toHaveText(
		"site-a to site-c",
	);
	await expect(queuedRow).toContainText("queued");
	expect(await storedRequests()).toEqual([
		{
			kind: "rename",
			slug: "site-a",
			args: { to: "site-c" },
			requested_by: who,
			state: "queued",
		},
	]);

	// The worker runs it, then polls: the fleet lists the Site as site-c.
	await finishRequests();
	await poll([{ slug: "site-c" }, { slug: "site-b" }]);
	await expect(page).toHaveURL(/\/sites\/site-c$/);
	await expect(page.getByTestId("site-slug")).toHaveText("site-c");
	await expect(page.getByText("The power was cut.")).toBeVisible();
	await page
		.getByTestId("site-tabs")
		.getByRole("link", { name: "Activity" })
		.click();
	await expect(requestKinds(page)).toHaveCount(1);
	await expect(requestKinds(page).getByTestId("rename-slugs")).toHaveText(
		"site-a to site-c",
	);
	await shot(page, "rename-done");
	await history.reload();
	const doneRow = history.getByTestId("request").filter({ hasText: "Rename" });
	await expect(doneRow.getByTestId("rename-slugs")).toHaveText(
		"site-a to site-c",
	);
	await expect(doneRow).toContainText("done");
	await shot(history, "rename-history");
	await doneRow.getByRole("link", { name: "site-a" }).click();
	await expect(history.getByTestId("renamed-to")).toHaveText(
		"This Site was renamed to site-c.",
	);
	await history.close();

	await page.goto("/sites/site-a");
	await expect(page.getByTestId("renamed-to")).toHaveText(
		"This Site was renamed to site-c.",
	);
	await expect(page.getByTestId("no-site")).toHaveCount(0);
	await shot(page, "rename-old-page");
	await page.getByRole("link", { name: "site-c" }).click();
	await expect(page).toHaveURL(/\/sites\/site-c$/);
	expect(errors).toEqual([]);
});

const STEP1 =
	"site-a: failed at step 1 (find the Box): the Box could not be reached\nrun the same command again to finish\nexit code 1";

test("rename.resume, rename.reports-step, rename.mark-blocks-applies: a stopped rename names its step and blocks nothing; Finish rename queues the same pair under either slug and stays until it finishes", async ({
	browser,
}) => {
	await seedSite({ slug: "site-a" });
	await seedSite({ slug: "site-d" });
	const page = await signedInPage(browser, who, "/sites/site-a?tab=settings");
	await openRarelyNeeded(page);
	const errors = collectErrors(page);
	await page.getByRole("button", { name: "Rename", exact: true }).click();
	await page.getByLabel("New name").fill("site-b");
	await page.getByLabel("Type site-a to confirm").fill("site-a");
	await page.getByRole("button", { name: "Rename", exact: true }).click();
	await expect(page.getByTestId("rename-progress")).toBeVisible();

	// It stopped after the site list moved: the fleet lists site-b.
	await finishRequests("failed", STEP7);
	await poll([{ slug: "site-b", renamed_from: "site-a" }, { slug: "site-d" }]);
	const stopped = page.getByTestId("rename-stopped");
	await expect(stopped).toHaveText(
		"The rename of site-a to site-b stopped: site-a: failed at step 7 (apply): exit 1. The Site keeps working. Finishing it skips the steps already done.",
	);
	const finish = page.getByRole("button", { name: "Finish rename to site-b" });
	await expect(finish).toBeVisible();
	await expect(page).toHaveURL(/\/sites\/site-a\?tab=settings$/);
	await expect(page.getByTestId("no-site")).toHaveCount(0);
	await shot(page, "rename-stopped-old");

	// The new slug's page offers the same, and no other rename.
	await page.goto("/sites/site-b?tab=settings");
	await openRarelyNeeded(page);
	await expect(stopped).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Rename", exact: true }),
	).toHaveCount(0);
	await shot(page, "rename-stopped-new");
	await finish.click();
	await expect(page.getByTestId("rename-progress")).toContainText(
		"Renaming site-a to site-b",
	);
	expect(
		(await storedRequests()).map((r) => [r.kind, r.slug, r.args, r.state]),
	).toEqual([
		["rename", "site-b", { to: "site-b", from: "site-a" }, "failed"],
		["rename", "site-a", { to: "site-b" }, "queued"],
	]);

	// While it is queued, a change that applies Site settings is refused.
	await page.goto("/sites/site-d?tab=settings");
	await openRarelyNeeded(page);
	await page.getByRole("button", { name: "Rotate tunnel" }).click();
	await expect(page.getByRole("alert")).toContainText(
		"A rename of site-a to site-b is already queued.",
	);

	// The Finish stops at step 1: both pages keep Finish rename, with that reason.
	await finishRequests("failed", STEP1);
	for (const slug of ["site-a", "site-b"]) {
		await page.goto(`/sites/${slug}?tab=settings`);
		await expect(stopped).toHaveText(
			"The rename of site-a to site-b stopped: site-a: failed at step 1 (find the Box): the Box could not be reached. The Site keeps working. Finishing it skips the steps already done.",
		);
		await expect(finish).toBeVisible();
	}
	await shot(page, "rename-finish-retry");

	// The stopped rename blocks nothing here: a tunnel rotation is queued.
	await page.goto("/sites/site-d?tab=settings");
	await openRarelyNeeded(page);
	await page.getByRole("button", { name: "Rotate tunnel" }).click();
	await expect
		.poll(async () => (await storedRequests()).map((r) => r.kind))
		.toEqual(["rename", "rename", "rotate"]);
	await finishRequests();

	// Done: the new page stays, and can rename again.
	await page.goto("/sites/site-b?tab=settings");
	await openRarelyNeeded(page);
	await finish.click();
	await expect(page.getByTestId("rename-progress")).toBeVisible();
	await finishRequests();
	await poll([{ slug: "site-b" }, { slug: "site-d" }]);
	await expect(page.getByTestId("rename-progress")).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: "Rename", exact: true }),
	).toBeVisible();
	await expect(page).toHaveURL(/\/sites\/site-b\?tab=settings$/);
	await page.goto("/sites/site-a");
	await expect(page.getByTestId("renamed-to")).toHaveText(
		"This Site was renamed to site-b.",
	);
	expect(errors).toEqual([]);
});

test("rename.resume, rename.history-kept: a stopped rename finished with homelab fleet rename at the devvm clears Finish rename by itself", async ({
	browser,
}) => {
	await seedSite({ slug: "site-a" });
	const page = await signedInPage(browser, who, "/sites/site-a?tab=settings");
	await openRarelyNeeded(page);
	const errors = collectErrors(page);
	await page.getByRole("button", { name: "Rename", exact: true }).click();
	await page.getByLabel("New name").fill("site-b");
	await page.getByLabel("Type site-a to confirm").fill("site-a");
	await page.getByRole("button", { name: "Rename", exact: true }).click();
	await expect(page.getByTestId("rename-progress")).toBeVisible();
	await finishRequests(
		"failed",
		"site-a: failed at step 9 (wait for the address): it answers 530\nrun the same command again to finish\nexit code 1",
	);
	await poll([{ slug: "site-b", renamed_from: "site-a" }]);
	await page.goto("/sites/site-b?tab=settings");
	await openRarelyNeeded(page);
	const finish = page.getByRole("button", { name: "Finish rename to site-b" });
	await expect(finish).toBeVisible();
	// Finished at the devvm: the next poll no longer names site-a.
	await poll([{ slug: "site-b" }]);
	await expect(finish).toHaveCount(0);
	await expect(page.getByTestId("rename-stopped")).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: "Rename", exact: true }),
	).toBeVisible();
	await shot(page, "rename-finished-at-devvm");
	await page.goto("/sites/site-a");
	await expect(page.getByTestId("renamed-to")).toHaveText(
		"This Site was renamed to site-b.",
	);
	expect(errors).toEqual([]);
});

const TUNNELS =
	"homelab: cannot rename site-a to site-b: the Site has 2 tunnels, so a domain move is unfinished; finish it by running the same homelab fleet domain command again; nothing changed\nexit code 1";

test("rename.single-tunnel, rename.request, rename.mark-blocks-applies: a rename the CLI refused shows why, blocks nothing, and keeps the Rename card", async ({
	browser,
}) => {
	await seedSite({ slug: "site-a" });
	await seedSite({ slug: "site-d" });
	const page = await signedInPage(browser, who, "/sites/site-a?tab=settings");
	await openRarelyNeeded(page);
	const errors = collectErrors(page);
	await page.getByRole("button", { name: "Rename", exact: true }).click();
	await page.getByLabel("New name").fill("site-b");
	await page.getByLabel("Type site-a to confirm").fill("site-a");
	await page.getByRole("button", { name: "Rename", exact: true }).click();
	await expect(page.getByTestId("rename-progress")).toBeVisible();

	await finishRequests("failed", TUNNELS);
	await poll([{ slug: "site-a" }, { slug: "site-d" }]);
	await expect(page.getByTestId("rename-refused")).toHaveText(
		"The rename of site-a to site-b stopped before it changed anything: cannot rename site-a to site-b: the Site has 2 tunnels, so a domain move is unfinished; finish it by running the same homelab fleet domain command again; nothing changed. Rename the Site again under Settings, Rarely needed.",
	);
	await expect(
		page.getByRole("button", { name: "Finish rename to site-b" }),
	).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: "Rename", exact: true }),
	).toBeVisible();
	await shot(page, "rename-cli-refused");

	// Other changes go ahead: rotating a tunnel is queued.
	await page.goto("/sites/site-d?tab=settings");
	await openRarelyNeeded(page);
	await page.getByRole("button", { name: "Rotate tunnel" }).click();
	await expect(page.getByRole("alert")).toHaveCount(0);
	await expect
		.poll(async () => (await storedRequests()).map((r) => r.kind))
		.toEqual(["rename", "rotate"]);
	expect(errors).toEqual([]);
});
