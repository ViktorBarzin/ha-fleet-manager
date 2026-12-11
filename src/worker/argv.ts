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
	}
}

export function invocationFor(bin: string, request: FleetRequest): Invocation {
	return { argv: [bin, "fleet", ...args(request)], stdin: null };
}

export function statusInvocation(bin: string): Invocation {
	return { argv: [bin, "fleet", "status", "--json"], stdin: null };
}

export function domainListInvocation(bin: string): Invocation {
	return { argv: [bin, "fleet", "domain", "list", "--json"], stdin: null };
}
