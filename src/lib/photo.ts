/**
 * A Site's photo: the limits, the type check by bytes and the photo's URL.
 * Client safe: the page shrinks pictures to these limits and the server
 * (photos.server.ts) refuses anything past them.
 */

export type ImageType = "image/jpeg" | "image/png" | "image/webp";
export type PhotoSize = "photo" | "thumb";

export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
export const THUMB_MAX_BYTES = 100 * 1024;
/** The long side of the photo the page sends, in pixels. */
export const PHOTO_LONG_SIDE = 1600;
/** The long side of the thumbnail on the Fleet list, in pixels. */
export const THUMB_LONG_SIDE = 160;

const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];

function startsWith(bytes: Uint8Array, at: number, sig: number[]): boolean {
	return (
		bytes.length >= at + sig.length &&
		sig.every((value, i) => bytes[at + i] === value)
	);
}

/** The picture's type from its own first bytes, or null when it is not a JPEG, PNG or WebP. */
export function sniffImageType(bytes: Uint8Array): ImageType | null {
	if (startsWith(bytes, 0, JPEG)) return "image/jpeg";
	if (startsWith(bytes, 0, PNG)) return "image/png";
	if (startsWith(bytes, 0, RIFF) && startsWith(bytes, 8, WEBP))
		return "image/webp";
	return null;
}

/** The size that fits `longSide` with the same shape; a smaller picture keeps its size. */
export function fitWithin(
	width: number,
	height: number,
	longSide: number,
): { width: number; height: number } {
	const scale = Math.min(1, longSide / Math.max(width, height));
	return {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale)),
	};
}

/** The address of a Site's photo, for PUT and DELETE. */
export function photoApiUrl(slug: string): string {
	return `/api/sites/${slug}/photo`;
}

/** The photo's address; `version` (updated_at in ms) makes each new photo a new URL. */
export function photoUrl(
	slug: string,
	version: number,
	size: PhotoSize = "photo",
): string {
	const query = size === "thumb" ? `size=thumb&v=${version}` : `v=${version}`;
	return `${photoApiUrl(slug)}?${query}`;
}
