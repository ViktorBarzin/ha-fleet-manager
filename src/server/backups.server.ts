/**
 * Reads of backup_status, which the worker writes after each read of the
 * fleet backup store: the golden backup for /base (golden.shown) and the
 * numbers behind the backup metrics; with them repo_status, behind the
 * mirror and config export metrics.
 */
import { desc, eq, notInArray } from "drizzle-orm";

import type { GoldenInfo } from "#/lib/backups";
import {
	backupStatus,
	boxEvents,
	GOLDEN_ROW,
	repoStatus,
	STORE_ROW,
	siteStatus,
} from "./db/schema.server";
import type { Db } from "./db.server";

export type GoldenView =
	/** The worker has not read the store yet. */
	| { kind: "not-read" }
	| { kind: "none"; readAt: string }
	| ({
			kind: "saved";
			/** The golden file's size. */
			bytes: number;
			readAt: string;
	  } & GoldenInfo);

export async function goldenStatus(db: Db): Promise<GoldenView> {
	const [row] = await db
		.select()
		.from(backupStatus)
		.where(eq(backupStatus.slug, GOLDEN_ROW));
	if (!row) return { kind: "not-read" };
	const readAt = row.readAt.toISOString();
	if (row.golden === null) return { kind: "none", readAt };
	return { kind: "saved", bytes: row.bytes, readAt, ...row.golden };
}

export interface BackupNumbers {
	/** The store's totals; null before the worker's first read. */
	store: { bytes: number; quotaBytes: number | null; readAt: Date } | null;
	/**
	 * Each Site in the fleet with its newest backup; with none, when it was
	 * last provisioned, else the first poll that saw its Home Assistant. A
	 * Site with none of these is left out.
	 */
	sites: { slug: string; newest: Date }[];
	/** Each Site in the fleet with its newest config export, with the same stand-ins when it has none. */
	exports: { slug: string; exported: Date }[];
	/** Each fleet repo's last good push to its GitHub copy; null with no copy or none yet. */
	repos: { repo: string; mirrorOkAt: Date | null }[];
}

export async function backupNumbers(db: Db): Promise<BackupNumbers> {
	const [storeRows, siteRows, backupRows, provisionedRows, repoRows] =
		await Promise.all([
			db.select().from(backupStatus).where(eq(backupStatus.slug, STORE_ROW)),
			db
				.select({ slug: siteStatus.slug, haSeenAt: siteStatus.haSeenAt })
				.from(siteStatus),
			db
				.select({ slug: backupStatus.slug, newestAt: backupStatus.newestAt })
				.from(backupStatus)
				.where(notInArray(backupStatus.slug, [STORE_ROW, GOLDEN_ROW])),
			db
				.selectDistinctOn([boxEvents.slug], {
					slug: boxEvents.slug,
					at: boxEvents.at,
				})
				.from(boxEvents)
				.where(eq(boxEvents.kind, "provisioned"))
				.orderBy(boxEvents.slug, desc(boxEvents.at)),
			db
				.select({
					repo: repoStatus.repo,
					slug: repoStatus.slug,
					mirrorOkAt: repoStatus.mirrorOkAt,
					exportAt: repoStatus.exportAt,
				})
				.from(repoStatus)
				.orderBy(repoStatus.repo),
		]);
	const newestBackup = new Map(
		backupRows.flatMap((row) =>
			row.newestAt === null ? [] : [[row.slug, row.newestAt] as const],
		),
	);
	const provisioned = new Map(provisionedRows.map((r) => [r.slug, r.at]));
	const newestExport = new Map(
		repoRows.flatMap((row) =>
			row.slug === null || row.exportAt === null
				? []
				: [[row.slug, row.exportAt] as const],
		),
	);
	const store = storeRows[0];
	const sorted = siteRows.sort((a, b) => (a.slug < b.slug ? -1 : 1));
	return {
		store: store
			? {
					bytes: store.bytes,
					quotaBytes: store.quotaBytes,
					readAt: store.readAt,
				}
			: null,
		sites: sorted.flatMap(({ slug, haSeenAt }) => {
			const newest =
				newestBackup.get(slug) ?? provisioned.get(slug) ?? haSeenAt;
			return newest === null ? [] : [{ slug, newest }];
		}),
		exports: sorted.flatMap(({ slug, haSeenAt }) => {
			const exported =
				newestExport.get(slug) ?? provisioned.get(slug) ?? haSeenAt;
			return exported === null ? [] : [{ slug, exported }];
		}),
		repos: repoRows.map(({ repo, mirrorOkAt }) => ({ repo, mirrorOkAt })),
	};
}
