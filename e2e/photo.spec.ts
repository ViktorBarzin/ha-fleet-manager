import { expect, type Locator, type Page, test } from "@playwright/test";

import { app } from "../src/app.config";
import {
	addUser,
	call,
	collectErrors,
	seedSite,
	shot,
	signedInPage,
	storedPhotos,
} from "./fixtures";

let who = "";
let n = 0;
test.beforeEach(async () => {
	await call("/reset");
	// One account per test: the mock gives a re-added user a new sub.
	n += 1;
	who = `photo-${n}-${Date.now()}@example.com`;
	await addUser(who, [app.adminsGroup]);
});

/** A PNG of one colour with a darker stripe, drawn in the page: never a real photo. */
async function picture(
	page: Page,
	width: number,
	height: number,
	color: string,
): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
	const dataUrl = await page.evaluate(
		({ width, height, color }) => {
			const canvas = document.createElement("canvas");
			canvas.width = width;
			canvas.height = height;
			const context = canvas.getContext("2d");
			if (!context) throw new Error("no 2d canvas");
			context.fillStyle = color;
			context.fillRect(0, 0, width, height);
			context.fillStyle = "rgba(0, 0, 0, 0.3)";
			context.fillRect(0, 0, width, Math.round(height / 10));
			return canvas.toDataURL("image/png");
		},
		{ width, height, color },
	);
	return {
		name: "picture.png",
		mimeType: "image/png",
		buffer: Buffer.from(dataUrl.split(",")[1] ?? "", "base64"),
	};
}

/** The colour at the middle of a loaded <img>, as [r, g, b]. */
async function middleColor(img: Locator): Promise<number[]> {
	await expect(img).toHaveJSProperty("complete", true);
	return img.evaluate((node) => {
		if (!(node instanceof HTMLImageElement)) throw new Error("not an img");
		const canvas = document.createElement("canvas");
		canvas.width = node.naturalWidth;
		canvas.height = node.naturalHeight;
		const context = canvas.getContext("2d");
		if (!context) throw new Error("no 2d canvas");
		context.drawImage(node, 0, 0);
		const x = Math.floor(node.naturalWidth / 2);
		const y = Math.floor(node.naturalHeight / 2);
		return [...context.getImageData(x, y, 1, 1).data.slice(0, 3)];
	});
}

async function naturalSize(img: Locator): Promise<number[]> {
	await expect(img).toHaveJSProperty("complete", true);
	return img.evaluate((node) =>
		node instanceof HTMLImageElement
			? [node.naturalWidth, node.naturalHeight]
			: [],
	);
}

async function addPhoto(
	page: Page,
	width: number,
	height: number,
	color: string,
): Promise<void> {
	const img = page.getByTestId("site-photo");
	const before = (await img.count()) ? await img.getAttribute("src") : null;
	await page
		.getByTestId("photo-input")
		.setInputFiles(await picture(page, width, height, color));
	await expect(img).toBeVisible();
	if (before) await expect(img).not.toHaveAttribute("src", before);
	await expect(img).toHaveJSProperty("complete", true);
}

/** Feedback in the Photo card ends above the photo, so a tall photo never pushes it off-screen. */
async function expectAbovePhoto(page: Page, feedback: Locator): Promise<void> {
	const box = await feedback.boundingBox();
	const photo = await page.getByTestId("site-photo").boundingBox();
	if (!box || !photo) throw new Error("feedback or photo not laid out");
	expect(box.y + box.height).toBeLessThanOrEqual(photo.y);
}

const RED = "rgb(220, 30, 30)";
const BLUE = "rgb(30, 60, 220)";

