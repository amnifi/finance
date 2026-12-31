/** One field of a proposed change, in words, for its approval card. */
export type PendingDetail = { label: string; value: string };

/** A change the assistant proposed, waiting for the owner's approval. */
export type AssistantPendingCall = {
  id: string;
  title: string;
  destructive: boolean;
  details: PendingDetail[];
};

/**
 * The assistant's tools that only read, so run without asking. Kept here,
 * apart from the tools themselves, so the chat page can tell a look-up from
 * a change without loading server code; a test keeps the two in step.
 */
export const READ_TOOL_NAMES: readonly string[] = [
  "list_accounts",
  "list_card_bills",
  "get_alert_settings",
  "list_categories",
  "search_transactions",
  "spending_by_category",
  "get_settlement",
  "find_bank_alerts",
  "browse_settlement_transactions",
  "get_insights",
  "spending_by_scope",
  "list_dashboards",
  "list_recurring_bills",
  "list_settlement_templates",
  "get_automation_summary",
  "get_statement_coverage",
  "list_mail_queries",
  "list_mail_sync_runs",
  "list_failed_mail",
  "list_secrets",
  "list_statement_sources",
  "list_statements",
  "get_statement",
  "suggest_statement_fixes",
  // The family tools (lib/family/tools) that only read.
  "get_family",
  "list_family_invitations",
  "list_family_transactions",
  "family_spending",
  "list_shared_accounts",
  "list_pending_family_spends",
  "list_spendable_accounts",
  "admin_list_families",
  "admin_list_user_apps",
  "admin_get_signup",
  "admin_get_ai_settings",
  "admin_list_ai_models",
  "admin_test_ai_connection",
];

/** What a change the owner turned down reports back to the model. */
export const DECLINED_RESULT = "The owner declined this, so it did not run.";
/** What a change left waiting when the owner wrote again reports back. */
export const SKIPPED_RESULT =
  "Not approved: the owner sent a new message instead. Treat it as not done unless a later lookup shows otherwise.";
/**
 * What an approved change reports when the run that held it stopped before
 * recording its result: it may or may not have happened.
 */
export const INTERRUPTED_RESULT =
  "Outcome unknown: the owner approved this, but the run stopped before recording whether it went through. Look the records up before doing it again.";
