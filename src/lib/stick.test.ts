import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
	STICK_IMAGE,
	type StickDirectory,
	type StickFile,
	sha256Hex,
	stickFiles,
	verifyStick,
	writeStick,
} from "./stick";

const image = new Uint8Array(
	readFileSync(resolve(import.meta.dir, "../../public/ha-fleet-usb.img")),
);
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("the stick image", () => {
	test("is the pinned one", async () => {
		expect(await sha256Hex(image)).toBe(STICK_IMAGE.sha256);
	});

	test("holds the signed shim, iPXE and our script, with long names", () => {
		const files = new Map(stickFiles(image).map((f) => [f.path, f.bytes]));
		expect([...files.keys()].sort()).toEqual([
			"EFI/BOOT/BOOTAA64.EFI",
			"EFI/BOOT/BOOTX64.EFI",
			"EFI/BOOT/IPXE.EFI",
			"LDLINUX.C32",
			"LDLINUX.SYS",
			"autoexec.ipxe",
		]);
		expect(files.get("EFI/BOOT/BOOTX64.EFI")?.length).toBe(1_038_920);
		expect(files.get("EFI/BOOT/IPXE.EFI")?.length).toBe(397_160);
		expect(
			text(files.get("EFI/BOOT/BOOTX64.EFI") ?? new Uint8Array()).slice(0, 2),
		).toBe("MZ");
		const script = text(files.get("autoexec.ipxe") ?? new Uint8Array());
		expect(script.startsWith("#!ipxe\n")).toBe(true);
		expect(script).toContain(
			"chain --replace https://fleet-boot.viktorbarzin.me/ipxe?",
		);
		expect(script.length).toBe(268);
	});

	test("refuses something that is not a FAT12 image", () => {
		expect(() => stickFiles(new Uint8Array(4096))).toThrow(/not a FAT12/);
		const fat32 = image.slice();
		// 0 sectors per FAT in the FAT12/16 field is how FAT32 says "see the FAT32 field".
		fat32[22] = 0;
		fat32[23] = 0;
		expect(() => stickFiles(fat32)).toThrow(/not a FAT12/);
	});
});

/** An in-memory folder tree with the parts of the File System Access API the writer uses. */
function memoryDirectory(): {
	root: StickDirectory;
	files: Map<string, Uint8Array<ArrayBuffer>>;
} {
	const files = new Map<string, Uint8Array<ArrayBuffer>>();
	const dir = (prefix: string): StickDirectory => ({
		getDirectoryHandle: async (name) => dir(`${prefix}${name}/`),
		getFileHandle: async (name) => {
			const path = `${prefix}${name}`;
			return {
				createWritable: async () => {
					const chunks: Uint8Array[] = [];
					return {
						write: async (data) => {
							chunks.push(new Uint8Array(data));
						},
						close: async () => {
							files.set(path, new Uint8Array(Buffer.concat(chunks)));
						},
					};
				},
				getFile: async () => new Blob([files.get(path) ?? new Uint8Array()]),
			};
		},
	});
	return { root: dir(""), files };
}

describe("writing a stick", () => {
	const wanted: StickFile[] = [
		{ path: "EFI/BOOT/BOOTX64.EFI", bytes: new Uint8Array([77, 90, 1, 2]) },
		{ path: "autoexec.ipxe", bytes: new TextEncoder().encode("#!ipxe\n") },
	];

	test("puts every file at its path and reports progress", async () => {
		const { root, files } = memoryDirectory();
		const seen: string[] = [];
		await writeStick(root, wanted, (file) => seen.push(file.path));
		expect(seen).toEqual(["EFI/BOOT/BOOTX64.EFI", "autoexec.ipxe"]);
		expect([...files.keys()]).toEqual([
			"EFI/BOOT/BOOTX64.EFI",
			"autoexec.ipxe",
		]);
		expect(await verifyStick(root, wanted)).toEqual([]);
	});

	test("names each file that reads back different", async () => {
		const { root, files } = memoryDirectory();
		await writeStick(root, wanted, () => {});
		files.set("autoexec.ipxe", new Uint8Array([0]));
		expect(await verifyStick(root, wanted)).toEqual(["autoexec.ipxe"]);
	});
});
