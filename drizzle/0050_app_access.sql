CREATE TYPE "public"."app_slug" AS ENUM('system-manager', 'finance');--> statement-breakpoint
CREATE TABLE "app_access" (
	"user_id" text NOT NULL,
	"app" "app_slug" NOT NULL,
	"granted_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "app_access_user_id_app_pk" PRIMARY KEY("user_id","app")
);
--> statement-breakpoint
ALTER TABLE "app_access" ADD CONSTRAINT "app_access_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_access" ADD CONSTRAINT "app_access_granted_by_user_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Cutover: everyone who could open both apps before this table existed keeps
-- doing so. Site admins get every app by role, so they need no rows.
INSERT INTO "app_access" ("user_id", "app")
SELECT "user"."id", "apps"."app"
FROM "user"
CROSS JOIN (VALUES ('system-manager'::"app_slug"), ('finance'::"app_slug")) AS "apps"("app")
WHERE NOT ('admin' = ANY (string_to_array(replace(lower(coalesce("user"."role", '')), ' ', ''), ',')))
ON CONFLICT DO NOTHING;
