/**
 * The env contract: DEV_USER stands in only in development and test,
 * SIGNUP_MODE follows the Terraform module's signup_mode, telemetry is on
 * whenever a write key is configured, unless TELEMETRY=off, and
 * CLOUD_EDGE_SECRET switches to cloud mode with the pool sized from
 * CLOUD_DATABASE_CONNECTION_LIMIT.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type AuthDb,
	createAppAuth,
	createCloudAuth,
} from "@viktorbarzin/auth";

import { app } from "#/app.config";
import {
	authConfig,
	backupStoreUrl,
	bucketSettings,
	cloudAuthConfig,
	cloudSettings,
	connectionBudget,
	isCloud,
	profileSettings,
	realtimeEnabled,
	serverErrorDsn,
	serviceInfo,
	telemetrySettings,
	workerSettings,
} from "./env.server";

const saved = { ...process.env };
afterEach(() => {
	for (const key of Object.keys(process.env))
		if (!(key in saved)) delete process.env[key];
	Object.assign(process.env, saved);
});

/** authConfig never touches the database without a session cookie. */
const noDb = (): AuthDb => {
	throw new Error("no database in this test");
};

function setEnv(values: Record<string, string | undefined>): void {
	for (const [key, value] of Object.entries(values))
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
}

describe("DEV_USER", () => {
	test.each([
		["development", "alice"],
		["test", "alice"],
		[undefined, null],
		["", null],
		["staging", null],
		["Production", null],
		["production", null],
	])("NODE_ENV=%p gives devUser %p", (nodeEnv, expected) => {
		setEnv({ NODE_ENV: nodeEnv, DEV_USER: "alice" });
		expect(authConfig(noDb).devUser).toBe(expected);
	});

	test("an anonymous caller stays anonymous when NODE_ENV is unset", async () => {
		setEnv({ NODE_ENV: undefined, DEV_USER: "alice" });
		const appAuth = createAppAuth(() => authConfig(noDb));
		expect(
			await appAuth.resolveUser(new Request("https://app.example/x")),
		).toBeNull();
	});
});

describe("SIGNUP_MODE", () => {
	test.each<[string | undefined, "request" | "open"]>([
		[undefined, "request"],
		["request", "request"],
		["open", "open"],
	])("SIGNUP_MODE=%p gives signup %p", (mode, expected) => {
		setEnv({ SIGNUP_MODE: mode });
		expect(authConfig(noDb).signup).toBe(expected);
	});

	test("an unknown mode is a configuration error", () => {
		setEnv({ SIGNUP_MODE: "closed" });
		expect(() => authConfig(noDb)).toThrow("SIGNUP_MODE");
	});
});

describe("telemetry", () => {
	const keyed = { TELEMETRY: undefined, TELEMETRY_WRITE_KEY: "wk" };

	test("off without a write key", () => {
		setEnv({
			TELEMETRY_WRITE_KEY: undefined,
			TELEMETRY_WRITE_KEY_FILE: undefined,
		});
		expect(telemetrySettings()).toBeNull();
	});

	test("on with a write key, with the platform defaults", () => {
		setEnv({
			...keyed,
			TELEMETRY_EVENTS_URL: undefined,
			TELEMETRY_SITE_ID: undefined,
			SENTRY_BROWSER_DSN: undefined,
		});
		expect(telemetrySettings()).toMatchObject({
			writeKey: "wk",
			eventsUrl: "http://event-pipeline.rybbit.svc.cluster.local",
			siteId: "1",
			browserDsn: null,
			productionHosts: ["viktorbarzin.me"],
		});
	});

	test.each(["off", "OFF", "false", "0"])("TELEMETRY=%p opts out", (value) => {
		setEnv({ ...keyed, TELEMETRY: value });
		expect(telemetrySettings()).toBeNull();
	});

	test("the events URL, site id and browser DSN come from the environment", () => {
		setEnv({
			...keyed,
			TELEMETRY_EVENTS_URL: "http://pipeline.example.invalid",
			TELEMETRY_SITE_ID: "7",
			SENTRY_DSN: "http://secret@glitchtip.example.invalid/4",
			SENTRY_BROWSER_DSN: "https://k@app.example/_t/x/3",
		});
		expect(telemetrySettings()).toMatchObject({
			eventsUrl: "http://pipeline.example.invalid",
			siteId: "7",
			browserDsn: "https://k@app.example/_t/x/3",
		});
		// The server DSN carries the server project's secret key: never to the browser.
		expect(JSON.stringify(telemetrySettings())).not.toContain("secret@");
	});
});

