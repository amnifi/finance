ALTER TABLE "agents" ADD COLUMN "uninstall_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "uninstalled_at" timestamp with time zone;