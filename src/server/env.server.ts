/**
 * The only module that reads process.env. It maps the platform's env
 * contract onto the package configs: the Terraform app module's
 * (infra modules/kubernetes/tanstack_app), or Cloud's when CLOUD_EDGE_SECRET
 * is set (cloud mode). Secrets may be given inline or as a `<NAME>_FILE` path.
 */
import { readFileSync } from "node:fs";
import type {
	AppAuthConfig,
	AuthDb,
	CloudAuthConfig,
} from "@viktorbarzin/auth";
import { parseMetricsPort } from "@viktorbarzin/metrics";
import {
	type ConnectionBudget,
	connectionBudgetFromEnv,
	type PgSettings,
	pgSettingsFromEnv,
} from "@viktorbarzin/pg";

import { app } from "#/app.config";
import type { StoreSettings } from "#/worker/store";
import type { VaultLoginSettings } from "#/worker/vault";

/**
 * Read through an alias: Vite rewrites the literal `process.env.NODE_ENV` to
 * "production" at build time, which would make the built server ignore the
 * runtime value. The image sets NODE_ENV=production; tests run the built
 * server with NODE_ENV=test.
 */
const runtimeEnv: Record<string, string | undefined> = process.env;

function env(name: string): string | null {
	const value = runtimeEnv[name];
	return value === undefined || value.trim() === "" ? null : value.trim();
}

/** `NAME`, or the trimmed contents of the file at `NAME_FILE`. */
function secret(name: string): string | null {
	const inline = env(name);
	if (inline !== null) return inline;
	const path = env(`${name}_FILE`);
	if (path === null) return null;
	const text = readFileSync(path, "utf8").trim();
	return text === "" ? null : text;
}

function list(name: string): string[] {
	return (env(name) ?? "")
		.split(",")
		.map((item) => item.trim())
		.filter(Boolean);
}

export function isDevelopment(): boolean {
	return runtimeEnv.NODE_ENV === "development";
}

/**
 * Development or test, exactly. Anything else (unset, "staging", a typo) is
 * treated like production, so a stray DEV_USER cannot open the app.
 */
export function isDevOrTest(): boolean {
	return isDevelopment() || runtimeEnv.NODE_ENV === "test";
}

/** SIGNUP_MODE from the Terraform module (signup_mode); "request" when unset. */
function signupMode(): "request" | "open" {
	const mode = env("SIGNUP_MODE") ?? "request";
	if (mode === "request" || mode === "open") return mode;
	throw new Error(`SIGNUP_MODE must be "request" or "open" (got "${mode}")`);
}

export function databaseConfigured(): boolean {
	return env("DATABASE_URL") !== null;
}

/** DATABASE_URL and DATABASE_PASSWORD_FILE. */
export function pgSettings(): PgSettings {
	return pgSettingsFromEnv(runtimeEnv);
}

/**
 * The pod's Postgres connections: on Cloud a pool of
 * CLOUD_DATABASE_POOL_SIZE plus the realtime LISTEN connection (older
 * Clouds: half of CLOUD_DATABASE_CONNECTION_LIMIT), else the default pool
 * of 4 plus the LISTEN connection.
 */
export function connectionBudget(): ConnectionBudget {
	return connectionBudgetFromEnv(runtimeEnv);
}

/** Realtime (LISTEN + SSE) is on unless the connection budget is 1. Off: the UI refetches. */
export function realtimeEnabled(): boolean {
	return connectionBudget().realtime;
}

export interface BucketSettings {
	/** S3_ENDPOINT: the S3 API inside the cluster, path-style. */
	endpoint: string;
	/** S3_REGION: the region the store signs with (Garage: `garage`). */
	region: string;
	/** S3_BUCKET, or CLOUD_S3_BUCKET_<NAME> for a named Bucket. */
	bucket: string;
	accessKeyId: string;
	secretAccessKey: string;
}

/**
 * A Bucket's S3 settings, or null when the App has none (S3_BUCKET
 * unset). With a name, the Bucket of that Service: Cloud sets
 * CLOUD_S3_BUCKET_<NAME>, CLOUD_S3_ACCESS_KEY_ID_<NAME> and
 * CLOUD_S3_SECRET_ACCESS_KEY_<NAME> for each Bucket the App connects to
 * (<NAME> upper-cased, dashes as underscores), and S3_* for the first one.
 */
