/** Site photos against a real Postgres (TEST_DATABASE_URL). Pictures are bytes built here. */
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";

import { ApiError } from "@viktorbarzin/runtime";
import { SQL } from "bun";

import { app } from "#/app.config";
import { PHOTO_MAX_BYTES, THUMB_MAX_BYTES } from "#/lib/photo";
import { fleetKeys } from "#/lib/query-keys";
import {
	plannedSites,
	sitePhotos,
	siteStatus,
} from "#/server/db/schema.server";
import { adminUrl, testDb } from "#/test/db";
import { deletePlan, savePlan } from "./fleet.server";
import {
	deletePhoto,
	getPhoto,
	photoVersion,
	photoVersions,
	savePhoto,
} from "./photos.server";

/** A picture of `size` bytes that starts with the type's signature; the rest is `fill`. */
function picture(
	type: "jpeg" | "png" | "webp",
	size: number,
	fill = 1,
): Uint8Array {
	const head = {
		jpeg: [0xff, 0xd8, 0xff, 0xe0],
		png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
		webp: [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50],
	}[type];
	const bytes = new Uint8Array(size).fill(fill);
	bytes.set(head);
	return bytes;
}

const NOT_A_PICTURE = new TextEncoder().encode("just text, named photo.jpg");

let t: Awaited<ReturnType<typeof testDb>>;
beforeAll(async () => {
	if (adminUrl) t = await testDb("photos_test");
});
afterAll(async () => {
	if (adminUrl) await t.drop();
});
beforeEach(async () => {
	if (!adminUrl) return;
	await t.db.delete(sitePhotos);
	await t.db.delete(plannedSites);
	await t.db.delete(siteStatus);
});

async function refusal(work: Promise<unknown>): Promise<[number, string]> {
	try {
		await work;
	} catch (err) {
		if (err instanceof ApiError) return [err.status, err.message];
		throw err;
	}
	throw new Error("not refused");
}

