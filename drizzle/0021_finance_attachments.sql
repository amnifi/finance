--> Bills attached to finance transactions, and install-wide admin settings.
CREATE TABLE "finance_attachment_copies" (
	"attachment_id" text NOT NULL,
	"connector_id" text NOT NULL,
	"object_ref" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_attachment_copies_attachment_id_connector_id_pk" PRIMARY KEY("attachment_id","connector_id")
);
--> statement-breakpoint
CREATE TABLE "finance_attachments" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"transaction_id" text,
	"file_name" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"uploaded_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "finance_attachment_copies" ADD CONSTRAINT "finance_attachment_copies_attachment_id_finance_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."finance_attachments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_attachment_copies" ADD CONSTRAINT "finance_attachment_copies_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_attachments" ADD CONSTRAINT "finance_attachments_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_attachments" ADD CONSTRAINT "finance_attachments_transaction_id_finance_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."finance_transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_attachments" ADD CONSTRAINT "finance_attachments_uploaded_by_user_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "app_settings_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_attachment_copies_connector_id_idx" ON "finance_attachment_copies" USING btree ("connector_id");--> statement-breakpoint
CREATE INDEX "finance_attachments_transaction_id_idx" ON "finance_attachments" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "finance_attachments_user_created_idx" ON "finance_attachments" USING btree ("user_id","created_at");