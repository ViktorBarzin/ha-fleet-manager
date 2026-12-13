/**
 * The fleet's words and rules, shared by the web app and the worker. Client
 * safe: no server imports. The patterns are the CLI's own (infra
 * cli/fleet.go), so a Request the web app accepts is one `homelab fleet`
 * accepts, and the worker checks every row again before it runs it.
 */
import { z } from "zod";

import { type ExemptAction, exemptAddress, GUARD_TIERS } from "./guard";

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,30}$/;
/** SLUG_RE in words, the same for a new Site and a rename. */
export const SLUG_RULE =
	"2 to 31 characters: a-z, 0-9 and -, starting with a letter or digit";
export const SERVICE_TAG_RE = /^[A-Z0-9]{5,20}$/;
export const PROFILE_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const MAX_LOCATION = 500;
export const DEFAULT_TIMEZONE = "Europe/Sofia";
/** A domain: lower-case DNS labels with a dot. */
export const DOMAIN_RE =
	/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** Put in front of the slug in a Box's hostname: empty, or a letter or digit then letters, digits and dashes. */
export const HOST_PREFIX_RE = /^([a-z0-9][a-z0-9-]{0,29})?$/;
/** Cloudflare account and zone IDs. */
export const CLOUDFLARE_ID_RE = /^[a-f0-9]{32}$/;
export const RELEASE_RE = /^[a-f0-9]{40}$/;
/** A Recovery key: 8 groups of 8 modhex letters, the systemd-cryptenroll format. */
export const RECOVERY_KEY_RE =
	/^[cbdefghijklnrtuv]{8}(?:-[cbdefghijklnrtuv]{8}){7}$/;

/** Every kind this release runs. The History may hold older kinds too (kindLabel). */
export const REQUEST_KINDS = [
	"enroll",
	"remove",
	"run",
	"rotate",
	"default-domain",
	"site-domain",
	"exempt",
	"rename",
	"reset",
] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

export const REQUEST_STATES = ["queued", "running", "done", "failed"] as const;
export type RequestState = (typeof REQUEST_STATES)[number];

/** True for an IANA time zone this runtime knows, such as Europe/Sofia. */
export function isTimeZone(value: string): boolean {
	if (value === "" || value.length > 64) return false;
	try {
		new Intl.DateTimeFormat("en", { timeZone: value });
		return true;
	} catch {
		return false;
	}
}

const slug = z.string().regex(SLUG_RE, "a short neutral code: a-z, 0-9, -");
const domain = z.string().regex(DOMAIN_RE, "a domain such as example.com");
const hostPrefix = z
	.string()
	.regex(
		HOST_PREFIX_RE,
		"letters, digits and dashes, starting with a letter or digit",
	);

/** A domain and host prefix: a Box is reached at `<host_prefix><slug>.<domain>`. */
export const domainChoice = z.object({ domain, host_prefix: hostPrefix });
export type DomainChoice = z.infer<typeof domainChoice>;

/** The Enroll form. The Service tag is upper-cased first, as the CLI does. `own_domain` null follows the fleet default. */
export const enrollInput = z.object({
	slug,
	service_tag: z
		.string()
		.trim()
		.transform((value) => value.toUpperCase())
		.pipe(z.string().regex(SERVICE_TAG_RE, "5 to 20 letters and digits")),
	profile: z.string().regex(PROFILE_RE, "a profile file name"),
	location: z.string().max(MAX_LOCATION),
	timezone: z
		.string()
		.refine(isTimeZone, "an IANA time zone such as Europe/Sofia"),
	own_domain: domainChoice.nullable(),
});
export type EnrollInput = z.infer<typeof enrollInput>;

/** A Site named before its Service tag is known: the Enroll form without it. */
export const planInput = enrollInput.omit({ service_tag: true });
export type PlanInput = z.infer<typeof planInput>;

/** A planned Site as the pages see it. */
export interface PlanView {
	slug: string;
	serviceTag: string | null;
	profile: string;
	location: string;
	timezone: string;
	/** Null: the Box follows the fleet default. */
	ownDomain: DomainChoice | null;
	createdBy: string;
	createdAt: string;
}

