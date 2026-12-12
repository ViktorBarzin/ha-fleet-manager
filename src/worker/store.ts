/**
 * The worker's read of the fleet backup store (research R10), every 10
 * minutes beside the status poll. It lists the store over WebDAV at
 * `<url>/all/` with the admin login, prunes each Site's folder
 * (backup.keeps-seven, backup.pre-reset-30d), and stores what it found in
 * backup_status: each Site's newest backup and bytes, the totals with the
 * quota, and the current golden backup without its key or owner login.
 *
 * Home Assistant's webdav agent writes each backup as `<base>.tar`, then
 * `<base>.metadata.json`, which holds AgentBackup.as_dict()
 * (homeassistant/components/webdav/backup.py). A nightly backup has
 * `extra_metadata.with_automatic_settings` true; a pre-Reset backup has a
 * name that starts with "Pre-Reset "; anything else was made by hand and is
 * never deleted here. A `.tar` with no metadata file is an upload in
 * progress, or one that was cut off and never finished (Home Assistant
 * does not clean those up). Neither shows on Home Assistant's Backups
 * page; the store's time says which, and one older than a day is deleted.
 *
 * Backup files never change once written, so each metadata file is read
 * once and kept in the caller's cache; a later poll reads only new ones.
 * The store's ingress limits each client to 10 requests a second, so a
 * 429 is asked again after a pause. Any other failed request fails the
 * poll, which then writes nothing.
 */
import { notInArray } from "drizzle-orm";
import { z } from "zod";

import type { GoldenInfo } from "#/lib/backups";
import { SLUG_RE } from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import {
	backupStatus,
	GOLDEN_ROW,
	STORE_ROW,
	siteStatus,
} from "#/server/db/schema.server";
import type { Db } from "#/server/db.server";
import { invalidate } from "./notify";

/** The store and its admin login (HA_FLEET_BACKUPS_*). */
export interface StoreSettings {
	/** The base URL, with no path: `/all/` is added here. */
	url: string;
	adminPassword: string;
	quotaBytes: number;
}

export const NIGHTLY_KEPT = 7;
export const PRE_RESET_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** A `.tar` with no metadata this long after its last write was cut off. */
export const UNFINISHED_TAR_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 60_000;
/** A 429 is asked again up to this many times, each after a pause. */
const RETRIES_AFTER_429 = 5;
const RETRY_DELAY_MS = 1_000;
const TAR = ".tar";
const METADATA = ".metadata.json";

export type BackupKind = "nightly" | "pre-reset" | "by-hand";

/** One backup in a Site's folder: the base name of its two files. */
export interface SiteBackup {
	base: string;
	kind: BackupKind;
	date: Date;
}

/**
 * The backups the store's rules delete now: nightly ones beyond the 7
 * newest, whichever instance made them, and pre-Reset ones older than 30
 * days. Backups made by hand stay.
 */
export function backupsToPrune(
	backups: readonly SiteBackup[],
	now: Date,
): SiteBackup[] {
	const nightly = backups
		.filter((b) => b.kind === "nightly")
		.sort((a, b) => b.date.getTime() - a.date.getTime());
	const oldPreReset = backups.filter(
		(b) =>
			b.kind === "pre-reset" &&
			b.date.getTime() < now.getTime() - PRE_RESET_KEEP_MS,
	);
	return [...nightly.slice(NIGHTLY_KEPT), ...oldPreReset];
}

const isoTime = z
	.string()
	.max(64)
	.refine((value) => !Number.isNaN(Date.parse(value)), "an ISO time");

/** The fields of AgentBackup.as_dict() the rules need. */
const backupMetadata = z.object({
	name: z.string().max(1000),
	date: isoTime,
	extra_metadata: z
		.object({ with_automatic_settings: z.boolean().nullable().optional() })
		.optional(),
});

function backupKind(meta: z.infer<typeof backupMetadata>): BackupKind {
	if (meta.extra_metadata?.with_automatic_settings === true) return "nightly";
	if (meta.name.startsWith("Pre-Reset ")) return "pre-reset";
	return "by-hand";
}

/** What one metadata file says, or null when it is not AgentBackup JSON. */
function parseMetadata(body: string): Omit<SiteBackup, "base"> | null {
	let json: unknown;
	try {
		json = JSON.parse(body);
	} catch {
		return null;
	}
	const meta = backupMetadata.safeParse(json);
	if (!meta.success) return null;
	return { kind: backupKind(meta.data), date: new Date(meta.data.date) };
}

/** Each metadata file read so far, by its path under /all/; the worker keeps it between polls. */
export type MetadataCache = Map<string, Omit<SiteBackup, "base">>;

/** golden/current.json as the CLI writes it; the key and owner login are read past. */
const currentGolden = z.object({
	sha256: z.string().regex(/^[0-9a-f]{64}$/),
	made_at: isoTime.optional(),
	saved_at: isoTime,
	saved_by: z.string().min(1).max(100),
});

