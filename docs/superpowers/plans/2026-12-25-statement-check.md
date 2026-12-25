# Statement Check and Secrets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Read password-protected PDF statements from Gmail and compare every line with the recorded transactions, using reusable encrypted secrets.

**Architecture:** Pure modules open, redact, verify and match; one orchestrator joins them to Gmail, the AI and Postgres, and runs only in the worker on the existing mail queue. Pages and tools share the same server actions.

**Tech Stack:** Next.js 16, Drizzle/Postgres, BullMQ, `unpdf` 3.1 (new), Vitest, the existing `chat()` and `secretbox`.

**Spec:** `docs/superpowers/specs/2026-12-25-statement-check-design.md`

## Global Constraints

- `pnpm` only. Read the relevant guide in `node_modules/next/dist/docs/` before writing Next.js code.
- Amounts are minor units inside the app and rupees in tools. Dates are IST.
- No secret value in a return type, log, audit entry, error, job payload or prompt.
- Max 10 MB and 100 pages. Matching window 3 days. Foreign-currency tolerance 5%.
- Statement transactions are always `needs_review`. Nothing calls `changeStatus`.
- Mobile first: works at 375px, touch targets 44px (`pointer-coarse:min-h-11`).
- Fixtures use made-up data. Never commit a real statement.
- Do not open a browser without asking the owner. Commit only if the owner has agreed to commits.
- Before each commit: `pnpm lint && pnpm exec tsc --noEmit`. DB tests need `pnpm db:up`.

## Review Focus

1. A statement older than the account: its lines are not added again (Task 5).
2. Two equal payments on one day with one recorded: exactly one is missing when a reference tells them apart, otherwise both are unclear (Task 5).
3. A card payment recorded from the bank side: matches the card's credit, not added as income (Task 5).
4. The job is retried half way, or the same PDF reaches two mailboxes: no second set of transactions (Task 6).
5. A bank changes its password format: the statement asks for a password, and replacing the secret lets it be read again (Task 6).

## Files

| File (under `src/lib/finance/` unless given) | Job |
| --- | --- |
| `secrets.ts` | Store, list and open secrets |
| `statement-pdf.ts` | PDF bytes to positioned lines |
| `statement-text.ts` | Find the account, cut and redact the text |
| `statement-extract.ts` | Ask the AI; validate and verify its answer |
| `statement-match.ts` | Pure comparison rules |
| `statement-importer.ts` | Orchestration and writes |
| `statement-queries.ts` | Reads for pages and tools |
| `statement-tools.ts` | Assistant and MCP tools |
| `src/app/app/finance/mail/statement-actions.ts` | All writes a person can make |

---

### Task 1: Tables and secret storage

**Files:** Modify `src/lib/db/schema/finance.ts`, `src/lib/ids.ts`. Create `secrets.ts`, `secrets-db.test.ts`, and a generated migration.

**Interfaces, produces:**
- `financeSecrets`: `id, userId, name, valueEncrypted, lastUsedAt, createdAt, updatedAt`; unique `(userId, name)`.
- `financeStatementSources`: `id, userId, sender, subjectWords (null), accountId (null = find it; cascade), secretId (null; on delete no action), enabled (true), createdAt, updatedAt`.
- `financeStatements`: `id, userId, sourceId (set null), mailboxId (set null), gmailMessageId, partId, fileName, fileHash (null), receivedAt, accountId (null; cascade), status, error, periodStart, periodEnd, opening, closing, checkedAt, createdAt`; unique `(userId, gmailMessageId, partId)` and unique `(userId, fileHash)` where not null.
- `finance_statement_status`: `reading, needs_password, needs_account, unreadable, not_balanced, duplicate, failed, checked`. A `duplicate` row keeps `fileHash` null and is hidden from lists.
- `financeStatementLines`: `id, statementId (cascade), userId, position, day, description, reference, direction, amount, balanceAfter, outcome, transactionId (set null)`; unique `(statementId, position)`.
- `finance_statement_line_outcome`: `matched, added, unclear, before_tracking, dismissed`.
- `financeTransactionSourceEnum` gains `"statement"`.
- `newFinanceSecretId` (`fsc`), `newFinanceStatementSourceId` (`fss`), `newFinanceStatementId` (`fsm`), `newFinanceStatementLineId` (`fsn`).
- `type SecretView = { id: string; name: string; lastUsedAt: Date | null; usedBy: { id: string; sender: string }[] }`
- `listSecrets(ownerId): Promise<SecretView[]>`
- `createSecret(ownerId, { name, value }): Promise<{ id: string }>`
- `updateSecret(ownerId, id, { name?, value? }): Promise<boolean>`
- `deleteSecret(ownerId, id): Promise<{ deleted: boolean; usedBy: string[] }>`
- `openSecret(ownerId, id): Promise<string | null>`: sets `lastUsedAt`; null when gone or undecryptable.

