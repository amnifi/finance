# Statement check and Secrets

**Why:** trust that the books match the bank, with nothing missing or counted
twice. Approved in chat on 2026-12-25, with a Secrets tab added by the owner.

**Goal:** statement emails are found, their locked PDFs opened with a saved
password, and every line compared with the recorded transactions.

**Not in this version:** Excel, CSV or ZIP files, scanned PDFs, "click to
download" emails, loan and deposit statements, uploading a file by hand, foreign
currency accounts.

**Must never happen:** a balance moves without the owner confirming; a password
is shown, logged, audited, or sent to the AI, assistant or MCP; a statement that
does not add up changes the books; anything is deleted automatically.

## Approaches

- **Code reads and checks, AI only picks out the lines (chosen):** works across
  bank layouts, and arithmetic catches a misread.
- One hand-written reader per bank: exact, but breaks on each redesign.
- Send the whole PDF to the AI: least code, but exposes name, address and account
  number, and not every configured AI provider accepts PDFs.

## Screens (tabs under Mail)

Overview, Rules, **Statements**, **Secrets**, History. The tab row scrolls
sideways on a phone.

**Secrets.** Save a password once under a name and reuse it for any number of
senders. Rename it, replace its value (every sender using it follows), or delete
it. Values are write-only. The list shows the name, when it was last used, and
which senders use it. A secret in use can't be deleted; the message names the
senders. Encrypted with AES-256-GCM through `secretbox`, using
`GOOGLE_TOKEN_ENCRYPTION_KEY`: any server that reads Gmail already has it. Losing
that key means entering passwords again.

**Statements.** Senders: From address or domain, optional subject words, the
account (or "Find it from the statement"), a secret (or "No password"), on or
off. A new secret can be added from the same form. "Check older statements" takes
a start month. Below, the statements, newest first:

```
HDFC ••1234 · 1–30 Nov        Balances ✓
✓ 42 matched
+ 3 added to review            [Review]
? 1 unclear match              [Choose]
! 2 in your books, not on the statement
```

## Rules

**Reading.** Only mail Gmail verified as from the sender. Only PDFs, up to 10 MB
and 100 pages. The PDF is held in memory, never stored. A file is read once per
owner, by its SHA-256, whichever mailbox it reached.

**What the AI sees.** Only the transaction table, its column headings and the
totals. The header block is dropped, along with lines repeated from it on later
pages. The owner's name, emails, phone numbers, PAN and account numbers are
masked in what is left. A masked reference number is not used for matching. The
account is identified by code, not AI.

**Checking.** Each amount must be printed on the line it was read from. To the
paisa: bank, opening + in − out = closing, and each printed running balance must
follow from the one before; card, previous due + charges − payments = total due.
If this fails or totals are missing, the statement says so and changes nothing.

**Comparing,** one line to one transaction:
1. Same reference and amount.
2. Same direction, amount and day.
3. Same direction and amount within 3 days.

Different counts of equally good candidates are unclear, never guessed. Card bill
payments and transfers match on either leg; cards sharing a limit count together.
A recorded foreign-currency charge within 5% and 3 days is unclear, not missing.
A line matching a row the owner ignored stays ignored. Balance-check rows never
match.

**Missing lines** become `needs_review` transactions, source `statement`. A line
dated before the account was added is not added: its opening balance already
includes it. If the period holds a balance-check row, the statement warns that
confirming a missing line may count that money twice.

**In the books only** is a report. Rows in the last 3 days of the period say
"may be on the next statement".

**Problems** (wrong or missing password, unknown account, unreadable, does not
add up) show on the statement and under Overview, with their fix.

**Assistant and MCP** can do all of this except enter or read a secret's value.
That is a deliberate exception to "every feature ships to the tools".

## Left to the builder

Component layout within the existing design system, and wording of small labels.

## Still needed from the owner

Which banks and cards to try first. Nothing real is committed: acceptance is one
real bank and one real card statement, read in the app by the owner.
