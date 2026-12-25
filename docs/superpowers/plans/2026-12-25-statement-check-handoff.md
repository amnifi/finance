# Handoff: statement check and its preview (2026-12-25, 21:35 IST)

Everything is on local branch `feat/statement-check` (from `development`
8d6019b). Nothing is pushed or merged. Read `AGENTS.md` first, then:

- `docs/superpowers/specs/2026-12-25-statement-check-design.md` (feature)
- `docs/superpowers/plans/2026-12-25-statement-check.md` (its 9 tasks, done)
- `docs/superpowers/specs/2026-12-25-statement-preview-design.md` (next work,
  approved by the owner)
- `.superpowers/sdd/2026-12-25-statement-check/progress.md` (git-ignored, this
  machine only: every decision and known leftover)

## 1. Done: the statement check
Finds statement emails from chosen senders in Gmail, opens the PDF with a saved
password, reads the table, lets the AI pick out the rows, proves them by code,
finds the account, matches rows to transactions and adds missing ones as
`needs_review`. Tabs: Mail › Statements and Mail › Secrets. 12 assistant/MCP
tools.

Last full check, at e823267: 2,153 tests pass; 1 fails and did before this work
(`scripts/create-app-role.test.ts`, "changes the password when run again");
tsc, lint (9 old warnings) and build pass. Not checked: browser, and live
BullMQ/Redis in tests. The owner's first real statement was refused (section 3).

| Part | Where |
| --- | --- |
| Gmail to result | `src/lib/finance/statement-importer.ts`, `worker/statement.ts` |
| PDF to text lines | `statement-pdf.ts` |
| Table, header facts, balance labels | `statement-text.ts` |
| Hiding numbers and names | `statement-mask.ts` |
| Figures, columns, money in or out | `statement-figures.ts`, `statement-columns.ts` |
| Asking the AI, proving the answer | `statement-extract.ts` |
| Matching to the books | `statement-match.ts`, `statement-claims.ts` |
| Encrypted passwords | `secrets.ts` |
| Reads for screens, tools | `statement-queries.ts`, `statement-tools.ts` |
| Actions, screens | `src/app/app/finance/mail/`, `src/app/app/finance/_components/statement-*.tsx`, `secret-*.tsx` |

(Files without a folder are in `src/lib/finance/`.)

## 2. Done: the preview
Built after this handoff was written; the plan below is kept for reference.
Lines read: `statement-reading.ts`, `statement-rows.ts`, `statement-reading.tsx`.
PDF pages: `statement-file.ts`, `statement-render.ts`, `statement-preview.ts`,
the `pages/[page]` route and `statement-pages.tsx`. Not checked in a browser.

Commit e87fe91 holds the base:
- types `StatementReading`, `StatementReadingLine`, `StatementReadingBalance` in
  `statement-types.ts`
- column `finance_statements.reading` (jsonb), migration
  `0068_statement_reading`. **Already applied to the local database**, as are
  0066 and 0067. Nothing writes or reads the column yet.
- package `@napi-rs/canvas`

Two halves; both touch `statement-importer.ts` and `statement-detail.tsx`.

**A. Lines read**
1. On a refusal `extractStatement` also returns a reading, built by a separate
   function (suggested: `statement-reading.ts`) that runs only after the
   refusal, never throws and never changes what is accepted.
2. It holds every row the AI gave, bad ones included, each with its printed
   balance, the balance expected and a problem in words; dated money lines the
   AI left out; every opening/closing figure `printedBalances` finds, with its
   printed words and whether it fits.
3. The importer stores it on a refused read, replaces it on a retry, clears it
   otherwise. `getStatement` returns it, `get_statement` returns it in rupees and
   paged. The tool text "Lines appear only once status is checked" must change;
   check `systemPrompt()` and the MCP `instructions()` too.
4. Screen: balances first, then lines, problems marked by icon and words, an
   "Only problems" switch, usable at 375px.

**B. PDF pages**
1. `GET /api/finance/statements/[statementId]/pages/[page]` returns a PNG and
   `X-Page-Count`: owner only, `Cache-Control: private, no-store`, never writes to
   the statement.
2. Share the Gmail fetch and verified-sender check with the importer's `read()`.
3. The password stays on the server; file and pictures are never stored. Cap
   pixels (about 1,400 wide), pages (100), size (10 MB) and renders at once.
4. Fonts that are not embedded (Helvetica, Times) must still appear in the
   `node:24-slim` image, which has no system fonts. Branch
   `feat/statement-check-pdf` has one untested commit adding `pdfjs-dist`,
   apparently for its standard fonts; use it or delete the branch.
5. Screen: a PDF section, closed until opened, Previous/Next, zoom in its own
   scroll box, clear errors, also on checked statements.

## 3. Open problem: the HDFC statement
**Found and fixed (2026-12-25):** the PDF holds two accounts, and the empty
current account's zero balances were read as the savings account's. Each account
is now read as its own statement (`statement-sections.ts`); see
`../specs/2026-12-25-statement-accounts-and-fixes-design.md`, whose parts 2 to 4
are next. What follows is how it looked before.

An HDFC "Smart Statement" is refused as `not_balanced` with "a printed balance
doesn't match the running balances". That sentence comes from the end of `ends()`
in `statement-extract.ts` (`strays`). So the password worked, every row passed
its own check and the running balances follow each other, but an opening or
closing figure found by `printedBalances` equals neither end nor any running
balance. Not confirmed, most likely first:
1. a figure for something else (a combined total, a fixed deposit, another
   account) read as this account's opening or closing
2. rows missing at the start or end of the table
Half A shows which figure it is after one "Try again"; the old attempt kept no
lines. Don't fix it by ignoring stray figures: they are what reveals missing
rows. Decide from the figure's label, and add a synthetic test of the layout.

## 4. Rules that must hold
- A password is never shown, logged, audited, or sent to the AI, assistant, MCP
  or browser. No real statement, name or number in the repo or a chat.
- Code proves, the AI only picks rows. In doubt refuse, never guess.
- Statement rows are added as `needs_review`; no balance moves before the owner
  confirms. Money is integer paise; tools speak rupees; days are IST.
- Every screen feature is also in the assistant/MCP tools (`AGENTS.md`).
- `pnpm` only. Test runs share one database, so run one at a time:
  `flock /tmp/finance-test.lock pnpm test <files>`.
- Ask the owner before a browser check, a push or a merge.

## 5. Known limits
- Refused: cards with separate Purchases/Payments columns and no Cr marks;
  statements with a dated fixed-deposit table; some whole-rupee statements; some
  titles above a card's balance box (`Previous Statement`, `Last Statement`).
- A first or last row missing from the PDF table isn't noticed when a bank
  prints no opening or closing balance.
- A number split across a page break, and other people's unlabelled account
  numbers in narrations, can reach the AI.
- If the owner deletes a payment a statement added, a second equal payment
  within 3 days can go uncounted. A card payment posted over 3 days late can be
  offered for review twice.
- A checked statement can't be moved to another account.

## 6. Waiting for the owner
- Merge, pull request or keep the branch (suggested: after one real bank and one
  real card statement work).
- Permission for a browser check at 375px.
- A design system export: the link could not be opened, so nine visual choices
  follow the app's existing style (listed in `task-8-report.md` beside
  `progress.md`).
