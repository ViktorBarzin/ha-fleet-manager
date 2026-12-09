/**
 * The worker's Vault login against a fake Vault (Bun.serve) that records
 * what it was sent.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { vaultLogin } from "./vault";

interface Seen {
	path: string;
	token: string | null;
	body: unknown;
}

let server: ReturnType<typeof Bun.serve>;
let seen: Seen[];
let loginStatus: number;
let issued: number;
let tokenFile: string;

beforeAll(() => {
	server = Bun.serve({
		port: 0,
		async fetch(req) {
			const url = new URL(req.url);
			const text = await req.text();
			seen.push({
				path: url.pathname,
				token: req.headers.get("x-vault-token"),
				body: text === "" ? null : JSON.parse(text),
			});
			if (url.pathname === "/v1/auth/kubernetes/login") {
				if (loginStatus !== 200)
					return new Response('{"errors":["permission denied"]}', {
						status: loginStatus,
					});
				issued += 1;
				return Response.json({
					auth: { client_token: `hvs.token-${issued}`, lease_duration: 3600 },
				});
			}
			if (url.pathname === "/v1/auth/token/revoke-self")
				return new Response(null, { status: 204 });
			return new Response("not found", { status: 404 });
		},
	});
});
afterAll(() => server.stop(true));
beforeEach(() => {
	seen = [];
	loginStatus = 200;
	issued = 0;
	const dir = mkdtempSync(join(tmpdir(), "fleet-vault-"));
	tokenFile = join(dir, "token");
	writeFileSync(tokenFile, "sa-jwt\n");
});

function settings() {
	return {
		addr: `http://127.0.0.1:${server.port}`,
		role: "ha-fleet-ops",
		authPath: "kubernetes",
		tokenFile,
	};
}

test("each login sends the service account token and gets a new Vault token", async () => {
	const first = await vaultLogin(settings());
	const second = await vaultLogin(settings());
	expect(first.value).toBe("hvs.token-1");
	expect(second.value).toBe("hvs.token-2");
	expect(seen).toEqual([
		{
			path: "/v1/auth/kubernetes/login",
			token: null,
			body: { role: "ha-fleet-ops", jwt: "sa-jwt" },
		},
		{
			path: "/v1/auth/kubernetes/login",
			token: null,
			body: { role: "ha-fleet-ops", jwt: "sa-jwt" },
		},
	]);
});

test("revoke ends the token it was given", async () => {
	const token = await vaultLogin(settings());
	await token.revoke();
	expect(seen.at(-1)).toEqual({
		path: "/v1/auth/token/revoke-self",
		token: "hvs.token-1",
		body: null,
	});
});

test("a refused login throws with Vault's status", async () => {
	loginStatus = 403;
	await expect(vaultLogin(settings())).rejects.toThrow(
		"Vault login as ha-fleet-ops answered 403",
	);
});