/**
 * One Request, parsed. `slug: null` on run means every Site. `own_domain`
 * null follows the fleet default.
 */
export type FleetRequest =
	| ({ kind: "enroll" } & EnrollInput)
	| { kind: "remove"; slug: string }
	| { kind: "run"; slug: string | null }
	| { kind: "rotate"; slug: string }
	| { kind: "default-domain"; choice: DomainChoice }
	| { kind: "site-domain"; slug: string; own_domain: DomainChoice | null }
	| { kind: "exempt"; slug: string; address: string; action: ExemptAction }
	| { kind: "rename"; slug: string; to: string }
	| { kind: "reset"; slug: string };

const empty = z.object({}).strict();
/** An own domain in stored args: `domain` and `host_prefix` both, or neither. */
const ownDomainArgs = {
	domain: domain.optional(),
	host_prefix: hostPrefix.optional(),
};
const enrollArgs = enrollInput
	.omit({ slug: true, own_domain: true })
	.extend(ownDomainArgs)
	.strict();
const siteDomainArgs = z.object(ownDomainArgs).strict();
const defaultDomainArgs = domainChoice.strict();
/** An exempt address in its one written form (src/lib/guard.ts). */
const exemptArgs = z
	.object({
		address: z
			.string()
			.max(64)
			.transform((value, ctx) => {
				const address = exemptAddress(value);
				if (address === null) {
					ctx.addIssue({
						code: "custom",
						message: "an IPv4 address or an IPv6 /64",
					});
					return z.NEVER;
				}
				return address;
			}),
		action: z.enum(["add", "remove"]),
	})
	.strict();

/** A queued rename: the new slug. `from` is added only when the worker moves the rows. */
const renameArgs = z
	.object({ to: z.string().regex(SLUG_RE, `takes ${SLUG_RULE}`) })
	.strict();

function ownDomainOf(args: {
	domain?: string | undefined;
	host_prefix?: string | undefined;
}): DomainChoice | null | "half" {
	if (args.domain === undefined && args.host_prefix === undefined) return null;
	if (args.domain === undefined || args.host_prefix === undefined)
		return "half";
	return { domain: args.domain, host_prefix: args.host_prefix };
}

export type ParseResult =
	| { ok: true; request: FleetRequest }
	| { ok: false; reason: string };

function isKind(kind: string): kind is RequestKind {
	return (REQUEST_KINDS as readonly string[]).includes(kind);
}

function argsError(kind: RequestKind, error: z.ZodError): ParseResult {
	const issues = error.issues
		.map((issue) => `${issue.path.join(".") || "args"} ${issue.message}`)
		.join("; ");
	return { ok: false, reason: `bad arguments for ${kind}: ${issues}` };
}

const HALF_DOMAIN = "domain and host_prefix go together";

/**
 * A stored Request (kind, slug, args) back into a FleetRequest, or why not.
 * The web app runs it before it inserts a row, the worker before it runs one.
 */
