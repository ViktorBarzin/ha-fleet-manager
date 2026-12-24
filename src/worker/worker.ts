/**
 * The fleet manager's worker (contract 5). It alone holds the admin keys:
 * it claims one queued Request at a time, checks it again with the CLI's
 * own patterns, runs the matching `homelab fleet` command and stores what it
 * printed. Every 10 minutes, at start and after each command that touches a
 * Box or the Site list, it polls `homelab fleet status --json` into
 * site_status, with each Site's history cursor, stores the Boxes' new events
 * in box_events and tells Slack what changed (a Box offline only after an
 * hour). At start, on every status poll
 * and after each domain change it caches `homelab fleet domain list
 * --json` in domain_list.
 *
 * A Reset of a Box the last poll saw offline waits in the queue until a
 * poll sees it online (claimNext).
 *
 * Before each Request it brings the infra checkout to the newest commit
 * (syncCheckout), and each CLI run gets its own Vault token (vaultToken).
 * When either fails, the Request fails and nothing runs.
 *
 * With a backup store configured, it reads the store at start and beside
 * the status poll every 10 minutes (store.ts), but not after a Request: it
 * prunes old backups and stores sizes, newest backups and the golden backup
 * in backup_status.
 *
 * At start and every 10 minutes, but not after a Request (each read makes
 * several Forgejo calls per repo), it reads `homelab fleet mirror --all
 * --check --json` into repo_status (repos.ts): each fleet repo's GitHub
 * copy, its last good push and, for a Site repo, its newest config export.
 */
import { getLogger, type Logger } from "@viktorbarzin/log";

import { hostname, SITE_PLACEHOLDER } from "#/lib/domains";
import { type FleetRequest, parseRequest } from "#/lib/fleet";
import type { RequestRow } from "#/server/db/schema.server";
import type { Db } from "#/server/db.server";
import { renameRefusal } from "#/server/rename.server";
import { domainListInvocation, invocationFor, statusInvocation } from "./argv";
import { type CliResult, runCli } from "./cli";
import { claimNext, failOrphans, finishRequest } from "./queue";
import {
	mirrorCheckInvocation,
	parseMirrorCheckOutput,
	storeRepos,
} from "./repos";
import { postSlack, type SlackDeps, statusMessage } from "./slack";
import {
	historyCursors,
	parseDomainListOutput,
	parseStatusOutput,
	storeDomainList,
	storeStatus,
} from "./status";
import { type MetadataCache, pollStore, type StoreSettings } from "./store";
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
	/** The clock a status poll is stored at; tests move it. */
	now?: () => Date;
	/** The fleet backup store; unset reads no store. */
	store?: StoreSettings | null;
}

/** These touch a Box or the Site list, so the status poll follows them. */
const POLL_AFTER = new Set([
	"run",
	"rotate",
	"enroll",
	"remove",
	"default-domain",
	"site-domain",
	"rename",
	"reset",
]);
/** These change the fleet default or a Box's domain, so the domain list is read again. */
const DOMAIN_KINDS = new Set(["default-domain", "site-domain"]);

