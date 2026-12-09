/**
 * The fleet manager's worker (contract 5). It alone holds the admin keys:
 * it claims one queued Request at a time, checks it again with the CLI's
 * own patterns, runs the matching `homelab fleet` command and stores what it
 * printed. Every 10 minutes, at start and after each command that touches a
 * Box or the Site list, it polls `homelab fleet status --json` into
 * site_status and tells Slack what changed. After each Connection command,
 * and at start, it caches `homelab fleet connection list --json`.
 */
import { getLogger, type Logger } from "@viktorbarzin/log";

import { type FleetRequest, parseRequest } from "#/lib/fleet";
import type { RequestRow } from "#/server/db/schema.server";
import type { Db } from "#/server/db.server";
import {
	connectionListInvocation,
	invocationFor,
	statusInvocation,
} from "./argv";
import { runCli } from "./cli";
import { claimNext, failOrphans, finishRequest } from "./queue";
import { postSlack, type SlackDeps, statusMessage } from "./slack";
import {
	parseConnectionOutput,
	parseStatusOutput,
	storeConnections,
	storeStatus,
} from "./status";

export const STATUS_INTERVAL_MS = 10 * 60 * 1000;
/** A Terraform apply of the ha-fleet stack can take minutes; nothing takes this long. */
const COMMAND_TIMEOUT_MS = 30 * 60 * 1000;
const STATUS_TIMEOUT_MS = 5 * 60 * 1000;

export interface WorkerConfig {
	db: Db;
	/** The `homelab` binary (HOMELAB_BIN). */
	bin: string;
	/** The directory the CLI runs in (HOMELAB_CWD), e.g. the infra checkout. */
	cwd?: string;
	/** The CLI's environment (childEnv of the worker's). */
	env: Record<string, string>;
	slackWebhookUrl: string | null;
	statusIntervalMs?: number;
	/** How long to wait before looking for a queued Request again. */
	idleMs?: number;
	fetch?: SlackDeps["fetch"];
	log?: Logger;
}

/** These touch a Box or the Site list, so the status poll follows them. */
const POLL_AFTER = new Set(["run", "rotate", "move", "enroll", "remove"]);
const CONNECTION_KINDS = new Set(["save-connection", "promote-connection"]);

