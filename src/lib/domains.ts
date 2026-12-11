/**
 * Which domain the Boxes are reached from. The fleet's Cloudflare token sees
 * every account of Viktor's Cloudflare login; the worker caches the domains
 * it sees (`homelab fleet connection domains --json`), and a Fleet admin
 * picks one on Connections. Use domain then makes the token for it, moves
 * every Site and makes it current. Client safe.
 */
import {
	type CloudflareDomain,
	type ConnectionView,
	USE_DOMAIN_HOST_PREFIX_RE,
	type UseDomainInput,
} from "./fleet";

/** The only Cloudflare zone status Use domain takes. */
export const ACTIVE = "active";

const WAITING = new Set(["pending", "initializing"]);

/** The option text: the domain, and why it cannot be picked yet. */
export function domainLabel(zone: Pick<CloudflareDomain, "domain" | "status">) {
	if (zone.status === ACTIVE) return zone.domain;
	return WAITING.has(zone.status)
		? `${zone.domain} (waiting for nameservers)`
		: `${zone.domain} (not active: ${zone.status})`;
}

/** The prefix the form shows for a domain: the current one on the current domain, else none. */
export function prefixFor(
	domain: string,
	current: ConnectionView | null,
): string {
	return current !== null && current.domain === domain
		? current.host_prefix
		: "";
}

/** What the form starts with: the current domain when listed, else the first active one, else the first. */
export function initialPick(
	domains: readonly CloudflareDomain[],
	current: ConnectionView | null,
): UseDomainInput {
	const domain =
		domains.find((zone) => zone.domain === current?.domain)?.domain ??
		domains.find((zone) => zone.status === ACTIVE)?.domain ??
		domains[0]?.domain ??
		"";
	return { domain, host_prefix: prefixFor(domain, current) };
}

/** Why Use domain refuses the pick, or null. The server and the page both ask. */
export function domainRefusal(
	pick: UseDomainInput,
	domains: readonly CloudflareDomain[],
): string | null {
	const zone = domains.find((z) => z.domain === pick.domain);
	if (zone === undefined)
		return `${pick.domain} is not a domain the fleet's Cloudflare login sees`;
	if (zone.status !== ACTIVE)
		return `${pick.domain} is not active on Cloudflare yet`;
	if (!USE_DOMAIN_HOST_PREFIX_RE.test(pick.host_prefix))
		return "The host prefix takes letters, digits and dashes, and starts with a letter or digit.";
	return null;
}

/** Use this domain is pressable: the pick is allowed and differs from the current domain and prefix. */
export function canUse(
	pick: UseDomainInput,
	domains: readonly CloudflareDomain[],
	current: ConnectionView | null,
): boolean {
	if (domainRefusal(pick, domains) !== null) return false;
	return !(
		current !== null &&
		current.domain === pick.domain &&
		current.host_prefix === pick.host_prefix
	);
}
