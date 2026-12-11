import { expect, test } from "bun:test";
import { safeReturnPath } from "@viktorbarzin/auth";

import {
	authorizeUrl,
	CLOUDFLARE_SCOPES,
	CONNECT_PATH,
	callbackUrl,
	pkceChallenge,
} from "./cloudflare";

// RFC 7636 appendix B. Copies of it on the web often carry a mangled
// verifier (dBjftJeZ4CVP-mpw0Zz...) that does not hash to this challenge.
test("the PKCE challenge is the RFC 7636 example's", async () => {
	expect(
		await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
	).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("the return address is the app's own origin, never a path from the caller", () => {
	expect(callbackUrl("https://fleet.example")).toBe(
		"https://fleet.example/connections/callback",
	);
	expect(callbackUrl("https://fleet.example/")).toBe(
		"https://fleet.example/connections/callback",
	);
});

test("the authorize URL asks for a code with PKCE and exactly the five scopes", async () => {
	const url = new URL(
		await authorizeUrl({
			clientId: "client-1",
			origin: "https://fleet.example",
			state: "state-1",
			verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
		}),
	);
	expect(`${url.origin}${url.pathname}`).toBe(
		"https://dash.cloudflare.com/oauth2/auth",
	);
	expect(Object.fromEntries(url.searchParams)).toEqual({
		response_type: "code",
		client_id: "client-1",
		redirect_uri: "https://fleet.example/connections/callback",
		scope:
			"account-api-tokens.write argotunnel.write dns.write zone-waf.write zone.read",
		state: "state-1",
		code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
		code_challenge_method: "S256",
	});
	expect(CLOUDFLARE_SCOPES).toHaveLength(5);
	// Spaces in the scope list are encoded, never a raw space in the URL.
	expect(url.href).not.toContain(" ");
});

test("a stale sign-in comes back to the Connect path unchanged", () => {
	expect(CONNECT_PATH).toBe("/connections/connect");
	expect(safeReturnPath(CONNECT_PATH)).toBe(CONNECT_PATH);
});
