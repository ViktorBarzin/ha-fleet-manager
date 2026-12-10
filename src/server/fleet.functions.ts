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
import { callbackUrl } from "#/lib/cloudflare";
import {
	DOMAIN_RE,
	enrollInput,
	type FleetRequest,
	planInput,
	SLUG_RE,
	saveCloudflareAppInput,
} from "#/lib/fleet";
import type { BootEntry } from "#/lib/stages";
import { bootEntries, enrollmentEvents } from "./boot.server";
import { pool } from "./db.server";
import { bootSettings, publicOrigin, vaultSettings } from "./env.server";
import {
	deletePlan,
	type EnrollState,
	enqueue,
	enqueueEnroll,
	getCloudflareClientId,
	getPlan,
	getSite,
	latestEnrolls,
	listConnections,
	listPlans,
	listRequests,
	listSites,
	planView,
	savePlan,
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

/** The signed-in Fleet admin, and this tab's id so it skips its own refetch event. */
async function caller() {
	const http = getRequest();
	const user = await requireFleetAdmin(http);
	return {
		who: user.username,
		source: sanitizeClientId(http.headers.get(CLIENT_ID_HEADER)),
	};
}

/** Queue one Request as the signed-in Fleet admin. */
async function queue(request: FleetRequest): Promise<{ id: number }> {
	const { who, source } = await caller();
	return { id: await enqueue(pool.getDb(), who, request, source) };
}

/** The boot server's entries as a list the client can hold, or why not. */
async function entryList(): Promise<
	{ ok: true; entries: BootEntry[] } | { ok: false; reason: string }
> {
	const result = await bootEntries(bootSettings());
	return result.ok
		? { ok: true, entries: [...result.entries.values()] }
		: result;
}

function enrollRecord(
	map: Map<string, EnrollState>,
): Record<string, EnrollState> {
	return Object.fromEntries(map);
}

/** Every Site with what its Stage needs: status, plan, newest Enroll, boot entry. */
export const getFleet = createServerFn({ method: "GET" }).handler(async () => {
	await fleetAdmin();
	const db = pool.getDb();
	const [sites, plans, boot] = await Promise.all([
		listSites(db),
		listPlans(db),
		entryList(),
	]);
	const enrolls = await latestEnrolls(
		db,
		plans.map((p) => p.slug),
	);
	return {
		sites,
		plans: plans.map(planView),
		enrolls: enrollRecord(enrolls),
		boot,
	};
});

export const getSitePage = createServerFn({ method: "GET" })
	.validator(z.object({ slug }))
	.handler(async ({ data }) => {
		await fleetAdmin();
		const db = pool.getDb();
		const [site, plan, history, connections, enrolls] = await Promise.all([
			getSite(db, data.slug),
			getPlan(db, data.slug),
			listRequests(db, { limit: 20, slug: data.slug }),
			listConnections(db),
			latestEnrolls(db, [data.slug]),
		]);
		return {
			site,
			plan: plan ? planView(plan) : null,
			enroll: enrolls.get(data.slug) ?? null,
			history,
			connections,
		};
	});

/** The Site's boot entry and its latest Enrollment's events, by its Service tag. */
export const getSiteEvents = createServerFn({ method: "GET" })
	.validator(z.object({ slug }))
	.handler(async ({ data }) => {
		await fleetAdmin();
		const db = pool.getDb();
		const [site, plan] = await Promise.all([
			getSite(db, data.slug),
			getPlan(db, data.slug),
		]);
		const serial = site?.status.serial ?? plan?.serviceTag ?? null;
		if (serial === null)
			return {
				ok: false as const,
				reason: "the Site has no Service tag yet",
			};
		const [events, boot] = await Promise.all([
			enrollmentEvents(bootSettings(), serial),
			bootEntries(bootSettings()),
		]);
		if (!events.ok) return events;
		return {
			ok: true as const,
			events: events.events,
			entry: boot.ok ? (boot.entries.get(serial) ?? null) : null,
		};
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

/** The saved Cloudflare app's client ID and the return address to register for it. */
export const getCloudflareApp = createServerFn({ method: "GET" }).handler(
	async () => {
		await fleetAdmin();
		const origin = publicOrigin();
		return {
			clientId: await getCloudflareClientId(pool.getDb()),
			callbackUrl: origin === null ? null : callbackUrl(origin),
		};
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
	.handler(async ({ data }) => {
		const { who, source } = await caller();
		return { id: await enqueueEnroll(pool.getDb(), who, data, source) };
	});

/** Name a Site now; enroll it when the Installer sends the Service tag. */
export const planSite = createServerFn({ method: "POST" })
	.validator(planInput)
	.handler(async ({ data }) => {
		const { who, source } = await caller();
		await savePlan(pool.getDb(), who, data, source);
		return { slug: data.slug };
	});

/** Enroll a planned Site with the Service tag that just arrived. */
export const enrollPlanned = createServerFn({ method: "POST" })
	.validator(z.object({ slug, service_tag: enrollInput.shape.service_tag }))
	.handler(async ({ data }) => {
		const { who, source } = await caller();
		const db = pool.getDb();
		const plan = await getPlan(db, data.slug);
		if (!plan) throw new Error(`${data.slug} is not planned`);
		const input = enrollInput.parse({
			slug: plan.slug,
			service_tag: data.service_tag,
			profile: plan.profile,
			location: plan.location,
			timezone: plan.timezone,
		});
		return { id: await enqueueEnroll(db, who, input, source) };
	});

/** Forget a planned Site that has not been enrolled. */
export const dropPlan = createServerFn({ method: "POST" })
	.validator(z.object({ slug }))
	.handler(async ({ data }) => {
		const { source } = await caller();
		await deletePlan(pool.getDb(), data.slug, source);
		return { slug: data.slug };
	});

export type FreshAnswer<T> =
	| ({ kind: "done" } & T)
	| { kind: "sign-in-again"; url: string };

/** Save the Cloudflare app; needs a sign-in within the last 10 minutes. */
export const saveCloudflareApp = createServerFn({ method: "POST" })
	.validator(saveCloudflareAppInput.extend({ returnTo }))
	.handler(async ({ data }): Promise<FreshAnswer<{ id: number }>> => {
		const http = getRequest();
		const user = await requireFleetAdmin(http);
		const { returnTo: back, ...input } = data;
		const again = await staleSignIn(http, user, back);
		if (again) return { kind: "sign-in-again", url: again };
		const id = await enqueue(
			pool.getDb(),
			user.username,
			{ kind: "save-cloudflare-app", ...input },
			sanitizeClientId(http.headers.get(CLIENT_ID_HEADER)),
		);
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
