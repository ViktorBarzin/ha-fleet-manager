/**
 * A Request as the argv of `homelab fleet ...` (infra cli/, v0.58.0). The
 * worker runs it with no shell. Flags take the `--name=value` form, so a
 * value that starts with a dash (a Location can) is never read as a flag,
 * and an empty host prefix is `--host-prefix=`. No Request carries a
 * secret, so nothing goes on stdin.
 */
import type { DomainChoice, FleetRequest } from "#/lib/fleet";

export interface Invocation {
	argv: string[];
	stdin: string | null;
}

function ownDomainFlags(own: DomainChoice | null): string[] {
	return own === null
		? []
		: [`--domain=${own.domain}`, `--host-prefix=${own.host_prefix}`];
}

function args(request: FleetRequest): string[] {
	switch (request.kind) {
		case "enroll":
			return [
				"add",
				request.slug,
				request.service_tag,
				`--profile=${request.profile}`,
				...(request.location === "" ? [] : [`--location=${request.location}`]),
				`--timezone=${request.timezone}`,
				"--no-vaultwarden",
				...ownDomainFlags(request.own_domain),
			];
		case "remove":
			return ["remove", request.slug, "--yes"];
		case "run":
			return ["run", request.slug ?? "--all"];
		case "rotate":
			return ["tunnel", "rotate", request.slug];
		case "default-domain":
			return [
				"domain",
				"default",
				request.choice.domain,
				`--host-prefix=${request.choice.host_prefix}`,
			];
		case "site-domain":
			return request.own_domain === null
				? ["domain", "set", request.slug, "--default"]
				: [
						"domain",
						"set",
						request.slug,
						request.own_domain.domain,
						`--host-prefix=${request.own_domain.host_prefix}`,
					];
		case "reset":
			return ["reset", request.slug];
		case "exempt":
			return [
				"exempt",
				request.slug,
				request.address,
				...(request.action === "remove" ? ["--remove"] : []),
			];
		case "rename":
			return ["rename", request.slug, request.to];
	}
}

export function invocationFor(bin: string, request: FleetRequest): Invocation {
	return { argv: [bin, "fleet", ...args(request)], stdin: null };
}

/**
 * `fleet status --json`, with `--history-cursor <slug>=<cursor>` for each
 * Site whose history the worker has read before (the contract's form). A
 * CLI from before history refuses the flag, but it never printed a cursor,
 * so the worker has none to pass to it.
 */
export function statusInvocation(
	bin: string,
	cursors: readonly (readonly [string, string])[],
): Invocation {
	return {
		argv: [
			bin,
			"fleet",
			"status",
			"--json",
			...cursors.flatMap(([slug, cursor]) => [
				"--history-cursor",
				`${slug}=${cursor}`,
			]),
		],
		stdin: null,
	};
}

export function domainListInvocation(bin: string): Invocation {
	return { argv: [bin, "fleet", "domain", "list", "--json"], stdin: null };
}
