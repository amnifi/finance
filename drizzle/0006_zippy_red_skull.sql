CREATE TYPE "public"."backup_copy_status" AS ENUM('pending', 'uploading', 'completed', 'failed', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."backup_status" AS ENUM('queued', 'running', 'completed', 'partial', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "backup_config_destinations" (
	"backup_config_id" text NOT NULL,
	"destination_id" text NOT NULL,
	"path" text,
	"position" integer DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"retention" jsonb,
	"remote_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "backup_config_destinations_backup_config_id_destination_id_pk" PRIMARY KEY("backup_config_id","destination_id")
);
--> statement-breakpoint
CREATE TABLE "backup_configs" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"name" text NOT NULL,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"docker_volumes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"databases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"consistency_mode" text DEFAULT 'live' NOT NULL,
	"stop_containers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"retention" jsonb,
	"data_key_wrapped" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "backup_copies" (
	"id" text PRIMARY KEY NOT NULL,
	"backup_id" text NOT NULL,
	"destination_id" text,
	"destination_type" text NOT NULL,
	"path" text,
	"object_ref" text,
	"remote_checksum" text,
	"checksum_verified" boolean DEFAULT false NOT NULL,
	"status" "backup_copy_status" DEFAULT 'pending' NOT NULL,
	"error" text,
	"bytes_uploaded" bigint,
	"upload_url_encrypted" text,
	"upload_expires_at" timestamp with time zone,
	"upload_attempts" integer DEFAULT 0 NOT NULL,
	"retention_class" text,
	"expires_at" timestamp with time zone,
	"pruned_at" timestamp with time zone,
	"prune_error" text,
	"prune_attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "backups" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"backup_config_id" text NOT NULL,
	"job_id" text NOT NULL,
	"status" "backup_status" DEFAULT 'queued' NOT NULL,
	"filename" text NOT NULL,
	"size" bigint,
	"sha256" text,
	"wrapped_data_key" text NOT NULL,
	"manifest" jsonb,
	"consistency" jsonb,
	"error" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"pruned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "destinations" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" text,
	"type" text NOT NULL,
	"name" text NOT NULL,
	"config" jsonb NOT NULL,
	"credentials_encrypted" text,
	"status" text,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "mounts" jsonb;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "allowed_job_types" jsonb;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "allowed_source_roots" jsonb;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "allowed_destination_roots" jsonb;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "progress_detail" jsonb;--> statement-breakpoint
ALTER TABLE "backup_config_destinations" ADD CONSTRAINT "backup_config_destinations_backup_config_id_backup_configs_id_fk" FOREIGN KEY ("backup_config_id") REFERENCES "public"."backup_configs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_config_destinations" ADD CONSTRAINT "backup_config_destinations_destination_id_destinations_id_fk" FOREIGN KEY ("destination_id") REFERENCES "public"."destinations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_configs" ADD CONSTRAINT "backup_configs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_configs" ADD CONSTRAINT "backup_configs_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_copies" ADD CONSTRAINT "backup_copies_backup_id_backups_id_fk" FOREIGN KEY ("backup_id") REFERENCES "public"."backups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_copies" ADD CONSTRAINT "backup_copies_destination_id_destinations_id_fk" FOREIGN KEY ("destination_id") REFERENCES "public"."destinations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backups" ADD CONSTRAINT "backups_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backups" ADD CONSTRAINT "backups_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backups" ADD CONSTRAINT "backups_backup_config_id_backup_configs_id_fk" FOREIGN KEY ("backup_config_id") REFERENCES "public"."backup_configs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backups" ADD CONSTRAINT "backups_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "destinations" ADD CONSTRAINT "destinations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "destinations" ADD CONSTRAINT "destinations_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "backup_config_destinations_dest_path_idx" ON "backup_config_destinations" USING btree ("destination_id","path");--> statement-breakpoint
CREATE INDEX "backup_configs_user_id_idx" ON "backup_configs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "backup_configs_agent_id_idx" ON "backup_configs" USING btree ("agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "backup_copies_backup_dest_idx" ON "backup_copies" USING btree ("backup_id","destination_id");--> statement-breakpoint
CREATE INDEX "backup_copies_destination_id_idx" ON "backup_copies" USING btree ("destination_id");--> statement-breakpoint
CREATE INDEX "backups_user_id_idx" ON "backups" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "backups_agent_id_idx" ON "backups" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "backups_config_created_idx" ON "backups" USING btree ("backup_config_id","created_at");--> statement-breakpoint
CREATE INDEX "backups_job_id_idx" ON "backups" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "destinations_user_id_idx" ON "destinations" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "destinations_agent_id_idx" ON "destinations" USING btree ("agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "destinations_agent_local_path_idx" ON "destinations" USING btree ("agent_id",("config"->>'path')) WHERE "destinations"."type" = 'local';