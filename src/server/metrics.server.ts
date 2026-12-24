/**
 * The backup store's gauges on the web app's /metrics (research R10), read
 * from backup_status at each scrape. Prometheus alerts on them:
 * - ha_fleet_backup_store_bytes and ha_fleet_backup_store_quota_bytes
 *   (backup.alert-near-quota);
 * - ha_fleet_site_backup_newest_seconds{site}: each Site's newest backup,
 *   or when it was provisioned while it has none, or when a poll first saw
 *   its Home Assistant when no provisioning is on record (backup.alert-stale);
 * - ha_fleet_backup_status_read_seconds: when the worker last read the store;
 * - ha_fleet_repo_mirror_ok_seconds{repo}: each fleet repo's last good push to
 *   its GitHub copy, 0 with no copy or none yet (mirror.alert-broken);
 * - ha_fleet_site_config_export_seconds{site}: each Site's newest config
 *   export, with the same stand-ins as its backup when it has none
 *   (config.alert-stale).
 * A series is absent until there is a value; a failed read leaves them all
 * empty, and the scrape still answers.
 */
import { getLogger } from "@viktorbarzin/log";
import { Gauge, type Registry } from "prom-client";

import { type BackupNumbers, backupNumbers } from "./backups.server";
import type { Db } from "./db.server";

function seconds(date: Date): number {
	return date.getTime() / 1000;
}

/** A gauge with no labels whose series is absent while it has no value; prom-client's would read 0. */
class OptionalGauge extends Gauge {
	constructor(
		registry: Registry,
		name: string,
		help: string,
		private readonly read: () => Promise<number | null>,
	) {
		super({ name, help, registers: [registry] });
	}

	override async get() {
		const [metric, value] = await Promise.all([super.get(), this.read()]);
		return {
			...metric,
			values: value === null ? [] : [{ value, labels: {} }],
		};
	}
}

export function registerBackupMetrics(registry: Registry, db: () => Db): void {
	const log = getLogger("ha-fleet.metrics");
	// The registry asks the gauges at once: they share one read.
	let pending: Promise<BackupNumbers | null> | null = null;
	function numbers(): Promise<BackupNumbers | null> {
		pending ??= backupNumbers(db())
			.catch((err: unknown) => {
				log.warning("backup metrics not read", { error: String(err) });
				return null;
			})
			.finally(() => {
				pending = null;
			});
		return pending;
	}

	new OptionalGauge(
		registry,
		"ha_fleet_backup_store_bytes",
		"Bytes in the fleet backup store, as the worker last read it.",
		async () => (await numbers())?.store?.bytes ?? null,
	);
	new OptionalGauge(
		registry,
		"ha_fleet_backup_store_quota_bytes",
		"The fleet backup store's quota in bytes.",
		async () => (await numbers())?.store?.quotaBytes ?? null,
	);
	new OptionalGauge(
		registry,
		"ha_fleet_backup_status_read_seconds",
		"Unix time the worker last read the fleet backup store.",
		async () => {
			const store = (await numbers())?.store;
			return store ? seconds(store.readAt) : null;
		},
	);
	new Gauge({
		name: "ha_fleet_site_backup_newest_seconds",
		help: "Unix time of a Site's newest backup in the store; with none, of its provisioning, or of the first poll that saw its Home Assistant.",
		labelNames: ["site"],
		registers: [registry],
		async collect() {
			this.reset();
			for (const site of (await numbers())?.sites ?? [])
				this.set({ site: site.slug }, seconds(site.newest));
		},
	});
	new Gauge({
		name: "ha_fleet_repo_mirror_ok_seconds",
		help: "Unix time of a fleet repo's last push to its GitHub copy with no error; 0 when it has no copy or none yet.",
		labelNames: ["repo"],
		registers: [registry],
		async collect() {
			this.reset();
			for (const repo of (await numbers())?.repos ?? [])
				this.set(
					{ repo: repo.repo },
					repo.mirrorOkAt === null ? 0 : seconds(repo.mirrorOkAt),
				);
		},
	});
	new Gauge({
		name: "ha_fleet_site_config_export_seconds",
		help: "Unix time of a Site's newest config export in its repo; with none, of its provisioning, or of the first poll that saw its Home Assistant.",
		labelNames: ["site"],
		registers: [registry],
		async collect() {
			this.reset();
			for (const site of (await numbers())?.exports ?? [])
				this.set({ site: site.slug }, seconds(site.exported));
		},
	});
}
