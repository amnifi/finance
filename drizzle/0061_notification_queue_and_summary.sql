CREATE TABLE "notification_queue" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"rule_id" text NOT NULL,
	"event" "notification_event" NOT NULL,
	"dedupe_key" text NOT NULL,
	"to_email" text NOT NULL,
	"urgent" boolean NOT NULL,
	"subject" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "finance_preferences" ADD COLUMN "summary_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_preferences" ADD COLUMN "summary_time" text DEFAULT '20:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_preferences" ADD COLUMN "summary_last_day" text;--> statement-breakpoint
ALTER TABLE "notification_queue" ADD CONSTRAINT "notification_queue_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_queue" ADD CONSTRAINT "notification_queue_rule_id_notification_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."notification_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_queue_pending_idx" ON "notification_queue" USING btree ("user_id","urgent","sent_at");