/**
 * The web app's data. Its one write is a queued Request (contract 5): the
 * worker does the work. Reads come from the worker's caches (site_status,
 * domain_list) and the Request history.
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";

import { ownDomainRefusal } from "#/lib/domains";
import {
	type BlockedDevice,
	type DomainChoice,
	type DomainList,
	type EnrollInput,
	type FleetRequest,
	type PlanInput,
	type PlanView,
	parseRequest,
	type RequestKind,
	type RequestState,
	requestColumns,
	type SiteStatus,
} from "#/lib/fleet";
import {
	type ExemptAction,
	type ExemptEntry,
	type ExemptRequest,
	exemptList,
} from "#/lib/guard";
import { fleetKeys } from "#/lib/query-keys";
import {
	queuedRenameMessage,
	renamePair,
	renameSlugRefusal,
} from "#/lib/rename";
import { RESET_EVENT_KINDS, type ResetView, resetView } from "#/lib/reset";
import {
	boxEvents,
	domainList,
	plannedSites,
	requests,
	siteStatus,
} from "./db/schema.server";
import type { Db } from "./db.server";
import { realtime } from "./realtime.server";
import {
	renameRecords,
	renameRefusal,
	renameTargetRefusal,
} from "./rename.server";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

async function insertRequest(
	tx: Tx,
	who: string,
	request: FleetRequest,
): Promise<number> {
	const [row] = await tx
		.insert(requests)
		.values({ ...requestColumns(request), requestedBy: who })
		.returning({ id: requests.id });
	if (!row) throw new Error("the Request was not stored");
	return row.id;
}

/** Every open page refetches these keys; `source` is the tab that skips it. */
export function publish(
	tx: Tx,
	keys: readonly (readonly string[])[],
	source: string | null,
) {
	return realtime.publishInTx(tx, null, {
		type: "invalidate",
		keys: keys.map((key) => [...key]),
		source,
	});
}

/**
 * The kinds that apply Site settings (the CLI's applyFleet): refused while
 * a rename is queued or running (rename.mark-blocks-applies). A rename
 * that stopped blocks nothing here; the CLI refuses while its mark is set.
 * A Run only applies config on a Box and is not one of them.
 */
const APPLIES_SITE_SETTINGS: ReadonlySet<RequestKind> = new Set([
	"enroll",
	"remove",
	"rotate",
	"exempt",
	"default-domain",
	"site-domain",
]);

/**
 * One fleet-wide lock for the changes that must not overlap: domain
 * changes, renames and the changes a rename blocks. It makes the check and
 * the insert one step across tabs and admins.
 */
async function fleetChangeLock(tx: Tx): Promise<void> {
	await tx.execute(
		sql`select pg_advisory_xact_lock(hashtext('domain-change'))`,
	);
}

/** Throws, naming the rename, while a rename is queued or running. */
async function refuseDuringRename(tx: Tx): Promise<void> {
	const waiting = (await renameRecords(tx)).find(
		(record) => record.state === "queued" || record.state === "running",
	);
	if (waiting) throw new Error(queuedRenameMessage(waiting));
}

/** Queue one Request; every open page refetches the History. */
export async function enqueue(
	db: Db,
	who: string,
	request: FleetRequest,
	source: string | null = null,
): Promise<number> {
	return db.transaction(async (tx) => {
		if (APPLIES_SITE_SETTINGS.has(request.kind)) {
			await fleetChangeLock(tx);
			await refuseDuringRename(tx);
		}
		const id = await insertRequest(tx, who, request);
		await publish(tx, [fleetKeys.requests], source);
		return id;
	});
}

export type PlannedSite = typeof plannedSites.$inferSelect;

export function planView(row: PlannedSite): PlanView {
	const { domain, hostPrefix, ...rest } = row;
	return {
		...rest,
		ownDomain: domain === null ? null : { domain, host_prefix: hostPrefix },
		createdAt: row.createdAt.toISOString(),
	};
}

function planColumns(input: PlanInput) {
	const { own_domain, ...rest } = input;
	return {
		...rest,
		domain: own_domain?.domain ?? null,
		hostPrefix: own_domain?.host_prefix ?? "",
	};
}

