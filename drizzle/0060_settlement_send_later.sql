CREATE TABLE "finance_settlement_item_sends" (
	"item_id" text NOT NULL,
	"transaction_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_settlement_item_sends_item_id_transaction_id_pk" PRIMARY KEY("item_id","transaction_id")
);
--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD COLUMN "send_later" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD COLUMN "dismissed_matches" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_settlement_template_items" ADD COLUMN "send_later" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_settlement_item_sends" ADD CONSTRAINT "finance_settlement_item_sends_item_id_finance_settlement_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."finance_settlement_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlement_item_sends" ADD CONSTRAINT "finance_settlement_item_sends_transaction_id_finance_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."finance_transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settlement_item_sends" ADD CONSTRAINT "finance_settlement_item_sends_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_settlement_item_sends_transaction_idx" ON "finance_settlement_item_sends" USING btree ("transaction_id");--> statement-breakpoint
ALTER TABLE "finance_settlement_items" ADD CONSTRAINT "finance_settlement_items_send_later_shape" CHECK (("finance_settlement_items"."send_later" or "finance_settlement_items"."sent_at" is null) and (not "finance_settlement_items"."send_later" or ("finance_settlement_items"."section" = 'bills' and "finance_settlement_items"."type" = 'transfer')));