interface DavEntry {
	name: string;
	bytes: number;
	folder: boolean;
	/** The store's last-modified time; null when it gave none. */
	modified: Date | null;
}

const XML_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
};

function xmlText(text: string): string {
	return text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => {
		return XML_ENTITIES[name] ?? "";
	});
}

/** A tag in any namespace prefix, e.g. `D:href` or `href`. */
function tag(name: string): string {
	return `<(?:[\\w.-]+:)?${name}\\b[^>]*`;
}
const RESPONSE_RE = new RegExp(
	`${tag("response")}>([\\s\\S]*?)</(?:[\\w.-]+:)?response>`,
	"g",
);
const HREF_RE = new RegExp(`${tag("href")}>([^<]*)<`);
const LENGTH_RE = new RegExp(`${tag("getcontentlength")}>\\s*(\\d+)\\s*<`);
const COLLECTION_RE = new RegExp(tag("collection"));
const MODIFIED_RE = new RegExp(`${tag("getlastmodified")}>([^<]*)<`);

function modifiedTime(body: string): Date | null {
	const text = MODIFIED_RE.exec(body)?.[1];
	if (text === undefined) return null;
	const time = Date.parse(xmlText(text.trim()));
	return Number.isNaN(time) ? null : new Date(time);
}

/** The path of an href, decoded; an href may be a full URL. */
function hrefPath(href: string): string {
	const raw = xmlText(href.trim());
	const path = /^https?:\/\//.test(raw) ? new URL(raw).pathname : raw;
	return path
		.split("/")
		.map((part) => decodeURIComponent(part))
		.join("/");
}

/** A multistatus answer for `folder` (a decoded path ending in /), without the folder itself. */
function parseMultistatus(xml: string, folder: string): DavEntry[] {
	const entries: DavEntry[] = [];
	for (const match of xml.matchAll(RESPONSE_RE)) {
		const body = match[1] ?? "";
		const href = HREF_RE.exec(body)?.[1];
		if (href === undefined) continue;
		const path = hrefPath(href);
		if (path.replace(/\/+$/, "") === folder.replace(/\/+$/, "")) continue;
		const name = path.replace(/\/+$/, "").split("/").at(-1) ?? "";
		if (name === "") continue;
		entries.push({
			name,
			bytes: Number(LENGTH_RE.exec(body)?.[1] ?? "0"),
			folder: COLLECTION_RE.test(body),
			modified: modifiedTime(body),
		});
	}
	return entries;
}

export interface PollResult {
	/** The backups deleted, as `sites/<slug>/<base>`, and unfinished tars, as `sites/<slug>/<file>`. */
	deleted: string[];
	sites: number;
}

interface SiteRead {
	slug: string;
	newestAt: Date | null;
	bytes: number;
}