const NOT_LOADED =
	"The domain list is not loaded yet. The worker reads it within 10 minutes.";

/** Throws when a chosen domain is not an active domain the fleet's Cloudflare key sees. Null (follow the fleet default) always passes. */
async function checkOwnDomain(tx: Tx, own: DomainChoice | null): Promise<void> {
	if (own === null) return;
	const list = await listDomains(tx);
	if (list === null) throw new Error(NOT_LOADED);
	const refused = ownDomainRefusal(own, list.available);
	if (refused !== null) throw new Error(refused);
}

async function inFleet(tx: Tx, slug: string): Promise<boolean> {
	const [row] = await tx
		.select({ slug: siteStatus.slug })
		.from(siteStatus)
		.where(eq(siteStatus.slug, slug));
	return row !== undefined;
}

/** Throws when a rename would take the free slug `slug` (renameTargetRefusal). */
async function refuseRenameTarget(tx: Tx, slug: string): Promise<void> {
	const refused = await renameTargetRefusal(tx, slug);
	if (refused !== null) throw new Error(refused);
}

/** Name a Site before its Service tag is known. */
export async function savePlan(
	db: Db,
	who: string,
	input: PlanInput,
	source: string | null = null,
): Promise<void> {
	await db.transaction(async (tx) => {
		await fleetChangeLock(tx);
		if (await inFleet(tx, input.slug))
			throw new Error(`${input.slug} is already in the fleet`);
		await refuseRenameTarget(tx, input.slug);
		await checkOwnDomain(tx, input.own_domain);
		const [row] = await tx
			.insert(plannedSites)
			.values({ ...planColumns(input), serviceTag: null, createdBy: who })
			.onConflictDoNothing()
			.returning({ slug: plannedSites.slug });
		if (!row) throw new Error(`${input.slug} is already planned`);
		await publish(tx, [fleetKeys.sites], source);
	});
}

/**
 * Queue an Enroll. A Site not in the fleet yet keeps a plan with its
 * Service tag, so the Fleet list shows it until the worker's status poll
 * returns it.
 */
export async function enqueueEnroll(
	db: Db,
	who: string,
	input: EnrollInput,
	source: string | null = null,
): Promise<number> {
	return db.transaction(async (tx) => {
		await fleetChangeLock(tx);
		await refuseDuringRename(tx);
		await checkOwnDomain(tx, input.own_domain);
		if (!(await inFleet(tx, input.slug))) {
			await refuseRenameTarget(tx, input.slug);
			const { service_tag, ...rest } = input;
			const columns = planColumns(rest);
			await tx
				.insert(plannedSites)
				.values({ ...columns, serviceTag: service_tag, createdBy: who })
				.onConflictDoUpdate({
					target: plannedSites.slug,
					set: { ...columns, serviceTag: service_tag },
				});
		}
		const id = await insertRequest(tx, who, { kind: "enroll", ...input });
		await publish(tx, [fleetKeys.requests, fleetKeys.sites], source);
		return id;
	});
}

export async function listPlans(db: Db): Promise<PlannedSite[]> {
	return db.select().from(plannedSites).orderBy(asc(plannedSites.slug));
}

export async function getPlan(
	db: Db,
	slug: string,
): Promise<PlannedSite | null> {
	const [row] = await db
		.select()
		.from(plannedSites)
		.where(eq(plannedSites.slug, slug));
	return row ?? null;
}

export async function deletePlan(
	db: Db,
	slug: string,
	source: string | null = null,
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.delete(plannedSites).where(eq(plannedSites.slug, slug));
		await publish(tx, [fleetKeys.sites], source);
	});
}

export interface EnrollState {
	state: RequestState;
	/** When it last moved: finished, started or queued. */
	at: string;
}