export function bucketSettings(name?: string): BucketSettings | null {
	const suffix =
		name === undefined ? "" : `_${name.toUpperCase().replaceAll("-", "_")}`;
	const names =
		name === undefined
			? {
					bucket: "S3_BUCKET",
					accessKeyId: "S3_ACCESS_KEY_ID",
					secretAccessKey: "S3_SECRET_ACCESS_KEY",
				}
			: {
					bucket: `CLOUD_S3_BUCKET${suffix}`,
					accessKeyId: `CLOUD_S3_ACCESS_KEY_ID${suffix}`,
					secretAccessKey: `CLOUD_S3_SECRET_ACCESS_KEY${suffix}`,
				};
	const bucket = env(names.bucket);
	if (bucket === null) return null;
	const values = {
		S3_ENDPOINT: env("S3_ENDPOINT"),
		S3_REGION: env("S3_REGION"),
		[names.accessKeyId]: env(names.accessKeyId),
		[names.secretAccessKey]: secret(names.secretAccessKey),
	};
	const missing = Object.entries(values)
		.filter(([, value]) => value === null)
		.map(([key]) => key);
	if (missing.length > 0)
		throw new Error(`${missing.join(", ")} must be set with ${names.bucket}`);
	return {
		endpoint: values.S3_ENDPOINT ?? "",
		region: values.S3_REGION ?? "",
		bucket,
		accessKeyId: values[names.accessKeyId] ?? "",
		secretAccessKey: values[names.secretAccessKey] ?? "",
	};
}

export interface CloudSettings {
	/** CLOUD_EDGE_SECRET: the edge sends it on every request it forwards. */
	edgeSecret: string;
	/** CLOUD_OWNER_EMAIL: the Project owner, this app's admin. */
	ownerEmail: string;
	/** CLOUD_PUBLIC_URL: `https://<host>`; the CSRF origin. */
	publicUrl: string;
}

/** Cloud's env contract, or null outside Cloud (CLOUD_EDGE_SECRET unset). */
export function cloudSettings(): CloudSettings | null {
	const edgeSecret = secret("CLOUD_EDGE_SECRET");
	if (edgeSecret === null) return null;
	const ownerEmail = env("CLOUD_OWNER_EMAIL");
	if (ownerEmail === null)
		throw new Error("CLOUD_OWNER_EMAIL must be set with CLOUD_EDGE_SECRET");
	const publicUrl = env("CLOUD_PUBLIC_URL");
	if (publicUrl === null)
		throw new Error("CLOUD_PUBLIC_URL must be set with CLOUD_EDGE_SECRET");
	return { edgeSecret, ownerEmail, publicUrl };
}

/** True when the app runs on Cloud, behind its edge. */
export function isCloud(): boolean {
	return secret("CLOUD_EDGE_SECRET") !== null;
}

/** The identity config in cloud mode. Throws outside Cloud. */
export function cloudAuthConfig(): CloudAuthConfig {
	const cloud = cloudSettings();
	if (cloud === null) throw new Error("CLOUD_EDGE_SECRET is not set");
	return {
		appSlug: app.slug,
		edgeSecret: cloud.edgeSecret,
		ownerEmail: cloud.ownerEmail,
		publicUrl: cloud.publicUrl,
	};
}

export function metricsPort(): number | null {
	return parseMetricsPort(runtimeEnv.METRICS_PORT);
}

/** The service fields for logs and telemetry. */
export function serviceInfo(): {
	name: string;
	version: string;
	environment: string;
} {
	return {
		name: app.slug,
		// The image sets SERVICE_VERSION to the commit it was built from.
		version: env("SERVICE_VERSION") ?? "dev",
		environment:
			env("DEPLOYMENT_ENVIRONMENT") ??
			(runtimeEnv.NODE_ENV === "production" ? "production" : "dev"),
	};
}

export interface TelemetrySettings {
	writeKey: string;
	/** The event pipeline inside the cluster, for server-side events. */
	eventsUrl: string;
	siteId: string;
	/**
	 * The browser's GlitchTip DSN, `https://<key>@<app host>/_t/x/<project>`:
	 * the app's web project, whose key is public.
	 */
	browserDsn: string | null;
	productionHosts: readonly string[];
	release: string;
	environment: string;
}

const OFF = new Set(["off", "false", "0", "no"]);

/**
 * Telemetry settings, or null when it is off: `app.telemetry.enabled` is
 * false, TELEMETRY is off, or no write key is configured (local runs, tests).
 */
export function telemetrySettings(): TelemetrySettings | null {
	if (!app.telemetry.enabled) return null;
	if (OFF.has((env("TELEMETRY") ?? "").toLowerCase())) return null;
	const writeKey = secret("TELEMETRY_WRITE_KEY");
	if (writeKey === null) return null;
	const service = serviceInfo();
	return {
		writeKey,
		eventsUrl:
			env("TELEMETRY_EVENTS_URL") ??
			"http://event-pipeline.rybbit.svc.cluster.local",
		siteId: env("TELEMETRY_SITE_ID") ?? app.telemetry.siteId,
		browserDsn: env("SENTRY_BROWSER_DSN"),
		productionHosts: app.telemetry.productionHosts,
		release: service.version,
		environment: service.environment,
	};
}

