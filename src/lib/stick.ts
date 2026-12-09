/**
 * The USB stick a Box boots its first install from. The image is the fleet
 * repo's usb/ha-fleet-usb.img (ha-fleet/fleet, commit 0a9687f), copied into
 * public/: iPXE's Microsoft-signed USB image with our autoexec.ipxe. The
 * browser writes its files onto a FAT32 stick, which a UEFI firmware boots
 * from \EFI\BOOT\BOOTX64.EFI the same as the image itself. Client-safe.
 */

export const STICK_IMAGE = {
	url: "/ha-fleet-usb.img",
	fileName: "ha-fleet-usb.img",
	sha256: "cbad7c996d2185e334ac8695d260fbb49306e67b6d939f0f7f13d1b8a9df5e13",
	bytes: 3_096_576,
} as const;

/**
 * The same files as a zip, for Windows, which has no raw image writer built
 * in. The server builds it from the image (src/server/stick.server.ts); it is
 * byte-for-byte the same each time, so its hash is pinned too.
 */
export const STICK_ZIP = {
	url: "/ha-fleet-usb.zip",
	fileName: "ha-fleet-usb.zip",
	sha256: "d78292a9274c457b50bfbad5bad21417e4278dc0284b26aa86f625679b3dcb19",
} as const;

export interface StickFile {
	/** Slash-separated, from the root of the stick. */
	path: string;
	bytes: Uint8Array<ArrayBuffer>;
}

export async function sha256Hex(
	bytes: Uint8Array<ArrayBuffer>,
): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return Array.from(new Uint8Array(digest), (b) =>
		b.toString(16).padStart(2, "0"),
	).join("");
}

const NOT_FAT12 = "not a FAT12 image";

/** Every file on a FAT12 image (no partition table), with its long name where it has one. */
export function stickFiles(image: Uint8Array): StickFile[] {
	const view = new DataView(image.buffer, image.byteOffset, image.byteLength);
	if (image.length < 512 || view.getUint16(510, true) !== 0xaa55)
		throw new Error(NOT_FAT12);
	const sectorBytes = view.getUint16(11, true);
	const clusterSectors = image[13] ?? 0;
	const reserved = view.getUint16(14, true);
	const fats = image[16] ?? 0;
	const rootEntries = view.getUint16(17, true);
	const totalSectors = view.getUint16(19, true) || view.getUint32(32, true);
	const fatSectors = view.getUint16(22, true);
	if (
		![512, 1024, 2048, 4096].includes(sectorBytes) ||
		clusterSectors === 0 ||
		fats === 0 ||
		fatSectors === 0 ||
		totalSectors * sectorBytes > image.length
	)
		throw new Error(NOT_FAT12);
	const fatStart = reserved * sectorBytes;
	const rootStart = fatStart + fats * fatSectors * sectorBytes;
	const dataStart = rootStart + rootEntries * 32;
	const clusterBytes = clusterSectors * sectorBytes;
	const clusters = Math.floor(
		(totalSectors * sectorBytes - dataStart) / clusterBytes,
	);
	if (clusters < 1 || clusters >= 4085) throw new Error(NOT_FAT12);

	const next = (cluster: number): number => {
		const at = fatStart + cluster + (cluster >> 1);
		const pair = view.getUint16(at, true);
		return cluster & 1 ? pair >> 4 : pair & 0x0fff;
	};
	const chain = (first: number): Uint8Array => {
		const parts: Uint8Array[] = [];
		for (let c = first; c >= 2 && c < 0xff8; c = next(c)) {
			if (c >= clusters + 2 || parts.length > clusters)
				throw new Error("the image's cluster chain is broken");
			const start = dataStart + (c - 2) * clusterBytes;
			parts.push(image.subarray(start, start + clusterBytes));
		}
		const out = new Uint8Array(parts.length * clusterBytes);
		parts.forEach((part, i) => {
			out.set(part, i * clusterBytes);
		});
		return out;
	};

	const files: StickFile[] = [];
	const walk = (entries: Uint8Array, prefix: string, depth: number) => {
		if (depth > 8) throw new Error("the image's folders nest too deep");
		const dir = new DataView(
			entries.buffer,
			entries.byteOffset,
			entries.byteLength,
		);
		let longName: string[] = [];
		let longSum = -1;
		for (let e = 0; e + 32 <= entries.length; e += 32) {
			const first = entries[e] ?? 0;
			if (first === 0x00) break;
			const attr = entries[e + 11] ?? 0;
			if (first === 0xe5) {
				longName = [];
				continue;
			}
			if (attr === 0x0f) {
				longName[(first & 0x1f) - 1] = longNamePart(entries, e);
				longSum = entries[e + 13] ?? -1;
				continue;
			}
			const shortName = entries.subarray(e, e + 11);
			const name =
				longName.length > 0 && longNameChecksum(shortName) === longSum
					? longName.join("")
					: formatShortName(shortName);
			longName = [];
			if (attr & 0x08 || name === "." || name === "..") continue;
			const cluster = dir.getUint16(e + 26, true);
			if (attr & 0x10) {
				walk(chain(cluster), `${prefix}${name}/`, depth + 1);
				continue;
			}
			const size = dir.getUint32(e + 28, true);
			const bytes = size === 0 ? new Uint8Array() : chain(cluster);
			if (bytes.length < size)
				throw new Error(`${prefix}${name} is shorter than its size`);
			files.push({ path: `${prefix}${name}`, bytes: bytes.slice(0, size) });
		}
	};
	walk(image.subarray(rootStart, dataStart), "", 0);
	return files;
}

