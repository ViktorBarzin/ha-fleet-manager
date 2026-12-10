/**
 * A Request as the argv of `homelab fleet ...` (infra cli/, contract 4). The
 * worker runs it with no shell. Flags take the `--name=value` form, so a
 * value that starts with a dash (a Location can) is never read as a flag.
 * Secrets go on stdin, never into argv: the Cloudflare API token, the
 * OAuth client secret, and a Connect's code and verifier (as JSON).
 */
import type { FleetRequest } from "#/lib/fleet";

export interface Invocation {
	argv: string[];
	stdin: string | null;
}

function args(request: FleetRequest): { args: string[]; stdin: string | null } {
	switch (request.kind) {
		case "enroll":
			return {
				args: [
					"add",
					request.slug,
					request.service_tag,
					`--profile=${request.profile}`,
					...(request.location === ""
						? []
						: [`--location=${request.location}`]),
					`--timezone=${request.timezone}`,
					"--no-vaultwarden",
				],
				stdin: null,
			};
		case "remove":
			return { args: ["remove", request.slug, "--yes"], stdin: null };
		case "run":
			return { args: ["run", request.slug ?? "--all"], stdin: null };
		case "rotate":
			return { args: ["tunnel", "rotate", request.slug], stdin: null };
		case "move":
			return {
				args: ["tunnel", "move", request.slug ?? "--all", request.domain],
				stdin: null,
			};
		case "save-connection":
			return {
				args: [
					"connection",
					"save",
					`--domain=${request.domain}`,
					`--host-prefix=${request.host_prefix}`,
					`--account-id=${request.account_id}`,
					`--zone-id=${request.zone_id}`,
				],
				stdin: request.api_token,
			};
		case "promote-connection":
			return { args: ["connection", "promote"], stdin: null };
		case "save-cloudflare-app":
			return {
				args: ["connection", "app", "save", `--client-id=${request.client_id}`],
				stdin: request.client_secret,
			};
		case "connect":
			return {
				args: [
					"connection",
					"connect",
					`--redirect-uri=${request.redirect_uri}`,
					`--host-prefix=${request.host_prefix}`,
					...(request.domain === null ? [] : [`--domain=${request.domain}`]),
				],
				stdin: JSON.stringify({
					code: request.code,
					code_verifier: request.code_verifier,
				}),
			};
	}
}

export function invocationFor(bin: string, request: FleetRequest): Invocation {
	const { args: rest, stdin } = args(request);
	return { argv: [bin, "fleet", ...rest], stdin };
}

export function statusInvocation(bin: string): Invocation {
	return { argv: [bin, "fleet", "status", "--json"], stdin: null };
}

export function connectionListInvocation(bin: string): Invocation {
	return { argv: [bin, "fleet", "connection", "list", "--json"], stdin: null };
}

export function cloudflareAppInvocation(bin: string): Invocation {
	return {
		argv: [bin, "fleet", "connection", "app", "show", "--json"],
		stdin: null,
	};
}