/**
 * The server's GlitchTip DSN (SENTRY_DSN): the app's server project, reached
 * inside the cluster, with a key that stays secret. Errors are reported with
 * it whether or not product events are on; null when unset or TELEMETRY is off.
 */
export function serverErrorDsn(): string | null {
	if (OFF.has((env("TELEMETRY") ?? "").toLowerCase())) return null;
	return secret("SENTRY_DSN");
}

/** The identity config. `db` is passed in so this module stays free of the pool. */
export function authConfig(db: () => AuthDb): AppAuthConfig {
	const discoveryUrl = env("OIDC_DISCOVERY_URL");
	const clientId = env("OIDC_CLIENT_ID");
	const clientSecret = secret("OIDC_CLIENT_SECRET");
	const audiences = list("API_TOKEN_AUDIENCES");
	return {
		appName: app.displayName,
		appSlug: app.slug,
		db,
		publicOrigins: list("PUBLIC_ORIGINS"),
		betterAuthSecret: secret("BETTER_AUTH_SECRET"),
		oidc:
			discoveryUrl && clientId && clientSecret
				? { discoveryUrl, clientId, clientSecret }
				: null,
		...(audiences.length > 0 ? { apiTokenAudiences: audiences } : {}),
		authentik: {
			apiUrl: env("AUTHENTIK_API_URL"),
			readerToken: secret("AUTHENTIK_READER_TOKEN"),
			approverToken: secret("AUTHENTIK_APPROVER_TOKEN"),
			usersGroupPk: env("AUTHENTIK_USERS_GROUP_ID"),
		},
		groups: {
			users: env("AUTH_USERS_GROUP") ?? app.usersGroup,
			admins: env("AUTH_ADMINS_GROUP") ?? app.adminsGroup,
			agents: env("AUTH_AGENTS_GROUP") ?? app.agentsGroup,
		},
		signup: signupMode(),
		// DEV_USER is a dev and test fallback, honoured only when NODE_ENV is
		// exactly development or test (and @viktorbarzin/auth ignores it while
		// OIDC is configured).
		devUser: isDevOrTest() ? env("DEV_USER") : null,
	};
}

/** The boot server (viktor/fleet-boot) and its token for the GET routes. */
export interface BootSettings {
	/** FLEET_BOOT_URL, e.g. https://fleet-boot.viktorbarzin.me */
	url: string;
	/** FLEET_READ_TOKEN (or FLEET_READ_TOKEN_FILE). */
	readToken: string;
}

/** Null when FLEET_BOOT_URL or the read token is unset: no enrollment events. */
export function bootSettings(): BootSettings | null {
	const url = env("FLEET_BOOT_URL");
	const readToken = secret("FLEET_READ_TOKEN");
	if (url === null || readToken === null) return null;
	return { url: url.replace(/\/+$/, ""), readToken };
}

/**
 * INSTALLER_PAGE_TOKEN (or its _FILE): the bearer token the Installer page
 * sends to /api/installer/sites. Null turns the route off.
 */
export function installerPageToken(): string | null {
	return secret("INSTALLER_PAGE_TOKEN");
}

/** Where the hardware profiles are listed, and how long a list is kept. */
export interface ProfileSettings {
	/** FLEET_PROFILES_URL: Forgejo's contents listing of profiles/ in the fleet repo. */
	url: string;
	/** FLEET_PROFILES_CACHE_SECONDS, default 300, in milliseconds. */
	cacheMs: number;
}

const PROFILES_URL =
	"https://forgejo.viktorbarzin.me/api/v1/repos/ha-fleet/fleet/contents/profiles?ref=main";

export function profileSettings(): ProfileSettings {
	const seconds = Number(env("FLEET_PROFILES_CACHE_SECONDS") ?? "300");
	if (!Number.isFinite(seconds) || seconds < 0)
		throw new Error("FLEET_PROFILES_CACHE_SECONDS must be 0 or more");
	return {
		url: env("FLEET_PROFILES_URL") ?? PROFILES_URL,
		cacheMs: seconds * 1_000,
	};
}

/** Vault, through the pod's Kubernetes service account (Show logins). */
export interface VaultSettings {
	/** VAULT_ADDR */
	addr: string;
	/** VAULT_ROLE, default ha-fleet-web. */
	role: string;
	/** VAULT_AUTH_PATH, the Kubernetes auth mount; default kubernetes. */
	authPath: string;
	/** VAULT_K8S_TOKEN_FILE, default the mounted service account token. */
	tokenFile: string;
	/** VAULT_LOGIN_PREFIX, default ha-fleet-login (under the KV mount `secret`). */
	loginPrefix: string;
	/** VAULT_RECOVERY_PREFIX, default ha-fleet/_recovery: the Recovery keys, one secret per Site. */
	recoveryPrefix: string;
}

