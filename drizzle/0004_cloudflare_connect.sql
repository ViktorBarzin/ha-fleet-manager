CREATE TABLE "cloudflare_app" (
	"id" integer PRIMARY KEY NOT NULL,
	"client_id" text,
	"polled_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cloudflare_sign_ins" (
	"state" text PRIMARY KEY NOT NULL,
	"code_verifier" text NOT NULL,
	"host_prefix" text NOT NULL,
	"domain" text,
	"who" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
