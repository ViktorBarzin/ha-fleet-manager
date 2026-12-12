/**
 * Reads of backup_status, which the worker writes after each read of the
 * fleet backup store: the golden backup for /base (golden.shown) and the
 * numbers behind the backup metrics.
 */
import { desc, eq, notInArray } from "drizzle-orm";

import type { GoldenInfo } from "#/lib/backups";
import {
	backupStatus,
	boxEvents,
	GOLDEN_ROW,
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
}

export async function backupNumbers(db: Db): Promise<BackupNumbers> {
	const [storeRows, siteRows, backupRows, provisionedRows] = await Promise.all([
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
	]);
	const newestBackup = new Map(
		backupRows.flatMap((row) =>
			row.newestAt === null ? [] : [[row.slug, row.newestAt] as const],
		),
	);
	const provisioned = new Map(provisionedRows.map((r) => [r.slug, r.at]));
	const store = storeRows[0];
	return {
		store: store
			? {
					bytes: store.bytes,
					quotaBytes: store.quotaBytes,
					readAt: store.readAt,
				}
			: null,
		sites: siteRows
			.sort((a, b) => (a.slug < b.slug ? -1 : 1))
			.flatMap(({ slug, haSeenAt }) => {
				const newest =
					newestBackup.get(slug) ?? provisioned.get(slug) ?? haSeenAt;
				return newest === null ? [] : [{ slug, newest }];
			}),
	};
}
