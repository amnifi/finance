ALTER TABLE "finance_transactions" ADD COLUMN "merged_into" text;
--> statement-breakpoint
UPDATE "finance_transactions" SET "merged_into" = substring("notes" from '^Folded into payment (\S+?)[ .(]') WHERE "notes" LIKE 'Folded into payment %' AND "merged_into" IS NULL;
