ALTER TABLE "agents" ADD COLUMN "previous_token_prefix" text;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "previous_token_hash" text;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "previous_token_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "rotation_requested_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "agents_previous_token_prefix_idx" ON "agents" USING btree ("previous_token_prefix");