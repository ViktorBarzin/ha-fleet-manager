import { describe, expect, test } from "bun:test";

import { STICK_IMAGE, STICK_ZIP } from "./stick";
import { osFromUserAgent, stickCommands, validTarget } from "./stick-commands";

const ORIGIN = "https://ha-fleet.example.com";

describe("osFromUserAgent", () => {
	test.each([
		[
			"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
			"mac",
		],
		[
			"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
			"windows",
		],
		[
			"Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
			"linux",
		],
		["Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36", "linux"],
		["curl/8.5.0", "mac"],
	] as const)("%s is %s", (ua, os) => {
		expect(osFromUserAgent(ua)).toBe(os);
	});
});

describe("validTarget", () => {
	test("takes a disk number on a Mac, a disk name on Linux, a drive letter on Windows", () => {
		expect(validTarget("mac", "4")).toBe(true);
		expect(validTarget("mac", "/dev/disk4")).toBe(false);
		expect(validTarget("mac", "0")).toBe(false);
		expect(validTarget("linux", "sdb")).toBe(true);
		expect(validTarget("linux", "sdb1")).toBe(false);
		expect(validTarget("linux", "sda; rm -rf ~")).toBe(false);
		expect(validTarget("windows", "E")).toBe(true);
		expect(validTarget("windows", "C")).toBe(false);
		expect(validTarget("windows", "EF")).toBe(false);
	});
});

describe("stickCommands", () => {
	test("on a Mac: download and check the image, find the disk, write it raw", () => {
		const steps = stickCommands("mac", ORIGIN, "4");
		const all = steps.map((s) => s.command).join("\n");
		expect(all).toContain(`curl -fLO ${ORIGIN}${STICK_IMAGE.url}`);
		expect(all).toContain(
			`echo "${STICK_IMAGE.sha256}  ${STICK_IMAGE.fileName}" | shasum -a 256 -c`,
		);
		expect(all).toContain("diskutil list external physical");
		expect(steps.at(-1)?.command).toBe(
			"cd ~/Downloads && diskutil unmountDisk /dev/disk4 && sudo dd if=ha-fleet-usb.img of=/dev/rdisk4 bs=4m && diskutil eject /dev/disk4",
		);
	});

	test("on Linux: the same with lsblk and dd", () => {
		const last = stickCommands("linux", ORIGIN, "sdb").at(-1)?.command;
		expect(last).toBe(
			"cd ~/Downloads && sudo umount /dev/sdb* 2>/dev/null; sudo dd if=ha-fleet-usb.img of=/dev/sdb bs=4M conv=fsync status=progress && sync",
		);
	});

	test("on Windows: download and check the zip, find the drive, unpack it onto the stick", () => {
		const steps = stickCommands("windows", ORIGIN, "e");
		expect(steps[0]?.command).toContain(
			`Invoke-WebRequest ${ORIGIN}${STICK_ZIP.url} -OutFile ${STICK_ZIP.fileName} -UseBasicParsing`,
		);
		expect(steps[0]?.command).toContain(STICK_ZIP.sha256);
		expect(steps.at(-1)?.command).toBe(
			"cd $HOME\\Downloads; Expand-Archive ha-fleet-usb.zip -DestinationPath E:\\ -Force",
		);
	});

	test("an unusable target leaves a placeholder, never a half-typed device", () => {
		expect(stickCommands("mac", ORIGIN, "").at(-1)?.command).toContain(
			"/dev/rdiskN ",
		);
		expect(stickCommands("linux", ORIGIN, "sda; x").at(-1)?.command).toContain(
			"of=/dev/sdX ",
		);
		expect(stickCommands("windows", ORIGIN, "").at(-1)?.command).toContain(
			"-DestinationPath X:\\",
		);
	});
});