export async function pollStore(
	db: Db,
	settings: StoreSettings,
	options: { now: Date; metadata?: MetadataCache; retryDelayMs?: number },
): Promise<PollResult> {
	const cache: MetadataCache = options.metadata ?? new Map();
	const retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS;
	const base = `${settings.url.replace(/\/+$/, "")}/all/`;
	const basePath = new URL(base).pathname;
	const authorization = `Basic ${btoa(`admin:${settings.adminPassword}`)}`;

	/** `segments` under /all/, each percent-encoded. */
	function url(segments: string[], folder: boolean): string {
		const path = segments.map(encodeURIComponent).join("/");
		return `${base}${path}${folder && path !== "" ? "/" : ""}`;
	}

	async function call(
		method: string,
		segments: string[],
		folder = false,
	): Promise<Response> {
		for (let retry = 0; ; retry += 1) {
			const response = await fetch(url(segments, folder), {
				method,
				headers: {
					authorization,
					...(method === "PROPFIND" ? { depth: "1" } : {}),
				},
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			});
			if (response.status !== 429 || retry === RETRIES_AFTER_429)
				return response;
			await response.body?.cancel();
			await Bun.sleep(retryDelayMs);
		}
	}

	function failed(what: string, response: Response): Error {
		return new Error(`${what} answered ${response.status}`);
	}

	/** A folder's entries; a folder that does not exist is empty. */
	async function list(segments: string[]): Promise<DavEntry[]> {
		const response = await call("PROPFIND", segments, true);
		if (response.status === 404) {
			await response.body?.cancel();
			return [];
		}
		if (response.status !== 207)
			throw failed(`PROPFIND /all/${segments.join("/")}`, response);
		const folder = `${basePath}${segments.join("/")}${segments.length > 0 ? "/" : ""}`;
		return parseMultistatus(await response.text(), folder);
	}

	async function read(segments: string[]): Promise<string> {
		const response = await call("GET", segments);
		if (!response.ok) throw failed(`GET /all/${segments.join("/")}`, response);
		return response.text();
	}

	async function remove(segments: string[]): Promise<void> {
		const response = await call("DELETE", segments);
		await response.body?.cancel();
		if (!response.ok && response.status !== 404)
			throw failed(`DELETE /all/${segments.join("/")}`, response);
	}

	const deleted: string[] = [];
	/** The metadata files listed in this poll, by cache key. */
	const listed = new Set<string>();

	async function readSite(slug: string): Promise<SiteRead> {
		const files = (await list(["sites", slug])).filter((e) => !e.folder);
		const sizes = new Map(files.map((f) => [f.name, f.bytes]));
		const backups: SiteBackup[] = [];
		for (const file of files) {
			if (!file.name.endsWith(METADATA)) continue;
			const key = `sites/${slug}/${file.name}`;
			listed.add(key);
			let meta = cache.get(key) ?? null;
			if (meta === null) {
				meta = parseMetadata(await read(["sites", slug, file.name]));
				// Metadata that does not parse keeps the backup and counts its bytes.
				if (meta === null) continue;
				cache.set(key, meta);
			}
			backups.push({ base: file.name.slice(0, -METADATA.length), ...meta });
		}
		const names = new Set(files.map((f) => f.name));
		for (const file of files) {
			if (!file.name.endsWith(TAR)) continue;
			const base = file.name.slice(0, -TAR.length);
			if (names.has(`${base}${METADATA}`) || file.modified === null) continue;
			if (options.now.getTime() - file.modified.getTime() <= UNFINISHED_TAR_MS)
				continue;
			await remove(["sites", slug, file.name]);
			sizes.delete(file.name);
			deleted.push(`sites/${slug}/${file.name}`);
		}
		const pruned = new Set<string>();
		for (const backup of backupsToPrune(backups, options.now)) {
			await remove(["sites", slug, `${backup.base}${TAR}`]);
			await remove(["sites", slug, `${backup.base}${METADATA}`]);
			sizes.delete(`${backup.base}${TAR}`);
			sizes.delete(`${backup.base}${METADATA}`);
			listed.delete(`sites/${slug}/${backup.base}${METADATA}`);
			pruned.add(backup.base);
			deleted.push(`sites/${slug}/${backup.base}`);
		}
		const kept = backups.filter((b) => !pruned.has(b.base));
		const newest = Math.max(...kept.map((b) => b.date.getTime()));
		return {
			slug,
			newestAt: kept.length === 0 ? null : new Date(newest),
			bytes: [...sizes.values()].reduce((sum, n) => sum + n, 0),
		};
	}

	const slugs = (await list(["sites"]))
		.filter((e) => e.folder && SLUG_RE.test(e.name))
		.map((e) => e.name);
	const sites: SiteRead[] = [];
	for (const slug of slugs) sites.push(await readSite(slug));
	for (const key of cache.keys()) if (!listed.has(key)) cache.delete(key);

	const goldenFiles = (await list(["golden"])).filter((e) => !e.folder);
	let golden: GoldenInfo | null = null;
	if (goldenFiles.some((f) => f.name === "current.json")) {
		const current = currentGolden.parse(
			JSON.parse(await read(["golden", "current.json"])),
		);
		golden = {
			sha256: current.sha256,
			...(current.made_at === undefined ? {} : { made_at: current.made_at }),
			saved_at: current.saved_at,
			saved_by: current.saved_by,
		};
	}
	const goldenBytes =
		golden === null
			? 0
			: (goldenFiles.find((f) => f.name === `${golden.sha256}${TAR}`)?.bytes ??
				0);
	const storeBytes =
		sites.reduce((sum, site) => sum + site.bytes, 0) +
		goldenFiles.reduce((sum, file) => sum + file.bytes, 0);

	// A store folder is named by the Site's store id, which a rename keeps;
	// the rows and the metrics are keyed by the Site's slug of today.
	const bySiteId = new Map<string, string>();
	for (const row of await db
		.select({ slug: siteStatus.slug, payload: siteStatus.payload })
		.from(siteStatus))
		bySiteId.set(row.payload.store_id ?? row.slug, row.slug);
	for (const site of sites) site.slug = bySiteId.get(site.slug) ?? site.slug;

	const readAt = options.now;
	await db.transaction(async (tx) => {
		const rows = [
			...sites.map((site) => ({
				slug: site.slug,
				newestAt: site.newestAt,
				bytes: site.bytes,
				quotaBytes: null,
				golden: null,
				readAt,
			})),
			{
				slug: STORE_ROW,
				newestAt: null,
				bytes: storeBytes,
				quotaBytes: settings.quotaBytes,
				golden: null,
				readAt,
			},
			{
				slug: GOLDEN_ROW,
				newestAt: null,
				bytes: goldenBytes,
				quotaBytes: null,
				golden,
				readAt,
			},
		];
		for (const row of rows) {
			const { slug, ...columns } = row;
			await tx
				.insert(backupStatus)
				.values(row)
				.onConflictDoUpdate({ target: backupStatus.slug, set: columns });
		}
		await tx
			.delete(backupStatus)
			.where(
				notInArray(backupStatus.slug, [
					...sites.map((s) => s.slug),
					STORE_ROW,
					GOLDEN_ROW,
				]),
			);
		await invalidate(tx, [fleetKeys.backups]);
	});
	return { deleted, sites: sites.length };
}
