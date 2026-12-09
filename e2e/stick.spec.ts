import { expect, test } from "@playwright/test";

import { app } from "../src/app.config";
import { addUser, call, collectErrors, signedInPage } from "./fixtures";

let who = "";
test.beforeEach(async () => {
	await call("/reset");
	who = `stick-${Date.now()}@example.com`;
	await addUser(who, [app.adminsGroup]);
});

test("Write to stick copies the image's files onto the picked folder and checks them", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/");
	const errors = collectErrors(page);
	// The native folder picker cannot be driven; the browser's private file
	// system stands in for the stick, so the writes and read-back are real.
	await page.addInitScript(() => {
		Object.assign(window, {
			showDirectoryPicker: () => navigator.storage.getDirectory(),
		});
	});
	await page.goto("/stick");
	await page.getByRole("button", { name: "Write to stick" }).click();
	await expect(page.getByTestId("stick-state")).toHaveText(/Stick ready/, {
		timeout: 30_000,
	});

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
	expect(errors).toEqual([]);
});

test("a browser without the folder picker gets the image to download instead", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/");
	await page.addInitScript(() => {
		Reflect.deleteProperty(window, "showDirectoryPicker");
	});
	await page.goto("/stick");
	await expect(
		page.getByRole("button", { name: "Write to stick" }),
	).toBeDisabled();
	await expect(page.getByText("This browser cannot write")).toBeVisible();
	const download = page.getByRole("link", {
		name: /Download ha-fleet-usb.img/,
	});
	const response = await page.request.get(
		(await download.getAttribute("href")) ?? "",
	);
	expect(response.status()).toBe(200);
	expect((await response.body()).length).toBe(3_096_576);
});
