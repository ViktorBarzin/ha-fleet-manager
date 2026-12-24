/**
 * The app's Drizzle schema: the identity tables from @viktorbarzin/auth plus
 * the fleet manager's own (contract 5). `bun run db:generate` writes
 * migrations to drizzle/. Migrations are additive (expand, then contract in
 * a later release), so the previous image stays a working rollback.
 *
 * The web app writes only `requests` (queued rows), `reveals`,
 * `planned_sites` and `site_photos`, the Fleet admins' photo of each Site,
 * which changes nothing on a Box. The worker claims and finishes `requests` and owns
 * `site_status` and `domain_list`, its caches of `homelab fleet status
 * --json` and `homelab fleet domain list --json`, and `box_events`, the
 * Boxes' history from the same poll; a status poll deletes the plan of
 * every Site it returns. It also owns `backup_status`, what it read in the
 * fleet backup store, and `repo_status`, each fleet repo's GitHub copy and
 * config export as `homelab fleet mirror --all --check --json` printed them.
 */
import { sql } from "drizzle-orm";
import {
	bigint,
	bigserial,
	boolean,
	check,
	customType,
	index,
	integer,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";

import type { GoldenInfo } from "#/lib/backups";
import type { DomainList, SiteStatus } from "#/lib/fleet";
import type { ImageType } from "#/lib/photo";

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

/** Bytes. Drizzle 0.45 has no bytea; Bun SQL takes a Uint8Array and gives back a Buffer, which is one. */
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
	dataType: () => "bytea",
});

export const requests = pgTable(
	"requests",
	{
		id: bigserial("id", { mode: "number" }).primaryKey(),
		/** A RequestKind (src/lib/fleet.ts), e.g. enroll or site-domain; older rows may hold kinds no longer run. */
		kind: text("kind").notNull(),
		/** The Site; null for every Site (run) or none (default-domain). */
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
	/** Where the next read of the Box's history starts; null until a CLI with history printed one. */
	historyCursor: text("history_cursor"),
	/** The first poll that saw the Box offline this time; null while online or never on the VPN. */
	offlineSince: at("offline_since"),
	/** Slack was told the Box has been offline for an hour. */
	offlineAlerted: boolean("offline_alerted").notNull().default(false),
	/**
	 * The first poll whose Run named a Home Assistant version: when the
	 * backup alert counts from for a Site with no backup and no
	 * `provisioned` event (backup.alert-stale).
	 */
	haSeenAt: at("ha_seen_at"),
});

/**
 * The Boxes' history: one row per event the Box logged (src/lib/fleet.ts
 * boxEvent), stored by the worker's status poll and kept 90 days. The
 * worker also writes a `history_gap` row when the Box's journal had lost
 * events it had not read. A repeated event (same Site, time, kind and
 * message) is stored once. `id` follows the Box's own order.
 */
export const boxEvents = pgTable(
	"box_events",
	{
		id: bigserial("id", { mode: "number" }).primaryKey(),
		slug: text("slug").notNull(),
		/** When the Box logged it, by the Box's clock. */
		at: at("at").notNull(),
		kind: text("kind").notNull(),
		/** One plain English line the Box wrote. */
		message: text("message").notNull(),
		/** False: logged before the Box's clock was set, so `at` may be wrong. */
		clockSet: boolean("clock_set").notNull(),
		fields: jsonb<Record<string, string>>("fields").notNull().default({}),
		/** When the worker stored it. */
		receivedAt: at("received_at").notNull(),
	},
	(table) => [
		uniqueIndex("box_events_once").on(
			table.slug,
			table.at,
			table.kind,
			table.message,
		),
		index("box_events_slug_id_idx").on(table.slug, table.id),
	],
);

export const REVEAL_KINDS = ["login", "recovery"] as const;
export type RevealKind = (typeof REVEAL_KINDS)[number];

