/**
 * Where a Box is reached. The fleet has one default domain and host
 * prefix; a Box either follows it or has its own. Its hostname is
 * `<host_prefix><slug>.<domain>`. The fleet's Cloudflare key sees every
 * client's domain; the worker caches them (`homelab fleet domain list
 * --json`), and only an active one can be chosen. Client safe.
 */
import {
	type CloudflareDomain,
	type DomainChoice,
	HOST_PREFIX_RE,
	type SiteStatus,
} from "./fleet";

/** The only Cloudflare zone status a domain can be chosen in. */
export const ACTIVE = "active";

/** Stands in for the slug where no one Site is meant. */
export const SITE_PLACEHOLDER = "<site>";

const WAITING = new Set(["pending", "initializing"]);

/** The hostname a Box gets on a domain and prefix. */
export function hostname(choice: DomainChoice, slug: string): string {
	return `${choice.host_prefix}${slug}.${choice.domain}`;
}

/** A Box's hostname: its own domain when it has one, else the fleet default; null with neither. */
export function boxHostname(
	own: DomainChoice | null,
	fleetDefault: DomainChoice | null,
	slug: string,
): string | null {
	const choice = own ?? fleetDefault;
	return choice === null ? null : hostname(choice, slug);
}

/** The first option of a Box's domain picker. An empty slug shows `<site>`. */
export function defaultOptionLabel(
	fleetDefault: DomainChoice | null,
	slug: string,
): string {
	if (fleetDefault === null) return "Fleet default (not set yet)";
	return `Fleet default (${hostname(fleetDefault, slug || SITE_PLACEHOLDER)})`;
}

/** The option text: the domain, and why it cannot be chosen yet. */
export function domainLabel(zone: Pick<CloudflareDomain, "domain" | "status">) {
	if (zone.status === ACTIVE) return zone.domain;
	return WAITING.has(zone.status)
		? `${zone.domain} (waiting for nameservers)`
		: `${zone.domain} (not active: ${zone.status})`;
}

/** The prefix a form shows for a domain: the current one on the current domain, else none. */
export function prefixFor(
	domain: string,
	current: DomainChoice | null,
): string {
	return current !== null && current.domain === domain
		? current.host_prefix
		: "";
}

/** What the fleet default form starts with: the default when listed, else the first active domain, else the first. */
export function initialDefaultPick(
	domains: readonly CloudflareDomain[],
	fleetDefault: DomainChoice | null,
): DomainChoice {
	const domain =
		domains.find((zone) => zone.domain === fleetDefault?.domain)?.domain ??
		domains.find((zone) => zone.status === ACTIVE)?.domain ??
		domains[0]?.domain ??
		"";
	return { domain, host_prefix: prefixFor(domain, fleetDefault) };
}

/** Why a domain and prefix cannot be chosen, or null. The server and the pages both ask. */
export function domainRefusal(
	pick: DomainChoice,
	domains: readonly CloudflareDomain[],
): string | null {
	const zone = domains.find((z) => z.domain === pick.domain);
	if (zone === undefined)
		return `${pick.domain} is not a domain the fleet's Cloudflare key sees`;
	if (zone.status !== ACTIVE)
		return `${pick.domain} is not active on Cloudflare yet`;
	if (!HOST_PREFIX_RE.test(pick.host_prefix))
		return "The host prefix takes letters, digits and dashes, and starts with a letter or digit.";
	return null;
}

/** As domainRefusal; following the fleet default (null) is always allowed. */
export function ownDomainRefusal(
	own: DomainChoice | null,
	domains: readonly CloudflareDomain[],
): string | null {
	return own === null ? null : domainRefusal(own, domains);
}

function same(a: DomainChoice, b: DomainChoice): boolean {
	return a.domain === b.domain && a.host_prefix === b.host_prefix;
}

/** Set fleet default is pressable: the pick is allowed and is not the default already. */
export function canSetDefault(
	pick: DomainChoice,
	domains: readonly CloudflareDomain[],
	fleetDefault: DomainChoice | null,
): boolean {
	if (domainRefusal(pick, domains) !== null) return false;
	return fleetDefault === null || !same(pick, fleetDefault);
}

/**
 * Move this Box is pressable: the pick is allowed and changes what the Box
 * follows. A Box that follows the default may take the default's domain as
 * its own, so a later default change leaves it where it is.
 */
export function canMoveBox(
	pick: DomainChoice | null,
	domains: readonly CloudflareDomain[],
	box: Pick<SiteStatus, "follows_default" | "domain" | "host_prefix">,
): boolean {
	if (pick === null) return !box.follows_default;
	if (domainRefusal(pick, domains) !== null) return false;
	return box.follows_default || !same(pick, box);
}
