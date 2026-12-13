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
	domainChoice,
	enrollInput,
	type FleetRequest,
	parseRequest,
	planInput,
	SLUG_RE,
} from "#/lib/fleet";
import type { BootEntry } from "#/lib/stages";
import { goldenStatus } from "./backups.server";
import { bootEntries, enrollmentEvents } from "./boot.server";
import { pool } from "./db.server";
import {
	backupStoreUrl,
	bootSettings,
	profileSettings,
	vaultSettings,
} from "./env.server";
import {
	boxHistory,
	deletePlan,
	type EnrollState,
	enqueue,
	enqueueDefaultDomain,
	enqueueEnroll,
	enqueueRename,
	enqueueReset,
	enqueueSiteDomain,
	getPlan,
	getSite,
	latestEnrolls,
	listDomains,
	listPlans,
	listRequests,
	listSites,
	planView,
	resetState,
	savePlan,
	withdrawReset,
} from "./fleet.server";
import { requireFleetAdmin, staleSignIn } from "./guard.server";
import { revealLogins } from "./logins.server";
import { photoVersion, photoVersions } from "./photos.server";
import {
	checkProfile,
	type ProfileSource,
	profileSource,
} from "./profiles.server";
import { revealRecovery } from "./recovery.server";
import { siteRename } from "./rename.server";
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

let profileCache: { key: string; source: ProfileSource } | null = null;
/** The fleet repo's profiles, kept a few minutes (FLEET_PROFILES_*). */
function profiles(): ProfileSource {
	const settings = profileSettings();
	const key = JSON.stringify(settings);
	if (profileCache?.key !== key)
		profileCache = { key, source: profileSource(settings) };
	return profileCache.source;
}

function enrollRecord(
	map: Map<string, EnrollState>,
): Record<string, EnrollState> {
	return Object.fromEntries(map);
}

/**
 * Every Site with what its Stage needs: status, plan, newest Enroll, boot
 * entry, and each Site's photo version by slug (a Site with no photo has no key).
 */
