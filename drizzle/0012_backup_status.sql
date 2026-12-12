CREATE TABLE "backup_status" (
	"slug" text PRIMARY KEY NOT NULL,
	"newest_at" timestamp with time zone,
	"bytes" bigint NOT NULL,
	"quota_bytes" bigint,
	"golden" jsonb,
	"read_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "site_status" ADD COLUMN "ha_seen_at" timestamp with time zone;