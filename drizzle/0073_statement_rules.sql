ALTER TABLE "finance_statement_sources" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "finance_statement_sources" ADD COLUMN "conditions" jsonb;--> statement-breakpoint
-- The same search as before: the sender, and each subject word on its own.
UPDATE "finance_statement_sources" SET
	"name" = left(concat_ws(' · ', "sender", nullif(btrim("subject_words"), '')), 60),
	"conditions" = jsonb_build_object(
		'combinator', 'and',
		'conditions', jsonb_build_array(jsonb_build_object('field', 'from', 'value', "sender")) || coalesce(
			(
				SELECT jsonb_agg(jsonb_build_object('field', 'subject', 'value', w.word) ORDER BY w.n)
				FROM regexp_split_to_table(btrim("subject_words"), '\s+') WITH ORDINALITY AS w(word, n)
				WHERE w.word <> ''
			),
			'[]'::jsonb
		)
	);--> statement-breakpoint
ALTER TABLE "finance_statement_sources" ALTER COLUMN "name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_statement_sources" ALTER COLUMN "conditions" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_statement_sources" DROP COLUMN "sender";--> statement-breakpoint
ALTER TABLE "finance_statement_sources" DROP COLUMN "subject_words";
