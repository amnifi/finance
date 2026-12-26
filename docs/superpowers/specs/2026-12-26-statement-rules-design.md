# Statement rules: choose statement mail with conditions

**Why:** a statement sender is one address plus subject words, so it can't say
"either of these addresses", "subject doesn't have" or "attachment named". Mail
rules already have a builder that does.

**Approach (approved 2026-12-26):** each sender becomes a statement rule: a
name, conditions from the Mail › Rules builder, an account and a password. Not
chosen: the builder inside the old popup (too cramped on a phone), and merging
these into Mail › Rules (those turn alerts into transactions; these read PDFs).

**Screen.** `/app/finance/mail/statements/rules/[ruleId]`, `new` for a blank
one: name; 1 Which emails? (AI prompt and builder); 2 Check the matches; 3 How
to read them (account, password). The Statements tab lists "Statement rules"
with name and conditions in words, and keeps the switch, "Check older
statements" and delete. Saving looks at the last 5 days, as before.

**Who is trusted.** A rule needs a From condition with an address or domain, and
none of its From domains may be a shared ending such as `co.in`. Only mail Gmail
verified as from one of those is read, whatever the other conditions match.
"Has a PDF" and the time window are always added to the search. A raw Gmail
query with unbalanced brackets or quotes is refused, since it could escape them.

**Existing senders** are converted by the migration: name = the address (and
subject words), one From condition and one Subject condition per word, which is
the search they ran before. Accounts, passwords and statements stay. The old
columns are dropped.

**Assistant and MCP:** `save_statement_source` takes `name` and `conditions`;
`list_statement_sources` returns them with a description in words. Tool names
stay. `sender` in other statement tools becomes `ruleName`.

**Limits:** rule names need not be unique. The preview lists what Gmail finds;
unverified mail is only turned away when it is read, and the page says so.
