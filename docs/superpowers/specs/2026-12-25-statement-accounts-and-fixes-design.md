# Statements: one PDF, several accounts; and putting the books right

**Why:** trust that the books match the bank. A combined bank statement is
refused today: it holds a savings account and an empty current account, and the
current account's zero balances are read as the savings account's. Approved in
chat on 2026-12-25; the owner asked for part 1 first.

**Must never happen:** a printed balance is ignored to make a statement pass;
the bank's figures are edited; AI links, adds or changes anything by itself;
money covered by a balance check is counted twice.

## Approaches

- **Split the PDF by account number, then read each part as its own statement
  (chosen):** every existing check stays as strict as it is.
- Ignore extra zero balances: smaller, but hides an account and only works while
  it is empty.
- Let the AI say which account a line is for: nothing could prove its answer.

## Part 1: read each account separately

- A page starts an account's part when it prints a labelled account number and
  that account's opening or closing balance above any transaction. Pages without
  one continue the part before. Pages before the first are the cover.
- Fewer than two account numbers, two on one page, or transactions on the cover:
  the PDF is read whole, as before.
- Each part has its own lines, balances, account and result. One that can't be
  read doesn't hold back the others.
- A part's account comes from its own number, never from the sender's setting.
- An account not in the app says so, with "Add account" and "Skip". Later parts
  of a skipped account from the same sender are skipped too, until the account
  is added. A skipped part can still be read by choosing an account.
- A part with no transactions counts as checked when it prints its period, its
  opening equals its closing, and it prints no other amount.
- Names and numbers of the cover and the other parts stay hidden from the AI.

## Part 2: add or correct

After date-and-amount matching, each difference gets a fix the owner approves.
Missing lines are added for review, as before. An entry the bank lacks can be:

- **Matched** to lines that add up to it exactly, same direction, within 3 days.
  The entry stays; the waiting rows added for those lines go. Balance unchanged.
- **Split** into one entry per line, with its category, payee, notes and scope.
  Balance unchanged. Not for transfers, card bills or a settlement's payment.
- **Corrected** to one line's amount, direction or day. The balance moves by the
  difference, and the button says by how much.
- **Kept** as it is, so this statement stops asking, or **deleted**.

A line can be used while nothing confirmed stands for it. One set of rules
(`statement-fix.ts`) serves the server, the screen and `fix_statement_entry`.
A fix is suggested only when exactly one plainly fits: the only 2 to 6 lines that
add up, or the one line a single mistake explains (date, direction or a digit).

Known limits: an overlapping statement read later that prints the same combined
lines adds them for review again.

## Part 3: the balance

The statement's page shows the books beside the bank on its last day, and each
button says what the balance becomes. When a balance check already counts the
money, the check changes by the same amount and the balance stays the same.

Dates alone can't say what a check counts, so the bank's figures decide
(`balance-cover.ts`). The check changes only if that brings the books closer to
the bank on the check's day and on the statement's last day, and takes them
further away on no later day the bank's balance is known. It changes by
exactly what the bank shows it is out by, up to the amount of the fix. For money
from before the check, the books may also be read as they will be once every
entry waiting on a statement line is confirmed, so one still open doesn't hide
what the check covers. Where no statement covers the check's day, it changes only if
it was recorded after the money moved and the entry wasn't in the books then. An
entry tied to a line counts on the day the bank printed.

Each change to a check is kept (`finance_check_adjustments`). When the entry is
reopened, ignored, edited or deleted, or its settlement payment is undone, the
check gets the amount back first; one that was used up comes back as it was. A
check the owner deleted stays deleted.

It applies to a row read from a statement and to an entry corrected or deleted on
a statement's page, whichever screen or tool changes it later. Any other entry
leaves checks alone. Cards and loans have no balance checks, so their page shows
the bank's figures only.

## Part 4: AI for the leftovers

"Ask AI" shows on a statement when something is open that the rules can't answer
and the figures leave at least one possible answer. Code lists those answers
(`statement-leftovers.ts`):

- For an entry the bank lacks: sets of lines that add up to it; one line it could
  be with a mistake or a small price change; or another entry of the same amount
  it could be a second copy of.
- For an unclear line: the entries it could be.

The AI sees wording, days and amounts, with names, emails and numbers hidden, and
picks one listed answer or none, with a reason. An answer that wasn't listed, has
no reason, or wants what another answer wants is dropped. Picks are shown, never
stored or applied: the same buttons and checks as parts 2 and 3 make the change.
`suggest_statement_fixes` gives the assistant and MCP the same picks.
