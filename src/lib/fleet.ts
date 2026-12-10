/**
 * The fleet's words and rules, shared by the web app and the worker. Client
 * safe: no server imports. The patterns are the CLI's own (infra
 * cli/fleet.go), so a Request the web app accepts is one `homelab fleet`
 * accepts, and the worker checks every row again before it runs it.
 */
import { z } from "zod";

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,30}$/;
export const SERVICE_TAG_RE = /^[A-Z0-9]{5,20}$/;
export const PROFILE_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const MAX_LOCATION = 500;
export const DEFAULT_TIMEZONE = "Europe/Sofia";
/** A Connection's domain: lower-case DNS labels with a dot. */
export const DOMAIN_RE =
	/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** Put in front of the slug in a site hostname; may be empty, never a dot. */
export const HOST_PREFIX_RE = /^[a-z0-9-]{0,30}$/;
/** The host prefix of a Connect: as above, and it starts with a letter or digit. */
export const CONNECT_HOST_PREFIX_RE = /^([a-z0-9][a-z0-9-]{0,29})?$/;
/** A Cloudflare OAuth client ID. */
export const CLIENT_ID_RE = /^[A-Za-z0-9._-]{1,200}$/;
/** A Cloudflare OAuth client secret: one line of printable ASCII. */
export const CLIENT_SECRET_RE = /^[\x21-\x7e]{8,512}$/;
/** An OAuth authorization code: printable ASCII, no space. */
export const OAUTH_CODE_RE = /^[\x21-\x7e]{1,2048}$/;
/** A PKCE code verifier (RFC 7636, section 4.1). */
export const CODE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
/** This app's own return address for Cloudflare, `https://<host>/connections/callback`. */
export const REDIRECT_URI_RE =
	/^https?:\/\/[a-z0-9.:[\]-]+\/connections\/callback$/;
/** Cloudflare account and zone IDs. */
export const CLOUDFLARE_ID_RE = /^[a-f0-9]{32}$/;
export const API_TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;
export const RELEASE_RE = /^[a-f0-9]{40}$/;

export const REQUEST_KINDS = [
	"enroll",
	"remove",
	"run",
	"rotate",
	"move",
	"save-connection",
	"promote-connection",
	"save-cloudflare-app",
	"connect",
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

/** The Enroll form. The Service tag is upper-cased first, as the CLI does. */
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
	createdBy: string;
	createdAt: string;
}

export const saveConnectionInput = z.object({
	domain,
	host_prefix: z
		.string()
		.regex(HOST_PREFIX_RE, "letters, digits and dashes, no dot"),
	account_id: z.string().regex(CLOUDFLARE_ID_RE, "32 hex characters"),
	zone_id: z.string().regex(CLOUDFLARE_ID_RE, "32 hex characters"),
	api_token: z.string().regex(API_TOKEN_RE, "a Cloudflare API token"),
});
export type SaveConnectionInput = z.infer<typeof saveConnectionInput>;

export const saveCloudflareAppInput = z.object({
	client_id: z.string().regex(CLIENT_ID_RE, "a Cloudflare OAuth client ID"),
	client_secret: z
		.string()
		.regex(CLIENT_SECRET_RE, "a Cloudflare OAuth client secret"),
});
export type SaveCloudflareAppInput = z.infer<typeof saveCloudflareAppInput>;

/** What `connect` gets once Cloudflare sent the Fleet admin back with a code. */
export interface ConnectInput {
	code: string;
	code_verifier: string;
	redirect_uri: string;
	host_prefix: string;
	/** Only when the account has more than one domain. */
	domain: string | null;
}

/**
 * The arguments a Request may hold only until it ends: the worker erases
 * them from the row, and the History never shows them.
 */
export const SECRET_ARGS = [
	"api_token",
	"client_secret",
	"code",
	"code_verifier",
] as const;

/**
 * One Request, parsed. `slug: null` on run and move means every Site. A
 * Request that already ran has none of its SECRET_ARGS: the worker erased
 * them, so it no longer parses.
 */
export type FleetRequest =
	| ({ kind: "enroll" } & EnrollInput)
	| { kind: "remove"; slug: string }
	| { kind: "run"; slug: string | null }
	| { kind: "rotate"; slug: string }
	| { kind: "move"; slug: string | null; domain: string }
	| ({ kind: "save-connection" } & SaveConnectionInput)
	| { kind: "promote-connection" }
	| ({ kind: "save-cloudflare-app" } & SaveCloudflareAppInput)
	| ({ kind: "connect" } & ConnectInput);

