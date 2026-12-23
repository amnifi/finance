ALTER TABLE "backup_config_destinations" RENAME TO "backup_config_connectors";--> statement-breakpoint
ALTER TABLE "destinations" RENAME TO "connectors";--> statement-breakpoint
ALTER TABLE "backup_config_connectors" RENAME COLUMN "destination_id" TO "connector_id";--> statement-breakpoint
ALTER TABLE "backup_copies" RENAME COLUMN "destination_id" TO "connector_id";--> statement-breakpoint
ALTER TABLE "backup_copies" RENAME COLUMN "destination_type" TO "connector_type";--> statement-breakpoint
ALTER TABLE "google_connections" RENAME COLUMN "user_id" TO "created_by";--> statement-breakpoint
ALTER TABLE "backup_config_connectors" DROP CONSTRAINT "backup_config_destinations_backup_config_id_backup_configs_id_fk";
--> statement-breakpoint
ALTER TABLE "backup_config_connectors" DROP CONSTRAINT "backup_config_destinations_destination_id_destinations_id_fk";
--> statement-breakpoint
ALTER TABLE "backup_copies" DROP CONSTRAINT "backup_copies_destination_id_destinations_id_fk";
--> statement-breakpoint
ALTER TABLE "connectors" DROP CONSTRAINT "destinations_user_id_user_id_fk";
--> statement-breakpoint
ALTER TABLE "connectors" DROP CONSTRAINT "destinations_agent_id_agents_id_fk";
--> statement-breakpoint
ALTER TABLE "google_connections" DROP CONSTRAINT "google_connections_user_id_user_id_fk";
--> statement-breakpoint
ALTER TABLE "notification_rules" ALTER COLUMN "event" SET DATA TYPE text;--> statement-breakpoint
--> The enum below is recreated without 'destination_needs_reauth'. Existing
--> rows still hold that value and the column is plain text at this point, so
--> they are rewritten here; without this the cast back at the end fails with
--> `invalid input value for enum notification_event`.
UPDATE "notification_rules" SET "event" = 'connector_needs_reauth' WHERE "event" = 'destination_needs_reauth';--> statement-breakpoint
DROP TYPE "public"."notification_event";--> statement-breakpoint
CREATE TYPE "public"."notification_event" AS ENUM('backup_failed', 'schedule_missed', 'agent_offline', 'connector_needs_reauth', 'disk_over_90');--> statement-breakpoint
ALTER TABLE "notification_rules" ALTER COLUMN "event" SET DATA TYPE "public"."notification_event" USING "event"::"public"."notification_event";--> statement-breakpoint
DROP INDEX "backup_config_destinations_dest_path_idx";--> statement-breakpoint
DROP INDEX "backup_copies_backup_dest_idx";--> statement-breakpoint
DROP INDEX "backup_copies_destination_id_idx";--> statement-breakpoint
DROP INDEX "destinations_user_id_idx";--> statement-breakpoint
DROP INDEX "destinations_agent_id_idx";--> statement-breakpoint
DROP INDEX "destinations_agent_local_path_idx";--> statement-breakpoint
DROP INDEX "google_connections_user_id_idx";--> statement-breakpoint
DROP INDEX "google_connections_user_email_idx";--> statement-breakpoint
ALTER TABLE "backup_config_connectors" DROP CONSTRAINT "backup_config_destinations_backup_config_id_destination_id_pk";--> statement-breakpoint
ALTER TABLE "backup_config_connectors" ADD CONSTRAINT "backup_config_connectors_backup_config_id_connector_id_pk" PRIMARY KEY("backup_config_id","connector_id");--> statement-breakpoint
ALTER TABLE "backup_config_connectors" ADD CONSTRAINT "backup_config_connectors_backup_config_id_backup_configs_id_fk" FOREIGN KEY ("backup_config_id") REFERENCES "public"."backup_configs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_config_connectors" ADD CONSTRAINT "backup_config_connectors_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_copies" ADD CONSTRAINT "backup_copies_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "google_connections" ADD CONSTRAINT "google_connections_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "backup_config_connectors_connector_path_idx" ON "backup_config_connectors" USING btree ("connector_id","path");--> statement-breakpoint
CREATE UNIQUE INDEX "backup_copies_backup_connector_idx" ON "backup_copies" USING btree ("backup_id","connector_id");--> statement-breakpoint
CREATE INDEX "backup_copies_connector_id_idx" ON "backup_copies" USING btree ("connector_id");--> statement-breakpoint
CREATE INDEX "connectors_user_id_idx" ON "connectors" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "connectors_agent_id_idx" ON "connectors" USING btree ("agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "connectors_agent_local_path_idx" ON "connectors" USING btree ("agent_id",("config"->>'path')) WHERE "connectors"."type" = 'local';--> statement-breakpoint
CREATE INDEX "google_connections_user_id_idx" ON "google_connections" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "google_connections_user_email_idx" ON "google_connections" USING btree ("created_by","google_account_email");