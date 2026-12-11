/**
 * The fleet manager's worker (contract 5). It alone holds the admin keys:
 * it claims one queued Request at a time, checks it again with the CLI's
 * own patterns, runs the matching `homelab fleet` command and stores what it
 * printed. Every 10 minutes, at start and after each command that touches a
 * Box or the Site list, it polls `homelab fleet status --json` into
 * site_status and tells Slack what changed. At start, on every status poll
 * and after each Connection command it caches `homelab fleet connection
 * list --json` and `connection domains --json`. A Request's secrets are
 * erased from its row when it ends, however it ends.
 *
 * Before each Request it brings the infra checkout to the newest commit
 * (syncCheckout), and each CLI run gets its own Vault token (vaultToken).
 * When either fails, the Request fails and nothing runs.
 */
import { getLogger, type Logger } from "@viktorbarzin/log";

import { type FleetRequest, parseRequest } from "#/lib/fleet";
import type { RequestRow } from "#/server/db/schema.server";
import type { Db } from "#/server/db.server";
import {
	connectionDomainsInvocation,
	connectionListInvocation,
	invocationFor,
	statusInvocation,
} from "./argv";
import { type CliResult, runCli } from "./cli";
import { claimNext, failOrphans, finishRequest } from "./queue";
import { postSlack, type SlackDeps, statusMessage } from "./slack";
import {
	parseConnectionOutput,
	parseDomainsOutput,
	parseStatusOutput,
	storeConnections,
	storeDomains,
	storeStatus,
} from "./status";
import type { VaultToken } from "./vault";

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
	/** Brings the checkout at `cwd` up to date; runs before each Request. */
	syncCheckout?: () => Promise<void>;
	/** A new Vault token for one CLI run; the CLI gets it as VAULT_TOKEN. */
	vaultToken?: () => Promise<VaultToken>;
	statusIntervalMs?: number;
	/** How long to wait before looking for a queued Request again. */
	idleMs?: number;
	fetch?: SlackDeps["fetch"];
	log?: Logger;
}

/** These touch a Box or the Site list, so the status poll follows them. */
const POLL_AFTER = new Set([
	"run",
	"rotate",
	"move",
	"enroll",
	"remove",
	"use-domain",
]);
const CONNECTION_KINDS = new Set([
	"save-connection",
	"promote-connection",
	"use-domain",
]);

export function createWorker(config: WorkerConfig) {
	const log = config.log ?? getLogger("ha-fleet.worker");
	const statusIntervalMs = config.statusIntervalMs ?? STATUS_INTERVAL_MS;
	const idleMs = config.idleMs ?? 2_000;
	const slackDeps: SlackDeps = { fetch: config.fetch ?? fetch };

	/** Thrown before a CLI run starts; the Request fails with this reason. */
	class NotRun extends Error {}

	/** Run the CLI once, with a Vault token of its own when one is configured. */
	async function cli(
		invocation: ReturnType<typeof statusInvocation>,
		timeoutMs: number,
	): Promise<CliResult> {
		let token: VaultToken | null = null;
		if (config.vaultToken) {
			try {
				token = await config.vaultToken();
			} catch (err) {
				throw new NotRun(`no Vault token: ${errorText(err)}`);
			}
		}
		try {
			return await runCli(invocation, {
				...(config.cwd ? { cwd: config.cwd } : {}),
				env: token ? { ...config.env, VAULT_TOKEN: token.value } : config.env,
				timeoutMs,
			});
		} finally {
			if (token)
				await token.revoke().catch((err: unknown) => {
					log.warning("vault token not revoked", { error: errorText(err) });
				});
		}
	}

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
		const result = await cli(statusInvocation(config.bin), STATUS_TIMEOUT_MS);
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

	/** Both Connection caches; one failing does not stop the other. */
	async function refreshConnections(): Promise<void> {
		await refreshConnectionList();
		await refreshDomains();
	}

	async function refreshConnectionList(): Promise<void> {
		const result = await cli(
			connectionListInvocation(config.bin),
			STATUS_TIMEOUT_MS,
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

	/** A failure keeps the domains stored before. */
	async function refreshDomains(): Promise<void> {
		const result = await cli(
			connectionDomainsInvocation(config.bin),
			STATUS_TIMEOUT_MS,
		);
		const parsed = result.code === 0 ? parseDomainsOutput(result.stdout) : null;
		if (!parsed?.ok) {
			log.warning("connection domains failed", {
				code: result.code,
				output: result.output.slice(-2000),
			});
			return;
		}
		if (parsed.rejected > 0)
			log.warning(
				"connection domains: elements in the wrong shape were dropped",
				{
					rejected: parsed.rejected,
				},
			);
		await storeDomains(config.db, parsed.domains, new Date());
	}

	/** Run the Request's command; false when it never started. */
	async function execute(
		row: RequestRow,
		request: FleetRequest,
	): Promise<boolean> {
		let result: CliResult;
		try {
			if (config.syncCheckout) {
				try {
					await config.syncCheckout();
				} catch (err) {
					throw new NotRun(
						`the infra checkout could not be updated: ${errorText(err)}`,
					);
				}
			}
			result = await cli(
				invocationFor(config.bin, request),
				COMMAND_TIMEOUT_MS,
			);
		} catch (err) {
			if (!(err instanceof NotRun)) throw err;
			await finishRequest(config.db, row.id, {
				ok: false,
				output: `not run: ${err.message}`,
			});
			log.warning("request not run", { id: row.id, reason: err.message });
			return false;
		}
		const ok = result.code === 0 && !result.timedOut;
		const tail = result.timedOut
			? `\ntimed out after ${COMMAND_TIMEOUT_MS / 60_000} minutes`
			: ok
				? ""
				: `\nexit code ${result.code}`;
		await finishRequest(config.db, row.id, {
			ok,
			output: result.output + tail,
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
		if (request.kind === "use-domain")
			await slack(
				ok
					? `HA fleet: domain ${request.domain} chosen by ${row.requestedBy}`
					: `HA fleet: switching to ${request.domain} failed (asked by ${row.requestedBy})`,
			);
		return true;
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
			});
			log.warning("request refused", { id: row.id, reason: parsed.reason });
			return true;
		}
		if (!(await execute(row, parsed.request))) return true;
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
			log.error(`${name} failed`, { error: errorText(err) });
			return null;
		}
	}

	async function run(): Promise<void> {
		while (!stopping) {
			if (Date.now() >= nextPoll) {
				await guarded("status poll", pollStatus);
				// The CLI is a second writer: re-read what it may have changed.
				await guarded("connection list", refreshConnections);
			}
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

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}
