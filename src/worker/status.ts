/**
 * The worker's caches: `homelab fleet status --json` into site_status and
 * box_events, and `homelab fleet domain list --json` into domain_list.
 * Every element is checked against the contract's shape first; one in any
 * other shape is dropped, so text a Box made up never reaches a page or
 * Slack.
 */
import {
	and,
	asc,
	eq,
	inArray,
	isNotNull,
	lt,
	notInArray,
	or,
	sql,
} from "drizzle-orm";

import {
	type CloudflareDomain,
	cloudflareDomain,
	type DomainList,
	fleetDefault,
	HISTORY_GAP_KIND,
	type PolledSite,
	type SiteStatus,
	siteStatus as siteStatusShape,
} from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import {
	earlierAttempts,
	openAttempts,
	type RenamePair,
	type RenameRecord,
	renameChangedSomething,
	unfinishedRenames,
} from "#/lib/rename";
import {
	backupStatus,
	boxEvents,
	domainList,
	plannedSites,
	repoStatus,
	requests,
	reveals,
	sitePhotos,
	siteStatus,
} from "#/server/db/schema.server";
import type { Db } from "#/server/db.server";
import { renameRecords } from "#/server/rename.server";
import { invalidate } from "./notify";
import { siteRepo } from "./repos";
import { offlineStep, statusChanges } from "./slack";

/** How long the Box history is kept. */
export const HISTORY_KEEP_MS = 90 * 24 * 60 * 60 * 1000;

function parseArray(stdout: string): unknown[] | null {
	try {
		const value: unknown = JSON.parse(stdout);
		return Array.isArray(value) ? value : null;
	} catch {
		return null;
	}
}

export type StatusParse =
	| { ok: true; sites: PolledSite[]; rejected: number }
	| { ok: false; reason: string };

export function parseStatusOutput(stdout: string): StatusParse {
	const items = parseArray(stdout);
	if (items === null)
		return { ok: false, reason: "status --json did not print a JSON array" };
	const sites: PolledSite[] = [];
	for (const item of items) {
		const parsed = siteStatusShape.safeParse(item);
		if (parsed.success) sites.push(parsed.data);
	}
	return { ok: true, sites, rejected: items.length - sites.length };
}

export type DomainListParse =
	| { ok: true; list: DomainList; rejected: number }
	| { ok: false; reason: string };

/**
 * `domain list --json`: the fleet default (or null) and the domains the
 * fleet's Cloudflare key sees. A default in the wrong shape fails the whole
 * read; an available domain in the wrong shape, or a repeated one, is
 * dropped and counted. The rest is sorted by domain.
 */
