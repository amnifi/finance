# Finance automation

Open **Finance → Automation** at `/app/finance/automation`. Existing Mail bookmarks redirect here. Your existing Gmail connections, transaction rules, statement rules and saved passwords carry over.

## First setup

1. Open **Settings → Gmail connections** and connect the inbox that receives your bank emails. This is separate from signing in with Google. The app needs read access to Gmail.
2. Open **Settings → Guided setup**. Choose transaction alerts, statements or both. Select one inbox if you have several.
3. Review the sampling request and select **Look for my banks**. Discovery samples up to 45 alerts from the last 30 days and up to 45 possible statements from the last three months. It checks sender details on one message per suggested sender. This step imports nothing.
4. Choose separately whether to use AI for discovery. The configured AI provider receives sender addresses and masked subjects. Masking may leave personal details in the subject. Without AI, suggestions use common bank wording. This choice applies to discovery only.
5. Check each sender and preview matching emails. A suggestion can be wrong or miss a bank. Use **Settings → Transaction rules** or **Statement rules → New rule** to configure a bank manually. Avoid creating a second rule for the same mail.

**Scope matters.** A discovery sample covers one inbox. Changing the inbox or scan type clears the results and asks for fresh consent. Saved rules run across every connected Gmail inbox. Review each rule before saving it.

## Track transactions

Start with **Adds for review**. Turning a transaction rule on checks matching mail from the last two days. **Adds automatically** can immediately change balances for eligible transactions. The app still holds doubtful transactions for review. **Off** stops future automatic imports through that rule.

Open **Imports → Review**. Compare the amount, date, payee, account and category. Use **View email** to inspect the alert, **Edit & confirm** to correct details or choose a sharing scope, or **Confirm** when available. Use **Open for bulk actions** to select several transactions in the filtered transaction sheet. Investigate duplicate warnings before confirming. For foreign-currency alerts, follow **Review and convert** to Transactions and verify the rupee amount before confirming.

**Failed** shows unresolved messages from the last 30 days. Fix the cause and retry. Dismiss an email only after checking whether its payment is already recorded. **Confirmed** shows posted Gmail transactions.

## Verify statements

1. In a statement rule, preview the PDF emails and verify the suggested account. Choose **Find it from the statement** for mail covering multiple accounts. Once a PDF is checked, coverage associates that rule with the detected account. Save a PDF password in the app if needed. Never put passwords in chat.
2. Saving an enabled statement rule checks the last five days. For older PDFs use **Settings → Statement rules → Import previous statements** and choose a starting month.
3. Open **Statements**. Items awaiting a decision come first. A blocked PDF may need a password, account or another read. Processing runs in the background.
4. Open an unresolved statement. Match ambiguous lines against existing entries, confirm missing transactions added for review and investigate entries only in Finance. Compare amount and date before accepting a correction. AI suggestions are optional. Confirm each change yourself.
5. **Linked entries to review** shows transactions that still need approval or review, or whose account, direction, currency or amount differs from the statement. Use **Review in Transactions** to inspect and correct the entry. Changing a previously matched transaction can reopen the statement.
6. Reconciled means there are no outstanding decisions for that received statement. It does not prove that every expected statement arrived. Coverage estimates require checked periods in at least three distinct months including an adjacent pair. The app allows ten days after the estimated next period end before marking it possibly overdue. Verify gaps with the bank or import previous statements.

## Troubleshooting

- **Check now** queues the usual checks for all active inboxes. Existing automatic confirmation settings still apply. The page refreshes for 30 seconds. A slower check can finish later.
- If an inbox disconnects, reconnect from Overview or Gmail connections. **Settings → Activity history** lists recent alert imports and failures. A check with no new mail can leave no history row.
- A running Finance worker and queue are required for background jobs. The deployment needs its usual Google integration, token encryption and AI configuration. This redesign requires no new database migration.
- The assistant and MCP share automation tools. Ask for the automation summary, statement coverage or a specific statement. Review the proposed rule and inbox scope before approving automation changes. Google consent and PDF password entry stay in the app.
