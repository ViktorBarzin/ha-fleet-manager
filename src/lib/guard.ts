/**
 * The Box's guard on the Site network, as the pages and the worker see it:
 * exempt addresses, the reasons a device was blocked, and durations in
 * plain words. Client safe: no server imports.
 *
 * A source the guard counts is an IPv4 address or an IPv6 /64, so an
 * exemption is one of those too (the `exempt` Request kind).
 */

const IPV4_OCTET = "(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])";
const IPV4_RE = new RegExp(`^${IPV4_OCTET}(?:\\.${IPV4_OCTET}){3}$`);

/** The 8 groups of an IPv6 address in hex notation; null for anything else (zones and embedded IPv4 too). */
function ipv6Groups(text: string): number[] | null {
	if (!/^[0-9a-f:]{2,39}$/.test(text)) return null;
	const halves = text.split("::");
	if (halves.length > 2) return null;
	const part = (s: string) => (s === "" ? [] : s.split(":"));
	const head = part(halves[0] ?? "");
	const tail = halves.length === 2 ? part(halves[1] ?? "") : [];
	if ([...head, ...tail].some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
	const missing = 8 - head.length - tail.length;
	if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
	return [...head, ...Array<string>(missing).fill("0"), ...tail].map((g) =>
		Number.parseInt(g, 16),
	);
}

/** RFC 5952 text: lower case, no leading zeros, the longest run of two or more zero groups as `::`. */
function ipv6Text(groups: number[]): string {
	let best = { at: -1, length: 0 };
	for (let i = 0; i < groups.length; ) {
		if (groups[i] !== 0) {
			i += 1;
			continue;
		}
		let j = i;
		while (j < groups.length && groups[j] === 0) j += 1;
		if (j - i > best.length && j - i >= 2) best = { at: i, length: j - i };
		i = j;
	}
	const hex = groups.map((g) => g.toString(16));
	if (best.at < 0) return hex.join(":");
	const head = hex.slice(0, best.at).join(":");
	const tail = hex.slice(best.at + best.length).join(":");
	return `${head}::${tail}`;
}

function ipv6Prefix64(groups: number[]): string {
	return `${ipv6Text([...groups.slice(0, 4), 0, 0, 0, 0])}/64`;
}

/**
 * An address a Fleet admin may exempt, in its one written form: an IPv4
 * address, or an IPv6 /64 (its host part dropped). Null for anything else.
 */
export function exemptAddress(text: string): string | null {
	const value = text.trim().toLowerCase();
	if (IPV4_RE.test(value)) return value;
	const [address, length, extra] = value.split("/");
	if (extra !== undefined || length !== "64" || address === undefined)
		return null;
	const groups = ipv6Groups(address);
	return groups === null ? null : ipv6Prefix64(groups);
}

/** The address to exempt for a blocked source: an IPv4 address itself, an IPv6 address's /64. */
export function exemptAddressOf(ip: string): string | null {
	const value = ip.trim().toLowerCase();
	if (value.includes("/")) return exemptAddress(value);
	if (IPV4_RE.test(value)) return value;
	const groups = ipv6Groups(value);
	return groups === null ? null : ipv6Prefix64(groups);
}

export type ExemptAction = "add" | "remove";

/** One exempt Request, oldest first: what it asked and how far it got. */
export interface ExemptRequest {
	address: string;
	action: ExemptAction;
	state: "queued" | "running" | "done" | "failed";
}

export interface ExemptEntry {
	address: string;
	/** exempt: done; adding or removing: a Request is queued or running. */
	state: "exempt" | "adding" | "removing";
}

/**
 * The exempt addresses this app knows of, from its own exempt Requests
 * (oldest first): the last finished one of each address says whether it is
 * exempt, and a waiting one says what is about to change. A failed Request
 * changes nothing. An exemption made with the CLI is not in this list.
 */
export function exemptList(rows: ExemptRequest[]): ExemptEntry[] {
	const byAddress = new Map<
		string,
		{ exempt: boolean; pending: ExemptAction | null }
	>();
	for (const row of rows) {
		const entry = byAddress.get(row.address) ?? {
			exempt: false,
			pending: null,
		};
		if (row.state === "done") {
			entry.exempt = row.action === "add";
			entry.pending = null;
		} else if (row.state === "queued" || row.state === "running") {
			entry.pending = row.action;
		}
		byAddress.set(row.address, entry);
	}
	const list: ExemptEntry[] = [];
	for (const [address, entry] of byAddress) {
		if (entry.pending === "add") list.push({ address, state: "adding" });
		else if (entry.pending === "remove")
			list.push({ address, state: "removing" });
		else if (entry.exempt) list.push({ address, state: "exempt" });
	}
	return list;
}

export const GUARD_TIERS = ["strict", "general", "scan"] as const;
export type GuardTier = (typeof GUARD_TIERS)[number];

/** The ports of the strict tier, by what answers on them. */
const STRICT_PORTS: Record<number, string> = {
	22: "the Box's SSH",
	22222: "HA OS SSH",
	4357: "the HA OS observer",
};

/** Why the guard blocked a device, in plain words. */
export function blockReason(device: {
	tier: GuardTier;
	port?: number | null | undefined;
}): string {
	switch (device.tier) {
		case "strict": {
			if (device.port === null || device.port === undefined)
				return "Too many connections to a login port";
			const name = STRICT_PORTS[device.port];
			return name
				? `Too many connections to ${name} (port ${device.port})`
				: `Too many connections to port ${device.port}`;
		}
		case "general":
			return "Too many connections to Home Assistant";
		case "scan":
			return "Scanned Home Assistant for open ports";
	}
}

/** "45 min", "1 h 5 min", "2 days 1 h": whole minutes, rounded down. */
export function formatDuration(ms: number): string {
	const minutes = Math.max(0, Math.floor(ms / 60_000));
	if (minutes < 60) return `${minutes} min`;
	const hours = Math.floor(minutes / 60);
	if (hours < 48) {
		const rest = minutes % 60;
		return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
	}
	const days = Math.floor(hours / 24);
	const rest = hours % 24;
	return rest === 0 ? `${days} days` : `${days} days ${rest} h`;
}