- [ ] **Step 1: Write failing tests** in `secrets-db.test.ts`, setting `process.env.GOOGLE_TOKEN_ENCRYPTION_KEY` to 32 random bytes in base64:

```ts
it("stores ciphertext and opens it for its owner only", async () => {
  const { id } = await createSecret(owner, { name: "HDFC", value: " Pa ss1 " });
  const [row] = await db.select().from(financeSecrets);
  expect(row.valueEncrypted).not.toContain("Pa ss1");
  expect(await openSecret(owner, id)).toBe(" Pa ss1 "); // never trimmed
  expect(await openSecret(stranger, id)).toBeNull();
  expect(JSON.stringify(await listSecrets(owner))).not.toMatch(/Pa ss1|valueEncrypted/);
});
it("refuses to delete a secret in use and names the senders", async () => {
  expect(await deleteSecret(owner, usedId)).toEqual({ deleted: false, usedBy: ["hdfcbank.net"] });
});
it("still lets the owner's user row be deleted", async () => {
  await expect(db.delete(user).where(eq(user.id, owner))).resolves.toBeDefined();
});
```

- [ ] **Step 2:** `pnpm test src/lib/finance/secrets-db.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Add the schema and ids. Run `pnpm drizzle-kit generate --name finance_statements`; read the SQL and confirm it only adds.
- [ ] **Step 4:** Implement `secrets.ts` with `encryptString`/`decryptString`.
- [ ] **Step 5:** Run the test. Expected: PASS.
- [ ] **Step 6:** Commit `feat: store reusable encrypted secrets for finance`.

### Task 2: Open a locked PDF

**Files:** Modify `package.json` (`pnpm add unpdf`), `src/lib/google/gmail.ts`. Create `statement-pdf.ts`, `statement-pdf.test.ts`, `test/fixtures/statements/{bank-aes256,bank-rc4,card-aes128,image-only}.pdf`.

**Interfaces, produces:**
- `type PdfLine = { page: number; text: string }`: columns kept apart by spaces in proportion to x position.
- `type PdfRead = { ok: true; lines: PdfLine[] } | { ok: false; reason: "password_needed" | "password_wrong" | "no_text" | "too_large" | "unreadable" }`
- `readPdf(bytes: Uint8Array, password: string | null): Promise<PdfRead>`
- `GmailAttachmentInfo` gains `partId: string` and `attachmentId: string`. `attachmentId` changes between fetches, so only `partId` is stored.
- `getGmailAttachment(accessToken, messageId, attachmentId): Promise<Uint8Array>`

- [ ] **Step 1:** Make the fixtures once with `mupdf` in a throwaway folder outside the repo (`saveToBuffer("encrypt=aes-256,user-password=SAMP0101,owner-password=own")`). Do not add `mupdf` to the project. Bank: opening 10,000.00; 02/12/26 `UPI-SAMPLE STORE` ref 612345678901 out 250.00; 05/12/26 `NEFT SAMPLE EMPLOYER` in 5,000.00; closing 14,750.00; header with name, address and account `50100012341234`, repeated on page 2.
- [ ] **Step 2: Write failing tests:**

```ts
it.each(["bank-aes256", "bank-rc4", "card-aes128"])("opens %s", async (f) => {
  expect((await readPdf(load(f), "SAMP0101")).ok).toBe(true);
});
it("says what is wrong", async () => {
  expect(await readPdf(load("bank-aes256"), null)).toEqual({ ok: false, reason: "password_needed" });
  expect(await readPdf(load("bank-aes256"), "no")).toEqual({ ok: false, reason: "password_wrong" });
  expect(await readPdf(load("image-only"), null)).toEqual({ ok: false, reason: "no_text" });
  expect(await readPdf(new Uint8Array([1, 2]), null)).toEqual({ ok: false, reason: "unreadable" });
});
it("keeps one row on one line, in column order", async () => {
  const read = await readPdf(load("bank-aes256"), "SAMP0101");
  expect(read.ok && read.lines.some((l) =>
    /02\/12\/26\s+UPI-SAMPLE STORE\s+612345678901\s+250\.00\s{2,}9,750\.00/.test(l.text))).toBe(true);
});
```

- [ ] **Step 3:** Run. Expected: FAIL.
- [ ] **Step 4:** Implement with `getDocumentProxy(bytes, { password })`. `PasswordException` code 1 is needed, 2 is wrong. Group items whose baselines are within 2 points. Destroy the document in `finally`. Never log the caught error's input.
- [ ] **Step 5:** Run these and the existing Gmail tests. Expected: PASS.
- [ ] **Step 6:** Commit `feat: read password-protected PDF statements`.

### Task 3: Find the account and redact

**Files:** Create `statement-text.ts`, `statement-text.test.ts`.

**Interfaces:** Consumes `PdfLine`. Produces:
- `findStatementAccount(lines: PdfLine[], accounts: { id: string; last4: string | null }[]): string | null`: the one account whose last four digits end a full or masked number of 8+ characters in the header; null for none or several.
- `statementTable(lines: PdfLine[], owner: { name: string; emails: string[] }): string[]`

`statementTable` keeps the span from the first to the last line holding both a date and an amount, plus column headings and lines naming a period, opening/closing/previous balance, total or amount due. It drops span lines that also appear in the header, then masks as the spec lists with `[hidden]`. Only numbers introduced as an account, card or customer number, or repeating one found in the header, are account numbers; 12-digit UPI references must survive.

- [ ] **Step 1: Write failing tests:**

```ts
expect(findStatementAccount(bank, [{ id: "a", last4: "1234" }, { id: "b", last4: "9999" }])).toBe("a");
expect(findStatementAccount(bank, [{ id: "a", last4: "1234" }, { id: "b", last4: "1234" }])).toBeNull();
const sent = statementTable(bank, { name: "Asha Sample", emails: ["asha@example.com"] }).join("\n");
expect(sent).not.toMatch(/asha|sample street|50100012341234|ABCDE1234F/i);
expect(sent).toContain("612345678901");
expect(sent).toMatch(/Debit\s+Credit\s+Balance/);
expect(sent).toMatch(/closing balance/i);
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat: keep personal details out of statement text`.

### Task 4: Extract and verify

**Files:** Create `statement-extract.ts`, `statement-extract.test.ts`. Modify `ai-limit.ts` (`statement: 120`, counted per AI request).

**Interfaces:** Consumes `string[]` from Task 3. Produces:
- `type StatementLine = { position: number; day: string; description: string; reference: string | null; direction: "debit" | "credit"; amount: number; balanceAfter: number | null }`
- `type Statement = { periodStart: string; periodEnd: string; opening: number; closing: number; lines: StatementLine[] }`: balances are signed; for a card they are what is owed.
- `chunkTable(table: string[], max = 40): string[][]`: breaks only before a line that starts with a date; column headings are repeated in each chunk.
- `extractStatement(ownerId: string, table: string[], kind: "bank" | "card"): Promise<{ ok: true; statement: Statement } | { ok: false; reason: string }>`: lets `AiUnavailableError` through, and throws it for a reached limit.
- `verifyStatement(statement: Statement, kind: "bank" | "card"): string | null`: null when it adds up.

The AI gets numbered lines and answers `{"rows":[{"line":n,"date":"YYYY-MM-DD","description","reference","debit","credit","balance"}],"opening","closing","period_start","period_end"}`. Tell it that dates are day first, wrapped wording belongs to the row above, balance and total lines are not rows, and to use null instead of guessing. Accept an amount only if printed on its cited line. A missing period falls back to the first and last row's day.

- [ ] **Step 1: Write failing tests** with `chat` mocked:

```ts
it("accepts a statement that adds up", () => expect(verifyStatement(bank, "bank")).toBeNull());
it("refuses swapped directions", () =>
  expect(verifyStatement(withFirstRow({ direction: "credit" }), "bank")).toMatch(/add up/));
