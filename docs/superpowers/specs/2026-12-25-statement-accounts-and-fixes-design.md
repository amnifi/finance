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

## Part 2: add or correct (later)

After date-and-amount matching, each difference gets a fix the owner approves:
add a missing line; correct an entry's amount, date or direction; tie one entry
to several lines, or split it; keep, correct or delete an entry the bank lacks.

## Part 3: the balance (later)

The books' balance is shown beside the bank's before and after a fix. When a
balance-check entry already covers the money, it shrinks by the same amount.

## Part 4: AI for the leftovers (later)

It suggests which fix fits and why. Code checks the amounts first, and nothing
changes until the owner approves. Every part ships to the assistant and MCP.