/** The 13 UTF-16 characters of one long-name entry, up to its terminator. */
function longNamePart(entries: Uint8Array, e: number): string {
	const units: number[] = [];
	for (const [from, count] of [
		[1, 5],
		[14, 6],
		[28, 2],
	] as const) {
		for (let i = 0; i < count; i++) {
			const at = e + from + i * 2;
			const unit = (entries[at] ?? 0) | ((entries[at + 1] ?? 0) << 8);
			if (unit === 0x0000 || unit === 0xffff)
				return String.fromCharCode(...units);
			units.push(unit);
		}
	}
	return String.fromCharCode(...units);
}

function longNameChecksum(shortName: Uint8Array): number {
	let sum = 0;
	for (const byte of shortName)
		sum = (((sum & 1) << 7) + (sum >> 1) + byte) & 0xff;
	return sum;
}

function formatShortName(shortName: Uint8Array): string {
	const ascii = String.fromCharCode(...shortName);
	const base = ascii.slice(0, 8).trimEnd();
	const ext = ascii.slice(8, 11).trimEnd();
	return ext === "" ? base : `${base}.${ext}`;
}

/** The parts of FileSystemDirectoryHandle the writer uses. */
export interface StickDirectory {
	getDirectoryHandle(
		name: string,
		options: { create: true },
	): Promise<StickDirectory>;
	getFileHandle(
		name: string,
		options?: { create: true },
	): Promise<StickFileHandle>;
}

interface StickFileHandle {
	createWritable(): Promise<{
		write(data: Uint8Array<ArrayBuffer>): Promise<void>;
		close(): Promise<void>;
	}>;
	getFile(): Promise<Blob>;
}

async function folderOf(
	root: StickDirectory,
	path: string,
): Promise<{ folder: StickDirectory; name: string }> {
	const parts = path.split("/");
	const name = parts.pop() ?? path;
	let folder = root;
	for (const part of parts)
		folder = await folder.getDirectoryHandle(part, { create: true });
	return { folder, name };
}

/** Writes each file to its path under `root`, replacing what is there. */
export async function writeStick(
	root: StickDirectory,
	files: StickFile[],
	onFile: (file: StickFile) => void,
): Promise<void> {
	for (const file of files) {
		onFile(file);
		const { folder, name } = await folderOf(root, file.path);
		const handle = await folder.getFileHandle(name, { create: true });
		const writable = await handle.createWritable();
		await writable.write(new Uint8Array(file.bytes));
		await writable.close();
	}
}

/** The paths whose bytes on the stick differ from `files`; empty when the stick is right. */
export async function verifyStick(
	root: StickDirectory,
	files: StickFile[],
): Promise<string[]> {
	const wrong: string[] = [];
	for (const file of files) {
		const { folder, name } = await folderOf(root, file.path);
		const handle = await folder.getFileHandle(name);
		const written = new Uint8Array(
			await (await handle.getFile()).arrayBuffer(),
		);
		if ((await sha256Hex(written)) !== (await sha256Hex(file.bytes)))
			wrong.push(file.path);
	}
	return wrong;
}
