/**
 * The web app's data. Its one write is a queued Request (contract 5): the
 * worker does the work. Reads come from the worker's caches (site_status,
 * connections) and the Request history, which never shows an API token.
 */
import { asc, desc, eq } from "drizzle-orm";

import {
	type ConnectionView,
	type FleetRequest,
	type RequestKind,
	type RequestState,
	requestColumns,
	type SiteStatus,
} from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import { connections, requests, siteStatus } from "./db/schema.server";
import type { Db } from "./db.server";
import { realtime } from "./realtime.server";

/** Queue one Request; every open page refetches the History. */
export async function enqueue(
	db: Db,
	who: string,
	request: FleetRequest,
	source: string | null = null,
): Promise<number> {
	const columns = requestColumns(request);
	return db.transaction(async (tx) => {
		const [row] = await tx
			.insert(requests)
			.values({ ...columns, requestedBy: who })
			.returning({ id: requests.id });
		if (!row) throw new Error("the Request was not stored");
		await realtime.publishInTx(tx, null, {
			type: "invalidate",
			keys: [[...fleetKeys.requests]],
			source,
		});
		return row.id;
	});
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

export interface RequestView {
	id: number;
	kind: RequestKind;
	slug: string | null;
	/** The arguments, without api_token. */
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
		const { api_token: _token, ...args } = row.args;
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