export function parseRequest(
	kind: string,
	slugValue: string | null,
	args: unknown,
): ParseResult {
	if (!isKind(kind)) return { ok: false, reason: `unknown kind "${kind}"` };
	if (slugValue !== null && !SLUG_RE.test(slugValue))
		return { ok: false, reason: `slug "${slugValue}" is not valid` };
	const raw = args ?? {};
	switch (kind) {
		case "enroll": {
			const parsed = enrollArgs.safeParse(raw);
			if (!parsed.success) return argsError(kind, parsed.error);
			if (slugValue === null)
				return { ok: false, reason: `${kind} needs a site` };
			const { domain: _d, host_prefix: _p, ...rest } = parsed.data;
			const own = ownDomainOf(parsed.data);
			if (own === "half")
				return {
					ok: false,
					reason: `bad arguments for ${kind}: ${HALF_DOMAIN}`,
				};
			return {
				ok: true,
				request: { kind, slug: slugValue, ...rest, own_domain: own },
			};
		}
		case "remove":
		case "rotate":
		case "reset": {
			const parsed = empty.safeParse(raw);
			if (!parsed.success) return argsError(kind, parsed.error);
			if (slugValue === null)
				return { ok: false, reason: `${kind} needs a site` };
			return { ok: true, request: { kind, slug: slugValue } };
		}
		case "run": {
			const parsed = empty.safeParse(raw);
			if (!parsed.success) return argsError(kind, parsed.error);
			return { ok: true, request: { kind, slug: slugValue } };
		}
		case "default-domain": {
			if (slugValue !== null)
				return { ok: false, reason: `${kind} names no site` };
			const parsed = defaultDomainArgs.safeParse(raw);
			if (!parsed.success) return argsError(kind, parsed.error);
			return { ok: true, request: { kind, choice: parsed.data } };
		}
		case "site-domain": {
			if (slugValue === null)
				return { ok: false, reason: `${kind} needs a site` };
			const parsed = siteDomainArgs.safeParse(raw);
			if (!parsed.success) return argsError(kind, parsed.error);
			const own = ownDomainOf(parsed.data);
			if (own === "half")
				return {
					ok: false,
					reason: `bad arguments for ${kind}: ${HALF_DOMAIN}`,
				};
			return {
				ok: true,
				request: { kind, slug: slugValue, own_domain: own },
			};
		}
		case "exempt": {
			if (slugValue === null)
				return { ok: false, reason: `${kind} needs a site` };
			const parsed = exemptArgs.safeParse(raw);
			if (!parsed.success) return argsError(kind, parsed.error);
			return { ok: true, request: { kind, slug: slugValue, ...parsed.data } };
		}
		case "rename": {
			if (slugValue === null)
				return { ok: false, reason: `${kind} needs a site` };
			const parsed = renameArgs.safeParse(raw);
			if (!parsed.success) return argsError(kind, parsed.error);
			if (parsed.data.to === slugValue)
				return {
					ok: false,
					reason: `bad arguments for ${kind}: the new slug is the current one`,
				};
			return {
				ok: true,
				request: { kind, slug: slugValue, to: parsed.data.to },
			};
		}
	}
}

function ownDomainColumns(own: DomainChoice | null): Record<string, string> {
	return own === null
		? {}
		: { domain: own.domain, host_prefix: own.host_prefix };
}

/** A FleetRequest as the three stored columns. */
export function requestColumns(request: FleetRequest): {
	kind: RequestKind;
	slug: string | null;
	args: Record<string, string>;
} {
	switch (request.kind) {
		case "enroll": {
			const { kind, slug, own_domain, ...args } = request;
			return { kind, slug, args: { ...args, ...ownDomainColumns(own_domain) } };
		}
		case "remove":
		case "rotate":
		case "reset":
		case "run":
			return { kind: request.kind, slug: request.slug, args: {} };
		case "default-domain":
			return { kind: request.kind, slug: null, args: { ...request.choice } };
		case "site-domain":
			return {
				kind: request.kind,
				slug: request.slug,
				args: ownDomainColumns(request.own_domain),
			};
		case "exempt":
			return {
				kind: request.kind,
				slug: request.slug,
				args: { address: request.address, action: request.action },
			};
		case "rename":
			return {
				kind: request.kind,
				slug: request.slug,
				args: { to: request.to },
			};
	}
}

/** The last Run (in the UI, the last apply) on a Box, from `fleet-ops status`. */
export const runStatus = z.object({
	result: z.enum(["ok", "failed", "unknown"]),
	rc: z.number().int().nullable(),
	finished_at: z.string().max(40).nullable(),
	release: z.string().regex(RELEASE_RE).nullable(),
	ha_version: z
		.string()
		.regex(/^[0-9A-Za-z.+-]{1,40}$/)
		.nullable(),
	// Null: unknown, or a Box from before these fields.
	/** Secure Boot is on. */
	secure_boot: z.boolean().nullable().default(null),
	/** The root disk is on LUKS. */
	encrypted: z.boolean().nullable().default(null),
	/** A TPM2 token is enrolled on the root volume. */
	sealed: z.boolean().nullable().default(null),
});
type DiskFields = "secure_boot" | "encrypted" | "sealed";
/**
 * A Run as pages read it from site_status: a row the worker stored before
 * the disk fields existed has none of them, so they may be absent there.
 */
