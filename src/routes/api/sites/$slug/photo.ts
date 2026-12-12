import { createFileRoute } from "@tanstack/react-router";
import { CLIENT_ID_HEADER } from "@viktorbarzin/realtime/client";
import { sanitizeClientId } from "@viktorbarzin/realtime/server";
import { ApiError, noContent } from "@viktorbarzin/runtime";

import { SLUG_RE } from "#/lib/fleet";
import { PHOTO_MAX_BYTES, THUMB_MAX_BYTES } from "#/lib/photo";
import { appAuth } from "#/server/auth.server";
import { pool } from "#/server/db.server";
import { deletePhoto, getPhoto, savePhoto } from "#/server/photos.server";

/** The largest body read: both files, plus room for the multipart boundaries and part headers. */
const FORM_MAX_BYTES = PHOTO_MAX_BYTES + THUMB_MAX_BYTES + 64 * 1024;

function checkedSlug(slug: string): string {
	if (!SLUG_RE.test(slug))
		throw new ApiError(400, "bad_request", "That is not a Site slug.");
	return slug;
}

/** The form's file field as bytes, or ApiError 400 when it is missing. */
async function fileBytes(form: FormData, name: string): Promise<Uint8Array> {
	const value = form.get(name);
	if (value === null || typeof value === "string")
		throw new ApiError(400, "bad_request", `The form has no ${name} file.`);
	return new Uint8Array(await value.arrayBuffer());
}

function tooLarge(): ApiError {
	return new ApiError(
		413,
		"too_large",
		"The photo is larger than 2 MB, or its thumbnail larger than 100 KB.",
	);
}

/**
 * The body, read up to FORM_MAX_BYTES and refused past it. A declared
 * Content-Length over the limit is refused before any read; a chunked body
 * with no length is counted as it streams in, so no body larger than the
 * limit is ever held in memory.
 */
async function readBody(request: Request): Promise<Uint8Array<ArrayBuffer>> {
	if (Number(request.headers.get("content-length")) > FORM_MAX_BYTES)
		throw tooLarge();
	const chunks: Uint8Array[] = [];
	let total = 0;
	if (request.body) {
		const reader = request.body.getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > FORM_MAX_BYTES) {
				await reader.cancel();
				throw tooLarge();
			}
			chunks.push(value);
		}
	}
	const body = new Uint8Array(total);
	let at = 0;
	for (const chunk of chunks) {
		body.set(chunk, at);
		at += chunk.byteLength;
	}
	return body;
}

async function readForm(request: Request): Promise<FormData> {
	const body = await readBody(request);
	try {
		return await new Response(body, {
			headers: { "content-type": request.headers.get("content-type") ?? "" },
		}).formData();
	} catch {
		throw new ApiError(
			400,
			"bad_request",
			"The body is not a multipart form with photo and thumb files.",
		);
	}
}

/**
 * /api/sites/<slug>/photo: the Site's photo, for Fleet admins only.
 * GET answers the photo, or its thumbnail with `?size=thumb`; the page adds
 * `?v=<version>`, so the answer is cached for good. PUT stores a new photo
 * (multipart files `photo` and `thumb`) and DELETE removes it; both tell
 * every open page to refetch the Sites. PUT and DELETE pass the CSRF check
 * in src/start.ts first.
 */
export const Route = createFileRoute("/api/sites/$slug/photo")({
	server: {
		handlers: {
			GET: ({ request, params }) =>
				appAuth.handleApi(request, async (user) => {
					await appAuth.requireAdmin(user);
					const slug = checkedSlug(params.slug);
					const query = new URL(request.url).searchParams;
					const size = query.get("size") === "thumb" ? "thumb" : "photo";
					const found = await getPhoto(pool.getDb(), slug, size);
					if (!found)
						throw new ApiError(404, "not_found", "This Site has no photo.");
					return new Response(new Uint8Array(found.bytes), {
						headers: {
							"content-type": found.type,
							// Only a versioned URL names one photo for good.
							"cache-control": query.has("v")
								? "private, max-age=31536000, immutable"
								: "private, no-cache",
							"x-content-type-options": "nosniff",
						},
					});
				}),
			PUT: ({ request, params }) =>
				appAuth.handleApi(request, async (user) => {
					await appAuth.requireAdmin(user);
					const slug = checkedSlug(params.slug);
					const form = await readForm(request);
					const photo = await fileBytes(form, "photo");
					const thumb = await fileBytes(form, "thumb");
					const saved = await savePhoto(
						pool.getDb(),
						user.username,
						slug,
						{ photo, thumb },
						sanitizeClientId(request.headers.get(CLIENT_ID_HEADER)),
					);
					return Response.json(saved);
				}),
			DELETE: ({ request, params }) =>
				appAuth.handleApi(request, async (user) => {
					await appAuth.requireAdmin(user);
					const slug = checkedSlug(params.slug);
					await deletePhoto(
						pool.getDb(),
						slug,
						sanitizeClientId(request.headers.get(CLIENT_ID_HEADER)),
					);
					return noContent();
				}),
		},
	},
});
