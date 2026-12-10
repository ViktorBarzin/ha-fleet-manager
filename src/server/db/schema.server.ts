/**
 * The app's Drizzle schema: the identity tables from @viktorbarzin/auth plus
 * the fleet manager's own (contract 5). `bun run db:generate` writes
 * migrations to drizzle/. Migrations are additive (expand, then contract in
 * a later release), so the previous image stays a working rollback.
 *
 * The web app writes only `requests` (queued rows), `reveals`,
 * `planned_sites` and `cloudflare_sign_ins`. The worker claims and finishes
 * `requests` and owns `site_status`, `connections` and `cloudflare_app`, its
 * caches of `homelab fleet status --json`, `connection list --json` and
 * `connection app show --json`; a status poll deletes the plan of every
 * Site it returns.
 */
import {
	bigserial,
	customType,
	index,
	integer,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";

import type { ConnectionView, SiteStatus } from "#/lib/fleet";

export * from "@viktorbarzin/auth/schema";

/**
 * jsonb that stores an object. Drizzle's own jsonb() JSON-encodes the value
 * and Bun SQL encodes it again, so Postgres would hold a JSON string and
 * `args - 'api_token'` would fail on it (app-kit issue 1). Here Bun SQL
 * encodes the object once; a string read back is parsed.
 */
function jsonb<T>(name: string) {
	return customType<{ data: T; driverData: unknown }>({
		dataType: () => "jsonb",
		toDriver: (value) => value,
		fromDriver: (value) =>
			(typeof value === "string" ? JSON.parse(value) : value) as T,
	})(name);
}

const at = (name: string) =>
	timestamp(name, { withTimezone: true, mode: "date" });

export const requests = pgTable(
	"requests",
	{
		id: bigserial("id", { mode: "number" }).primaryKey(),
		/** A RequestKind (src/lib/fleet.ts), e.g. enroll, move or connect. */
		kind: text("kind").notNull(),
		/** The Site; null for every Site (run, move) or none (connections). */
		slug: text("slug"),
		args: jsonb<Record<string, string>>("args").notNull().default({}),
		/** The Fleet admin's username. */
		requestedBy: text("requested_by").notNull(),
		/** queued | running | done | failed */
		state: text("state").notNull().default("queued"),
		/** The command's stdout and stderr, as they came. */
		output: text("output").notNull().default(""),
		createdAt: at("created_at").defaultNow().notNull(),
		startedAt: at("started_at"),
		finishedAt: at("finished_at"),
	},
	(table) => [
		index("requests_state_id_idx").on(table.state, table.id),
		index("requests_created_at_idx").on(table.createdAt),
	],
);

export const siteStatus = pgTable("site_status", {
	slug: text("slug").primaryKey(),
	/** One element of `homelab fleet status --json`. */
	payload: jsonb<SiteStatus>("payload").notNull(),
	/** When the result, Release, online state or HA version last changed. */
	changedAt: at("changed_at").notNull(),
	polledAt: at("polled_at").notNull(),
});

export const connections = pgTable("connections", {
	slot: text("slot").primaryKey(),
	/** One element of `homelab fleet connection list --json`. */
	payload: jsonb<ConnectionView>("payload").notNull(),
	polledAt: at("polled_at").notNull(),
});

export const reveals = pgTable("reveals", {
	id: bigserial("id", { mode: "number" }).primaryKey(),
	/** The Fleet admin who opened the logins. */
	who: text("who").notNull(),
	slug: text("slug").notNull(),
	at: at("at").defaultNow().notNull(),
});

/**
 * A Site the Fleet admins named before the fleet has it: waiting for its
 * Service tag, or enrolling. Gone once a status poll returns the Site.
 */
export const plannedSites = pgTable("planned_sites", {
	slug: text("slug").primaryKey(),
	/** Null until the Installer sends the label's photo. */
	serviceTag: text("service_tag"),
	profile: text("profile").notNull(),
	location: text("location").notNull().default(""),
	timezone: text("timezone").notNull(),
	createdBy: text("created_by").notNull(),
	createdAt: at("created_at").defaultNow().notNull(),
});

/**
 * The fleet's Cloudflare OAuth app, from `homelab fleet connection app show
 * --json`: one row, id 1. The secret stays in Vault; only the ID is here.
 */
export const cloudflareApp = pgTable("cloudflare_app", {
	id: integer("id").primaryKey(),
	/** Null until a Fleet admin saves the app. */
	clientId: text("client_id"),
	polledAt: at("polled_at").notNull(),
});

/**
 * A Sign in with Cloudflare that has not come back yet. The callback takes
 * its row once, for the same Fleet admin, within 10 minutes.
 */
export const cloudflareSignIns = pgTable("cloudflare_sign_ins", {
	/** The OAuth state: 32 random bytes, base64url. */
	state: text("state").primaryKey(),
	/** The PKCE verifier: 32 random bytes, base64url. */
	codeVerifier: text("code_verifier").notNull(),
	hostPrefix: text("host_prefix").notNull(),
	domain: text("domain"),
	/** The Fleet admin's username. */
	who: text("who").notNull(),
	createdAt: at("created_at").defaultNow().notNull(),
});

export type RequestRow = typeof requests.$inferSelect;
