CREATE TABLE "finance_check_adjustments" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"transaction_id" text NOT NULL,
	"check_id" text,
	"amount" bigint NOT NULL,
	"removed_check" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undone_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "finance_check_adjustments" ADD CONSTRAINT "finance_check_adjustments_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_check_adjustments" ADD CONSTRAINT "finance_check_adjustments_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_check_adjustments_transaction_idx" ON "finance_check_adjustments" USING btree ("user_id","transaction_id");--> statement-breakpoint
CREATE INDEX "finance_check_adjustments_check_idx" ON "finance_check_adjustments" USING btree ("user_id","check_id");