describe("serverErrorDsn", () => {
	test("is read without a write key, so errors reach GlitchTip without product events", () => {
		setEnv({
			TELEMETRY: undefined,
			TELEMETRY_WRITE_KEY: undefined,
			TELEMETRY_WRITE_KEY_FILE: undefined,
			SENTRY_DSN: "http://secret@glitchtip.example.invalid/4",
		});
		expect(telemetrySettings()).toBeNull();
		expect(serverErrorDsn()).toBe("http://secret@glitchtip.example.invalid/4");
	});

	test("is null when unset or when TELEMETRY is off", () => {
		setEnv({ SENTRY_DSN: undefined, SENTRY_DSN_FILE: undefined });
		expect(serverErrorDsn()).toBeNull();
		setEnv({
			SENTRY_DSN: "http://secret@glitchtip.example.invalid/4",
			TELEMETRY: "off",
		});
		expect(serverErrorDsn()).toBeNull();
	});
});

describe("serviceInfo", () => {
	test.each<[Record<string, string | undefined>, string, string]>([
		[
			{
				SERVICE_VERSION: "1a2b3c4d",
				NODE_ENV: "production",
				DEPLOYMENT_ENVIRONMENT: undefined,
			},
			"1a2b3c4d",
			"production",
		],
		[
			{
				SERVICE_VERSION: undefined,
				NODE_ENV: "development",
				DEPLOYMENT_ENVIRONMENT: undefined,
			},
			"dev",
			"dev",
		],
		[
			{
				SERVICE_VERSION: undefined,
				NODE_ENV: "production",
				DEPLOYMENT_ENVIRONMENT: "staging",
			},
			"dev",
			"staging",
		],
	])("%p gives version %p in %p", (values, version, environment) => {
		setEnv(values);
		// The slug, whatever its length after the rename.
		expect(serviceInfo()).toEqual({ name: app.slug, version, environment });
	});
});

describe("cloud mode", () => {
	const SECRET = "edge-secret-0123456789abcdefghijklmnopqrstuv";
	const cloud = {
		CLOUD_EDGE_SECRET: SECRET,
		CLOUD_EDGE_SECRET_FILE: undefined,
		CLOUD_OWNER_EMAIL: "owner@example.com",
		CLOUD_PUBLIC_URL: "https://app.example",
		CLOUD_DATABASE_CONNECTION_LIMIT: undefined,
	};

	test("off without CLOUD_EDGE_SECRET", () => {
		setEnv({ CLOUD_EDGE_SECRET: undefined, CLOUD_EDGE_SECRET_FILE: undefined });
		expect(cloudSettings()).toBeNull();
		expect(isCloud()).toBe(false);
	});

	test("on with CLOUD_EDGE_SECRET, from the contract's variables", () => {
		setEnv(cloud);
		expect(isCloud()).toBe(true);
		expect(cloudSettings()).toEqual({
			edgeSecret: SECRET,
			ownerEmail: "owner@example.com",
			publicUrl: "https://app.example",
		});
		expect(cloudAuthConfig()).toMatchObject({
			appSlug: app.slug,
			edgeSecret: SECRET,
			ownerEmail: "owner@example.com",
			publicUrl: "https://app.example",
		});
	});

	test("the secret may come from a file", async () => {
		const dir = await mkdtemp(join(tmpdir(), "cloud-env-"));
		const file = join(dir, "edge-secret");
		await writeFile(file, `${SECRET}\n`);
		try {
			setEnv({
				...cloud,
				CLOUD_EDGE_SECRET: undefined,
				CLOUD_EDGE_SECRET_FILE: file,
			});
			expect(cloudSettings()?.edgeSecret).toBe(SECRET);
		} finally {
			await rm(dir, { recursive: true });
		}
	});

	test.each<[string, Record<string, string | undefined>, string]>([
		["no owner email", { CLOUD_OWNER_EMAIL: undefined }, "CLOUD_OWNER_EMAIL"],
		["no public URL", { CLOUD_PUBLIC_URL: undefined }, "CLOUD_PUBLIC_URL"],
	])("%s is a configuration error", (_label, values, name) => {
		setEnv({ ...cloud, ...values });
		expect(() => cloudSettings()).toThrow(name);
	});

	test("the auth object trusts the edge's headers only with the secret", async () => {
		setEnv(cloud);
		const appAuth = createCloudAuth(() => cloudAuthConfig());
		const headers = {
			"x-cloud-user-id": "o1",
			"x-cloud-user-email": "Owner@example.com",
		};
		const forged = new Request("https://app.example/", { headers });
		expect(await appAuth.resolveUser(forged)).toBeNull();
		const real = new Request("https://app.example/", {
			headers: { ...headers, "x-cloud-edge-secret": SECRET },
		});
		expect(await appAuth.resolveUser(real)).toMatchObject({
			via: "cloud",
			admin: true,
		});
	});
});

