CREATE TABLE "domain_list" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"payload" jsonb NOT NULL,
	"refreshed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "domain_list_one_row" CHECK ("domain_list"."id" = 1)
);
--> statement-breakpoint
DROP TABLE "cloudflare_domains" CASCADE;--> statement-breakpoint
DROP TABLE "connections" CASCADE;--> statement-breakpoint
ALTER TABLE "planned_sites" ADD COLUMN "domain" text;--> statement-breakpoint
ALTER TABLE "planned_sites" ADD COLUMN "host_prefix" text DEFAULT '' NOT NULL;--> statement-breakpoint
-- No Request kind carries a secret any more, so the worker no longer erases any: drop what an old Save connection, Save Cloudflare app or connect row may still hold.
UPDATE "requests" SET "args" = "args" - '{api_token,client_secret,code,code_verifier}'::text[] WHERE "args" ?| array['api_token','client_secret','code','code_verifier'];
