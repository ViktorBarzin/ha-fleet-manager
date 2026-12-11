ALTER TABLE "reveals" ADD COLUMN "kind" text DEFAULT 'login' NOT NULL;--> statement-breakpoint
ALTER TABLE "reveals" ADD CONSTRAINT "reveals_kind" CHECK ("reveals"."kind" in ('login', 'recovery'));