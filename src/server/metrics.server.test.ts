/** The backup gauges and the golden backup read, against a real Postgres (TEST_DATABASE_URL). */
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { eq } from "drizzle-orm";
import { Registry } from "prom-client";

import type { SiteStatus } from "#/lib/fleet";
import { backupStatus, boxEvents, siteStatus } from "#/server/db/schema.server";
import { adminUrl, testDb } from "#/test/db";
import { goldenStatus } from "./backups.server";
import { registerBackupMetrics } from "./metrics.server";

let t: Awaited<ReturnType<typeof testDb>>;
beforeAll(async () => {
	if (adminUrl) t = await testDb("metrics_test");
});
afterAll(async () => {
	if (adminUrl) await t.drop();
});
beforeEach(async () => {
	if (!adminUrl) return;
	await t.db.delete(backupStatus);
	await t.db.delete(siteStatus);
	await t.db.delete(boxEvents);
});

const READ = new Date("2026-12-12T12:00:00Z");
const SHA = "ab".repeat(32);

function site(slug: string): SiteStatus {
	return {
		slug,
		serial: "ABC1234",
		hostname: `fleet-${slug}.example.com`,
		domain: "example.com",
		host_prefix: "fleet-",
		follows_default: true,
		online: true,
		last_seen: null,
		run: null,
		error: null,
	};
}

async function scrape(): Promise<string> {
	const registry = new Registry();
	registerBackupMetrics(registry, () => t.db);
	return registry.metrics();
}

const unix = (iso: string) => Date.parse(iso) / 1000;

function series(text: string): string[] {
	return text
		.split("\n")
		.filter((line) => line.startsWith("ha_fleet_"))
		.sort();
}

describe.skipIf(!adminUrl)("the backup metrics", () => {
	test("before the worker reads the store, and with no Site, there are no series", async () => {
		expect(series(await scrape())).toEqual([]);
	});

	test("backup.alert-near-quota, backup.alert-stale: totals, quota, read time, and each Site's newest backup or its provisioning", async () => {
		for (const slug of ["sim1", "site-2", "site-3", "site-4"])
			await t.db
				.insert(siteStatus)
				.values({ slug, payload: site(slug), changedAt: READ, polledAt: READ });
		await t.db.insert(backupStatus).values([
			{
				slug: "_store",
				bytes: 8_600_000_000,
				quotaBytes: 10_737_418_240,
				readAt: READ,
			},
			{ slug: "_golden", bytes: 0, golden: null, readAt: READ },
			{
				slug: "sim1",
				newestAt: new Date("2026-12-12T00:00:00Z"),
				bytes: 10,
				readAt: READ,
			},
			// An empty folder: the provisioning time stands in.
			{ slug: "site-2", newestAt: null, bytes: 0, readAt: READ },
			// A folder of a Site no longer in the fleet: no series.
			{
				slug: "gone",
				newestAt: new Date("2026-12-01T00:00:00Z"),
				bytes: 10,
				readAt: READ,
			},
		]);
		const event = (slug: string, at: string) => ({
			slug,
			at: new Date(at),
			kind: "provisioned",
			message: "Home Assistant is provisioned.",
			clockSet: true,
			fields: {},
			receivedAt: READ,
		});
		await t.db
			.insert(boxEvents)
			.values([
				event("site-2", "2026-12-10T08:00:00Z"),
				event("site-2", "2026-12-11T08:00:00Z"),
				event("sim1", "2026-11-01T08:00:00Z"),
			]);
		// site-3 has a provisioning and no folder; site-4 has neither.
		await t.db
			.insert(boxEvents)
			.values(event("site-3", "2026-12-09T00:00:00Z"));
		// The first poll that saw Home Assistant loses to a provisioned event.
		await t.db
			.update(siteStatus)
			.set({ haSeenAt: new Date("2026-11-01T00:00:00Z") });
		await t.db
			.update(siteStatus)
			.set({ haSeenAt: null })
			.where(eq(siteStatus.slug, "site-4"));
		expect(series(await scrape())).toEqual([
			`ha_fleet_backup_status_read_seconds ${unix("2026-12-12T12:00:00Z")}`,
			"ha_fleet_backup_store_bytes 8600000000",
			"ha_fleet_backup_store_quota_bytes 10737418240",
			`ha_fleet_site_backup_newest_seconds{site="sim1"} ${unix("2026-12-12T00:00:00Z")}`,
			`ha_fleet_site_backup_newest_seconds{site="site-2"} ${unix("2026-12-11T08:00:00Z")}`,
			`ha_fleet_site_backup_newest_seconds{site="site-3"} ${unix("2026-12-09T00:00:00Z")}`,
		]);
	});

	test("backup.alert-stale: a Site with no backup and no provisioned event, such as one provisioned before the store or over 90 days ago, counts from the first poll that saw its Home Assistant", async () => {
		await t.db.insert(siteStatus).values([
			{
				slug: "sim1",
				payload: site("sim1"),
				changedAt: READ,
				polledAt: READ,
				haSeenAt: new Date("2026-12-12T09:00:00Z"),
			},
			// No Home Assistant seen yet: not provisioned, no series.
			{
				slug: "site-2",
				payload: site("site-2"),
				changedAt: READ,
				polledAt: READ,
			},
		]);
		expect(series(await scrape())).toEqual([
			`ha_fleet_site_backup_newest_seconds{site="sim1"} ${unix("2026-12-12T09:00:00Z")}`,
		]);
	});
});

describe.skipIf(!adminUrl)("golden.shown: goldenStatus", () => {
	test("not read, none saved, then the saved one without its key or login", async () => {
		expect(await goldenStatus(t.db)).toEqual({ kind: "not-read" });
		await t.db
			.insert(backupStatus)
			.values({ slug: "_golden", bytes: 0, golden: null, readAt: READ });
		expect(await goldenStatus(t.db)).toEqual({
			kind: "none",
			readAt: READ.toISOString(),
		});
		const golden = {
			sha256: SHA,
			made_at: "2026-12-09T18:00:00Z",
			saved_at: "2026-12-10T08:00:00Z",
			saved_by: "fleet-admin-1",
		};
		await t.db.update(backupStatus).set({ golden, bytes: 123_456 });
		expect(await goldenStatus(t.db)).toEqual({
			kind: "saved",
			bytes: 123_456,
			readAt: READ.toISOString(),
			...golden,
		});
	});
});
