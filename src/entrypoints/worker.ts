/**
 * The worker entrypoint, bundled into .output/entrypoints/worker.js and run
 * in its own pod (namespace ha-fleet-ops) from the worker image:
 *
 *   bun /app/entrypoints/worker.js
 *
 * Env: DATABASE_URL, DATABASE_PASSWORD_FILE, HOMELAB_BIN, HOMELAB_CWD,
 * HOMELAB_SYNC_BRANCH, VAULT_ADDR and VAULT_ROLE, SLACK_WEBHOOK_URL,
 * HA_FLEET_BACKUPS_URL, HA_FLEET_BACKUPS_ADMIN_PASSWORD and
 * HA_FLEET_BACKUPS_QUOTA_BYTES (the backup store read), plus
 * whatever `homelab fleet` needs (SSH, VPN, presence).
 * SIGTERM stops claiming and exits once the Request in hand has finished.
 */
import {
	getLogger,
	installJsonConsole,
	setLogService,
} from "@viktorbarzin/log";
import { createPool } from "@viktorbarzin/pg";
import { installShutdown } from "@viktorbarzin/runtime";

import * as schema from "#/server/db/schema.server";
import { pgSettings, serviceInfo, workerSettings } from "#/server/env.server";
import { syncCheckout } from "#/worker/checkout";
import { childEnv } from "#/worker/cli";
import { vaultLogin } from "#/worker/vault";
import { createWorker } from "#/worker/worker";

setLogService({ ...serviceInfo(), name: "ha-fleet-worker" });
installJsonConsole();

const settings = workerSettings();
const { homelabCwd, syncBranch, vault } = settings;
// One query at a time, plus one for a status poll racing a claim.
const pool = createPool({
	settings: pgSettings,
	schema,
	max: 2,
	key: "worker",
});
const worker = createWorker({
	db: pool.getDb(),
	bin: settings.homelabBin,
	...(homelabCwd ? { cwd: homelabCwd } : {}),
	env: childEnv(settings.env),
	slackWebhookUrl: settings.slackWebhookUrl,
	store: settings.store,
	...(homelabCwd && syncBranch
		? { syncCheckout: () => syncCheckout(homelabCwd, syncBranch) }
		: {}),
	...(vault ? { vaultToken: () => vaultLogin(vault) } : {}),
});

installShutdown({
	beforeDrain: [{ name: "worker", run: () => worker.stop() }],
	afterDrain: [{ name: "pool", run: () => pool.close() }],
	drainMs: 0,
});

getLogger("ha-fleet.worker").info("worker starting", {
	bin: settings.homelabBin,
	cwd: homelabCwd,
	sync: syncBranch,
	vaultRole: vault?.role ?? null,
	slack: settings.slackWebhookUrl !== null,
	store: settings.store?.url ?? null,
});
await worker.start();
