import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import {
	fitWithin,
	PHOTO_LONG_SIDE,
	PHOTO_MAX_BYTES,
	photoUrl,
	sniffImageType,
	THUMB_LONG_SIDE,
	THUMB_MAX_BYTES,
} from "./photo";

const bytes = (...values: number[]) => new Uint8Array(values);
const ascii = (text: string) => new TextEncoder().encode(text);

const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00);
const WEBP = new Uint8Array([
	...ascii("RIFF"),
	0x24,
	0x00,
	0x00,
	0x00,
	...ascii("WEBPVP8 "),
]);

describe("sniffImageType", () => {
	test("photo.accepts-images-only: JPEG, PNG and WebP are known by their first bytes", () => {
		expect(sniffImageType(JPEG)).toBe("image/jpeg");
		expect(sniffImageType(PNG)).toBe("image/png");
		expect(sniffImageType(WEBP)).toBe("image/webp");
	});

	test("photo.accepts-images-only: anything else is refused, whatever it claims to be", () => {
		expect(sniffImageType(new Uint8Array())).toBeNull();
		expect(sniffImageType(ascii("hello, this is a .jpg"))).toBeNull();
		expect(
			sniffImageType(ascii("<svg xmlns='http://www.w3.org/2000/svg'/>")),
		).toBeNull();
		expect(sniffImageType(ascii("GIF89a\x01\x00"))).toBeNull();
		// Cut short: the JPEG and PNG signatures are not complete.
		expect(sniffImageType(bytes(0xff, 0xd8))).toBeNull();
		expect(sniffImageType(PNG.slice(0, 7))).toBeNull();
		// RIFF, but a WAV file, not a WebP.
		expect(sniffImageType(ascii("RIFF\x24\x00\x00\x00WAVEfmt "))).toBeNull();
		expect(sniffImageType(ascii("RIFF\x24\x00\x00\x00WEB"))).toBeNull();
	});
});

describe("limits", () => {
	test("photo.accepts-images-only: the photo is at most 2 MB, the thumbnail 100 KB", () => {
		expect(PHOTO_MAX_BYTES).toBe(2 * 1024 * 1024);
		expect(THUMB_MAX_BYTES).toBe(100 * 1024);
	});

	test("photo.shrink-before-send: 1600 px on the long side, 160 px for the thumbnail", () => {
		expect(PHOTO_LONG_SIDE).toBe(1600);
		expect(THUMB_LONG_SIDE).toBe(160);
	});
});

describe("fitWithin", () => {
	test("photo.shrink-before-send: the long side is scaled down and the shape kept", () => {
		expect(fitWithin(4032, 3024, 1600)).toEqual({ width: 1600, height: 1200 });
		expect(fitWithin(3024, 4032, 1600)).toEqual({ width: 1200, height: 1600 });
		expect(fitWithin(4000, 4000, 160)).toEqual({ width: 160, height: 160 });
	});

	test("photo.shrink-before-send: a small picture is never enlarged", () => {
		expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });
		expect(fitWithin(1600, 900, 1600)).toEqual({ width: 1600, height: 900 });
	});

	test("photo.shrink-before-send: each side is a whole pixel, at least 1", () => {
		expect(fitWithin(10000, 1, 160)).toEqual({ width: 160, height: 1 });
		expect(fitWithin(1000, 333, 160)).toEqual({ width: 160, height: 53 });
	});
});

describe("photoUrl", () => {
	test("photo.site-page-shows: the photo URL carries its version", () => {
		expect(photoUrl("site-1", 1797068703926)).toBe(
			"/api/sites/site-1/photo?v=1797068703926",
		);
	});

	test("photo.fleet-thumbnail: the thumbnail URL asks for size=thumb", () => {
		expect(photoUrl("site-1", 5, "thumb")).toBe(
			"/api/sites/site-1/photo?size=thumb&v=5",
		);
	});
});

describe("the repository", () => {
	test("photo.not-in-repo: no picture file is tracked or waiting to be added, outside public/", () => {
		const git = Bun.spawnSync(
			["git", "ls-files", "--cached", "--others", "--exclude-standard"],
			{ cwd: join(import.meta.dir, "..", "..") },
		);
		expect(git.exitCode).toBe(0);
		const pictures = git.stdout
			.toString()
			.split("\n")
			.filter(
				(path) =>
					/\.(jpe?g|png|webp|heic|heif|avif|gif|bmp|tiff?)$/i.test(path) &&
					!path.startsWith("public/"),
			);
		expect(pictures).toEqual([]);
	});
});
