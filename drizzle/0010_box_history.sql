CREATE TABLE "box_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"message" text NOT NULL,
	"clock_set" boolean NOT NULL,
	"fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"received_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "site_status" ADD COLUMN "history_cursor" text;--> statement-breakpoint
ALTER TABLE "site_status" ADD COLUMN "offline_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "site_status" ADD COLUMN "offline_alerted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "box_events_once" ON "box_events" USING btree ("slug","at","kind","message");--> statement-breakpoint
CREATE INDEX "box_events_slug_id_idx" ON "box_events" USING btree ("slug","id");