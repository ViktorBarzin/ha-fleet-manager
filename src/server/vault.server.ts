/**
 * Read-only Vault access for Show logins and Show Recovery key: a
 * Kubernetes-auth login with the pod's service account token (role
 * ha-fleet-web), then KV v2 reads under `secret/<loginPrefix>/` and
 * `secret/<recoveryPrefix>/`. The policy behind the role allows only that.
 */
import { readFile } from "node:fs/promises";

import type { VaultSettings } from "./env.server";

/** Log in again this long before the token's lease ends. */
const RENEW_EARLY_MS = 60_000;
const TIMEOUT_MS = 5_000;

/** Vault refused a read even with a fresh token: the role's policy lacks it. */
export class VaultDeniedError extends Error {
	constructor(path: string) {
		super(`Vault refused to read secret/${path} (403)`);
		this.name = "VaultDeniedError";
	}
}

export interface VaultReader {
	/** The KV v2 data at `secret/<loginPrefix>/<name>`, or null when absent. */
	readLogin(name: string): Promise<Record<string, unknown> | null>;
	/** The KV v2 data at `secret/<recoveryPrefix>/<name>`, or null when absent. */
	readRecovery(name: string): Promise<Record<string, unknown> | null>;
}

export function createVaultReader(settings: VaultSettings): VaultReader {
	let token: { value: string; expiresAt: number } | null = null;

	async function login(): Promise<string> {
		if (token && Date.now() < token.expiresAt - RENEW_EARLY_MS)
			return token.value;
		const jwt = (await readFile(settings.tokenFile, "utf8")).trim();
		const response = await fetch(
			`${settings.addr}/v1/auth/${settings.authPath}/login`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ role: settings.role, jwt }),
				signal: AbortSignal.timeout(TIMEOUT_MS),
			},
		);
		if (!response.ok)
			throw new Error(`Vault login answered ${response.status}`);
		const body = (await response.json()) as {
			auth?: { client_token?: unknown; lease_duration?: unknown };
		};
		const value = body.auth?.client_token;
		const lease = body.auth?.lease_duration;
		if (typeof value !== "string" || typeof lease !== "number")
			throw new Error("Vault login gave no token");
		token = { value, expiresAt: Date.now() + lease * 1000 };
		return value;
	}

	async function read(
		path: string,
		retry: boolean,
	): Promise<Record<string, unknown> | null> {
		const response = await fetch(`${settings.addr}/v1/secret/data/${path}`, {
			headers: { "x-vault-token": await login() },
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (response.status === 404) return null;
		if (response.status === 403) {
			if (!retry) throw new VaultDeniedError(path);
			token = null;
			return read(path, false);
		}
		if (!response.ok) throw new Error(`Vault answered ${response.status}`);
		const body = (await response.json()) as {
			data?: { data?: Record<string, unknown> };
		};
		return body.data?.data ?? null;
	}

	return {
		readLogin: (name) => read(`${settings.loginPrefix}/${name}`, true),
		readRecovery: (name) => read(`${settings.recoveryPrefix}/${name}`, true),
	};
}