const empty = z.object({}).strict();
const enrollArgs = enrollInput.omit({ slug: true }).strict();
const moveArgs = z.object({ domain }).strict();
const saveConnectionArgs = saveConnectionInput.strict();
const saveCloudflareAppArgs = saveCloudflareAppInput.strict();
/** A Connect with no domain stores none. */
const connectArgs = z
	.object({
		code: z.string().regex(OAUTH_CODE_RE, "an OAuth code"),
		code_verifier: z.string().regex(CODE_VERIFIER_RE, "a PKCE verifier"),
		redirect_uri: z.string().regex(REDIRECT_URI_RE, "this app's callback"),
		host_prefix: z
			.string()
			.regex(CONNECT_HOST_PREFIX_RE, "letters, digits and dashes, no dot"),
		domain: domain.optional(),
	})
	.strict();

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
	const namesNoSite = (): ParseResult | null =>
		slugValue !== null ? { ok: false, reason: `${kind} names no site` } : null;
	switch (kind) {
		case "enroll": {
			const parsed = enrollArgs.safeParse(raw);
			if (!parsed.success) return argsError(kind, parsed.error);
			if (slugValue === null)
				return { ok: false, reason: `${kind} needs a site` };
			return { ok: true, request: { kind, slug: slugValue, ...parsed.data } };
		}
		case "remove":
		case "rotate": {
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
		case "move": {
			const parsed = moveArgs.safeParse(raw);
			if (!parsed.success) return argsError(kind, parsed.error);
			return {
				ok: true,
				request: { kind, slug: slugValue, domain: parsed.data.domain },
			};
		}
		case "save-connection": {
			const refused = namesNoSite();
			if (refused) return refused;
			const parsed = saveConnectionArgs.safeParse(raw);
			if (!parsed.success) return argsError(kind, parsed.error);
			return { ok: true, request: { kind, ...parsed.data } };
		}
		case "promote-connection": {
			const refused = namesNoSite();
			if (refused) return refused;
			const parsed = empty.safeParse(raw);
			if (!parsed.success) return argsError(kind, parsed.error);
			return { ok: true, request: { kind } };
		}
		case "save-cloudflare-app": {
			const refused = namesNoSite();
			if (refused) return refused;
			const parsed = saveCloudflareAppArgs.safeParse(raw);
			if (!parsed.success) return argsError(kind, parsed.error);
			return { ok: true, request: { kind, ...parsed.data } };
		}
		case "connect": {
			const refused = namesNoSite();
			if (refused) return refused;
			const parsed = connectArgs.safeParse(raw);
			if (!parsed.success) return argsError(kind, parsed.error);
			const { domain: named, ...rest } = parsed.data;
			return {
				ok: true,
				request: { kind, ...rest, domain: named ?? null },
			};
		}
	}
}

/** A FleetRequest as the three stored columns. */
export function requestColumns(request: FleetRequest): {
	kind: RequestKind;
	slug: string | null;
	args: Record<string, string>;
} {
	switch (request.kind) {
		case "enroll": {
			const { kind, slug, ...args } = request;
			return { kind, slug, args };
		}
		case "remove":
		case "rotate":
		case "run":
			return { kind: request.kind, slug: request.slug, args: {} };
		case "move":
			return {
				kind: request.kind,
				slug: request.slug,
				args: { domain: request.domain },
			};
		case "save-connection": {
			const { kind, ...args } = request;
			return { kind, slug: null, args };
		}
		case "promote-connection":
			return { kind: request.kind, slug: null, args: {} };
		case "save-cloudflare-app": {
			const { kind, ...args } = request;
			return { kind, slug: null, args };
		}
		case "connect": {
			const { kind, domain: named, ...args } = request;
			return {
				kind,
				slug: null,
				args: named === null ? args : { ...args, domain: named },
			};
		}
	}
}

/** The last Run on a Box, from `fleet-ops status`. */
export const runStatus = z.object({
	result: z.enum(["ok", "failed", "unknown"]),
	rc: z.number().int().nullable(),
	finished_at: z.string().max(40).nullable(),
	release: z.string().regex(RELEASE_RE).nullable(),
	ha_version: z
		.string()
		.regex(/^[0-9A-Za-z.+-]{1,40}$/)
		.nullable(),
});
export type RunStatus = z.infer<typeof runStatus>;

/** One element of `homelab fleet status --json`. */
export const siteStatus = z.object({
	slug,
	serial: z.string().regex(SERVICE_TAG_RE),
	hostname: z
		.string()
		.max(253)
		.regex(/^[a-z0-9.-]*$/),
	connection: z
		.string()
		.max(253)
		.regex(/^[a-z0-9.-]*$/),
	online: z.boolean(),
	last_seen: z.string().max(40).nullable(),
	run: runStatus.nullable(),
	error: z.string().max(500).nullable(),
});
export type SiteStatus = z.infer<typeof siteStatus>;

/** One element of `homelab fleet connection list --json` (never the token). */
export const connectionView = z.object({
	slot: z.enum(["a", "b"]),
	state: z.enum(["current", "next", "empty"]),
	domain: z.string().max(253),
	host_prefix: z.string().max(30),
	account_id: z.string().max(64),
	zone_id: z.string().max(64),
});
export type ConnectionView = z.infer<typeof connectionView>;

/** The hostname a Site gets on a Connection, as the CLI builds it. */
export function siteHostname(connection: ConnectionView, slug: string): string {
	return `${connection.host_prefix}${slug}.${connection.domain}`;
}

/** The first 7 characters of a Release, as git shows it. */
export function shortRelease(release: string | null | undefined): string {
	return release ? release.slice(0, 7) : "";
}

/** Labels for the History page. */
export const KIND_LABELS: Record<RequestKind, string> = {
	enroll: "Enroll",
	remove: "Remove",
	run: "Run",
	rotate: "Rotate tunnel",
	move: "Move",
	"save-connection": "Save connection",
	"promote-connection": "Promote connection",
	"save-cloudflare-app": "Save Cloudflare app",
	connect: "Connect Cloudflare",
};