it("adds card charges and subtracts payments", () => expect(verifyStatement(card, "card")).toBeNull());
it("follows newest-first running balances", () => expect(verifyStatement(reversed(bank), "bank")).toBeNull());
it("refuses an amount not printed on its line", async () =>
  expect(await extractStatement(owner, tableWithout250, "bank")).toMatchObject({ ok: false }));
it("refuses when the closing balance is missing", async () =>
  expect(await extractStatement(owner, noClosing, "bank")).toMatchObject({ ok: false }));
it("never splits a wrapped row", () =>
  expect(chunkTable(wrapped, 3).slice(1).every((c) => startsWithDate(c[1]))).toBe(true));
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Reuse `parseJsonAnswer`, `parseAmount` and `amountsIn`; export the last from `mail-import.ts` if it is private.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat: extract statement lines and check they add up`.

### Task 5: Compare with the books

**Files:** Create `statement-match.ts`, `statement-match.test.ts`.

**Interfaces:** Consumes `StatementLine`. Produces:
- `type BookRow = { id: string; accountId: string | null; settledAccountId: string | null; direction: "debit" | "credit"; amount: number; currency: string; originalCurrency: string | null; day: string; reference: string | null; status: string; balanceCheck: boolean; mergedInto: string | null }`
- `type LineMatch = { position: number; outcome: "matched" | "missing" | "unclear" | "before_tracking"; transactionId: string | null; candidates: string[] }`
- `matchStatement(input: { lines: StatementLine[]; rows: BookRow[]; accountIds: string[]; trackedSince: string; period: { start: string; end: string } }): { lines: LineMatch[]; booksOnly: { id: string; mayBeNext: boolean }[]; balanceCheckInPeriod: boolean }`

A row whose `settledAccountId` is in `accountIds` is a credit on the statement; otherwise its own direction counts. Run the spec's three passes in order and remove used rows after each. In passes 2 and 3, equal counts pair in date order and unequal non-zero counts are unclear. Live rows come first; ignored rows with `mergedInto` null are tried last. `before_tracking` applies only to lines nothing matched. `booksOnly` lists confirmed rows inside the period only.

- [ ] **Step 1: Write failing tests**, one per rule, including:

```ts
it("matches by reference even when days differ by more than 3");
it("finds one of two equal same-day lines missing when one is recorded"); // reference decides; without one, both unclear
it("pairs two equal lines with two equal rows");
it("matches a card credit to a payment made to a pooled card");
it("marks an unmatched line before trackedSince as before_tracking");
it("still matches a line before trackedSince to a backfilled row");
it("treats a USD row within 5% and 3 days as unclear");
it("never matches a balance-check row, and reports it");
it("matches an ignored row rather than calling the line missing");
it("flags books-only rows in the last 3 days as mayBeNext");
```

Each asserts the exact `outcome`, `transactionId` and `candidates`.

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement as a pure function with no database import.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat: compare statement lines with transactions`.