export function createWorker(config: WorkerConfig) {
	const log = config.log ?? getLogger("ha-fleet.worker");
	const statusIntervalMs = config.statusIntervalMs ?? STATUS_INTERVAL_MS;
	const idleMs = config.idleMs ?? 2_000;
	const slackDeps: SlackDeps = { fetch: config.fetch ?? fetch };
	const cliOptions = (timeoutMs: number) => ({
		...(config.cwd ? { cwd: config.cwd } : {}),
		env: config.env,
		timeoutMs,
	});

	let stopping = false;
	let wake: (() => void) | null = null;
	let loop: Promise<void> | null = null;
	let nextPoll = 0;

	async function slack(text: string): Promise<void> {
		if (!(await postSlack(config.slackWebhookUrl, text, slackDeps)))
			log.warning("slack message not sent", { text });
	}

	async function pollStatus(): Promise<void> {
		nextPoll = Date.now() + statusIntervalMs;
		const result = await runCli(
			statusInvocation(config.bin),
			cliOptions(STATUS_TIMEOUT_MS),
		);
		if (result.code !== 0) {
			log.warning("status poll failed", {
				code: result.code,
				output: result.output.slice(-2000),
			});
			return;
		}
		const parsed = parseStatusOutput(result.stdout);
		if (!parsed.ok) {
			log.warning("status poll printed something else", {
				reason: parsed.reason,
			});
			return;
		}
		if (parsed.rejected > 0)
			log.warning("status poll: elements in the wrong shape were dropped", {
				rejected: parsed.rejected,
			});
		const changed = await storeStatus(
			config.db,
			parsed.sites,
			new Date(),
			parsed.rejected === 0,
		);
		for (const site of changed)
			await slack(statusMessage(site.slug, site.changes));
	}

	async function refreshConnections(): Promise<void> {
		const result = await runCli(
			connectionListInvocation(config.bin),
			cliOptions(STATUS_TIMEOUT_MS),
		);
		const parsed =
			result.code === 0 ? parseConnectionOutput(result.stdout) : null;
		if (!parsed?.ok) {
			log.warning("connection list failed", {
				code: result.code,
				output: result.output.slice(-2000),
			});
			return;
		}
		await storeConnections(config.db, parsed.connections, new Date());
	}

	async function execute(row: RequestRow, request: FleetRequest) {
		const result = await runCli(
			invocationFor(config.bin, request),
			cliOptions(COMMAND_TIMEOUT_MS),
		);
		const ok = result.code === 0 && !result.timedOut;
		const tail = result.timedOut
			? `\ntimed out after ${COMMAND_TIMEOUT_MS / 60_000} minutes`
			: ok
				? ""
				: `\nexit code ${result.code}`;
		await finishRequest(config.db, row.id, {
			ok,
			output: result.output + tail,
			eraseToken: request.kind === "save-connection",
		});
		log.info("request finished", {
			id: row.id,
			kind: row.kind,
			slug: row.slug,
			ok,
		});
		if (request.kind === "save-connection")
			await slack(
				ok
					? `HA fleet: connection ${request.domain} saved by ${row.requestedBy}`
					: `HA fleet: saving connection ${request.domain} failed (asked by ${row.requestedBy})`,
			);
		if (request.kind === "promote-connection" && ok)
			await slack(`HA fleet: next connection promoted by ${row.requestedBy}`);
	}

	/** Run one queued Request; false when none was queued. */
	async function processNext(): Promise<boolean> {
		const row = await claimNext(config.db);
		if (!row) return false;
		const parsed = parseRequest(row.kind, row.slug, row.args);
		if (!parsed.ok) {
			await finishRequest(config.db, row.id, {
				ok: false,
				output: `refused: ${parsed.reason}`,
				eraseToken: true,
			});
			log.warning("request refused", { id: row.id, reason: parsed.reason });
			return true;
		}
		await execute(row, parsed.request);
		if (POLL_AFTER.has(row.kind)) await pollStatus();
		if (CONNECTION_KINDS.has(row.kind)) await refreshConnections();
		return true;
	}

	function idle(ms: number): Promise<void> {
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				wake = null;
				resolve();
			}, ms);
			wake = () => {
				clearTimeout(timer);
				wake = null;
				resolve();
			};
		});
	}

	async function guarded(name: string, step: () => Promise<unknown>) {
		try {
			return await step();
		} catch (err) {
			log.error(`${name} failed`, { error: String(err) });
			return null;
		}
	}

	async function run(): Promise<void> {
		while (!stopping) {
			if (Date.now() >= nextPoll) await guarded("status poll", pollStatus);
			if (stopping) break;
			const worked = await guarded("request", processNext);
			if (!worked && !stopping)
				await idle(Math.min(idleMs, Math.max(0, nextPoll - Date.now())));
		}
	}

	return {
		processNext,
		pollStatus,
		refreshConnections,
		/** The start-up steps: fail orphans, cache connections, poll status. */
		async init(): Promise<void> {
			const orphans = await failOrphans(config.db);
			if (orphans > 0)
				log.warning("requests left running by a stopped worker failed", {
					count: orphans,
				});
			await guarded("connection list", refreshConnections);
			await guarded("status poll", pollStatus);
		},
		/** init, then the loop in the background until stop(). */
		async start(): Promise<void> {
			await this.init();
			loop = run();
		},
		/** Stop claiming; resolves once the Request in hand has finished. */
		async stop(): Promise<void> {
			stopping = true;
			wake?.();
			await loop;
		},
	};
}
