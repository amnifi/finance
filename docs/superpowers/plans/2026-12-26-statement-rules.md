# Statement Rules Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Choose statement mail with the Mail › Rules condition builder.

**Architecture:** `finance_statement_sources` stores `name` and `conditions` (the `AiMailCondition` tree mail rules store) in place of `sender` and `subject_words`. One module, `statement-rule.ts`, decides what a rule may hold, whom it trusts and what it searches; the action, importer, file reader and page all use it.

**Tech Stack:** Next.js, Drizzle/Postgres, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-26-statement-rules-design.md`

## Global Constraints

- `pnpm` only. Mobile-first at 375px, 44px touch targets.
- UI and tools change together; writes go through `saveStatementSource`.
- No browser testing without asking.

## Review Focus

- OR at the top of a rule must not escape the PDF filter or time window.
- A raw query such as `a) OR (b` must be refused.
- From `co.in` beside a good domain must be refused, not ignored.
- A converted sender with two subject words must search as before (words, not a phrase).
- Toggling a rule must not touch its conditions.

### Task 1: Rule logic, storage, importer and action

**Files:** Create `src/lib/finance/statement-rule.ts` + `.test.ts`, `drizzle/0073_statement_rules.sql`; modify `schema/finance.ts`, `statement-importer.ts`, `statement-file.ts`, `statement-queries.ts`, `secrets.ts`, `mail/statement-actions.ts` and their tests.

**Produces:** `parseStatementRule(input: unknown): { ok: true; group: MailGroup } | { ok: false; error: string }`; `statementSenders(conditions: unknown): string[]`; `statementSearch(group: MailGroup): string` = `(<query>) has:attachment filename:pdf`; `saveStatementSource({ id?, name?, conditions?, accountId?, secretId?, enabled? })`; views carry `name`, `conditions`, and `ruleName` where a statement named its `sender`.

- [ ] Write `statement-rule.test.ts` covering every Review Focus line; see it fail
- [ ] Implement the module; see it pass
- [ ] Schema, migration with backfill; convert one old row in a scratch database and compare
- [ ] Importer, file reader, queries, secrets, action; update their tests; see them pass

### Task 2: Assistant and MCP tools

**Files:** `statement-tools.ts`, `statement-tools-db.test.ts`, `mcp/route.ts`, `assistant-actions.ts`.

- [ ] Tests: list returns name, conditions and description; save adds with conditions, keeps what isn't passed, refuses a rule with no trusted From
- [ ] Update schemas, descriptions, `systemPrompt()` and `instructions()` together

### Task 3: Screens

**Files:** Create `statement-rule-editor.tsx`, `mail-rule-parts.tsx` (Step, Ask, Advanced moved from the mail rule editor), `statements/rules/[ruleId]/{page,loading}.tsx`; modify `statement-sources.tsx`, `statement-view.ts`, `mail-tabs.tsx`, copy that says "sender".

- [ ] Test `sourceChanges` with name and conditions
- [ ] Build the page and list; type check, lint, build, all tests
