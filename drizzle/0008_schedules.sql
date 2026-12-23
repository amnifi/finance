CREATE TABLE "schedules" (
	"id" text PRIMARY KEY NOT NULL,
	"backup_config_id" text NOT NULL,
	"cron" text NOT NULL,
	"timezone" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"next_run_at" timestamp with time zone NOT NULL,
	"last_run_at" timestamp with time zone,
	"last_outcome" text,
	"catchup_window_seconds" integer DEFAULT 21600 NOT NULL,
	"jitter_seconds" integer DEFAULT 300 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "schedules_backup_config_id_unique" UNIQUE("backup_config_id")
);
--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_backup_config_id_backup_configs_id_fk" FOREIGN KEY ("backup_config_id") REFERENCES "public"."backup_configs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "schedules_enabled_next_run_idx" ON "schedules" USING btree ("enabled","next_run_at");