-- Removes System Manager: the agent, job, metric and backup tables, its
-- enums, its notification events and app grants, and server-local
-- connectors. Global Drive and S3 connectors stay: finance bills use them.
--
-- Order matters. Rows that would not fit the narrowed enums are deleted
-- before each cast, and connectors lose their agent link before the agents
-- table goes, so nothing below depends on what CASCADE already removed.

-- Server-local connectors belonged to one agent; bills never use them.
DELETE FROM "connectors" WHERE "scope" = 'server' OR "type" = 'local';--> statement-breakpoint
DROP INDEX IF EXISTS "connectors_agent_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "connectors_agent_local_path_idx";--> statement-breakpoint
ALTER TABLE "connectors" DROP CONSTRAINT IF EXISTS "connectors_agent_id_agents_id_fk";--> statement-breakpoint
ALTER TABLE "connectors" DROP COLUMN "agent_id";--> statement-breakpoint

DROP TABLE "backup_copies" CASCADE;--> statement-breakpoint
DROP TABLE "backup_config_connectors" CASCADE;--> statement-breakpoint
DROP TABLE "schedules" CASCADE;--> statement-breakpoint
DROP TABLE "backups" CASCADE;--> statement-breakpoint
DROP TABLE "backup_configs" CASCADE;--> statement-breakpoint
DROP TABLE "job_events" CASCADE;--> statement-breakpoint
DROP TABLE "jobs" CASCADE;--> statement-breakpoint
DROP TABLE "agent_metrics" CASCADE;--> statement-breakpoint
DROP TABLE "agent_enrollment_tokens" CASCADE;--> statement-breakpoint
DROP TABLE "agents" CASCADE;--> statement-breakpoint
DROP TYPE "public"."job_status";--> statement-breakpoint
DROP TYPE "public"."metric_resolution";--> statement-breakpoint
DROP TYPE "public"."backup_copy_status";--> statement-breakpoint
DROP TYPE "public"."backup_status";--> statement-breakpoint

-- Finance is the only app left. Postgres cannot drop an enum value in
-- place, so the type is rebuilt around the rows that remain.
DELETE FROM "app_access" WHERE "app" <> 'finance';--> statement-breakpoint
ALTER TABLE "app_access" ALTER COLUMN "app" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."app_slug";--> statement-breakpoint
CREATE TYPE "public"."app_slug" AS ENUM('finance');--> statement-breakpoint
ALTER TABLE "app_access" ALTER COLUMN "app" SET DATA TYPE "public"."app_slug" USING "app"::"public"."app_slug";--> statement-breakpoint

-- Backup, schedule, agent and disk alerts. Deleting a rule cascades to its
-- notification_sends and notification_queue rows; the queue delete covers
-- anything queued without one.
DELETE FROM "notification_queue" WHERE "event" IN ('backup_failed', 'schedule_missed', 'agent_offline', 'disk_over_90');--> statement-breakpoint
DELETE FROM "notification_rules" WHERE "event" IN ('backup_failed', 'schedule_missed', 'agent_offline', 'disk_over_90');--> statement-breakpoint
ALTER TABLE "notification_queue" ALTER COLUMN "event" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "notification_rules" ALTER COLUMN "event" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."notification_event";--> statement-breakpoint
CREATE TYPE "public"."notification_event" AS ENUM('connector_needs_reauth', 'finance_budget', 'finance_large_spend', 'finance_fee', 'finance_card_due');--> statement-breakpoint
ALTER TABLE "notification_queue" ALTER COLUMN "event" SET DATA TYPE "public"."notification_event" USING "event"::"public"."notification_event";--> statement-breakpoint
ALTER TABLE "notification_rules" ALTER COLUMN "event" SET DATA TYPE "public"."notification_event" USING "event"::"public"."notification_event";