export function createWorker(config: WorkerConfig) {
	const log = config.log ?? getLogger("ha-fleet.worker");
	const statusIntervalMs = config.statusIntervalMs ?? STATUS_INTERVAL_MS;
	const idleMs = config.idleMs ?? 2_000;
	const slackDeps: SlackDeps = { fetch: config.fetch ?? fetch };
	const clock = config.now ?? (() => new Date());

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
		const cursors = await historyCursors(config.db);
		const result = await cli(
			statusInvocation(config.bin, cursors),
			STATUS_TIMEOUT_MS,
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
			clock(),
			parsed.rejected === 0,
		);
		for (const site of changed)
			await slack(statusMessage(site.slug, site.changes));
	}

	/** Each backup's metadata, read once (store.ts). */
	const backupMetadata: MetadataCache = new Map();

	/** Read and prune the backup store; a failure writes nothing. */
	async function readStore(): Promise<void> {
		if (!config.store) return;
		const result = await pollStore(config.db, config.store, {
			now: clock(),
			metadata: backupMetadata,
		});
		if (result.deleted.length > 0)
			log.info("old backups deleted from the store", {
				deleted: result.deleted,
			});
	}

	/** A failure keeps the domain list stored before. */
	async function refreshDomains(): Promise<void> {
		const result = await cli(
			domainListInvocation(config.bin),
			STATUS_TIMEOUT_MS,
		);
		const parsed =
			result.code === 0 ? parseDomainListOutput(result.stdout) : null;
		if (!parsed?.ok) {
			log.warning("domain list failed", {
				code: result.code,
				output: result.output.slice(-2000),
				...(parsed ? { reason: parsed.reason } : {}),
			});
			return;
		}
		if (parsed.rejected > 0)
			log.warning("domain list: elements in the wrong shape were dropped", {
				rejected: parsed.rejected,
			});
		await storeDomainList(config.db, parsed.list, new Date());
	}

	/** Read the GitHub copies and exports; a failure keeps repo_status as it is. */
	async function readRepos(): Promise<void> {
		const result = await cli(
			mirrorCheckInvocation(config.bin),
			STATUS_TIMEOUT_MS,
		);
		const parsed =
			result.code === 0 ? parseMirrorCheckOutput(result.stdout) : null;
		if (!parsed?.ok) {
			log.warning("mirror check failed", {
				code: result.code,
				output: result.output.slice(-2000),
				...(parsed ? { reason: parsed.reason } : {}),
			});
			return;
		}
		if (parsed.rejected > 0)
			log.warning("mirror check: elements in the wrong shape were dropped", {
				rejected: parsed.rejected,
			});
		await storeRepos(config.db, parsed.repos, clock(), parsed.rejected === 0);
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
		const told = slackLine(request, ok, row.requestedBy);
		if (told !== null) await slack(told);
		return true;
	}

	/** Run one queued Request; false when none was queued. */
	async function processNext(): Promise<boolean> {
		const row = await claimNext(config.db);
		if (!row) return false;
		const parsed = parseRequest(row.kind, row.slug, row.args);
		// A rename is checked against the fleet again: the CLI cannot see
		// planned Sites (rename.slug-free).
		const reason = !parsed.ok
			? parsed.reason
			: parsed.request.kind === "rename"
				? await renameRefusal(config.db, {
						from: parsed.request.slug,
						to: parsed.request.to,
					})
				: null;
		if (!parsed.ok || reason !== null) {
			await finishRequest(config.db, row.id, {
				ok: false,
				output: `refused: ${reason}`,
			});
			log.warning("request refused", { id: row.id, reason });
			return true;
		}
		if (!(await execute(row, parsed.request))) return true;
		if (POLL_AFTER.has(row.kind)) await pollStatus();
		if (DOMAIN_KINDS.has(row.kind)) await refreshDomains();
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
			// Only this timed tick moves nextPoll: a status poll after a
			// Request must not hold back the store and domain list reads.
			if (Date.now() >= nextPoll) {
				nextPoll = Date.now() + statusIntervalMs;
				await guarded("status poll", pollStatus);
				// The CLI is a second writer: re-read what it may have changed.
				await guarded("domain list", refreshDomains);
				await guarded("store poll", readStore);
				await guarded("repo poll", readRepos);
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
		refreshDomains,
		readStore,
		readRepos,
		/** The start-up steps: fail orphans, cache the domain list, poll status, read the store and the repos. */
		async init(): Promise<void> {
			const orphans = await failOrphans(config.db);
			if (orphans > 0)
				log.warning("requests left running by a stopped worker failed", {
					count: orphans,
				});
			nextPoll = Date.now() + statusIntervalMs;
			await guarded("domain list", refreshDomains);
			await guarded("status poll", pollStatus);
			await guarded("store poll", readStore);
			await guarded("repo poll", readRepos);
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

/** The Slack line for a domain change, done or failed; null for other kinds. */
function slackLine(
	request: FleetRequest,
	ok: boolean,
	who: string,
): string | null {
	if (request.kind === "default-domain")
		return ok
			? `HA fleet: fleet default set to ${hostname(request.choice, SITE_PLACEHOLDER)} by ${who}`
			: `HA fleet: setting the fleet default to ${request.choice.domain} failed (asked by ${who})`;
	if (request.kind === "site-domain") {
		if (!ok) return `HA fleet: moving ${request.slug} failed (asked by ${who})`;
		const where =
			request.own_domain === null
				? "the fleet default"
				: hostname(request.own_domain, request.slug);
		return `HA fleet: ${request.slug} moved to ${where} by ${who}`;
	}
	return null;
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}
