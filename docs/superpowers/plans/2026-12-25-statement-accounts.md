# Statement accounts (part 1) Implementation Plan

> **For agentic workers:** use superpowers:executing-plans. Parts 2 to 4 of the
> spec get their own plans.

**Goal:** a PDF holding several accounts is read as one statement per account.

**Architecture:** a pure splitter turns the PDF's lines into sections. The first
section keeps the row the mail made; reading it adds a row per further section.
Rows of one file differ by `section`.

**Tech Stack:** TypeScript, Drizzle, vitest.

**Spec:** `docs/superpowers/specs/2026-12-25-statement-accounts-and-fixes-design.md`

## Global Constraints

- Code proves, in doubt refuse. No real statement, name or number in the repo.
- `pnpm` only; tests: `flock /tmp/finance-test.lock pnpm test <files>`.
- Every screen action is also an assistant/MCP tool.

## Review Focus

- A letter or closing page naming another account must not take rows away unseen.
- Reading the first section twice must not add its siblings twice.
- The same file in two mailboxes must stay one set of statements.
- A section with rows that can't be read must never pass as empty.
- Another section's account number in a narration must stay hidden.

### Task 1: the splitter

`src/lib/finance/statement-sections.ts`, `statement-sections.test.ts`;
`statementTable(lines, owner, others: string[] = [])` in `statement-text.ts`.

- `statementSections(lines: PdfLine[]): StatementSection[]` where
  `StatementSection = { lines: PdfLine[]; last4: string | null; label: string | null; others: string[] }`
- `quietStatement(lines: PdfLine[]): Statement | null`
- [ ] Failing tests, code, passing tests, commit

### Task 2: one row per account

`finance_statements.section` (integer, default 0), `account_hint` (text), status
`skipped`; both unique keys take in `section`. Migration 0069. `read()` and
`claimFile()` in `statement-importer.ts`.

- [ ] Failing database tests (two rows, own accounts, hint, no doubles, second
      mailbox, skipped again), code, passing tests, commit

### Task 3: skip, on screen and in the tools

`skipStatement(id: string): Promise<ActionResult>`, tool `skip_statement`,
`accountHint` in lists, "Add account" and "Skip" on the statement page.

- [ ] Failing tests, code, passing tests, type check, lint, commit
