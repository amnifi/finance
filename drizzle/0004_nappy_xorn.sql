ALTER TABLE "agents" ADD COLUMN "remote_linked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "remote_capabilities" jsonb;