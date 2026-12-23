-- When the owner last set aside the uncategorised nudge: only transactions
-- added after it count towards the nudge again.
ALTER TABLE "finance_preferences" ADD COLUMN "uncategorised_dismissed_at" timestamp with time zone;
