CREATE TABLE "planned_sites" (
	"slug" text PRIMARY KEY NOT NULL,
	"service_tag" text,
	"profile" text NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"timezone" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
