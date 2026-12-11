/**
 * The worker's caches: `homelab fleet status --json` into site_status and
 * `homelab fleet domain list --json` into domain_list. Every element is
 * checked against the contract's shape first; one in any other shape is
 * dropped, so text a Box made up never reaches a page or Slack.
 */
import { inArray, notInArray } from "drizzle-orm";

import {
	type CloudflareDomain,
	cloudflareDomain,
	type DomainList,
	fleetDefault,
	type SiteStatus,
	siteStatus as siteStatusShape,
} from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import {
	domainList,
	plannedSites,
	siteStatus,
} from "#/server/db/schema.server";
import type { Db } from "#/server/db.server";
import { invalidate } from "./notify";
import { statusChanges } from "./slack";

function parseArray(stdout: string): unknown[] | null {
	try {
		const value: unknown = JSON.parse(stdout);
		return Array.isArray(value) ? value : null;
	} catch {
		return null;
	}
}

export type StatusParse =
	| { ok: true; sites: SiteStatus[]; rejected: number }
	| { ok: false; reason: string };

export function parseStatusOutput(stdout: string): StatusParse {
	const items = parseArray(stdout);
	if (items === null)
		return { ok: false, reason: "status --json did not print a JSON array" };
	const sites: SiteStatus[] = [];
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

/**
 * Store one poll. Returns the Sites whose result, Release, online state or
 * HA version changed. A Site polled with no Run keeps the Run stored before,
 * and a Site polled at all loses its plan. `complete` is false when an element was dropped: then
 * no row is deleted, since the dropped one may be a Site that still exists.
 */
export async function storeStatus(
	db: Db,
	sites: SiteStatus[],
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
			// A Box that is offline reports no Run; its last one still stands.
			const site: SiteStatus =
				polled.run === null && before?.payload.run
					? { ...polled, run: before.payload.run }
					: polled;
			const changes = statusChanges(before?.payload ?? null, site);
			if (changes.length > 0) changed.push({ slug: site.slug, changes });
			const changedAt = before && changes.length === 0 ? before.changedAt : now;
			await tx
				.insert(siteStatus)
				.values({ slug: site.slug, payload: site, changedAt, polledAt: now })
				.onConflictDoUpdate({
					target: siteStatus.slug,
					set: { payload: site, changedAt, polledAt: now },
				});
		}
		// The fleet has these Sites now, so they are no longer planned.
		if (slugs.length > 0)
			await tx.delete(plannedSites).where(inArray(plannedSites.slug, slugs));
		if (complete) {
			if (slugs.length === 0) await tx.delete(siteStatus);
			else
				await tx.delete(siteStatus).where(notInArray(siteStatus.slug, slugs));
		}
		await invalidate(tx, [fleetKeys.sites]);
		return changed;
	});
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