export function parseDomainListOutput(stdout: string): DomainListParse {
	let value: unknown;
	try {
		value = JSON.parse(stdout);
	} catch {
		return { ok: false, reason: "domain list --json did not print JSON" };
	}
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return { ok: false, reason: "domain list --json did not print an object" };
	const { default: rawDefault, available } = value as Record<string, unknown>;
	const parsedDefault =
		rawDefault === null ? null : fleetDefault.safeParse(rawDefault);
	if (parsedDefault !== null && !parsedDefault.success)
		return {
			ok: false,
			reason:
				"domain list --json printed no default, or one in the wrong shape",
		};
	if (!Array.isArray(available))
		return {
			ok: false,
			reason: "domain list --json printed no available list",
		};
	const byDomain = new Map<string, CloudflareDomain>();
	for (const item of available) {
		const parsed = cloudflareDomain.safeParse(item);
		if (parsed.success && !byDomain.has(parsed.data.domain))
			byDomain.set(parsed.data.domain, parsed.data);
	}
	return {
		ok: true,
		list: {
			default: parsedDefault === null ? null : parsedDefault.data,
			available: [...byDomain.values()].sort((a, b) =>
				a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0,
			),
		},
		rejected: available.length - byDomain.size,
	};
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * True when the new slug of `renames[index]`, or the slug a later rename
 * gave it, is in the poll: a Site renamed twice between two polls moves
 * from its first slug to its last.
 */
function reachesPolled(
	renames: readonly RenameRecord[],
	index: number,
	polled: ReadonlySet<string>,
): boolean {
	let slug = renames[index]?.to ?? "";
	for (let i = index + 1; !polled.has(slug) && i < renames.length; i++)
		if (renames[i]?.from === slug) slug = renames[i]?.to ?? slug;
	return polled.has(slug);
}

/**
 * Every row of the Site under `from` moves to `to` (rename.history). Where
 * a key would collide the old slug's row wins: its status row keeps the
 * history cursor, and its plan and photo replace any the new slug has, such
 * as the photo a removed Site of that slug left; its repo_status row moves
 * to the renamed repo. A box event the new slug
 * already has is kept once. A rename Request that moves gets `args.from`,
 * so the old slug's page still finds it; a queued or running rename keeps
 * its slug, since its pair is what it runs. True when a row moved.
 */
async function moveSite(tx: Tx, from: string, to: string): Promise<boolean> {
	let moved = false;
	const [status] = await tx
		.select({ slug: siteStatus.slug })
		.from(siteStatus)
		.where(eq(siteStatus.slug, from));
	if (status) {
		await tx.delete(siteStatus).where(eq(siteStatus.slug, to));
		await tx
			.update(siteStatus)
			.set({ slug: to })
			.where(eq(siteStatus.slug, from));
		moved = true;
	}
	// box_events_once is unique on (slug, at, kind, message).
	await tx.execute(
		sql`delete from ${boxEvents} as n using ${boxEvents} as o
			where n.slug = ${to} and o.slug = ${from}
			and n.at = o.at and n.kind = o.kind and n.message = o.message`,
	);
	const events = await tx
		.update(boxEvents)
		.set({ slug: to })
		.where(eq(boxEvents.slug, from))
		.returning({ id: boxEvents.id });
	const moves = await tx
		.update(requests)
		.set({
			slug: to,
			args: sql`case when ${requests.kind} = 'rename' and ${requests.args}->>'from' is null
				then ${requests.args} || jsonb_build_object('from', ${from}::text)
				else ${requests.args} end`,
		})
		.where(
			and(
				eq(requests.slug, from),
				sql`not (${requests.kind} = 'rename' and ${requests.state} in ('queued', 'running'))`,
			),
		)
		.returning({ id: requests.id });
	const shown = await tx
		.update(reveals)
		.set({ slug: to })
		.where(eq(reveals.slug, from))
		.returning({ id: reveals.id });
	moved ||= events.length > 0 || moves.length > 0 || shown.length > 0;
	// The next store read rewrites backup_status by today's slug; until then
	// the Site's backup row follows it here.
	for (const table of [plannedSites, sitePhotos, backupStatus]) {
		const [own] = await tx
			.select({ slug: table.slug })
			.from(table)
			.where(eq(table.slug, from));
		if (!own) continue;
		await tx.delete(table).where(eq(table.slug, to));
		await tx.update(table).set({ slug: to }).where(eq(table.slug, from));
		moved = true;
	}
	// The Site's repo is renamed with it; its row keeps the last good push
	// to GitHub, so the mirror alert's timer does not restart. The next
	// mirror read rewrites it.
	await tx
		.delete(repoStatus)
		.where(or(eq(repoStatus.slug, to), eq(repoStatus.repo, siteRepo(to))));
	await tx
		.update(repoStatus)
		.set({ slug: to, repo: siteRepo(to) })
		.where(eq(repoStatus.slug, from));
	return moved;
}

/**
 * A Finish rename of a pair whose rows already moved moves only its own
 * Request to the new slug, so a Site planned under the freed old slug since
 * keeps its rows. True when it moved.
 */
async function moveRequestOnly(tx: Tx, rename: RenameRecord): Promise<boolean> {
	const moved = await tx
		.update(requests)
		.set({
			slug: rename.to,
			args: sql`${requests.args} || jsonb_build_object('from', ${rename.from}::text)`,
		})
		.where(
			and(eq(requests.id, rename.id), sql`${requests.args}->>'from' is null`),
		)
		.returning({ id: requests.id });
	return moved.length > 0;
}

/**
 * True when a rename may have moved the Site in the fleet and its rows here
 * have not moved yet: done, or failed after changing something, and no
 * `args.from`. A rename that changed nothing never moved the Site, and once
 * its rows moved a rename moves nothing again, so a later Site under its old
 * or new slug keeps its own rows.
 */
function toMove(rename: RenameRecord): boolean {
	if (rename.moved) return false;
	return rename.state === "done" || renameChangedSomething(rename);
}

/** The Service tag stored for each Site, by slug: the Box the poll before saw under it. */
async function storedSerials(tx: Tx): Promise<Map<string, string>> {
	const rows = await tx
		.select({ slug: siteStatus.slug, payload: siteStatus.payload })
		.from(siteStatus);
	return new Map(rows.map((row) => [row.slug, row.payload.serial]));
}

/**
 * True when the poll shows the Site `from` under `to` now: `to` names
 * `from` as `renamed_from`, or `to` is new here, `from` is gone, and `to`
 * has the Box the poll before had under `from`. A failed rename proves
 * nothing by itself, since it may have stopped before the site list moved;
 * its rows move only on this, so a later Site that takes its new slug keeps
 * its own rows.
 */
function fleetShowsMove(
	polled: ReadonlyMap<string, PolledSite>,
	serials: ReadonlyMap<string, string>,
	{ from, to }: RenamePair,
): boolean {
	const site = polled.get(to);
	if (site === undefined || polled.has(from)) return false;
	if (site.renamed_from !== undefined) return site.renamed_from === from;
	return !serials.has(to) && serials.get(from) === site.serial;
}

/** Who a rename the fleet manager did not queue is recorded as requested by. */
export const FLEET_RENAME_BY = "homelab fleet";

/**
 * Record a rename the poll shows and no Request here ends: one run with
 * `homelab fleet rename` outside the fleet manager, or finished that way
 * after a Request stopped. Done when the new slug no longer records the
 * old, else failed, so the Site page offers "Finish rename". It is stored
 * as moved, so the old slug's page links to the new one (rename.old-page).
 */
async function recordFleetRename(
	tx: Tx,
	pair: RenamePair,
	finished: boolean,
	now: Date,
): Promise<void> {
	await tx.insert(requests).values({
		kind: "rename",
		slug: pair.to,
		args: { to: pair.to, from: pair.from },
		requestedBy: FLEET_RENAME_BY,
		state: finished ? "done" : "failed",
		output: finished
			? `${pair.from}: renamed to ${pair.to}; the fleet status shows the rename finished`
			: `${pair.from}: renamed to ${pair.to} with homelab fleet rename and not finished: the site list still records ${pair.to} as renamed from ${pair.from}. Finish rename runs it again.`,
		createdAt: now,
		startedAt: now,
		finishedAt: now,
	});
}

/**
 * Before a poll is stored, oldest rename first: move the rows of each
 * rename that toMove picks, whose old slug the poll lacks and whose new
 * slug it has. A done rename moved the Site; a failed one moves rows only
 * when the poll confirms the pair (fleetShowsMove). A Finish rename of a
 * pair an earlier attempt already moved moves only its own Request
 * (moveRequestOnly). Then the renames the poll shows that no Request here
 * covers, such as one run at the devvm and stopped or polled before its
 * last step: the new slug's renamed_from names them, their rows move the
 * same way, and a Request records each (recordFleetRename), done once the
 * new slug no longer records the old. Running it again changes nothing. Returns the
 * slugs these renames name, which the poll must not prune
 * (rename.history-kept), and whether a row moved or was added.
 */
async function moveRenamedSites(
	tx: Tx,
	polled: ReadonlyMap<string, PolledSite>,
	now: Date,
): Promise<{ named: Set<string>; moved: boolean }> {
	const records = await renameRecords(tx);
	const serials = await storedSerials(tx);
	const movedNow = new Set<number>();
	const resumesMoved = (rename: RenameRecord) =>
		earlierAttempts(records, rename).some(
			(earlier) =>
				(earlier.moved || movedNow.has(earlier.id)) &&
				renameChangedSomething(earlier),
		);
	const renames = records.filter(toMove);
	const slugs = new Set(polled.keys());
	const named = new Set<string>();
	let moved = false;
	for (const rename of records) {
		if (rename.moved || rename.state === "queued" || rename.state === "running")
			continue;
		if (resumesMoved(rename)) {
			movedNow.add(rename.id);
			if (await moveRequestOnly(tx, rename)) moved = true;
			continue;
		}
		const index = renames.indexOf(rename);
		if (
			index < 0 ||
			slugs.has(rename.from) ||
			!reachesPolled(renames, index, slugs) ||
			(rename.state !== "done" && !fleetShowsMove(polled, serials, rename))
		)
			continue;
		named.add(rename.from).add(rename.to);
		movedNow.add(rename.id);
		if (await moveSite(tx, rename.from, rename.to)) moved = true;
	}

	const after = await renameRecords(tx);
	const stored = await storedSerials(tx);
	const unfinished = unfinishedRenames(after);
	for (const site of polled.values()) {
		const finished =
			site.renamed_from === undefined && site.renaming_to === undefined;
		// Only renamed_from proves a rename no Request records: a Box retired
		// and enrolled again under another slug has the same Service tag.
		const froms = new Set<string>();
		if (site.renamed_from !== undefined) froms.add(site.renamed_from);
		// A rename whose rows moved and that stopped later is finished once
		// the new slug no longer records the old: its last step drops it.
		if (finished)
			for (const rename of unfinished)
				if (rename.to === site.slug && rename.moved) froms.add(rename.from);
		for (const from of froms) {
			if (slugs.has(from)) continue;
			const pair = { from, to: site.slug };
			if (stored.has(from)) {
				named.add(from).add(site.slug);
				if (await moveSite(tx, from, site.slug)) moved = true;
			}
			const { attempts, ended } = openAttempts(after, pair);
			if (attempts.some((a) => a.state === "queued" || a.state === "running"))
				continue;
			const record = finished ? !ended : !attempts.some(renameChangedSomething);
			if (!record) continue;
			await recordFleetRename(tx, pair, finished, now);
			moved = true;
		}
	}
	return { named, moved };
}

/** The Box event a Box writes when it gave up repairing itself; Slack hears each one. */
export const NEEDS_PERSON_KIND = "needs_person";

export interface SiteChange {
	slug: string;
	changes: string[];
}

/** The history cursor of each Site that has one, by slug: what the next poll passes. */
export async function historyCursors(db: Db): Promise<[string, string][]> {
	const rows = await db
		.select({ slug: siteStatus.slug, cursor: siteStatus.historyCursor })
		.from(siteStatus)
		.where(isNotNull(siteStatus.historyCursor))
		.orderBy(asc(siteStatus.slug));
	return rows.flatMap((row) =>
		row.cursor ? [[row.slug, row.cursor] as [string, string]] : [],
	);
}

/**
 * Store one poll, after moving the rows of a renamed Site to its new slug
 * (moveRenamedSites). Returns the Sites whose result, Release or HA version
 * changed, whose offline alert fired (slack.ts offlineStep), or whose Box
 * wrote a new needs_person event. A Site
 * polled with no Run keeps the Run and the blocked devices stored before,
 * since only a Box that answered says them; a Site polled at all loses its
 * plan. Its new events go to box_events and its cursor to the row; events
 * older than 90 days go. `complete` is false when an element was dropped:
 * then no row is deleted, since the dropped one may be a Site that still
 * exists.
 */
export async function storeStatus(
	db: Db,
	sites: PolledSite[],
	now: Date,
	complete: boolean,
): Promise<SiteChange[]> {
	return db.transaction(async (tx) => {
		const slugs = sites.map((s) => s.slug);
		const renamed = await moveRenamedSites(
			tx,
			new Map(sites.map((s) => [s.slug, s])),
			now,
		);
		const previous = new Map(
			slugs.length === 0
				? []
				: (
						await tx
							.select()
							.from(siteStatus)
							.where(inArray(siteStatus.slug, slugs))
					).map((row) => [row.slug, row]),
		);
		const changed: SiteChange[] = [];
		for (const polled of sites) {
			const before = previous.get(polled.slug);
			const {
				events = [],
				history_cursor,
				history_gap = false,
				renaming_to: _renamingTo,
				renamed_from: _renamedFrom,
				...status
			} = polled;
			const site = carryForward(status, before?.payload);
			const changes = statusChanges(before?.payload ?? null, site);
			const moved =
				changes.length > 0 || before?.payload.online !== site.online;
			const offline = offlineStep(
				before
					? { since: before.offlineSince, alerted: before.offlineAlerted }
					: null,
				site,
				now,
			);
			if (offline.change !== null) changes.push(offline.change);
			const changedAt = before && !moved ? before.changedAt : now;
			const columns = {
				payload: site,
				changedAt,
				polledAt: now,
				historyCursor: history_cursor || (before?.historyCursor ?? null),
				offlineSince: offline.since,
				offlineAlerted: offline.alerted,
				haSeenAt: before?.haSeenAt ?? (site.run?.ha_version ? now : null),
			};
			await tx
				.insert(siteStatus)
				.values({ slug: site.slug, ...columns })
				.onConflictDoUpdate({ target: siteStatus.slug, set: columns });
			const rows = [
				...(history_gap
					? [
							{
								at: now,
								kind: HISTORY_GAP_KIND,
								message: "",
								clockSet: true,
								fields: {},
							},
						]
					: []),
				...events.map((event) => ({
					at: new Date(event.at),
					kind: event.kind,
					message: event.message,
					clockSet: event.clock_set,
					fields: event.fields,
				})),
			];
			// Only rows stored now tell Slack, so an event read again stays quiet.
			const inserted =
				rows.length > 0
					? await tx
							.insert(boxEvents)
							.values(
								rows.map((row) => ({
									...row,
									slug: site.slug,
									receivedAt: now,
								})),
							)
							.onConflictDoNothing()
							.returning({ kind: boxEvents.kind, message: boxEvents.message })
					: [];
			for (const row of inserted)
				if (row.kind === NEEDS_PERSON_KIND)
					changes.push(`needs a person: ${row.message}`);
			if (changes.length > 0) changed.push({ slug: site.slug, changes });
		}
		const keepFrom = new Date(now.getTime() - HISTORY_KEEP_MS);
		await tx
			.delete(boxEvents)
			.where(
				or(
					lt(boxEvents.receivedAt, keepFrom),
					and(boxEvents.clockSet, lt(boxEvents.at, keepFrom)),
				),
			);
		// The fleet has these Sites now, so they are no longer planned.
		if (slugs.length > 0)
			await tx.delete(plannedSites).where(inArray(plannedSites.slug, slugs));
		if (complete) {
			const keep = [...slugs, ...renamed.named];
			if (keep.length === 0) {
				await tx.delete(siteStatus);
				await tx.delete(boxEvents);
			} else {
				await tx.delete(siteStatus).where(notInArray(siteStatus.slug, keep));
				await tx.delete(boxEvents).where(notInArray(boxEvents.slug, keep));
			}
		}
		await invalidate(
			tx,
			renamed.moved ? [fleetKeys.sites, fleetKeys.requests] : [fleetKeys.sites],
		);
		return changed;
	});
}

/**
 * A Box that did not answer (no Run) keeps the Run and the blocked devices
 * stored before: it said nothing new about either.
 */
function carryForward(
	polled: SiteStatus,
	before: SiteStatus | undefined,
): SiteStatus {
	if (polled.run !== null || before === undefined) return polled;
	const { blocked: _unread, ...rest } = polled;
	return {
		...rest,
		run: before.run ?? null,
		...(before.blocked === undefined ? {} : { blocked: before.blocked }),
	};
}

/** Replace the cached domain list; the pages that show it refetch. */
export async function storeDomainList(
	db: Db,
	list: DomainList,
	now: Date,
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx
			.insert(domainList)
			.values({ id: 1, payload: list, refreshedAt: now })
			.onConflictDoUpdate({
				target: domainList.id,
				set: { payload: list, refreshedAt: now },
			});
		await invalidate(tx, [fleetKeys.domains]);
	});
}