describe.skipIf(!adminUrl)("Site photos", () => {
	test("photo.one-per-site: a saved photo and its thumbnail come back as stored", async () => {
		const photo = picture("jpeg", 5000, 7);
		const thumb = picture("png", 300, 9);
		const { updatedAt } = await savePhoto(t.db, "viktor", "site-1", {
			photo,
			thumb,
		});
		const full = await getPhoto(t.db, "site-1", "photo");
		expect(full?.type).toBe("image/jpeg");
		expect(full && [...full.bytes]).toEqual([...photo]);
		const small = await getPhoto(t.db, "site-1", "thumb");
		expect(small?.type).toBe("image/png");
		expect(small && [...small.bytes]).toEqual([...thumb]);
		expect(await photoVersion(t.db, "site-1")).toBe(updatedAt);
		const [row] = await t.db.select().from(sitePhotos);
		expect(row?.updatedBy).toBe("viktor");
	});

	test("photo.one-per-site: no photo reads as null and has no version", async () => {
		expect(await getPhoto(t.db, "site-x", "photo")).toBeNull();
		expect(await getPhoto(t.db, "site-x", "thumb")).toBeNull();
		expect(await photoVersion(t.db, "site-x")).toBeNull();
		expect(await photoVersions(t.db)).toEqual({});
	});

	test("photo.replace: a second photo replaces the first, and the version moves on", async () => {
		const first = await savePhoto(t.db, "viktor", "site-1", {
			photo: picture("jpeg", 100, 1),
			thumb: picture("jpeg", 50, 1),
		});
		await Bun.sleep(5);
		const second = await savePhoto(t.db, "anna", "site-1", {
			photo: picture("webp", 120, 2),
			thumb: picture("jpeg", 60, 2),
		});
		expect(second.updatedAt).toBeGreaterThan(first.updatedAt);
		const rows = await t.db.select().from(sitePhotos);
		expect(rows.map((r) => [r.slug, r.photoType, r.updatedBy])).toEqual([
			["site-1", "image/webp", "anna"],
		]);
		const full = await getPhoto(t.db, "site-1", "photo");
		expect(full && [...full.bytes]).toEqual([...picture("webp", 120, 2)]);
		expect(await photoVersions(t.db)).toEqual({ "site-1": second.updatedAt });
	});

	test("photo.one-per-site: photoVersions has one key per Site with a photo", async () => {
		const a = await savePhoto(t.db, "viktor", "site-a", {
			photo: picture("jpeg", 10),
			thumb: picture("jpeg", 10),
		});
		const b = await savePhoto(t.db, "viktor", "site-b", {
			photo: picture("png", 10),
			thumb: picture("png", 10),
		});
		expect(await photoVersions(t.db)).toEqual({
			"site-a": a.updatedAt,
			"site-b": b.updatedAt,
		});
	});

	test("photo.delete: deleting removes the photo, and deleting none is fine", async () => {
		await savePhoto(t.db, "viktor", "site-1", {
			photo: picture("jpeg", 10),
			thumb: picture("jpeg", 10),
		});
		await deletePhoto(t.db, "site-1");
		expect(await getPhoto(t.db, "site-1", "photo")).toBeNull();
		expect(await photoVersions(t.db)).toEqual({});
		await deletePhoto(t.db, "site-1");
		expect(await t.db.select().from(sitePhotos)).toEqual([]);
	});

	test("photo.accepts-images-only: a file that is not a picture is 415, and the old photo stays", async () => {
		const old = picture("jpeg", 40, 3);
		const { updatedAt } = await savePhoto(t.db, "viktor", "site-1", {
			photo: old,
			thumb: picture("jpeg", 20),
		});
		expect(
			await refusal(
				savePhoto(t.db, "viktor", "site-1", {
					photo: NOT_A_PICTURE,
					thumb: picture("jpeg", 20),
				}),
			),
		).toEqual([415, expect.stringContaining("JPEG, PNG or WebP")]);
		expect(
			(
				await refusal(
					savePhoto(t.db, "viktor", "site-1", {
						photo: picture("jpeg", 40),
						thumb: NOT_A_PICTURE,
					}),
				)
			)[0],
		).toBe(415);
		const kept = await getPhoto(t.db, "site-1", "photo");
		expect(kept && [...kept.bytes]).toEqual([...old]);
		expect(await photoVersion(t.db, "site-1")).toBe(updatedAt);
	});

	test("photo.accepts-images-only: a photo over 2 MB or a thumbnail over 100 KB is 413, naming the limit", async () => {
		expect(
			await refusal(
				savePhoto(t.db, "viktor", "site-1", {
					photo: picture("jpeg", PHOTO_MAX_BYTES + 1),
					thumb: picture("jpeg", 20),
				}),
			),
		).toEqual([413, expect.stringContaining("2 MB")]);
		expect(
			await refusal(
				savePhoto(t.db, "viktor", "site-1", {
					photo: picture("jpeg", 20),
					thumb: picture("jpeg", THUMB_MAX_BYTES + 1),
				}),
			),
		).toEqual([413, expect.stringContaining("100 KB")]);
		expect(await t.db.select().from(sitePhotos)).toEqual([]);
		// Exactly at the limits is accepted.
		await savePhoto(t.db, "viktor", "site-1", {
			photo: picture("jpeg", PHOTO_MAX_BYTES),
			thumb: picture("jpeg", THUMB_MAX_BYTES),
		});
		expect(await photoVersion(t.db, "site-1")).not.toBeNull();
	});

	test("photo.kept-on-remove: removing the Site's plan and status leaves its photo", async () => {
		await savePlan(t.db, "viktor", {
			slug: "site-1",
			profile: "wyse-5070",
			location: "",
			timezone: "Europe/Sofia",
			own_domain: null,
		});
		const { updatedAt } = await savePhoto(t.db, "viktor", "site-1", {
			photo: picture("jpeg", 10),
			thumb: picture("jpeg", 10),
		});
		await deletePlan(t.db, "site-1");
		await t.db.delete(siteStatus);
		expect(await photoVersion(t.db, "site-1")).toBe(updatedAt);
		expect(await getPhoto(t.db, "site-1", "thumb")).not.toBeNull();
	});

	test("photo.live-update: saving and deleting tell every open page to refetch the Sites", async () => {
		const listener = new SQL({ url: t.url, max: 1 });
		const payloads: string[] = [];
		const subscription = await listener.listen(app.realtimeChannel, (p) => {
			payloads.push(p);
		});
		try {
			await savePhoto(
				t.db,
				"viktor",
				"site-1",
				{ photo: picture("jpeg", 10), thumb: picture("jpeg", 10) },
				"tab-1",
			);
			await deletePhoto(t.db, "site-1", "tab-2");
			// A refused save publishes nothing.
			await refusal(
				savePhoto(t.db, "viktor", "site-1", {
					photo: NOT_A_PICTURE,
					thumb: picture("jpeg", 10),
				}),
			);
			const deadline = Date.now() + 5_000;
			while (payloads.length < 2 && Date.now() < deadline) await Bun.sleep(20);
			await Bun.sleep(100);
			expect(payloads.map((p) => JSON.parse(p))).toEqual([
				{
					to: null,
					event: {
						type: "invalidate",
						keys: [[...fleetKeys.sites]],
						source: "tab-1",
					},
				},
				{
					to: null,
					event: {
						type: "invalidate",
						keys: [[...fleetKeys.sites]],
						source: "tab-2",
					},
				},
			]);
		} finally {
			await subscription.unlisten();
			await listener.close();
		}
	});
});
