/**
 * The rename Requests as the web app and the worker check them. It imports
 * only the schema, so the worker can use it without the web app's realtime
 * or env modules.
 */
import { and, asc, desc, eq, sql } from "drizzle-orm";

import {
	earlierAttempts,
	type RenamePair,
	type RenameRecord,
	renameAlreadyThrough,
	renameChangedNothing,
	renameChangedSomething,
	renamePair,
	renameStopReason,
	samePair,
	unfinishedRenames,
} from "#/lib/rename";
import { plannedSites, requests, siteStatus } from "./db/schema.server";
import type { Db } from "./db.server";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Every rename Request, oldest first. A fleet has a few. */
export async function renameRecords(db: Db | Tx): Promise<RenameRecord[]> {
	const rows = await db
		.select({
			id: requests.id,
			kind: requests.kind,
			slug: requests.slug,
			args: requests.args,
			state: requests.state,
			output: requests.output,
		})
		.from(requests)
		.where(eq(requests.kind, "rename"))
		.orderBy(asc(requests.id));
	return rows.flatMap((row) => {
		const pair = renamePair(row);
		return pair
			? [
					{
						id: row.id,
						state: row.state,
						output: row.output,
						moved: row.args.from !== undefined,
						...pair,
					},
				]
			: [];
	});
}

async function isSite(db: Db | Tx, slug: string): Promise<boolean> {
	const [row] = await db
		.select({ slug: siteStatus.slug })
		.from(siteStatus)
		.where(eq(siteStatus.slug, slug));
	return row !== undefined;
}

async function isPlanned(db: Db | Tx, slug: string): Promise<boolean> {
	const [row] = await db
		.select({ slug: plannedSites.slug })
		.from(plannedSites)
		.where(eq(plannedSites.slug, slug));
	return row !== undefined;
}

/**
 * Why the Site `slug` cannot be renamed to `to` now, or null
 * (rename.slug-free). The pair of an unfinished rename always passes,
 * whichever slug the fleet holds by then (rename.resume, rename.pair-checked).
 * The slug rules are checked before this (renameSlugRefusal, parseRequest).
 */
export async function renameRefusal(
	db: Db | Tx,
	pair: RenamePair,
): Promise<string | null> {
	const unfinished = unfinishedRenames(await renameRecords(db));
	if (unfinished.some((record) => samePair(record, pair))) return null;
	if (!(await isSite(db, pair.from)))
		return `${pair.from} is not a Site in the fleet.`;
	if (await isSite(db, pair.to))
		return `The slug ${pair.to} is in use by another Site.`;
	if (await isPlanned(db, pair.to))
		return `The slug ${pair.to} is in use by a planned Site.`;
	return null;
}

/**
 * Why the free slug `slug` cannot be planned or enrolled now, or null
 * (rename.slug-free): it is the new slug of a rename that is queued or
 * running, or of one that stopped while its Site is still under the old
 * slug, so the rename would take it.
 */
export async function renameTargetRefusal(
	db: Db | Tx,
	slug: string,
): Promise<string | null> {
	const records = await renameRecords(db);
	const pending = records.find(
		(r) => r.to === slug && (r.state === "queued" || r.state === "running"),
	);
	if (pending)
		return `The slug ${slug} is the new slug of the rename of ${pending.from}, which is queued. Wait for it to finish; follow it in History.`;
	for (const stopped of unfinishedRenames(records))
		if (
			stopped.to === slug &&
			!stopped.moved &&
			(await isSite(db, stopped.from))
		)
			return `The slug ${slug} is the new slug of the unfinished rename of ${stopped.from}. Finish that rename on ${stopped.from}'s page first.`;
	return null;
}

/** The newest rename Request that names `slug` as its old or new slug, as the Site page shows it. */
export interface RenameView extends RenamePair {
	id: number;
	state: string;
	/** The worker has moved the Site's rows to the new slug. */
	moved: boolean;
	/** A failed rename that changed something: "Finish rename" finishes it (rename.resume). */
	unfinished: boolean;
	/** Why a failed rename stopped, from its output (rename.reports-step). */
	reason: string | null;
	requestedBy: string;
}

/**
 * The rename the page of `slug` shows: the newest that names it, as
 * `slug`, `args.from` or `args.to`. A Finish rename that changed nothing
 * shows as the unfinished rename it retried, with its own reason, so
 * "Finish rename" stays on both pages; one the CLI found already through
 * shows as done. Two are passed over: another rename that changed nothing,
 * on any page but its old slug's, since it never touched that Site; and a
 * rename away from `slug` whose rows moved, once a new Site or plan holds
 * `slug` again.
 */
export async function siteRename(
	db: Db | Tx,
	slug: string,
): Promise<RenameView | null> {
	const records = await renameRecords(db);
	const unfinished = unfinishedRenames(records);
	const rows = await db
		.select()
		.from(requests)
		.where(
			and(
				eq(requests.kind, "rename"),
				sql`(${requests.slug} = ${slug} or ${requests.args}->>'from' = ${slug} or ${requests.args}->>'to' = ${slug})`,
			),
		)
		.orderBy(desc(requests.id));
	let reused: boolean | undefined;
	for (const row of rows) {
		const pair = renamePair(row);
		if (!pair) continue;
		const moved = row.args.from !== undefined;
		const record: RenameRecord = {
			id: row.id,
			state: row.state,
			output: row.output,
			moved,
			...pair,
		};
		const failed = row.state === "failed";
		const changedNothing = failed && renameChangedNothing(row.output);
		const retried =
			changedNothing &&
			earlierAttempts(records, record).some(renameChangedSomething);
		const through = retried && renameAlreadyThrough(row.output, pair);
		const stillUnfinished =
			unfinished.some((u) => u.id === row.id) ||
			(retried &&
				!through &&
				unfinished.some((u) => u.id < row.id && samePair(u, pair)));
		// A failed rename whose rows have not moved shows only on its old
		// slug's page: the fleet has not confirmed that it took the new slug,
		// so a Site under that slug may be another one. A Finish rename of a
		// pair whose rows moved shows on both until its own Request moves.
		if (
			failed &&
			!moved &&
			pair.from !== slug &&
			!earlierAttempts(records, record).some(
				(earlier) => earlier.moved && renameChangedSomething(earlier),
			)
		)
			continue;
		if (moved && pair.from === slug) {
			reused ??= (await isSite(db, slug)) || (await isPlanned(db, slug));
			if (reused) continue;
		}
		return {
			id: row.id,
			...pair,
			state: through ? "done" : row.state,
			moved,
			unfinished: stillUnfinished,
			reason: failed && !through ? renameStopReason(row.output) : null,
			requestedBy: row.requestedBy,
		};
	}
	return null;
}
