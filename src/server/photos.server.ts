/**
 * Site photos (site_photos): one photo and its thumbnail per Site slug, the
 * web app's own data. A photo changes nothing on a Box, so it is no Request.
 * Each write tells every open page to refetch the Sites.
 */
import { ApiError } from "@viktorbarzin/runtime";
import { eq } from "drizzle-orm";

import {
	type ImageType,
	PHOTO_MAX_BYTES,
	type PhotoSize,
	sniffImageType,
	THUMB_MAX_BYTES,
} from "#/lib/photo";
import { fleetKeys } from "#/lib/query-keys";
import { sitePhotos } from "./db/schema.server";
import type { Db } from "./db.server";
import { publish } from "./fleet.server";

const LIMITS: Record<PhotoSize, { max: number; words: string; name: string }> =
	{
		photo: { max: PHOTO_MAX_BYTES, words: "2 MB", name: "The photo" },
		thumb: { max: THUMB_MAX_BYTES, words: "100 KB", name: "The thumbnail" },
	};

/** The picture's sniffed type, or ApiError 413 (too large) / 415 (not a JPEG, PNG or WebP). */
function checked(size: PhotoSize, bytes: Uint8Array): ImageType {
	const limit = LIMITS[size];
	if (bytes.byteLength > limit.max)
		throw new ApiError(
			413,
			"too_large",
			`${limit.name} is larger than ${limit.words}.`,
		);
	const type = sniffImageType(bytes);
	if (type === null)
		throw new ApiError(
			415,
			"unsupported_type",
			`${limit.name} is not a JPEG, PNG or WebP picture.`,
		);
	return type;
}

/** Store the Site's photo, replacing any it had. Refused pictures throw before any write. */
export async function savePhoto(
	db: Db,
	who: string,
	slug: string,
	input: { photo: Uint8Array; thumb: Uint8Array },
	source: string | null = null,
): Promise<{ updatedAt: number }> {
	const photoType = checked("photo", input.photo);
	const thumbType = checked("thumb", input.thumb);
	const columns = {
		photo: input.photo,
		photoType,
		thumb: input.thumb,
		thumbType,
		updatedBy: who,
		updatedAt: new Date(),
	};
	return db.transaction(async (tx) => {
		const [row] = await tx
			.insert(sitePhotos)
			.values({ slug, ...columns })
			.onConflictDoUpdate({ target: sitePhotos.slug, set: columns })
			.returning({ updatedAt: sitePhotos.updatedAt });
		if (!row) throw new Error("the photo was not stored");
		await publish(tx, [fleetKeys.sites], source);
		return { updatedAt: row.updatedAt.getTime() };
	});
}

/** Delete the Site's photo; a Site with none is fine. */
export async function deletePhoto(
	db: Db,
	slug: string,
	source: string | null = null,
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.delete(sitePhotos).where(eq(sitePhotos.slug, slug));
		await publish(tx, [fleetKeys.sites], source);
	});
}

/** The photo or its thumbnail, or null when the Site has no photo. */
export async function getPhoto(
	db: Db,
	slug: string,
	size: PhotoSize,
): Promise<{ bytes: Uint8Array; type: ImageType } | null> {
	const [row] = await (size === "thumb"
		? db
				.select({ bytes: sitePhotos.thumb, type: sitePhotos.thumbType })
				.from(sitePhotos)
				.where(eq(sitePhotos.slug, slug))
		: db
				.select({ bytes: sitePhotos.photo, type: sitePhotos.photoType })
				.from(sitePhotos)
				.where(eq(sitePhotos.slug, slug)));
	return row ?? null;
}

/** Each Site's photo version (updated_at in ms), by slug; a Site with no photo has no key. */
export async function photoVersions(db: Db): Promise<Record<string, number>> {
	const rows = await db
		.select({ slug: sitePhotos.slug, updatedAt: sitePhotos.updatedAt })
		.from(sitePhotos);
	return Object.fromEntries(rows.map((r) => [r.slug, r.updatedAt.getTime()]));
}

/** The Site's photo version, or null when it has no photo. */
export async function photoVersion(
	db: Db,
	slug: string,
): Promise<number | null> {
	const [row] = await db
		.select({ updatedAt: sitePhotos.updatedAt })
		.from(sitePhotos)
		.where(eq(sitePhotos.slug, slug));
	return row ? row.updatedAt.getTime() : null;
}