describe("connection budget", () => {
	test("without a limit: pool 4 and realtime", () => {
		setEnv({
			CLOUD_DATABASE_CONNECTION_LIMIT: undefined,
			CLOUD_DATABASE_POOL_SIZE: undefined,
		});
		expect(connectionBudget()).toEqual({
			perPod: 5,
			poolMax: 4,
			realtime: true,
		});
		expect(realtimeEnabled()).toBe(true);
	});

	test.each([
		["nano", "2", 1, false],
		["small", "4", 1, true],
		["medium", "8", 3, true],
	] as const)("%s (limit %s): pool %d, realtime %p", (_size, limit, poolMax, realtime) => {
		setEnv({ CLOUD_DATABASE_CONNECTION_LIMIT: limit });
		expect(connectionBudget().poolMax).toBe(poolMax);
		expect(realtimeEnabled()).toBe(realtime);
	});

	test("CLOUD_DATABASE_POOL_SIZE sets the pool, with realtime on top", () => {
		setEnv({
			CLOUD_DATABASE_POOL_SIZE: "1",
			CLOUD_DATABASE_CONNECTION_LIMIT: "8",
		});
		expect(connectionBudget()).toEqual({
			perPod: 2,
			poolMax: 1,
			realtime: true,
		});
		setEnv({ CLOUD_DATABASE_POOL_SIZE: undefined });
	});
});

describe("bucket", () => {
	const bucket = {
		S3_ENDPOINT: "http://s3.example:3900",
		S3_REGION: "garage",
		S3_BUCKET: "p-demo-files-0123456789",
		S3_ACCESS_KEY_ID: "GK0123",
		S3_SECRET_ACCESS_KEY: "secret-key",
		S3_SECRET_ACCESS_KEY_FILE: undefined,
	};

	test("off without S3_BUCKET: the App has no Bucket", () => {
		setEnv({ ...bucket, S3_BUCKET: undefined });
		expect(bucketSettings()).toBeNull();
	});

	test("on with S3_BUCKET, from the contract's variables", () => {
		setEnv(bucket);
		expect(bucketSettings()).toEqual({
			endpoint: "http://s3.example:3900",
			region: "garage",
			bucket: "p-demo-files-0123456789",
			accessKeyId: "GK0123",
			secretAccessKey: "secret-key",
		});
	});

	test("a named Bucket reads CLOUD_S3_*_<NAME>, upper-cased with dashes as underscores", () => {
		setEnv({
			...bucket,
			CLOUD_S3_BUCKET_USER_PHOTOS: "p-demo-user-photos-abcdef0123",
			CLOUD_S3_ACCESS_KEY_ID_USER_PHOTOS: "GK9999",
			CLOUD_S3_SECRET_ACCESS_KEY_USER_PHOTOS: "photos-secret",
		});
		expect(bucketSettings("user-photos")).toEqual({
			endpoint: "http://s3.example:3900",
			region: "garage",
			bucket: "p-demo-user-photos-abcdef0123",
			accessKeyId: "GK9999",
			secretAccessKey: "photos-secret",
		});
		expect(bucketSettings("other")).toBeNull();
	});

	test("the secret key may come from a file", async () => {
		const dir = await mkdtemp(join(tmpdir(), "bucket-env-"));
		const file = join(dir, "s3-secret");
		await writeFile(file, "from-file\n");
		try {
			setEnv({
				...bucket,
				S3_SECRET_ACCESS_KEY: undefined,
				S3_SECRET_ACCESS_KEY_FILE: file,
			});
			expect(bucketSettings()?.secretAccessKey).toBe("from-file");
		} finally {
			await rm(dir, { recursive: true });
		}
	});

	test.each([
		"S3_ENDPOINT",
		"S3_REGION",
		"S3_ACCESS_KEY_ID",
		"S3_SECRET_ACCESS_KEY",
	])("S3_BUCKET without %s is a configuration error", (name) => {
		setEnv({ ...bucket, [name]: undefined });
		expect(() => bucketSettings()).toThrow(name);
	});
});