/** The newest Enroll Request of each slug given. */
export async function latestEnrolls(
	db: Db,
	slugs: string[],
): Promise<Map<string, EnrollState>> {
	if (slugs.length === 0) return new Map();
	const rows = await db
		.selectDistinctOn([requests.slug], {
			slug: requests.slug,
			state: requests.state,
			at: sql<Date>`coalesce(${requests.finishedAt}, ${requests.startedAt}, ${requests.createdAt})`.mapWith(
				(value: string | Date) => new Date(value),
			),
		})
		.from(requests)
		.where(and(eq(requests.kind, "enroll"), inArray(requests.slug, slugs)))
		.orderBy(requests.slug, desc(requests.id));
	return new Map(
		rows.flatMap((row) =>
			row.slug === null
				? []
				: [
						[
							row.slug,
							{ state: row.state as RequestState, at: row.at.toISOString() },
						] as const,
					],
		),
	);
}

export interface SiteView {
	status: SiteStatus;
	changedAt: string;
	polledAt: string;
}

function siteView(row: typeof siteStatus.$inferSelect): SiteView {
	return {
		status: row.payload,
		changedAt: row.changedAt.toISOString(),
		polledAt: row.polledAt.toISOString(),
	};
}

export async function listSites(db: Db): Promise<SiteView[]> {
	const rows = await db.select().from(siteStatus).orderBy(asc(siteStatus.slug));
	return rows.map(siteView);
}

export async function getSite(db: Db, slug: string): Promise<SiteView | null> {
	const [row] = await db
		.select()
		.from(siteStatus)
		.where(eq(siteStatus.slug, slug));
	return row ? siteView(row) : null;
}

export interface DomainListView extends DomainList {
	/** When the worker last read the list. */
	refreshedAt: string;
}

/** The fleet default and the domains the fleet's Cloudflare key sees; null before the worker's first read. */
export async function listDomains(db: Db | Tx): Promise<DomainListView | null> {
	const [row] = await db.select().from(domainList);
	return row
		? { ...row.payload, refreshedAt: row.refreshedAt.toISOString() }
		: null;
}

/** Throws why a rename cannot be queued: the slug rules, then the fleet's Sites and renames. */
async function checkRename(
	tx: Tx,
	request: Extract<FleetRequest, { kind: "rename" }>,
): Promise<void> {
	const refused =
		renameSlugRefusal(request.slug, request.to) ??
		(await renameRefusal(tx, { from: request.slug, to: request.to }));
	if (refused !== null) throw new Error(refused);
	const parsed = parseRequest("rename", request.slug, { to: request.to });
	if (!parsed.ok) throw new Error(parsed.reason);
}

/**
 * One domain change or rename at a time, for the whole fleet: while a
 * default-domain, site-domain or rename is queued or running, another is
 * refused, so a double click queues one (rename.one-at-a-time).
 */
async function enqueueDomainChange(
	db: Db,
	who: string,
	request: Extract<
		FleetRequest,
		{ kind: "default-domain" | "site-domain" | "rename" }
	>,
	source: string | null,
): Promise<number> {
	return db.transaction(async (tx) => {
		await fleetChangeLock(tx);
		if (request.kind === "site-domain" && !(await inFleet(tx, request.slug)))
			throw new Error(`${request.slug} is not in the fleet`);
		if (request.kind === "rename") await checkRename(tx, request);
		else
			await checkOwnDomain(
				tx,
				request.kind === "default-domain" ? request.choice : request.own_domain,
			);
		const [waiting] = await tx
			.select()
			.from(requests)
			.where(
				and(
					inArray(requests.kind, ["default-domain", "site-domain", "rename"]),
					inArray(requests.state, ["queued", "running"]),
				),
			)
			.limit(1);
		const waitingRename = waiting ? renamePair(waiting) : null;
		if (waitingRename) throw new Error(queuedRenameMessage(waitingRename));
		if (waiting)
			throw new Error(
				"A domain change is already queued. Follow it in History.",
			);
		const id = await insertRequest(tx, who, request);
		await publish(tx, [fleetKeys.requests], source);
		return id;
	});
}

/**
 * Queue a Reset of one Box (reset.fleet-manager). While a reset Request
 * for the Site is queued or running, another is refused, so a double
 * click queues one; the Box itself refuses a Reset while one runs
 * (reset.one-at-a-time).
 */