### Task 6: Import in the worker

**Files:** Create `statement-importer.ts`, `import-draft.ts`, `statement-importer-db.test.ts`. Modify `mail-importer.ts`, `mail-automation.ts`, `mail-queue.ts`, `worker/index.ts`.

**Interfaces:** Consumes Tasks 1 to 5. Produces:
- `draftRow(input): typeof financeTransactions.$inferInsert` in `import-draft.ts`: the card-bill classification and row building now inline in `processMessages`, shared by both importers. It takes `source: "gmail" | "statement"`.
- `checkSource(sourceId: string, since: string | null): Promise<void>`: all active mailboxes; null searches `newer_than:5d`; at most 24 statements a run.
- `readStatement(statementId: string): Promise<void>`: fetch, open, extract, verify, compare, write.
- `recheckStatement(ownerId: string, statementId: string): Promise<void>`: compares stored lines again without Gmail or AI. Lines already `added` or `dismissed`, or chosen by the owner, stay.
- `enqueueStatementCheck(sourceId: string, since: string | null)` and `enqueueStatementRead(statementId: string)`: `MAIL_QUEUE` jobs named `statement-check` and `statement-read`, deduplicated by id.

Behaviour the signatures do not fix:
- Each mailbox sync also enqueues a check of its owner's enabled sources, even when alerts found nothing new. `mailboxesToSync` includes owners who only have statement sources. A statement failure never fails an alert sync.
- Require `verifiedFrom` and `senderNamed(verifiedFrom, [source.sender])`.
- Lines and transactions are written in one database transaction that locks the statement row and stops if it is already `checked`. New rows use `onConflictDoNothing`; a reference conflict becomes `matched` to the existing row.
- `needs_password`, `needs_account` and `not_balanced` write no lines. The last failed attempt sets `failed` with a readable reason.
- Audit `finance.statement.checked` with counts only, `actorType: "system"`.

