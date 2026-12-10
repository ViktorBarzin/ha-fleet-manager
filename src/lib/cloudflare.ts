/**
 * Sign in with Cloudflare (OAuth 2.0 authorization code with PKCE) through
 * the fleet's one Cloudflare app, which infra registers in our own account.
 * The Fleet admin, a member of the client's account, signs in as themselves
 * and picks that account; Cloudflare sends the browser back to
 * CALLBACK_PATH with a code, and the worker's `homelab fleet connection
 * connect` swaps it for a token. Client safe: no server imports, so the
 * Connections page builds the same links.
 */
import { z } from "zod";

import { CONNECT_HOST_PREFIX_RE, DOMAIN_RE } from "./fleet";

export const AUTHORIZE_URL = "https://dash.cloudflare.com/oauth2/auth";
export const CONNECT_PATH = "/connections/connect";
export const CALLBACK_PATH = "/connections/callback";
/** Why Sign in waits: the worker has cached no client ID from infra. */
export const NO_APP =
	"The fleet's Cloudflare app is not set up yet (infra stacks/cloudflared).";

/** What `connect` needs to mint the Connection's API token, and no more. */
export const CLOUDFLARE_SCOPES = [
	"account-api-tokens.write",
	"argotunnel.write",
	"dns.write",
	"zone-waf.write",
	"zone.read",
] as const;

/** The return address to register in Cloudflare: this app's origin and CALLBACK_PATH. */
export function callbackUrl(origin: string): string {
	return new URL(CALLBACK_PATH, origin).href;
}

function base64url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

/** 32 random bytes, base64url without padding (43 characters). */
export function randomToken(): string {
	return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** The S256 code challenge of a PKCE verifier (RFC 7636, section 4.2). */
export async function pkceChallenge(verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(verifier),
	);
	return base64url(new Uint8Array(digest));
}

export async function authorizeUrl(opts: {
	clientId: string;
	origin: string;
	state: string;
	verifier: string;
}): Promise<string> {
	const url = new URL(AUTHORIZE_URL);
	url.search = new URLSearchParams({
		response_type: "code",
		client_id: opts.clientId,
		redirect_uri: callbackUrl(opts.origin),
		scope: CLOUDFLARE_SCOPES.join(" "),
		state: opts.state,
		code_challenge: await pkceChallenge(opts.verifier),
		code_challenge_method: "S256",
	}).toString();
	return url.href;
}

/** The query of CONNECT_PATH. An empty domain means none. */
export const connectQuery = z.object({
	host_prefix: z
		.string()
		.regex(CONNECT_HOST_PREFIX_RE, "letters, digits and dashes, no dot")
		.default(""),
	domain: z
		.string()
		.optional()
		.transform((value) => (value ? value : null))
		.pipe(
			z.string().regex(DOMAIN_RE, "a domain such as example.com").nullable(),
		),
});
export type ConnectQuery = z.infer<typeof connectQuery>;

/** CONNECT_PATH with a checked query; a null domain is left out. */
export function connectPath(query: ConnectQuery): string {
	const params = new URLSearchParams({ host_prefix: query.host_prefix });
	if (query.domain !== null) params.set("domain", query.domain);
	return `${CONNECT_PATH}?${params}`;
}