describe("workerSettings", () => {
	test("the checkout sync and the Vault login are off until named", () => {
		delete process.env.HOMELAB_SYNC_BRANCH;
		delete process.env.VAULT_ROLE;
		process.env.HOMELAB_CWD = "/workspace/infra";
		process.env.VAULT_ADDR = "http://vault:8200";
		const settings = workerSettings();
		expect(settings.syncBranch).toBeNull();
		expect(settings.vault).toBeNull();
	});

	test("HOMELAB_SYNC_BRANCH and VAULT_ROLE turn them on", () => {
		process.env.HOMELAB_CWD = "/workspace/infra";
		process.env.HOMELAB_SYNC_BRANCH = "master";
		process.env.VAULT_ADDR = "http://vault:8200/";
		process.env.VAULT_ROLE = "ha-fleet-ops";
		delete process.env.VAULT_AUTH_PATH;
		delete process.env.VAULT_K8S_TOKEN_FILE;
		const settings = workerSettings();
		expect(settings.syncBranch).toBe("master");
		expect(settings.vault).toEqual({
			addr: "http://vault:8200",
			role: "ha-fleet-ops",
			authPath: "kubernetes",
			tokenFile: "/var/run/secrets/kubernetes.io/serviceaccount/token",
		});
	});
});

describe("the backup store", () => {
	const names = {
		HA_FLEET_BACKUPS_URL: undefined,
		HA_FLEET_BACKUPS_ADMIN_PASSWORD: undefined,
		HA_FLEET_BACKUPS_ADMIN_PASSWORD_FILE: undefined,
		HA_FLEET_BACKUPS_QUOTA_BYTES: undefined,
	};

	test("backup.settings-shown: the web app's store URL defaults to the fleet store, without a trailing slash", () => {
		setEnv(names);
		expect(backupStoreUrl()).toBe("https://ha-fleet-backups.viktorbarzin.me");
		setEnv({ HA_FLEET_BACKUPS_URL: "https://store.example.com/" });
		expect(backupStoreUrl()).toBe("https://store.example.com");
	});

	test("the worker's store read is off without the admin password", () => {
		setEnv(names);
		expect(workerSettings().store).toBeNull();
	});

	test("the worker reads the store with the admin password, from env or a file, and a 10 GiB quota by default", async () => {
		setEnv({ ...names, HA_FLEET_BACKUPS_ADMIN_PASSWORD: "pw-example" });
		expect(workerSettings().store).toEqual({
			url: "https://ha-fleet-backups.viktorbarzin.me",
			adminPassword: "pw-example",
			quotaBytes: 10_737_418_240,
		});
		const dir = await mkdtemp(join(tmpdir(), "store-env-"));
		try {
			await writeFile(join(dir, "pw"), "pw-from-file\n");
			setEnv({
				...names,
				HA_FLEET_BACKUPS_URL: "https://store.example.com",
				HA_FLEET_BACKUPS_ADMIN_PASSWORD_FILE: join(dir, "pw"),
				HA_FLEET_BACKUPS_QUOTA_BYTES: "1048576",
			});
			expect(workerSettings().store).toEqual({
				url: "https://store.example.com",
				adminPassword: "pw-from-file",
				quotaBytes: 1_048_576,
			});
		} finally {
			await rm(dir, { recursive: true });
		}
	});

	test("a quota that is not a positive whole number is a configuration error", () => {
		setEnv({
			...names,
			HA_FLEET_BACKUPS_ADMIN_PASSWORD: "pw-example",
			HA_FLEET_BACKUPS_QUOTA_BYTES: "ten",
		});
		expect(() => workerSettings()).toThrow("HA_FLEET_BACKUPS_QUOTA_BYTES");
	});
});

describe("profileSettings", () => {
	test("the fleet repo's profiles/ on main, kept 5 minutes", () => {
		delete process.env.FLEET_PROFILES_URL;
		delete process.env.FLEET_PROFILES_CACHE_SECONDS;
		expect(profileSettings()).toEqual({
			url: "https://forgejo.viktorbarzin.me/api/v1/repos/ha-fleet/fleet/contents/profiles?ref=main",
			cacheMs: 300_000,
		});
	});

	test("FLEET_PROFILES_URL and FLEET_PROFILES_CACHE_SECONDS override them", () => {
		process.env.FLEET_PROFILES_URL = "http://127.0.0.1:9/profiles";
		process.env.FLEET_PROFILES_CACHE_SECONDS = "0";
		expect(profileSettings()).toEqual({
			url: "http://127.0.0.1:9/profiles",
			cacheMs: 0,
		});
		process.env.FLEET_PROFILES_CACHE_SECONDS = "soon";
		expect(() => profileSettings()).toThrow("FLEET_PROFILES_CACHE_SECONDS");
	});
});