test("photo.add-on-site-page: a picture added on a Site page shows there, as a JPEG of at most 1600 pixels, also after a reload", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	const page = await signedInPage(browser, who, "/sites/site-1?tab=settings");
	const errors = collectErrors(page);
	await expect(page.getByTestId("no-photo")).toBeVisible();
	const add = page.getByRole("button", { name: "Add photo" });
	await expect(add).toBeVisible();
	await expect(page.getByTestId("photo-input")).toHaveAttribute(
		"accept",
		"image/*",
	);
	await expect(page.getByTestId("photo-input")).not.toHaveAttribute(
		"capture",
		/.*/,
	);

	// photo.shrink-before-send: a 3000 x 2000 picture arrives as a 1600 x 1067 JPEG.
	await addPhoto(page, 3000, 2000, RED);
	const img = page.getByTestId("site-photo");
	expect(await naturalSize(img)).toEqual([1600, 1067]);
	const stored = await storedPhotos();
	expect(stored).toHaveLength(1);
	expect(stored[0]).toMatchObject({
		slug: "site-1",
		photo_type: "image/jpeg",
		thumb_type: "image/jpeg",
		updated_by: who,
	});
	await expect(
		page.getByRole("button", { name: "Replace photo" }),
	).toBeVisible();
	await expect(page.getByTestId("no-photo")).toHaveCount(0);
	await shot(page, "photo-site-page");

	// photo.site-page-shows: the photo is still there after a reload.
	await page.reload();
	await expect(page.getByTestId("site-photo")).toBeVisible();
	expect(await naturalSize(page.getByTestId("site-photo"))).toEqual([
		1600, 1067,
	]);
	expect(errors).toEqual([]);
});

test("photo.replace: adding another picture replaces the old one", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	const page = await signedInPage(browser, who, "/sites/site-1?tab=settings");
	const errors = collectErrors(page);
	await addPhoto(page, 800, 600, RED);
	const img = page.getByTestId("site-photo");
	const [r1, , b1] = await middleColor(img);
	expect(r1).toBeGreaterThan(150);
	expect(b1).toBeLessThan(100);
	const first = await img.getAttribute("src");

	await addPhoto(page, 600, 800, BLUE);
	expect(await img.getAttribute("src")).not.toBe(first);
	expect(await naturalSize(img)).toEqual([600, 800]);
	const [r2, , b2] = await middleColor(img);
	expect(r2).toBeLessThan(100);
	expect(b2).toBeGreaterThan(150);
	expect(await storedPhotos()).toHaveLength(1);
	expect(errors).toEqual([]);
});

test("photo.delete: a deleted photo leaves the Site page offering Add photo", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	const page = await signedInPage(browser, who, "/sites/site-1?tab=settings");
	const errors = collectErrors(page);
	await addPhoto(page, 400, 300, RED);

	await page.getByRole("button", { name: "Delete photo" }).click();
	const confirm = page.getByTestId("delete-photo-confirm");
	await expect(confirm).toBeVisible();
	// The question shows next to the button, not below the photo.
	await expect(confirm).toBeInViewport();
	await expectAbovePhoto(page, confirm);
	// Keep it changes nothing.
	await confirm.getByRole("button", { name: "Keep it" }).click();
	await expect(confirm).toHaveCount(0);
	expect(await storedPhotos()).toHaveLength(1);

	await page.getByRole("button", { name: "Delete photo" }).click();
	await confirm.getByRole("button", { name: "Delete", exact: true }).click();
	await expect(page.getByTestId("no-photo")).toBeVisible();
	await expect(page.getByTestId("site-photo")).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Add photo" })).toBeVisible();
	await expect(page.getByRole("button", { name: "Delete photo" })).toHaveCount(
		0,
	);
	expect(await storedPhotos()).toEqual([]);
	await page.reload();
	await expect(page.getByTestId("no-photo")).toBeVisible();
	expect(errors).toEqual([]);
});