export async function enqueueReset(
	db: Db,
	who: string,
	slug: string,
	source: string | null = null,
): Promise<number> {
	return db.transaction(async (tx) => {
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext(${`reset:${slug}`}))`,
		);
		if (!(await inFleet(tx, slug)))
			throw new Error(`${slug} is not in the fleet`);
		const [waiting] = await tx
			.select({ id: requests.id })
			.from(requests)
			.where(
				and(
					eq(requests.kind, "reset"),
					eq(requests.slug, slug),
					inArray(requests.state, ["queued", "running"]),
				),
			)
			.limit(1);
		if (waiting)
			throw new Error(
				`A Reset of ${slug} is already queued. Follow it on this page.`,
			);
		const id = await insertRequest(tx, who, { kind: "reset", slug });
		await publish(tx, [fleetKeys.requests, fleetKeys.reset(slug)], source);
		return id;
	});
}

/**
 * Cancel a Reset that waits in the queue, e.g. for an offline Box
 * (reset.fleet-manager). One the worker has taken runs to its end.
 */
export async function withdrawReset(
	db: Db,
	who: string,
	slug: string,
	source: string | null = null,
): Promise<void> {
	await db.transaction(async (tx) => {
		const withdrawn = await tx
			.update(requests)
			.set({
				state: "failed",
				output: `Cancelled by ${who}.`,
				finishedAt: new Date(),
			})
			.where(
				and(
					eq(requests.kind, "reset"),
					eq(requests.slug, slug),
					eq(requests.state, "queued"),
				),
			)
			.returning({ id: requests.id });
		if (withdrawn.length === 0)
			throw new Error(
				`No Reset of ${slug} is waiting in the queue; one that has started runs to its end.`,
			);
		await publish(tx, [fleetKeys.requests, fleetKeys.reset(slug)], source);
	});
}

/** How many Reset events are read back: plenty for the newest Reset's steps. */
const RESET_EVENTS_READ = 50;

/** The Site's newest Reset, from its newest reset Request and the Box's Reset events (reset.reports). */
export async function resetState(
	db: Db,
	slug: string,
	now: Date = new Date(),
): Promise<ResetView | null> {
	const [[request], events, [status]] = await Promise.all([
		db
			.select({
				state: requests.state,
				createdAt: requests.createdAt,
				startedAt: requests.startedAt,
				finishedAt: requests.finishedAt,
				output: requests.output,
			})
			.from(requests)
			.where(and(eq(requests.kind, "reset"), eq(requests.slug, slug)))
			.orderBy(desc(requests.id))
			.limit(1),
		db
			.select({
				id: boxEvents.id,
				at: boxEvents.at,
				receivedAt: boxEvents.receivedAt,
				kind: boxEvents.kind,
				fields: boxEvents.fields,
			})
			.from(boxEvents)
			.where(
				and(
					eq(boxEvents.slug, slug),
					inArray(boxEvents.kind, [...RESET_EVENT_KINDS]),
				),
			)
			.orderBy(desc(boxEvents.id))
			.limit(RESET_EVENTS_READ),
		db
			.select({ payload: siteStatus.payload, changedAt: siteStatus.changedAt })
			.from(siteStatus)
			.where(eq(siteStatus.slug, slug)),
	]);
	return resetView(
		request
			? {
					state: request.state as RequestState,
					createdAt: request.createdAt.toISOString(),
					startedAt: request.startedAt?.toISOString() ?? null,
					finishedAt: request.finishedAt?.toISOString() ?? null,
					output: request.output,
				}
			: null,
		events.map((event) => ({
			...event,
			at: event.at.toISOString(),
			receivedAt: event.receivedAt.toISOString(),
		})),
		now,
		// changed_at moves when the Box comes online, and on a few other
		// changes, so it is no earlier than the time it came online.
		status?.payload.online ? status.changedAt.toISOString() : null,
	);
}

/** Set the fleet default: every Box that follows it moves. */
export async function enqueueDefaultDomain(
	db: Db,
	who: string,
	choice: DomainChoice,
	source: string | null = null,
): Promise<number> {
	return enqueueDomainChange(
		db,
		who,
		{ kind: "default-domain", choice },
		source,
	);
}

/** Move one Box to its own domain, or back to the fleet default (null). */
export async function enqueueSiteDomain(
	db: Db,
	who: string,
	slug: string,
	own: DomainChoice | null,
	source: string | null = null,
): Promise<number> {
	return enqueueDomainChange(
		db,
		who,
		{ kind: "site-domain", slug, own_domain: own },
		source,
	);
}

/**
 * Rename a Site (rename.request). Finishing a rename that stopped queues
 * the same pair again, whichever slug the fleet holds by then
 * (rename.resume).
 */
export async function enqueueRename(
	db: Db,
	who: string,
	slug: string,
	to: string,
	source: string | null = null,
): Promise<number> {
	return enqueueDomainChange(db, who, { kind: "rename", slug, to }, source);
}

export interface RequestView {
	id: number;
	/** A RequestKind, or a kind an older release ran (kindLabel names it). */
	kind: string;
	slug: string | null;
	args: Record<string, string>;
	requestedBy: string;
	state: RequestState;
	output: string;
	createdAt: string;
	startedAt: string | null;
	finishedAt: string | null;
}

export async function listRequests(
	db: Db,
	opts: { limit: number; slug?: string },
): Promise<RequestView[]> {
	const rows = await db
		.select()
		.from(requests)
		.where(opts.slug === undefined ? undefined : eq(requests.slug, opts.slug))
		.orderBy(desc(requests.id))
		.limit(opts.limit);
	return rows.map((row) => {
		return {
			id: row.id,
			kind: row.kind,
			slug: row.slug,
			args: row.args,
			requestedBy: row.requestedBy,
			state: row.state as RequestState,
			output: row.output,
			createdAt: row.createdAt.toISOString(),
			startedAt: row.startedAt?.toISOString() ?? null,
			finishedAt: row.finishedAt?.toISOString() ?? null,
		};
	});
}

/** One event of a Box's history, for the Box page. */
export interface BoxEventView {
	id: number;
	at: string;
	/** A Box event kind, or `history_gap` where the Box's journal lost events. */
	kind: string;
	message: string;
	/** False: logged before the Box's clock was set, so `at` may be wrong. */
	clockSet: boolean;
	fields: Record<string, string>;
}

export interface BoxHistoryView {
	/** Newest first, at most 200. */
	events: BoxEventView[];
	/** The blocks still in force; null when no poll has read them (an older CLI or Box). */
	blocked: BlockedDevice[] | null;
	online: boolean | null;
	/** When the worker last polled the Box; the blocked list is as of then. */
	polledAt: string | null;
	/** From this app's exempt Requests; one made with the CLI is not here. */
	exempt: ExemptEntry[];
}

const HISTORY_SHOWN = 200;

/** A Box's history, its blocked devices and the addresses exempt from its guard. */
export async function boxHistory(
	db: Db,
	slug: string,
	now: Date,
): Promise<BoxHistoryView> {
	const [site, events, exempts] = await Promise.all([
		getSite(db, slug),
		db
			.select()
			.from(boxEvents)
			.where(eq(boxEvents.slug, slug))
			.orderBy(desc(boxEvents.id))
			.limit(HISTORY_SHOWN),
		db
			.select({ args: requests.args, state: requests.state })
			.from(requests)
			.where(and(eq(requests.kind, "exempt"), eq(requests.slug, slug)))
			.orderBy(asc(requests.id)),
	]);
	const blocked = site?.status.blocked ?? null;
	return {
		events: events.map((row) => ({
			id: row.id,
			at: row.at.toISOString(),
			kind: row.kind,
			message: row.message,
			clockSet: row.clockSet,
			fields: row.fields,
		})),
		blocked:
			blocked === null
				? null
				: blocked.filter((device) => Date.parse(device.until) > now.getTime()),
		online: site?.status.online ?? null,
		polledAt: site?.polledAt ?? null,
		exempt: exemptList(
			exempts.flatMap((row): ExemptRequest[] => {
				const { address, action } = row.args;
				if (address === undefined || (action !== "add" && action !== "remove"))
					return [];
				return [
					{
						address,
						action: action satisfies ExemptAction,
						state: row.state as RequestState,
					},
				];
			}),
		),
	};
}
