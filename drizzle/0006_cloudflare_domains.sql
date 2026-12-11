CREATE TABLE "cloudflare_domains" (
	"domain" text PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"account_id" text NOT NULL,
	"zone_id" text NOT NULL,
	"refreshed_at" timestamp with time zone NOT NULL
);