test("photo.fleet-thumbnail: the Fleet list starts each row with the thumbnail or a placeholder of the same size, and the row still opens the Site", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	await seedSite({ slug: "site-2" });
	const page = await signedInPage(browser, who, "/sites/site-1?tab=settings");
	const errors = collectErrors(page);
	await addPhoto(page, 2000, 1000, RED);

	await page
		.getByRole("navigation")
		.getByRole("link", { name: "Fleet", exact: true })
		.click();
	const withPhoto = page.getByTestId("site").filter({ hasText: "site-1" });
	const without = page.getByTestId("site").filter({ hasText: "site-2" });
	const thumb = withPhoto.getByTestId("site-thumb");
	await expect(thumb).toBeVisible();
	// The thumbnail is the first cell of the row.
	await expect(
		withPhoto.locator("td").first().getByTestId("site-thumb"),
	).toBeVisible();
	await expect(thumb).toHaveAttribute("src", /size=thumb&v=\d+/);
	// THUMB_LONG_SIDE: 160 pixels on the long side.
	expect(await naturalSize(thumb)).toEqual([160, 80]);
	const [r, , b] = await middleColor(thumb);
	expect(r).toBeGreaterThan(150);
	expect(b).toBeLessThan(100);
	const empty = without.locator("td").first().getByTestId("site-thumb-empty");
	await expect(empty).toBeVisible();
	await expect(without.getByTestId("site-thumb")).toHaveCount(0);
	const a = await thumb.boundingBox();
	const e = await empty.boundingBox();
	expect(a && e && [a.width, a.height]).toEqual(e && [e.width, e.height]);
	await shot(page, "photo-fleet-list");
	await page.getByRole("button", { name: "Dark" }).click();
	await shot(page, "photo-fleet-list-dark");

	// A click on the thumbnail opens the Site, like a click anywhere in the row.
	await thumb.click();
	await expect(page).toHaveURL(/\/sites\/site-1$/);
	// page.header: the Site page's header starts with the same thumbnail.
	await expect(
		page.getByTestId("site-header").getByTestId("site-thumb"),
	).toBeVisible();
	expect(errors).toEqual([]);
});

test("photo.live-update: a photo added or deleted in one tab shows on the other tabs' Fleet list and Site page without a reload", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	const a = await signedInPage(browser, who, "/sites/site-1?tab=settings");
	const list = await signedInPage(browser, who, "/");
	const site = await signedInPage(browser, who, "/sites/site-1?tab=settings");
	await expect(a.getByTestId("no-photo")).toBeVisible();
	await expect(list.getByTestId("site-thumb-empty")).toBeVisible();
	await expect(site.getByTestId("no-photo")).toBeVisible();
	// Let the EventSources open before the write.
	await list.waitForTimeout(500);
	let reloaded = false;
	for (const p of [list, site])
		p.on("framenavigated", () => {
			reloaded = true;
		});

	await addPhoto(a, 640, 480, BLUE);
	await expect(list.getByTestId("site-thumb")).toBeVisible({ timeout: 2_000 });
	await expect(site.getByTestId("site-photo")).toBeVisible({ timeout: 2_000 });
	const [r, , b] = await middleColor(site.getByTestId("site-photo"));
	expect(r).toBeLessThan(100);
	expect(b).toBeGreaterThan(150);

	await a.getByRole("button", { name: "Delete photo" }).click();
	await a.getByRole("button", { name: "Delete", exact: true }).click();
	await expect(a.getByTestId("no-photo")).toBeVisible();
	await expect(list.getByTestId("site-thumb-empty")).toBeVisible({
		timeout: 2_000,
	});
	await expect(site.getByTestId("no-photo")).toBeVisible({ timeout: 2_000 });
	expect(reloaded).toBe(false);
});

