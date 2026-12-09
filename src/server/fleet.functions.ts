/**
 * Server functions for the fleet manager's pages (internal RPC). Every one
 * checks the caller is a Fleet admin first (guard.server.ts). The actions
 * only queue a Request; the worker runs it. Safe to import from components:
 * Start replaces each handler with an RPC stub in the client bundle.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { CLIENT_ID_HEADER } from "@viktorbarzin/realtime/client";
import { sanitizeClientId } from "@viktorbarzin/realtime/server";
import { z } from "zod";

import {
	DOMAIN_RE,
	enrollInput,
	type FleetRequest,
	SLUG_RE,
	saveConnectionInput,
} from "#/lib/fleet";
import { enrollmentEvents } from "./boot.server";
import { pool } from "./db.server";
import { bootSettings, vaultSettings } from "./env.server";
import {
	enqueue,
	getSite,
	listConnections,
	listRequests,
	listSites,
} from "./fleet.server";
import { requireFleetAdmin, staleSignIn } from "./guard.server";
import { revealLogins } from "./logins.server";
import { createVaultReader, type VaultReader } from "./vault.server";

const slug = z.string().regex(SLUG_RE);
/** A same-origin path to come back to after a fresh sign-in. */
const returnTo = z
	.string()
	.regex(/^\/[^/\\]/)
	.max(512);

async function fleetAdmin() {
	return requireFleetAdmin(getRequest());
}

/** Queue one Request as the signed-in Fleet admin; this tab skips its own refetch event. */
async function queue(request: FleetRequest): Promise<{ id: number }> {
	const http = getRequest();
	const user = await requireFleetAdmin(http);
	const source = sanitizeClientId(http.headers.get(CLIENT_ID_HEADER));
	return { id: await enqueue(pool.getDb(), user.username, request, source) };
}

export const getSites = createServerFn({ method: "GET" }).handler(async () => {
	await fleetAdmin();
	return listSites(pool.getDb());
});

export const getSitePage = createServerFn({ method: "GET" })
	.validator(z.object({ slug }))
	.handler(async ({ data }) => {
		await fleetAdmin();
		const db = pool.getDb();
		const [site, history, connections] = await Promise.all([
			getSite(db, data.slug),
			listRequests(db, { limit: 20, slug: data.slug }),
			listConnections(db),
		]);
		return { site, history, connections };
	});

export const getSiteEvents = createServerFn({ method: "GET" })
	.validator(z.object({ slug }))
	.handler(async ({ data }) => {
		await fleetAdmin();
		const site = await getSite(pool.getDb(), data.slug);
		if (!site)
			return { ok: false as const, reason: "the Site has no status yet" };
		return enrollmentEvents(bootSettings(), site.status.serial);
	});

export const getHistory = createServerFn({ method: "GET" }).handler(
	async () => {
		await fleetAdmin();
		return listRequests(pool.getDb(), { limit: 200 });
	},
);

export const getConnections = createServerFn({ method: "GET" }).handler(
	async () => {
		await fleetAdmin();
		return listConnections(pool.getDb());
	},
);

export const runNow = createServerFn({ method: "POST" })
	.validator(z.object({ slug: slug.nullable() }))
	.handler(({ data }) => queue({ kind: "run", slug: data.slug }));

export const rotateTunnel = createServerFn({ method: "POST" })
	.validator(z.object({ slug }))
	.handler(({ data }) => queue({ kind: "rotate", slug: data.slug }));

export const moveSite = createServerFn({ method: "POST" })
	.validator(
		z.object({ slug: slug.nullable(), domain: z.string().regex(DOMAIN_RE) }),
	)
	.handler(({ data }) =>
		queue({ kind: "move", slug: data.slug, domain: data.domain }),
	);

/** Remove needs the slug typed again, and the Box powered off first. */
export const removeSite = createServerFn({ method: "POST" })
	.validator(z.object({ slug, confirm: z.string() }))
	.handler(({ data }) => {
		if (data.confirm !== data.slug)
			throw new Error("type the Site's slug to confirm");
		return queue({ kind: "remove", slug: data.slug });
	});

export const enrollSite = createServerFn({ method: "POST" })
	.validator(enrollInput)
	.handler(({ data }) => queue({ kind: "enroll", ...data }));

export type FreshAnswer<T> =
	| ({ kind: "done" } & T)
	| { kind: "sign-in-again"; url: string };

/** Save connection needs a sign-in within the last 10 minutes. */
export const saveConnection = createServerFn({ method: "POST" })
	.validator(saveConnectionInput.extend({ returnTo }))
	.handler(async ({ data }): Promise<FreshAnswer<{ id: number }>> => {
		const http = getRequest();
		const user = await requireFleetAdmin(http);
		const { returnTo: back, ...input } = data;
		const again = await staleSignIn(http, user, back);
		if (again) return { kind: "sign-in-again", url: again };
		const id = await enqueue(pool.getDb(), user.username, {
			kind: "save-connection",
			...input,
		});
		return { kind: "done", id };
	});

export const promoteConnection = createServerFn({ method: "POST" }).handler(
	() => queue({ kind: "promote-connection" }),
);

let vault: { key: string; reader: VaultReader } | null = null;
function vaultReader(): VaultReader | null {
	const settings = vaultSettings();
	if (settings === null) return null;
	const key = JSON.stringify(settings);
	if (vault?.key !== key) vault = { key, reader: createVaultReader(settings) };
	return vault.reader;
}

/** The Site's two logins with their codes. Needs a sign-in within the last 10 minutes; logged in `reveals`. */
export const showLogins = createServerFn({ method: "POST" })
	.validator(z.object({ slug, returnTo }))
	.handler(async ({ data }) => {
		const http = getRequest();
		const user = await requireFleetAdmin(http);
		const again = await staleSignIn(http, user, data.returnTo);
		if (again) return { kind: "sign-in-again" as const, url: again };
		const reader = vaultReader();
		if (reader === null)
			return {
				kind: "unavailable" as const,
				reason: "Vault is not configured",
			};
		const shown = await revealLogins(
			pool.getDb(),
			reader,
			user.username,
			data.slug,
			Date.now(),
		);
		return shown
			? { kind: "done" as const, ...shown }
			: {
					kind: "unavailable" as const,
					reason: "no logins in Vault for this Site yet",
				};
	});