/** Null when VAULT_ADDR is unset: Show logins says so. */
export function vaultSettings(): VaultSettings | null {
	const addr = env("VAULT_ADDR");
	if (addr === null) return null;
	return {
		addr: addr.replace(/\/+$/, ""),
		role: env("VAULT_ROLE") ?? "ha-fleet-web",
		authPath: env("VAULT_AUTH_PATH") ?? "kubernetes",
		tokenFile:
			env("VAULT_K8S_TOKEN_FILE") ??
			"/var/run/secrets/kubernetes.io/serviceaccount/token",
		loginPrefix: env("VAULT_LOGIN_PREFIX") ?? "ha-fleet-login",
		recoveryPrefix: env("VAULT_RECOVERY_PREFIX") ?? "ha-fleet/_recovery",
	};
}

const BACKUPS_URL = "https://ha-fleet-backups.viktorbarzin.me";
/** 10 GiB, the bucket's quota (backup.quota). */
const BACKUPS_QUOTA_BYTES = 10 * 1024 * 1024 * 1024;

/**
 * HA_FLEET_BACKUPS_URL: the fleet backup store's base URL, with no path.
 * The web app shows `<url>/sites/` in Show logins; its Vault role cannot
 * read the store's own secret.
 */
export function backupStoreUrl(): string {
	return (env("HA_FLEET_BACKUPS_URL") ?? BACKUPS_URL).replace(/\/+$/, "");
}

/** The worker process (src/entrypoints/worker.ts). */
export interface WorkerSettings {
	/** HOMELAB_BIN, default `homelab` on PATH. */
	homelabBin: string;
	/** HOMELAB_CWD: where the CLI runs (the infra checkout); unset keeps the worker's. */
	homelabCwd: string | null;
	/**
	 * HOMELAB_SYNC_BRANCH: with HOMELAB_CWD a git checkout, the worker fetches
	 * this branch from origin and resets the checkout to it before each
	 * Request. Null leaves the checkout alone.
	 */
	syncBranch: string | null;
	/**
	 * A Kubernetes-auth login per CLI run, passed to the CLI as VAULT_TOKEN.
	 * Null (VAULT_ADDR or VAULT_ROLE unset) leaves the CLI with its own token.
	 */
	vault: VaultLoginSettings | null;
	/** SLACK_WEBHOOK_URL (or SLACK_WEBHOOK_URL_FILE); null sends nothing. */
	slackWebhookUrl: string | null;
	/**
	 * The backup store read: HA_FLEET_BACKUPS_URL, the admin password
	 * HA_FLEET_BACKUPS_ADMIN_PASSWORD (or its _FILE) and
	 * HA_FLEET_BACKUPS_QUOTA_BYTES (default 10 GiB). Null without the
	 * password: no store read.
	 */
	store: StoreSettings | null;
	/** The whole environment, for the CLI (the worker strips its own names). */
	env: Record<string, string | undefined>;
}

export function workerSettings(): WorkerSettings {
	const vaultAddr = env("VAULT_ADDR");
	const vaultRole = env("VAULT_ROLE");
	return {
		homelabBin: env("HOMELAB_BIN") ?? "homelab",
		homelabCwd: env("HOMELAB_CWD"),
		syncBranch: env("HOMELAB_SYNC_BRANCH"),
		vault:
			vaultAddr === null || vaultRole === null
				? null
				: {
						addr: vaultAddr.replace(/\/+$/, ""),
						role: vaultRole,
						authPath: env("VAULT_AUTH_PATH") ?? "kubernetes",
						tokenFile:
							env("VAULT_K8S_TOKEN_FILE") ??
							"/var/run/secrets/kubernetes.io/serviceaccount/token",
					},
		slackWebhookUrl: secret("SLACK_WEBHOOK_URL"),
		store: storeSettings(),
		env: { ...runtimeEnv },
	};
}

function storeSettings(): StoreSettings | null {
	const adminPassword = secret("HA_FLEET_BACKUPS_ADMIN_PASSWORD");
	if (adminPassword === null) return null;
	const quota = env("HA_FLEET_BACKUPS_QUOTA_BYTES");
	const quotaBytes = quota === null ? BACKUPS_QUOTA_BYTES : Number(quota);
	if (!Number.isSafeInteger(quotaBytes) || quotaBytes <= 0)
		throw new Error(
			"HA_FLEET_BACKUPS_QUOTA_BYTES must be a whole number of bytes",
		);
	return { url: backupStoreUrl(), adminPassword, quotaBytes };
}
