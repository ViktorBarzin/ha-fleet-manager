CREATE TABLE "repo_status" (
	"repo" text PRIMARY KEY NOT NULL,
	"slug" text,
	"github" text,
	"mirror_ok_at" timestamp with time zone,
	"last_error" text,
	"export_at" timestamp with time zone,
	"read_at" timestamp with time zone NOT NULL
);