- [ ] **Step 1: Write failing tests** with Gmail and `extractStatement` mocked and real fixture PDFs:

```ts
it("adds a missing line for review and moves no balance");
it("changes nothing when read twice");
it("adds nothing when the same file reaches a second mailbox"); // second row is "duplicate"
it("asks for a password when it is wrong, and reads after the secret is replaced");
it("ignores mail Gmail did not verify");
it("asks for the account when two share the last four digits");
it("writes nothing when the statement does not add up");
it("puts no secret value in errors, audit rows or job data");
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Extract `draftRow` first. Run `pnpm test src/lib/finance/mail-`. Expected: PASS, unchanged.
- [ ] **Step 4:** Implement the importer, queue jobs and worker handlers.
- [ ] **Step 5:** Run the new and mail tests. Expected: PASS.
- [ ] **Step 6:** Commit `feat: check statement emails in the background`.

### Task 7: Actions and reads

**Files:** Create `src/app/app/finance/mail/statement-actions.ts`, `statement-queries.ts`, `statement-actions-db.test.ts`.

**Interfaces, produces** (all return `ActionResult`, call `authorize`, audit, and revalidate `/app/finance`):
- `saveSecret({ id?, name, value? })`, `removeSecret(id)`: value required for a new secret, 1 to 128 characters, never trimmed; name 1 to 60.
- `saveStatementSource({ id?, sender, subjectWords, accountId, secretId, enabled })`, `removeStatementSource(id)`: `sender` must be an address or domain; the account must be a bank account or credit card in INR; every id must be the caller's. Saving an enabled source starts a check.
- `checkOlderStatements({ sourceId, sinceMonth })`: at most 24 months back.
- `retryStatement({ id, accountId?, secretId? })`: a chosen secret is also saved on the source.
- `recheckStatementAction(id)`
- `resolveStatementLine({ lineId, transactionId } | { lineId, action: "add" | "dismiss" })`
- Reads: `listStatementSources(ownerId)`, `listStatements(ownerId, { limit, offset })` with counts, `getStatement(ownerId, id)` with lines, candidates, books-only rows and the balance-check warning, `statementProblems(ownerId)`.

- [ ] **Step 1: Write failing tests:** each action refuses another owner's id; `removeSecret` on a used secret returns `Used by hdfcbank.net. Choose another password there first.`; `resolveStatementLine` refuses a transaction already matched to another line; audit metadata holds no name or value.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat: add statement and secret actions`.

