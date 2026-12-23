-- A cycle's bounds become moments rather than days, so salary-day spending
-- before the morning's settlement stays in the old cycle. A start day becomes
-- midnight that day in India; a cycle may also be given its own end.
ALTER TABLE "finance_settlements" ALTER COLUMN "period_start" SET DATA TYPE timestamp with time zone USING ("period_start"::timestamp AT TIME ZONE 'Asia/Kolkata');--> statement-breakpoint
ALTER TABLE "finance_settlements" ADD COLUMN "period_end" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "finance_settlements" ADD CONSTRAINT "finance_settlements_period_order" CHECK ("finance_settlements"."period_end" is null or "finance_settlements"."period_end" > "finance_settlements"."period_start");
