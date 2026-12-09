/**
 * The worker entrypoint, bundled into .output/entrypoints/worker.js and run
 * in its own pod (namespace ha-fleet-ops) from the worker image:
 *
 *   bun /app/entrypoints/worker.js
 *
 * Env: DATABASE_URL, DATABASE_PASSWORD_FILE, HOMELAB_BIN, HOMELAB_CWD,
 * SLACK_WEBHOOK_URL, plus whatever `homelab fleet` needs (Vault, SSH, VPN).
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
import { childEnv } from "#/worker/cli";
import { createWorker } from "#/worker/worker";

setLogService({ ...serviceInfo(), name: "ha-fleet-worker" });
installJsonConsole();

const settings = workerSettings();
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
	...(settings.homelabCwd ? { cwd: settings.homelabCwd } : {}),
	env: childEnv(settings.env),
	slackWebhookUrl: settings.slackWebhookUrl,
});

installShutdown({
	beforeDrain: [{ name: "worker", run: () => worker.stop() }],
	afterDrain: [{ name: "pool", run: () => pool.close() }],
	drainMs: 0,
});

getLogger("ha-fleet.worker").info("worker starting", {
	bin: settings.homelabBin,
	slack: settings.slackWebhookUrl !== null,
});
await worker.start();
