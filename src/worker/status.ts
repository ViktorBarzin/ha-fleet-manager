/**
 * The worker's caches: `homelab fleet status --json` into site_status,
 * `homelab fleet connection list --json` into connections and `connection
 * domains --json` into cloudflare_domains. Every element is checked against
 * the contract's shape first; one in any other shape is dropped, so text a
 * Box made up never reaches a page or Slack.
 */
import { inArray, notInArray } from "drizzle-orm";

import {
	type CloudflareDomain,
	type ConnectionView,
	cloudflareDomain,
	connectionView,
	type SiteStatus,
	siteStatus as siteStatusShape,
} from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import {
	cloudflareDomains,
	connections,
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

export type ConnectionParse =
	| { ok: true; connections: ConnectionView[] }
	| { ok: false; reason: string };

export function parseConnectionOutput(stdout: string): ConnectionParse {
	const items = parseArray(stdout);
	if (items === null)
		return {
			ok: false,
			reason: "connection list --json did not print a JSON array",
		};
	const list: ConnectionView[] = [];
	for (const item of items) {
		const parsed = connectionView.safeParse(item);
		if (parsed.success) list.push(parsed.data);
	}
	return { ok: true, connections: list };
}

export type DomainsParse =
	| { ok: true; domains: CloudflareDomain[]; rejected: number }
	| { ok: false; reason: string };

/** The domains the fleet's Cloudflare login sees; a duplicate keeps its first entry. */
export function parseDomainsOutput(stdout: string): DomainsParse {
	const items = parseArray(stdout);
	if (items === null)
		return {
			ok: false,
			reason: "connection domains --json did not print a JSON array",
		};
	const byDomain = new Map<string, CloudflareDomain>();
	for (const item of items) {
		const parsed = cloudflareDomain.safeParse(item);
		if (parsed.success && !byDomain.has(parsed.data.domain))
			byDomain.set(parsed.data.domain, parsed.data);
	}
	return {
		ok: true,
		domains: [...byDomain.values()],
		rejected: items.length - byDomain.size,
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

export async function storeConnections(
	db: Db,
	list: ConnectionView[],
	now: Date,
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.delete(connections);
		for (const item of list)
			await tx
				.insert(connections)
				.values({ slot: item.slot, payload: item, polledAt: now });
		await invalidate(tx, [fleetKeys.connections]);
	});
}

/** Replace every cloudflare_domains row in one transaction; the Connections page refetches. */
export async function storeDomains(
	db: Db,
	list: CloudflareDomain[],
	now: Date,
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.delete(cloudflareDomains);
		if (list.length > 0)
			await tx.insert(cloudflareDomains).values(
				list.map((item) => ({
					domain: item.domain,
					status: item.status,
					accountId: item.account_id,
					zoneId: item.zone_id,
					refreshedAt: now,
				})),
			);
		await invalidate(tx, [fleetKeys.domains]);
	});
}
