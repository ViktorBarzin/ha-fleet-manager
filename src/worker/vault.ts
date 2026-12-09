/**
 * The worker's Vault token: a Kubernetes-auth login with the pod's service
 * account token (role ha-fleet-ops), once per CLI run. The CLI gets it as
 * VAULT_TOKEN and the worker revokes it when the run ends, so no token
 * outlives the command it was made for.
 */
import { readFile } from "node:fs/promises";

const TIMEOUT_MS = 10_000;

export interface VaultLoginSettings {
	/** VAULT_ADDR, without a trailing slash. */
	addr: string;
	/** VAULT_ROLE, e.g. ha-fleet-ops. */
	role: string;
	/** VAULT_AUTH_PATH, the Kubernetes auth mount; default kubernetes. */
	authPath: string;
	/** VAULT_K8S_TOKEN_FILE, default the mounted service account token. */
	tokenFile: string;
}

export interface VaultToken {
	value: string;
	revoke(): Promise<void>;
}

export async function vaultLogin(
	settings: VaultLoginSettings,
): Promise<VaultToken> {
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
		throw new Error(
			`Vault login as ${settings.role} answered ${response.status}`,
		);
	const body = (await response.json()) as {
		auth?: { client_token?: unknown };
	};
	const value = body.auth?.client_token;
	if (typeof value !== "string" || value === "")
		throw new Error(`Vault login as ${settings.role} gave no token`);
	return {
		value,
		async revoke() {
			await fetch(`${settings.addr}/v1/auth/token/revoke-self`, {
				method: "POST",
				headers: { "x-vault-token": value },
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
		},
	};
}
