import { describe, expect, test } from "bun:test";

import { formatCommands, osFromUserAgent, validTarget } from "./stick-commands";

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
	test("takes a disk number on a Mac and Windows, a disk name on Linux, never the system disk", () => {
		expect(validTarget("mac", "4")).toBe(true);
		expect(validTarget("mac", "/dev/disk4")).toBe(false);
		expect(validTarget("mac", "0")).toBe(false);
		expect(validTarget("windows", "2")).toBe(true);
		expect(validTarget("windows", "0")).toBe(false);
		expect(validTarget("windows", "E")).toBe(false);
		expect(validTarget("linux", "sdb")).toBe(true);
		expect(validTarget("linux", "sdb1")).toBe(false);
		expect(validTarget("linux", "sda; rm -rf ~")).toBe(false);
	});
});

describe("formatCommands", () => {
	test("on a Mac: find the disk, then erase it as FAT32 only if it is on USB", () => {
		const [find, format] = formatCommands("mac", "4");
		expect(find?.command).toBe("diskutil list external physical");
		expect(format?.command).toBe(
			"if diskutil info /dev/disk4 | grep -q 'Protocol: *USB'; then diskutil eraseDisk FAT32 HAFLEET MBRFormat /dev/disk4; else echo 'disk4 is not a USB disk'; fi",
		);
	});

	test("on Linux: one FAT32 partition over the whole stick, only if it is on USB", () => {
		const [find, format] = formatCommands("linux", "sdb");
		expect(find?.command).toBe("lsblk -d -o NAME,SIZE,TRAN,MODEL");
		expect(format?.command).toBe(
			"if [ \"$(lsblk -dno TRAN /dev/sdb)\" = usb ]; then sudo umount /dev/sdb* 2>/dev/null; printf 'label: dos\\ntype=c\\n' | sudo sfdisk --wipe always /dev/sdb && sudo mkfs.vfat -F 32 -n HAFLEET /dev/sdb1; else echo 'sdb is not a USB disk'; fi",
		);
	});

	test("on Windows: a FAT32 partition of up to 32 GB, only if the disk is on USB", () => {
		const [find, format] = formatCommands("windows", "2");
		expect(find?.command).toBe(
			"Get-Disk | Where-Object BusType -eq USB | Format-Table Number, FriendlyName, Size",
		);
		expect(format?.command).toBe(
			"$n = 2; if ((Get-Disk -Number $n).BusType -ne 'USB') { \"Disk $n is not a USB disk\" } else { Clear-Disk -Number $n -RemoveData -RemoveOEM -Confirm:$false; Initialize-Disk -Number $n -PartitionStyle MBR; $size = [Math]::Min((Get-Disk -Number $n).LargestFreeExtent, 32GB); New-Partition -DiskNumber $n -Size $size -AssignDriveLetter | Format-Volume -FileSystem FAT32 -NewFileSystemLabel HAFLEET -Confirm:$false }",
		);
	});

	test("an unusable target leaves a placeholder, never a half-typed disk", () => {
		expect(formatCommands("mac", "").at(-1)?.command).toContain("/dev/diskN;");
		expect(formatCommands("linux", "sda; x").at(-1)?.command).toContain(
			"/dev/sdX)",
		);
		expect(formatCommands("windows", "0").at(-1)?.command).toContain("$n = N;");
	});
});
