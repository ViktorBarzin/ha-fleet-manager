import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { STICK_ZIP, sha256Hex, stickFiles } from "#/lib/stick";
import { stickZip } from "./stick.server";

const image = new Uint8Array(
	readFileSync(resolve(import.meta.dir, "../../public/ha-fleet-usb.img")),
);

describe("stickZip", () => {
	test("holds every file of the image, and unzip reads them back unchanged", async () => {
		const zip = stickZip(stickFiles(image));
		const dir = mkdtempSync(join(tmpdir(), "stick-zip-"));
		writeFileSync(join(dir, "stick.zip"), zip);
		const check = Bun.spawnSync(["unzip", "-t", "stick.zip"], { cwd: dir });
		expect(check.exitCode).toBe(0);
		Bun.spawnSync(["unzip", "-q", "stick.zip", "-d", "out"], { cwd: dir });
		for (const file of stickFiles(image)) {
			const back = new Uint8Array(readFileSync(join(dir, "out", file.path)));
			expect(await sha256Hex(back)).toBe(await sha256Hex(file.bytes));
		}
	});

	test("is the same bytes every time, so its pinned hash holds", async () => {
		expect(await sha256Hex(stickZip(stickFiles(image)))).toBe(STICK_ZIP.sha256);
	});
});
