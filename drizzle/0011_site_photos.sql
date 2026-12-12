CREATE TABLE "site_photos" (
	"slug" text PRIMARY KEY NOT NULL,
	"photo" "bytea" NOT NULL,
	"photo_type" text NOT NULL,
	"thumb" "bytea" NOT NULL,
	"thumb_type" text NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