export const reveals = pgTable(
	"reveals",
	{
		id: bigserial("id", { mode: "number" }).primaryKey(),
		/** The Fleet admin who opened the logins or the Recovery key. */
		who: text("who").notNull(),
		slug: text("slug").notNull(),
		/** What was shown: the Site's logins, or the Box's Recovery key. */
		kind: text("kind").$type<RevealKind>().notNull().default("login"),
		at: at("at").defaultNow().notNull(),
	},
	(table) => [
		check("reveals_kind", sql`${table.kind} in ('login', 'recovery')`),
	],
);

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
	/** The Box's own domain; null follows the fleet default. */
	domain: text("domain"),
	/** The Box's own host prefix; used only with `domain`. */
	hostPrefix: text("host_prefix").notNull().default(""),
	createdBy: text("created_by").notNull(),
	createdAt: at("created_at").defaultNow().notNull(),
});

/**
 * One photo per Site slug, from the Site page. No foreign key: the photo
 * outlives a removed Site and serves a Planned Site with the same slug.
 * The type columns hold the type sniffed from the bytes (src/lib/photo.ts).
 */
export const sitePhotos = pgTable("site_photos", {
	slug: text("slug").primaryKey(),
	/** At most 1600 px on the long side and 2 MB. */
	photo: bytea("photo").notNull(),
	photoType: text("photo_type").$type<ImageType>().notNull(),
	/** At most 160 px on the long side and 100 KB, for the Fleet list. */
	thumb: bytea("thumb").notNull(),
	thumbType: text("thumb_type").$type<ImageType>().notNull(),
	/** The Fleet admin's username. */
	updatedBy: text("updated_by").notNull(),
	/** The photo's version in its URL. */
	updatedAt: at("updated_at").notNull(),
});

/**
 * `homelab fleet domain list --json`: the fleet default and the domains the
 * fleet's Cloudflare key sees. One row, which the worker replaces on each
 * refresh; no row means the worker has not read the list yet.
 */
export const domainList = pgTable(
	"domain_list",
	{
		id: integer("id").primaryKey().default(1),
		payload: jsonb<DomainList>("payload").notNull(),
		refreshedAt: at("refreshed_at").notNull(),
	},
	(table) => [check("domain_list_one_row", sql`${table.id} = 1`)],
);

/** The row of the store's totals in backup_status. */
export const STORE_ROW = "_store";
/** The row of the current golden backup in backup_status. */
export const GOLDEN_ROW = "_golden";

/**
 * The fleet backup store as the worker last read it: one row per Site
 * folder, `_store` with the totals and the quota, and `_golden` with the
 * current golden backup. No `_golden` row means the store was not read yet.
 */
export const backupStatus = pgTable("backup_status", {
	slug: text("slug").primaryKey(),
	/** The newest backup in the Site's folder; null when it has none. */
	newestAt: at("newest_at"),
	/** The Site folder's bytes, the bucket's for `_store`, the golden file's for `_golden`. */
	bytes: bigint("bytes", { mode: "number" }).notNull(),
	/** Only for `_store`. */
	quotaBytes: bigint("quota_bytes", { mode: "number" }),
	/** Only for `_golden`; null when no golden backup is saved. */
	golden: jsonb<GoldenInfo | null>("golden"),
	readAt: at("read_at").notNull(),
});

/**
 * Each fleet repo on Forgejo with its GitHub copy and, for a Site repo, its
 * newest config export, as the worker last read them
 * (`homelab fleet mirror --all --check --json`). The web app only reads it.
 */
export const repoStatus = pgTable("repo_status", {
	/** `<owner>/<name>` on Forgejo. */
	repo: text("repo").primaryKey(),
	/** The Site, for a Site repo. */
	slug: text("slug"),
	/** The GitHub copy's `owner/name`; null when there is none. */
	github: text("github"),
	/** The last push to GitHub with no error; kept from the row before when the newest failed. */
	mirrorOkAt: at("mirror_ok_at"),
	/** Forgejo's error of the newest push to GitHub; null when it succeeded. */
	lastError: text("last_error"),
	/** Site repos only: the newest commit that touched `last-export`. */
	exportAt: at("export_at"),
	readAt: at("read_at").notNull(),
});

export type RequestRow = typeof requests.$inferSelect;