### Task 8: Pages

**Files:** Modify `mail-tabs.tsx`, `mail-overview.tsx`, `mail/page.tsx`, `mail/data.ts`, and places that show a transaction's `source`. Create `mail/statements/page.tsx`, `mail/statements/[statementId]/page.tsx`, `mail/secrets/page.tsx`, and `secrets-list.tsx`, `secret-form.tsx`, `statement-sources.tsx`, `statement-list.tsx`, `statement-detail.tsx` in `_components/`.

**Interfaces:** Consumes Task 7 only.

- [ ] **Step 1:** Tabs in this order: Overview, Rules, Statements, Secrets, History. The row scrolls sideways below `sm`, and the active tab scrolls into view.
- [ ] **Step 2:** Secrets page. The value field is `type="password"` with `autoComplete="new-password"`; editing shows it empty with "Leave empty to keep the current one".
- [ ] **Step 3:** Statements page: senders, "Check older statements", and the list as sketched in the spec. Refresh every 5 seconds only while one is `reading`.
- [ ] **Step 4:** Statement page: unclear lines first with a choice of candidates, then added, books only, matched. Review links to the transactions waiting for review on that account.
- [ ] **Step 5:** Overview lists `statementProblems` using `mail-need-row.tsx`, each with its fix.
- [ ] **Step 6:** `pnpm lint && pnpm exec tsc --noEmit && pnpm build`. Expected: no errors. Ask the owner before any browser check.
- [ ] **Step 7:** Commit `feat: add Statements and Secrets tabs to Mail`.

### Task 9: Assistant, MCP and acceptance

**Files:** Create `statement-tools.ts`, `statement-tools-db.test.ts`. Modify `assistant-tools.ts` (`FINANCE_TOOLS`, `describeCall` names), `assistant-actions.ts` `systemPrompt()`, `src/app/api/mcp/route.ts` `instructions()`, `README.md`.

**Interfaces, produces:**
- Reads: `list_secrets`, `list_statement_sources`, `list_statements`, `get_statement`.
- Writes: `rename_secret`, `delete_secret` (destructive), `save_statement_source`, `delete_statement_source` (destructive), `check_older_statements`, `retry_statement`, `recheck_statement`, `resolve_statement_line`.

- [ ] **Step 1: Write failing tests:**

```ts
expect(Object.keys(findTool("rename_secret")!.input.shape)).toEqual(["id", "name"]);
expect((await runTool("list_secrets", {}, ctx)).content).not.toMatch(/value|SAMP0101/i);
expect(findTool("delete_secret")).toMatchObject({ write: true, destructive: true });
// save_statement_source with only { id, enabled: false } keeps every other field
// get_statement returns rupees, ids and YYYY-MM-DD
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Both instruction texts say a password is entered only in Mail › Secrets, and never to ask for one in chat.
- [ ] **Step 4:** `pnpm test && pnpm lint && pnpm exec tsc --noEmit && pnpm build`. Expected: all pass.
- [ ] **Step 5:** Commit `feat: give the assistant and MCP statement checks`.
- [ ] **Step 6: Acceptance with the owner:** they add one real bank and one real card sender. Compare the counts with the paper statement. Adjust `statementTable` or the prompt for real layouts, adding a made-up fixture for each layout problem.