test("photo.accepts-images-only: a file the browser cannot read is refused with a message, nothing is sent, and the old photo stays", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	const page = await signedInPage(browser, who, "/sites/site-1?tab=settings");
	await addPhoto(page, 400, 300, RED);
	const src = await page.getByTestId("site-photo").getAttribute("src");
	const before = await storedPhotos();
	const sent: string[] = [];
	page.on("request", (req) => {
		if (req.method() === "PUT") sent.push(req.url());
	});
	await page
		.getByRole("button", { name: "Replace photo" })
		.scrollIntoViewIfNeeded();

	await page.getByTestId("photo-input").setInputFiles({
		name: "notes.jpg",
		mimeType: "image/jpeg",
		buffer: Buffer.from("these are notes, not a picture\n"),
	});
	await expect(page.getByRole("alert")).toContainText(
		"could not read the picture",
	);
	// The reason shows next to the button that was used, without a scroll.
	await expect(page.getByRole("alert")).toBeInViewport();
	await expectAbovePhoto(page, page.getByRole("alert"));
	await expect(page.getByTestId("site-photo")).toHaveAttribute(
		"src",
		src ?? "",
	);
	expect(sent).toEqual([]);
	expect(await storedPhotos()).toEqual(before);
});

test("photo.accepts-images-only: the server's refusal shows on the page, and the old photo stays", async ({
	browser,
}) => {
	await seedSite({ slug: "site-1" });
	const page = await signedInPage(browser, who, "/sites/site-1?tab=settings");
	await addPhoto(page, 400, 300, RED);
	const src = await page.getByTestId("site-photo").getAttribute("src");
	const before = await storedPhotos();

	// Swap the shrunk photo for text on its way out, as a page that skipped
	// the shrinking might send; the real server judges it by its bytes.
	await page.route("**/api/sites/site-1/photo", async (route) => {
		if (route.request().method() !== "PUT") return route.fallback();
		const form = new FormData();
		form.append(
			"photo",
			new Blob(["these are notes, not a picture\n"], { type: "image/jpeg" }),
			"photo.jpg",
		);
		form.append(
			"thumb",
			new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])], {
				type: "image/jpeg",
			}),
			"thumb.jpg",
		);
		const body = new Response(form);
		await route.continue({
			postData: Buffer.from(await body.arrayBuffer()),
			headers: {
				...route.request().headers(),
				"content-type": body.headers.get("content-type") ?? "",
			},
		});
	});
	await page
		.getByTestId("photo-input")
		.setInputFiles(await picture(page, 400, 300, BLUE));
	await expect(page.getByRole("alert")).toContainText(
		"is not a JPEG, PNG or WebP picture",
	);
	await expect(page.getByTestId("site-photo")).toHaveAttribute(
		"src",
		src ?? "",
	);
	await expect(
		page.getByRole("button", { name: "Replace photo" }),
	).toBeEnabled();
	expect(await storedPhotos()).toEqual(before);
});

test("photo.one-per-site: a Planned Site takes a photo on its page, and keeps it once its Box enrolls", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/enroll");
	const errors = collectErrors(page);
	await page.getByLabel("Site").fill("site-5");
	await page.getByRole("button", { name: "Save as planned" }).click();
	await expect(page.getByTestId("plan-saved")).toBeVisible();
	await page.goto("/sites/site-5");
	await expect(
		page.getByRole("heading", { name: "Planned Site" }),
	).toBeVisible();
	await expect(page.getByRole("button", { name: "Add photo" })).toBeVisible();

	await addPhoto(page, 1200, 900, RED);
	await page.getByRole("button", { name: "Dark" }).click();
	await shot(page, "photo-planned-site-dark");
	await page
		.getByRole("navigation")
		.getByRole("link", { name: "Fleet", exact: true })
		.click();
	await expect(
		page
			.getByTestId("site")
			.filter({ hasText: "site-5" })
			.getByTestId("site-thumb"),
	).toBeVisible();

	// The Box enrolls under the same slug: the worker's poll brings its status.
	await seedSite({ slug: "site-5" });
	await page.goto("/sites/site-5?tab=settings");
	await expect(page.getByTestId("site-header")).toBeVisible();
	await expect(page.getByTestId("site-photo")).toBeVisible();
	expect(await storedPhotos()).toHaveLength(1);
	expect(errors).toEqual([]);
});
