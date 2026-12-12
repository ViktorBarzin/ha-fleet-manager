/**
 * Run one `homelab` command with no shell: argv as given, the token (if
 * any) on stdin, stdout and stderr kept together in the order they came.
 */
import type { Invocation } from "./argv";

/** Kept from the end of a long output, so the reason a command failed survives. */
const MAX_OUTPUT = 256 * 1024;
const KILL_GRACE_MS = 10_000;

export interface CliResult {
	code: number;
	stdout: string;
	/** stdout and stderr, interleaved, at most MAX_OUTPUT characters. */
	output: string;
	timedOut: boolean;
}

export interface CliOptions {
	cwd?: string;
	env: Record<string, string>;
	timeoutMs: number;
}

/**
 * Names the CLI must not see: the worker's own database, Slack and backup
 * store settings. The CLI reads the store's secret from Vault itself.
 */
const PRIVATE =
	/^(DATABASE_|SLACK_WEBHOOK_URL|HOMELAB_BIN$|HOMELAB_CWD$|HOMELAB_SYNC_BRANCH$|HA_FLEET_BACKUPS_ADMIN_PASSWORD)/;

/** The worker's environment minus what only the worker needs. */
export function childEnv(
	env: Record<string, string | undefined>,
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(env))
		if (value !== undefined && !PRIVATE.test(key)) out[key] = value;
	return out;
}

/** Terminal colour and style codes (ESC [ ... letter), which terragrunt and tofu print. */
const ANSI = new RegExp(
	`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`,
	"g",
);

function capped(raw: string): string {
	const text = raw.replace(ANSI, "");
	return text.length <= MAX_OUTPUT
		? text
		: `[... first ${text.length - MAX_OUTPUT} characters cut]\n${text.slice(-MAX_OUTPUT)}`;
}

export async function runCli(
	invocation: Invocation,
	options: CliOptions,
): Promise<CliResult> {
	let proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
	try {
		proc = Bun.spawn(invocation.argv, {
			...(options.cwd ? { cwd: options.cwd } : {}),
			env: options.env,
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
		});
	} catch (err) {
		const message = `cannot run ${invocation.argv[0]}: ${String(err)}`;
		return { code: 127, stdout: "", output: message, timedOut: false };
	}
	if (invocation.stdin !== null) proc.stdin.write(invocation.stdin);
	await proc.stdin.end();

	const parts: string[] = [];
	let stdout = "";
	async function pump(stream: ReadableStream<Uint8Array>, isStdout: boolean) {
		const decoder = new TextDecoder();
		for await (const chunk of stream) {
			const text = decoder.decode(chunk, { stream: true });
			parts.push(text);
			if (isStdout) stdout += text;
		}
	}

	let timedOut = false;
	let killer: ReturnType<typeof setTimeout> | undefined;
	const timer = setTimeout(() => {
		timedOut = true;
		proc.kill("SIGTERM");
		killer = setTimeout(() => proc.kill("SIGKILL"), KILL_GRACE_MS);
	}, options.timeoutMs);
	try {
		await Promise.all([pump(proc.stdout, true), pump(proc.stderr, false)]);
		const code = await proc.exited;
		return { code, stdout, output: capped(parts.join("")), timedOut };
	} finally {
		clearTimeout(timer);
		if (killer) clearTimeout(killer);
	}
}
