/**
 * Which domain the Boxes are reached from, picked after Sign in with
 * Cloudflare. The worker's `connect` swaps the code, keeps the sign-in in
 * Vault for 10 minutes and prints as its last stdout line
 * `domains: <names sorted, space separated>`. The Fleet admin's newest
 * connect Request decides what the Connections page offers; Use domain
 * then makes the token for the domain picked. Client safe.
 */
import { DOMAIN_RE, type RequestState } from "./fleet";

/** How long the CLI keeps a sign-in for Use domain. */
export const CHOICE_TTL_MS = 10 * 60 * 1000;
const MAX_REASON = 200;

export type DomainChoice =
	| { state: "none" }
	/** The connect is queued or running. */
	| { state: "reading" }
	| { state: "failed"; reason: string }
	| { state: "ready"; domains: string[]; expiresAt: string };

/** The newest connect Request of one Fleet admin, as stored. */
export interface NewestConnect {
	state: RequestState;
	output: string;
	finishedAt: Date | null;
}

/** The valid names on the last `domains: ...` line of a connect's output. */
export function parseDomains(output: string): string[] {
	const line = output.match(/^domains: (.+)$/gm)?.at(-1);
	if (line === undefined) return [];
	const names = line.slice("domains: ".length).trim().split(/\s+/);
	return [...new Set(names.filter((name) => DOMAIN_RE.test(name)))];
}

/** The last line of a failed command that says why; the worker's own exit code line is skipped. */
function failureReason(output: string): string {
	const line = output
		.split("\n")
		.map((text) => text.trim())
		.filter((text) => text !== "" && !/^exit code \d+$/.test(text))
		.at(-1);
	return line === undefined ? "The sign-in failed." : line.slice(0, MAX_REASON);
}

/**
 * What the page offers, given the admin's newest connect, whether they
 * queued a Use domain after it, and the time. A finished connect counts for
 * CHOICE_TTL_MS, as long as the CLI keeps the sign-in.
 */
export function domainChoice(
	connect: NewestConnect | null,
	usedAfter: boolean,
	now: Date,
): DomainChoice {
	if (connect === null) return { state: "none" };
	if (connect.state === "queued" || connect.state === "running")
		return { state: "reading" };
	if (connect.finishedAt === null) return { state: "none" };
	const expiresAt = connect.finishedAt.getTime() + CHOICE_TTL_MS;
	if (now.getTime() >= expiresAt) return { state: "none" };
	if (connect.state === "failed")
		return { state: "failed", reason: failureReason(connect.output) };
	if (usedAfter) return { state: "none" };
	const domains = parseDomains(connect.output);
	if (domains.length === 0)
		return {
			state: "failed",
			reason: "Cloudflare showed this sign-in no domain.",
		};
	return {
		state: "ready",
		domains,
		expiresAt: new Date(expiresAt).toISOString(),
	};
}
