CREATE TYPE "public"."connector_scope" AS ENUM('global', 'server');--> statement-breakpoint
ALTER TABLE "google_connections" DROP CONSTRAINT "google_connections_created_by_user_id_fk";
--> statement-breakpoint
DROP INDEX "google_connections_user_id_idx";--> statement-breakpoint
DROP INDEX "google_connections_user_email_idx";--> statement-breakpoint
ALTER TABLE "connectors" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "google_connections" ALTER COLUMN "created_by" DROP NOT NULL;--> statement-breakpoint
--> `scope` is NOT NULL in the schema but is added nullable here: the table
--> already has rows, and a NOT NULL column with no default cannot be added to
--> one. It is backfilled below, then constrained.
ALTER TABLE "connectors" ADD COLUMN "scope" "connector_scope";--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "created_by" text;--> statement-breakpoint
--> The ownership change itself. Every existing connector was owned by one
--> account; from here a cloud connector belongs to the install instead, so its
--> former owner is preserved as the author and `user_id` is cleared. A `local`
--> connector writes to one host's disk and stays with its account.
UPDATE "connectors" SET "created_by" = "user_id";--> statement-breakpoint
UPDATE "connectors" SET "scope" = CASE WHEN "type" = 'local' THEN 'server'::"public"."connector_scope" ELSE 'global'::"public"."connector_scope" END;--> statement-breakpoint
UPDATE "connectors" SET "user_id" = NULL WHERE "scope" = 'global';--> statement-breakpoint
ALTER TABLE "connectors" ALTER COLUMN "scope" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "google_connections" ADD CONSTRAINT "google_connections_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connectors_scope_idx" ON "connectors" USING btree ("scope");--> statement-breakpoint
CREATE INDEX "google_connections_created_by_idx" ON "google_connections" USING btree ("created_by");--> statement-breakpoint
--> Connections are site-wide from here, so a Google account identifies one
--> connection for the whole install. If two accounts had each connected the
--> same Google account while connections were per-account, this index fails
--> and the duplicate has to be removed by hand first — deciding which of two
--> refresh tokens to keep is not a migration's call to make.
CREATE UNIQUE INDEX "google_connections_email_idx" ON "google_connections" USING btree ("google_account_email");
