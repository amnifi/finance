ALTER TABLE "schedules" ALTER COLUMN "cron" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "one_shot" boolean DEFAULT false NOT NULL;