export type RunStatus = Omit<z.infer<typeof runStatus>, DiskFields> &
	Partial<Pick<z.infer<typeof runStatus>, DiskFields>>;

/**
 * What the Fleet admin should know about a Box's last Run: only an explicit
 * false warns. A Run stored before these fields existed has none of them.
 */
export function boxWarnings(run: RunStatus | null): string[] {
	const warnings: string[] = [];
	if (run?.secure_boot === false) warnings.push("Secure Boot is off");
	if (run?.encrypted === false) warnings.push("Disk not encrypted");
	return warnings;
}

/**
 * An array whose elements are checked one by one: one in the wrong shape
 * is dropped and the rest kept, so one odd event never hides a Site.
 */
function eachValid<T extends z.ZodType>(item: T) {
	return z.array(z.unknown()).transform((items) =>
		items.flatMap((value) => {
			const parsed = item.safeParse(value);
			return parsed.success ? [parsed.data as z.output<T>] : [];
		}),
	);
}

/** A time as the Box writes it (RFC 3339). */
const isoTime = z
	.string()
	.max(40)
	.refine((value) => !Number.isNaN(Date.parse(value)), "an RFC 3339 time");

/** An event kind or field name, as the CLI checks it (infra cli/fleet_ops.go). */
const EVENT_NAME_RE = /^[a-z][a-z0-9_]{0,39}$/;
/** The longest message or field value the CLI passes on. */
const MAX_EVENT_TEXT = 1000;

/**
 * One event from the Box's history (`fleet-ops history`): a power cut, a
 * moved cable, a restart, a blocked device, a Reset step. `message` is one
 * plain English line the Box wrote; `clock_set` is false when the Box wrote
 * it before its clock was set, so `at` may be wrong.
 */
export const boxEvent = z.object({
	at: isoTime,
	kind: z.string().regex(EVENT_NAME_RE),
	message: z.string().max(MAX_EVENT_TEXT),
	clock_set: z.boolean(),
	fields: z
		.record(z.string().regex(EVENT_NAME_RE), z.string().max(MAX_EVENT_TEXT))
		.default({}),
});
export type BoxEvent = z.infer<typeof boxEvent>;

/**
 * What a Box event's fields add to its fixed message: a backup's `name`
 * and the `reason` a step failed or was skipped. Null when neither is set.
 */
export function eventDetail(fields: Record<string, string>): string | null {
	const parts = [fields.name, fields.reason]
		.map((value) => value?.trim() ?? "")
		.filter((value) => value !== "");
	return parts.length === 0 ? null : parts.join(": ");
}

/** The kind of the row the worker stores where the Box's journal lost events it had not read. */
export const HISTORY_GAP_KIND = "history_gap";

/**
 * A device the Box's guard blocks now: its address (IPv4, or IPv6 or its
 * /64), MAC, tier, the port for the strict tier, and when the block ends.
 */
export const blockedDevice = z.object({
	ip: z.string().regex(/^[0-9a-fA-F.:/]{2,49}$/),
	mac: z
		.string()
		.regex(/^(?:[0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5})?$/)
		.nullable()
		.default(null),
	tier: z.enum(GUARD_TIERS),
	port: z.number().int().min(1).max(65535).nullable().default(null),
	until: isoTime,
});
export type BlockedDevice = z.infer<typeof blockedDevice>;

