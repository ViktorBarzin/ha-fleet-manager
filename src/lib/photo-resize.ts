/**
 * Shrinks a picture in the browser before it is sent (photo.shrink-before-send):
 * a JPEG photo at most PHOTO_LONG_SIDE pixels on its long side and a JPEG
 * thumbnail at most THUMB_LONG_SIDE. Browser only: call it from an event
 * handler, never during render. Drawing onto a canvas drops the EXIF tags,
 * so a phone photo's location never leaves the browser.
 */
import { fitWithin, PHOTO_LONG_SIDE, THUMB_LONG_SIDE } from "#/lib/photo";

const PHOTO_QUALITY = 0.85;
const THUMB_QUALITY = 0.8;

export const UNREADABLE =
	"This browser could not read the picture. Pick a JPEG, PNG or WebP photo.";

function jpeg(
	bitmap: ImageBitmap,
	longSide: number,
	quality: number,
): Promise<Blob> {
	const size = fitWithin(bitmap.width, bitmap.height, longSide);
	const canvas = document.createElement("canvas");
	canvas.width = size.width;
	canvas.height = size.height;
	const context = canvas.getContext("2d");
	if (!context) return Promise.reject(new Error(UNREADABLE));
	// JPEG has no transparency: a transparent PNG gets a white ground, not black.
	context.fillStyle = "white";
	context.fillRect(0, 0, size.width, size.height);
	context.imageSmoothingQuality = "high";
	context.drawImage(bitmap, 0, 0, size.width, size.height);
	return new Promise((resolve, reject) =>
		canvas.toBlob(
			(blob) => (blob ? resolve(blob) : reject(new Error(UNREADABLE))),
			"image/jpeg",
			quality,
		),
	);
}

/** The photo and its thumbnail as JPEGs; throws Error(UNREADABLE) when the browser cannot decode the file. */
export async function shrinkPicture(
	file: Blob,
): Promise<{ photo: Blob; thumb: Blob }> {
	let bitmap: ImageBitmap;
	try {
		// from-image turns a phone photo upright by its EXIF orientation.
		bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
	} catch {
		throw new Error(UNREADABLE);
	}
	try {
		return {
			photo: await jpeg(bitmap, PHOTO_LONG_SIDE, PHOTO_QUALITY),
			thumb: await jpeg(bitmap, THUMB_LONG_SIDE, THUMB_QUALITY),
		};
	} finally {
		bitmap.close();
	}
}
