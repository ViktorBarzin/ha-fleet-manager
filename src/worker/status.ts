/**
 * The worker's caches: `homelab fleet status --json` into site_status and
 * box_events, and `homelab fleet domain list --json` into domain_list.
 * Every element is checked against the contract's shape first; one in any
 * other shape is dropped, so text a Box made up never reaches a page or
 * Slack.
 */
import { and, asc, inArray, isNotNull, lt, notInArray, or } from "drizzle-orm";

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
	boxEvents,
	domainList,
	plannedSites,
	siteStatus,
} from "#/server/db/schema.server";
import type { Db } from "#/server/db.server";
import { invalidate } from "./notify";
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
 * Store one poll. Returns the Sites whose result, Release or HA version
 * changed, or whose offline alert fired (slack.ts offlineStep). A Site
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
			if (changes.length > 0) changed.push({ slug: site.slug, changes });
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
			if (rows.length > 0)
				await tx
					.insert(boxEvents)
					.values(
						rows.map((row) => ({ ...row, slug: site.slug, receivedAt: now })),
					)
					.onConflictDoNothing();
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
			if (slugs.length === 0) {
				await tx.delete(siteStatus);
				await tx.delete(boxEvents);
			} else {
				await tx.delete(siteStatus).where(notInArray(siteStatus.slug, slugs));
				await tx.delete(boxEvents).where(notInArray(boxEvents.slug, slugs));
			}
		}
		await invalidate(tx, [fleetKeys.sites]);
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