/** One element of `homelab fleet status --json`. */
export const siteStatus = z.object({
	slug,
	serial: z.string().regex(SERVICE_TAG_RE),
	hostname: z
		.string()
		.max(253)
		.regex(/^[a-z0-9.-]*$/),
	/** The domain the Box is reached on now; may be empty while it has none. */
	domain: z
		.string()
		.max(253)
		.regex(/^[a-z0-9.-]*$/),
	host_prefix: z
		.string()
		.max(30)
		.regex(/^[a-z0-9-]*$/),
	/** True when the Box has no domain of its own and follows the fleet default. */
	follows_default: z.boolean(),
	online: z.boolean(),
	last_seen: z.string().max(40).nullable(),
	run: runStatus.nullable(),
	error: z.string().max(500).nullable(),
	// The fields below are absent from an older CLI's rows.
	/** What the Box's guard blocks now; read only from a Box that answered. */
	blocked: eachValid(blockedDevice).nullable().optional(),
	/** Box events since the cursor the worker passed (`--history-cursor`). */
	events: eachValid(boxEvent).optional(),
	/** Where the next read of the Box's history starts. */
	history_cursor: z
		.string()
		.max(1024)
		.regex(/^[\x21-\x7e]*$/)
		.nullable()
		.optional(),
	/** The Box's journal no longer had the cursor: some events were lost before these. */
	history_gap: z.boolean().optional(),
	/** Set on the old slug's row while a rename is between its steps 2 and 6: the new slug. */
	renaming_to: slug.optional(),
	/** Set on the new slug's row from step 6 of a rename until its last step: the old slug. */
	renamed_from: slug.optional(),
	/** The Site's folder in the backup store: the slug it was added with, kept through a rename. */
	store_id: z
		.string()
		.max(63)
		.regex(/^[a-z0-9-]+$/)
		.optional(),
});
type PolledFields =
	| "events"
	| "history_cursor"
	| "history_gap"
	| "renaming_to"
	| "renamed_from";
/**
 * One Site's status as stored; its Run may predate the disk fields, and
 * a row stored before the guard has no `blocked`.
 */
export type SiteStatus = Omit<
	z.infer<typeof siteStatus>,
	"run" | PolledFields
> & {
	run: RunStatus | null;
};
/** One Site as a status poll returns it: the stored status plus its new history. */
export type PolledSite = SiteStatus &
	Partial<Pick<z.infer<typeof siteStatus>, PolledFields>>;

/**
 * One element of `available` in `homelab fleet domain list --json`: a
 * domain the fleet's Cloudflare key sees. `status` is Cloudflare's zone
 * status; only `active` can be chosen.
 */
export const cloudflareDomain = z.object({
	domain,
	status: z.string().regex(/^[a-z_]{1,32}$/),
	account_id: z.string().regex(CLOUDFLARE_ID_RE),
	zone_id: z.string().regex(CLOUDFLARE_ID_RE),
});
export type CloudflareDomain = z.infer<typeof cloudflareDomain>;

/** `default` in `homelab fleet domain list --json`: where Boxes that follow the default are reached. */
export const fleetDefault = z.object({
	domain,
	host_prefix: hostPrefix,
	account_id: z.string().regex(CLOUDFLARE_ID_RE),
	zone_id: z.string().regex(CLOUDFLARE_ID_RE),
});
export type FleetDefault = z.infer<typeof fleetDefault>;

/** `homelab fleet domain list --json`, parsed: `available` sorted by domain. */
export interface DomainList {
	default: FleetDefault | null;
	available: CloudflareDomain[];
}

/** The first 7 characters of a Release, as git shows it. */
export function shortRelease(release: string | null | undefined): string {
	return release ? release.slice(0, 7) : "";
}

/**
 * What a run Request does, for the buttons that queue one. The UI calls a
 * Run "apply config", since "Run" alone did not say what it does.
 */
export const APPLY_HINT =
	"Applies the latest configuration now. Boxes also do this on their own every 30 minutes.";

/** Labels for the History page. */
export const KIND_LABELS: Record<RequestKind, string> = {
	enroll: "Add Site",
	remove: "Remove",
	run: "Apply config",
	rotate: "Rotate tunnel",
	"default-domain": "Set fleet default",
	"site-domain": "Set Box domain",
	exempt: "Exempt a device",
	rename: "Rename",
	reset: "Reset",
};

/** A stored kind's label; a kind an older release ran shows as stored. */
export function kindLabel(kind: string): string {
	return isKind(kind) ? KIND_LABELS[kind] : kind;
}
