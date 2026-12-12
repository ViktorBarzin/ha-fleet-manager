import { expect, type Page, test } from "@playwright/test";

import { app } from "../src/app.config";
import { addUser, call, collectErrors, shot, signedInPage } from "./fixtures";

let who = "";
test.beforeEach(async () => {
	await call("/reset");
	who = `stick-${Date.now()}@example.com`;
	await addUser(who, [app.adminsGroup]);
});

const WINDOWS_UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
const MAC_UA =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * The native folder picker cannot be driven; the browser's private file
 * system stands in for the stick, so the writes and read-back are real.
 */
async function withFakeStick(page: Page) {
	await page.addInitScript(() => {
		Object.assign(window, {
			showDirectoryPicker: () => navigator.storage.getDirectory(),
		});
	});
}

const heading = (page: Page, name: string | RegExp) =>
	page.getByRole("heading", { name });

test("a FAT32 stick goes straight to Write to stick, which copies and checks the files", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/");
	const errors = collectErrors(page);
	await withFakeStick(page);
	await page.goto("/stick");
	await expect(heading(page, "Is the stick formatted as FAT32?")).toBeVisible();
	await page.getByRole("button", { name: "Yes, it is FAT32" }).click();
	await expect(heading(page, "Write the boot files")).toBeVisible();
	await page.getByRole("button", { name: "Write to stick" }).click();
	await expect(heading(page, "Stick ready")).toBeVisible({ timeout: 30_000 });
	await expect(page.getByText("6 files written and checked")).toBeVisible();

	const written = await page.evaluate(async () => {
		const root = await navigator.storage.getDirectory();
		const boot = await (
			await root.getDirectoryHandle("EFI")
		).getDirectoryHandle("BOOT");
		const shim = await (await boot.getFileHandle("BOOTX64.EFI")).getFile();
		const script = await (await root.getFileHandle("autoexec.ipxe")).getFile();
		return { shim: shim.size, script: await script.text() };
	});
	expect(written.shim).toBe(1_038_920);
	expect(written.script).toContain("fleet-boot.viktorbarzin.me");

	await page.getByRole("button", { name: "Write another stick" }).click();
	await expect(heading(page, "Is the stick formatted as FAT32?")).toBeVisible();
	expect(errors).toEqual([]);
});

test("a stick to format walks through the OS, finding the disk and formatting it", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/", { userAgent: WINDOWS_UA });
	const errors = collectErrors(page);
	await withFakeStick(page);
	await page.goto("/stick");
	await page.getByRole("button", { name: "No, or I'm not sure" }).click();

	await expect(heading(page, "Which computer is the stick in?")).toBeVisible();
	const first = page.getByTestId("os-choice").first();
	await expect(first).toContainText("Windows");
	await expect(first).toContainText("this computer");
	await first.click();

	await expect(heading(page, "Find the stick")).toBeVisible();
	await expect(page.getByText("Run as administrator")).toBeVisible();
	await expect(page.getByTestId("stick-command")).toHaveText(
		"Get-Disk | Where-Object BusType -eq USB | Format-Table Number, FriendlyName, Size",
	);
	const next = page.getByRole("button", { name: "Next" });
	await expect(next).toBeDisabled();
	await page.getByLabel("Disk number").fill("0");
	await expect(page.getByText("Disk 0 is Windows' own disk")).toBeVisible();
	await expect(next).toBeDisabled();
	await page.getByLabel("Disk number").fill("2");
	await next.click();

	await expect(heading(page, "Format the stick")).toBeVisible();
	await expect(page.getByTestId("stick-command")).toContainText("$n = 2;");
	await page.getByRole("button", { name: "Back" }).click();
	await expect(page.getByLabel("Disk number")).toHaveValue("2");
	await page.getByRole("button", { name: "Next" }).click();
	await page.getByRole("button", { name: "Done, it is formatted" }).click();
	await expect(heading(page, "Write the boot files")).toBeVisible();
	expect(errors).toEqual([]);
});

test("a Mac is offered first, with its Terminal commands", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/", { userAgent: MAC_UA });
	await withFakeStick(page);
	await page.goto("/stick");
	await page.getByRole("button", { name: "No, or I'm not sure" }).click();
	const first = page.getByTestId("os-choice").first();
	await expect(first).toContainText("macOS");
	await first.click();
	await expect(page.getByTestId("stick-command")).toHaveText(
		"diskutil list external physical",
	);
});

test("a browser that cannot write gets the image to download instead", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/");
	await page.addInitScript(() => {
		Reflect.deleteProperty(window, "showDirectoryPicker");
	});
	await page.goto("/stick");
	await expect(
		heading(page, "This browser cannot write to a USB stick"),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Write to stick" }),
	).toHaveCount(0);
	const download = page.getByRole("link", {
		name: /Download ha-fleet-usb.img/,
	});
	const response = await page.request.get(
		(await download.getAttribute("href")) ?? "",
	);
	expect(response.status()).toBe(200);
	expect((await response.body()).length).toBe(3_096_576);
});

test("the page lists what the Installer sets in the BIOS, and the line the install needs", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/stick");
	const errors = collectErrors(page);
	const steps = page.getByTestId("install-steps");
	await expect(steps).toContainText("AC Recovery");
	await expect(steps).toContainText("Power On");
	await expect(steps).toContainText("POST Behavior");
	await expect(steps).toContainText("Continue on Warnings");
	await expect(steps).toContainText("50 Mbit/s");
	await shot(page, "stick-install-steps");
	expect(errors).toEqual([]);
});