export const getFleet = createServerFn({ method: "GET" }).handler(async () => {
	await fleetAdmin();
	const db = pool.getDb();
	const [sites, plans, boot, photos] = await Promise.all([
		listSites(db),
		listPlans(db),
		entryList(),
		photoVersions(db),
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
		photos,
	};
});

export const getSitePage = createServerFn({ method: "GET" })
	.validator(z.object({ slug }))
	.handler(async ({ data }) => {
		await fleetAdmin();
		const db = pool.getDb();
		const [site, plan, history, enrolls, photo] = await Promise.all([
			getSite(db, data.slug),
			getPlan(db, data.slug),
			listRequests(db, { limit: 20, slug: data.slug }),
			latestEnrolls(db, [data.slug]),
			photoVersion(db, data.slug),
		]);
		return {
			site,
			plan: plan ? planView(plan) : null,
			enroll: enrolls.get(data.slug) ?? null,
			history,
			/** The photo's version (updated_at in ms), or null when the Site has none. */
			photo,
		};
	});

/** The Box's history, the devices its guard blocks now, and its exempt addresses. */
export const getBoxHistory = createServerFn({ method: "GET" })
	.validator(z.object({ slug }))
	.handler(async ({ data }) => {
		await fleetAdmin();
		return boxHistory(pool.getDb(), data.slug, new Date());
	});

/**
 * Exempt an address from the Box's guard, or end the exemption: queues an
 * exempt Request. The address is an IPv4 address or an IPv6 /64.
 */
export const exemptDevice = createServerFn({ method: "POST" })
	.validator(
		z.object({
			slug,
			address: z.string().max(64),
			action: z.enum(["add", "remove"]),
		}),
	)
	.handler(async ({ data }) => {
		const { who, source } = await caller();
		const parsed = parseRequest("exempt", data.slug, {
			address: data.address,
			action: data.action,
		});
		if (!parsed.ok) throw new Error(parsed.reason);
		return { id: await enqueue(pool.getDb(), who, parsed.request, source) };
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

/** The fleet default and the domains the fleet's Cloudflare key sees; null before the worker's first read. */
export const getDomains = createServerFn({ method: "GET" }).handler(
	async () => {
		await fleetAdmin();
		return listDomains(pool.getDb());
	},
);

/** The profiles the fleet repo has, for the Profile dropdown; `ok: false` says why there are none. */
export const getProfiles = createServerFn({ method: "GET" }).handler(
	async () => {
		await fleetAdmin();
		return profiles().list();
	},
);

/** Set the fleet default to an active domain: queues default-domain. */
export const setDefaultDomain = createServerFn({ method: "POST" })
	.validator(domainChoice)
	.handler(async ({ data }) => {
		const { who, source } = await caller();
		return { id: await enqueueDefaultDomain(pool.getDb(), who, data, source) };
	});

/** Move one Box to its own active domain, or back to the fleet default (null): queues site-domain. */
export const setSiteDomain = createServerFn({ method: "POST" })
	.validator(z.object({ slug, own_domain: domainChoice.nullable() }))
	.handler(async ({ data }) => {
		const { who, source } = await caller();
		return {
			id: await enqueueSiteDomain(
				pool.getDb(),
				who,
				data.slug,
				data.own_domain,
				source,
			),
		};
	});

export const runNow = createServerFn({ method: "POST" })
	.validator(z.object({ slug: slug.nullable() }))
	.handler(({ data }) => queue({ kind: "run", slug: data.slug }));

export const rotateTunnel = createServerFn({ method: "POST" })
	.validator(z.object({ slug }))
	.handler(({ data }) => queue({ kind: "rotate", slug: data.slug }));

/**
 * The newest rename Request that names the Site as its old or new slug, or
 * null: the Site page follows it, offers Finish rename when it failed, and
 * on the old slug says where the Site went.
 */
export const getSiteRename = createServerFn({ method: "GET" })
	.validator(z.object({ slug }))
	.handler(async ({ data }) => {
		await fleetAdmin();
		return siteRename(pool.getDb(), data.slug);
	});

/**
 * Rename a Site: needs the current slug typed again. "Finish rename" sends
 * the pair of the rename that stopped. The server names the slug rule or
 * the Site that holds the slug when it refuses.
 */
export const renameSite = createServerFn({ method: "POST" })
	.validator(z.object({ slug, to: z.string().max(64), confirm: z.string() }))
	.handler(async ({ data }) => {
		const { who, source } = await caller();
		if (data.confirm !== data.slug)
			throw new Error(`Type ${data.slug} to confirm.`);
		return {
			id: await enqueueRename(pool.getDb(), who, data.slug, data.to, source),
		};
	});

/** Remove needs the slug typed again, and the Box powered off first. */
export const removeSite = createServerFn({ method: "POST" })
	.validator(z.object({ slug, confirm: z.string() }))
	.handler(({ data }) => {
		if (data.confirm !== data.slug)
			throw new Error("type the Site's slug to confirm");
		return queue({ kind: "remove", slug: data.slug });
	});

/**
 * Reset a Box (reset.fleet-manager): needs the slug typed again. Queues a
 * reset Request; one already queued or running for the Site refuses it.
 */
export const resetSite = createServerFn({ method: "POST" })
	.validator(z.object({ slug, confirm: z.string() }))
	.handler(async ({ data }) => {
		const { who, source } = await caller();
		if (data.confirm !== data.slug)
			throw new Error("type the Site's slug to confirm");
		return { id: await enqueueReset(pool.getDb(), who, data.slug, source) };
	});

/** Withdraw the Site's Reset while it waits in the queue (reset.fleet-manager). */
export const withdrawResetRequest = createServerFn({ method: "POST" })
	.validator(z.object({ slug }))
	.handler(async ({ data }) => {
		const { who, source } = await caller();
		await withdrawReset(pool.getDb(), who, data.slug, source);
		return { ok: true };
	});

/** The Site's newest Reset and its steps (reset.reports); null when it has none. */
export const getResetState = createServerFn({ method: "GET" })
	.validator(z.object({ slug }))
	.handler(async ({ data }) => {
		await fleetAdmin();
		return resetState(pool.getDb(), data.slug);
	});

/** The current golden backup as the worker last read it (golden.shown). */
export const getGolden = createServerFn({ method: "GET" }).handler(async () => {
	await fleetAdmin();
	return goldenStatus(pool.getDb());
});

export const enrollSite = createServerFn({ method: "POST" })
	.validator(enrollInput)
	.handler(async ({ data }) => {
		const { who, source } = await caller();
		await checkProfile(profiles(), data.profile);
		return { id: await enqueueEnroll(pool.getDb(), who, data, source) };
	});

/** Name a Site now; enroll it when the Installer sends the Service tag. */
export const planSite = createServerFn({ method: "POST" })
	.validator(planInput)
	.handler(async ({ data }) => {
		const { who, source } = await caller();
		await checkProfile(profiles(), data.profile);
		await savePlan(pool.getDb(), who, data, source);
		return { slug: data.slug };
	});

/**
 * Enroll a planned Site with the Service tag that just arrived, and the
 * profile picked on its page (a tab opened before profiles were picked
 * there sends none: the plan's own is used).
 */
export const enrollPlanned = createServerFn({ method: "POST" })
	.validator(
		z.object({
			slug,
			service_tag: enrollInput.shape.service_tag,
			profile: enrollInput.shape.profile.optional(),
		}),
	)
	.handler(async ({ data }) => {
		const { who, source } = await caller();
		const db = pool.getDb();
		const plan = await getPlan(db, data.slug);
		if (!plan) throw new Error(`${data.slug} is not planned`);
		const input = enrollInput.parse({
			slug: plan.slug,
			service_tag: data.service_tag,
			profile: data.profile ?? plan.profile,
			location: plan.location,
			timezone: plan.timezone,
			own_domain: planView(plan).ownDomain,
		});
		await checkProfile(profiles(), input.profile);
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

let vault: { key: string; reader: VaultReader } | null = null;
function vaultReader(): VaultReader | null {
	const settings = vaultSettings();
	if (settings === null) return null;
	const key = JSON.stringify(settings);
	if (vault?.key !== key) vault = { key, reader: createVaultReader(settings) };
	return vault.reader;
}

/**
 * The Site's two logins with their codes, its console login, and its
 * backup store login and key. Needs a sign-in within the last 10 minutes;
 * logged in `reveals`.
 */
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
			backupStoreUrl(),
		);
		return shown
			? { kind: "done" as const, ...shown }
			: {
					kind: "unavailable" as const,
					reason: "no logins in Vault for this Site yet",
				};
	});

/**
 * The Recovery key of the Site's current Service tag, for a person at a
 * Locked Box. Needs a sign-in within the last 10 minutes; logged in
 * `reveals`. Until the web role may read the keys, Vault's 403 is a message.
 */
export const showRecoveryKey = createServerFn({ method: "POST" })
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
				reason: "Vault is not configured.",
			};
		const db = pool.getDb();
		const [site, plan] = await Promise.all([
			getSite(db, data.slug),
			getPlan(db, data.slug),
		]);
		const serviceTag = site?.status.serial ?? plan?.serviceTag ?? null;
		if (serviceTag === null)
			return {
				kind: "unavailable" as const,
				reason: "The Site has no Service tag yet.",
			};
		const answer = await revealRecovery(
			db,
			reader,
			user.username,
			data.slug,
			serviceTag,
		);
		switch (answer.kind) {
			case "done":
				return answer;
			case "none":
				return {
					kind: "unavailable" as const,
					reason: "No Recovery key for this Box.",
				};
			case "denied":
				return {
					kind: "unavailable" as const,
					reason: `Vault refused the read (403): the fleet manager may not read Recovery keys yet. An infra admin can read it at secret/ha-fleet/_recovery/${data.slug}.`,
				};
		}
	});
