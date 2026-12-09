import { expect, test } from "@playwright/test";

import { app } from "../src/app.config";
import { STICK_ZIP } from "../src/lib/stick";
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

const WINDOWS_UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
const MAC_UA =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

test("the terminal commands open on this computer's OS and fill in the stick", async ({
	browser,
}) => {
	const page = await signedInPage(browser, who, "/", { userAgent: WINDOWS_UA });
	const errors = collectErrors(page);
	await page.goto("/stick");
	await expect(page.getByRole("tab", { name: /Windows/ })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await expect(page.getByRole("tab", { name: /Windows/ })).toContainText(
		"this computer",
	);
	const last = page.getByTestId("stick-command").last();
	await expect(last).toContainText("-DestinationPath X:\\");
	await page.getByLabel("Drive letter").fill("c");
	await expect(page.getByText("C is Windows itself")).toBeVisible();
	await page.getByLabel("Drive letter").fill("e");
	await expect(last).toContainText("-DestinationPath E:\\ -Force");
	await expect(page.getByTestId("stick-command").first()).toContainText(
		`Invoke-WebRequest ${new URL(page.url()).origin}/ha-fleet-usb.zip`,
	);

	const zip = await page.request.get("/ha-fleet-usb.zip");
	expect(zip.status()).toBe(200);
	expect(zip.headers()["content-type"]).toBe("application/zip");
	const { createHash } = await import("node:crypto");
	expect(
		createHash("sha256")
			.update(await zip.body())
			.digest("hex"),
	).toBe(STICK_ZIP.sha256);

	await page.getByRole("tab", { name: "macOS" }).click();
	await page.getByLabel("Disk number").fill("4");
	await expect(last).toContainText("of=/dev/rdisk4 bs=4m");
	expect(errors).toEqual([]);
});

test("a Mac opens on the macOS tab", async ({ browser }) => {
	const page = await signedInPage(browser, who, "/", { userAgent: MAC_UA });
	await page.goto("/stick");
	await expect(page.getByRole("tab", { name: /macOS/ })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await expect(page.getByTestId("stick-command").first()).toContainText(
		"shasum -a 256 -c",
	);
});
