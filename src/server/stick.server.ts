/**
 * The stick's files as a zip, for the Windows commands on the USB stick page.
 * Stored, not compressed: the files are small and mostly signed binaries.
 * Every timestamp is 1980-01-01, so the same files give the same bytes.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
	STICK_IMAGE,
	type StickFile,
	sha256Hex,
	stickFiles,
} from "#/lib/stick";

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (const byte of bytes)
		crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}

/** DOS date for 1980-01-01; the DOS time is 00:00. */
const DOS_DATE = 0x0021;

export function stickZip(files: StickFile[]): Uint8Array<ArrayBuffer> {
	const encoder = new TextEncoder();
	const locals: Uint8Array[] = [];
	const centrals: Uint8Array[] = [];
	let offset = 0;
	for (const file of files) {
		const name = encoder.encode(file.path);
		const crc = crc32(file.bytes);
		const size = file.bytes.length;
		const local = new Uint8Array(30 + name.length);
		const l = new DataView(local.buffer);
		l.setUint32(0, 0x04034b50, true);
		l.setUint16(4, 20, true);
		l.setUint16(6, 0x0800, true); // names are UTF-8
		l.setUint16(8, 0, true); // stored
		l.setUint16(10, 0, true);
		l.setUint16(12, DOS_DATE, true);
		l.setUint32(14, crc, true);
		l.setUint32(18, size, true);
		l.setUint32(22, size, true);
		l.setUint16(26, name.length, true);
		local.set(name, 30);
		const central = new Uint8Array(46 + name.length);
		const c = new DataView(central.buffer);
		c.setUint32(0, 0x02014b50, true);
		c.setUint16(4, 20, true);
		c.setUint16(6, 20, true);
		c.setUint16(8, 0x0800, true);
		c.setUint16(10, 0, true);
		c.setUint16(12, 0, true);
		c.setUint16(14, DOS_DATE, true);
		c.setUint32(16, crc, true);
		c.setUint32(20, size, true);
		c.setUint32(24, size, true);
		c.setUint16(28, name.length, true);
		c.setUint32(42, offset, true);
		central.set(name, 46);
		locals.push(local, file.bytes);
		centrals.push(central);
		offset += local.length + size;
	}
	const centralSize = centrals.reduce((n, part) => n + part.length, 0);
	const end = new Uint8Array(22);
	const e = new DataView(end.buffer);
	e.setUint32(0, 0x06054b50, true);
	e.setUint16(8, files.length, true);
	e.setUint16(10, files.length, true);
	e.setUint32(12, centralSize, true);
	e.setUint32(16, offset, true);
	const parts = [...locals, ...centrals, end];
	const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

let cached: Promise<Uint8Array<ArrayBuffer>> | null = null;

/**
 * The zip of the image in public/. The server runs from the app's root in
 * every mode (the image's WORKDIR /app holds public/), so the path is relative
 * to the working directory.
 */
export function stickZipFromImage(): Promise<Uint8Array<ArrayBuffer>> {
	cached ??= (async () => {
		const image = new Uint8Array(
			await readFile(resolve("public", STICK_IMAGE.fileName)),
		);
		if ((await sha256Hex(image)) !== STICK_IMAGE.sha256)
			throw new Error(`public/${STICK_IMAGE.fileName} is not the pinned image`);
		return stickZip(stickFiles(image));
	})();
	cached.catch(() => {
		cached = null;
	});
	return cached;
}
