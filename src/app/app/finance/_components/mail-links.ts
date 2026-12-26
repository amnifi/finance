import type { Route } from "next";
export const MAIL_HREF = "/app/finance/automation" as Route;
export const RULES_HREF = "/app/finance/automation/rules" as Route;
export const NEW_RULE_HREF = "/app/finance/automation/rules/new" as Route;
export const STATEMENTS_HREF = "/app/finance/automation/statements" as Route;
export const NEW_STATEMENT_RULE_HREF =
  "/app/finance/automation/statements/rules/new" as Route;
export const SECRETS_HREF = "/app/finance/automation/secrets" as Route;
export const HISTORY_HREF = "/app/finance/automation/history" as Route;
export const PROBLEMS_HREF =
  "/app/finance/automation/history?show=problems" as Route;

export function ruleHref(id: string): Route {
  return `/app/finance/automation/rules/${encodeURIComponent(id)}` as Route;
}

export function statementHref(id: string): Route {
  return `${STATEMENTS_HREF}/${encodeURIComponent(id)}` as Route;
}

export function statementRuleHref(id: string): Route {
  return `${STATEMENTS_HREF}/rules/${encodeURIComponent(id)}` as Route;
}

export const SETTINGS_HREF = "/app/finance/automation/settings" as Route;
export const STATEMENT_RULES_HREF =
  "/app/finance/automation/settings/statements" as Route;
export const IMPORTS_HREF = "/app/finance/automation/imports" as Route;
export const SETUP_HREF = "/app/finance/automation/setup" as Route;
