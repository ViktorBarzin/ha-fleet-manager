/**
 * The web app's data. Its one write is a queued Request (contract 5): the
 * worker does the work. Reads come from the worker's caches (site_status,
 * connections, cloudflare_domains) and the Request history, which never
 * shows a Request's secrets (SECRET_ARGS).
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";

import { domainRefusal } from "#/lib/domains";
import {
	type CloudflareDomain,
	type ConnectionView,
	type EnrollInput,
	type FleetRequest,
	type PlanInput,
	type PlanView,
	type RequestKind,
	type RequestState,
	requestColumns,
	SECRET_ARGS,
	type SiteStatus,
	type UseDomainInput,
} from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import {
	cloudflareDomains,
	connections,
	plannedSites,
	requests,
	siteStatus,
} from "./db/schema.server";
import type { Db } from "./db.server";
import { realtime } from "./realtime.server";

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
function publish(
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

/** Queue one Request; every open page refetches the History. */
export async function enqueue(
	db: Db,
	who: string,
	request: FleetRequest,
	source: string | null = null,
): Promise<number> {
	return db.transaction(async (tx) => {
		const id = await insertRequest(tx, who, request);
		await publish(tx, [fleetKeys.requests], source);
		return id;
	});
}

export type PlannedSite = typeof plannedSites.$inferSelect;

export function planView(row: PlannedSite): PlanView {
	return { ...row, createdAt: row.createdAt.toISOString() };
}

async function inFleet(tx: Tx, slug: string): Promise<boolean> {
	const [row] = await tx
		.select({ slug: siteStatus.slug })
		.from(siteStatus)
		.where(eq(siteStatus.slug, slug));
	return row !== undefined;
}

/** Name a Site before its Service tag is known. */
export async function savePlan(
	db: Db,
	who: string,
	input: PlanInput,
	source: string | null = null,
): Promise<void> {
	await db.transaction(async (tx) => {
		if (await inFleet(tx, input.slug))
			throw new Error(`${input.slug} is already in the fleet`);
		const [row] = await tx
			.insert(plannedSites)
			.values({ ...input, serviceTag: null, createdBy: who })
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
		if (!(await inFleet(tx, input.slug))) {
			const { service_tag, ...rest } = input;
			await tx
				.insert(plannedSites)
				.values({ ...rest, serviceTag: service_tag, createdBy: who })
				.onConflictDoUpdate({
					target: plannedSites.slug,
					set: { ...rest, serviceTag: service_tag },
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

export async function listConnections(db: Db): Promise<ConnectionView[]> {
	const rows = await db
		.select()
		.from(connections)
		.orderBy(asc(connections.slot));
	return rows.map((row) => row.payload);
}

export interface DomainList {
	/** Sorted by domain. */
	domains: CloudflareDomain[];
	/** When the worker last stored the list; null before its first refresh. */
	refreshedAt: string | null;
}

/** The domains the fleet's Cloudflare login sees, as the worker last stored them. */
export async function listDomains(db: Db | Tx): Promise<DomainList> {
	const rows = await db
		.select()
		.from(cloudflareDomains)
		.orderBy(asc(cloudflareDomains.domain));
	const newest = rows.reduce<Date | null>(
		(at, row) => (at === null || row.refreshedAt > at ? row.refreshedAt : at),
		null,
	);
	return {
		domains: rows.map((row) => ({
			domain: row.domain,
			status: row.status,
			account_id: row.accountId,
			zone_id: row.zoneId,
		})),
		refreshedAt: newest?.toISOString() ?? null,
	};
}

/**
 * Queue Use domain for an active domain the fleet's Cloudflare login sees.
 * One switch at a time: while a use-domain is queued or running, another is
 * refused, so a double click queues one.
 */
export async function enqueueUseDomain(
	db: Db,
	who: string,
	input: UseDomainInput,
	source: string | null = null,
): Promise<number> {
	return db.transaction(async (tx) => {
		await tx.execute(sql`select pg_advisory_xact_lock(hashtext('use-domain'))`);
		const refused = domainRefusal(input, (await listDomains(tx)).domains);
		if (refused !== null) throw new Error(refused);
		const [waiting] = await tx
			.select({ id: requests.id })
			.from(requests)
			.where(
				and(
					eq(requests.kind, "use-domain"),
					inArray(requests.state, ["queued", "running"]),
				),
			)
			.limit(1);
		if (waiting)
			throw new Error(
				"A domain switch is already queued. Follow it in History.",
			);
		const id = await insertRequest(tx, who, { kind: "use-domain", ...input });
		await publish(tx, [fleetKeys.requests], source);
		return id;
	});
}

const SECRET_NAMES: ReadonlySet<string> = new Set(SECRET_ARGS);

export interface RequestView {
	id: number;
	kind: RequestKind;
	slug: string | null;
	/** The arguments, without SECRET_ARGS. */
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
		const args = Object.fromEntries(
			Object.entries(row.args).filter(([name]) => !SECRET_NAMES.has(name)),
		);
		return {
			id: row.id,
			kind: row.kind as RequestKind,
			slug: row.slug,
			args,
			requestedBy: row.requestedBy,
			state: row.state as RequestState,
			output: row.output,
			createdAt: row.createdAt.toISOString(),
			startedAt: row.startedAt?.toISOString() ?? null,
			finishedAt: row.finishedAt?.toISOString() ?? null,
		};
	});
}
