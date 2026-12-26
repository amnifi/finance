import { relations, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { AgentMessage } from "@/lib/ai/agent";
import type { AssistantPendingCall } from "@/lib/finance/assistant-pending";
import type { AiMailCondition } from "@/lib/finance/mail-query";
import type { StatementReading } from "@/lib/finance/statement-types";
import { organization, user } from "./auth";
import { connectors } from "./connectors";
import { googleConnections } from "./google";

/**
 * Finance: where an account's money is held and how it is spent.
 *
 * Two relationships look alike in a diagram but model differently:
 *
 * - An instrument (debit card, UPI ID) has no balance of its own. It spends
 *   from exactly one account, so it is a row pointing at that account.
 * - Credit cards that share a limit draw on one pool. The limit belongs to a
 *   `finance_credit_limit_groups` row, not to any one card, and the available
 *   credit is the pool minus every member card's outstanding balance.
 *
 * Credit cards and loans are liabilities: their balance is what is owed, so
 * spending raises it and a payment lowers it. Every other type holds money,
 * fixed and recurring deposits included.
 *
 * Amounts are integers in the currency's minor unit (paise for INR), so sums
 * never pick up floating-point drift.
 */
export const financeAccountTypeEnum = pgEnum("finance_account_type", [
  "savings",
  "current",
  "cash",
  "credit_card",
  "fixed_deposit",
  "recurring_deposit",
  "loan",
]);

export const financeInstrumentTypeEnum = pgEnum("finance_instrument_type", [
  "debit_card",
  "upi",
]);

export const financeCategoryKindEnum = pgEnum("finance_category_kind", [
  "expense",
  "income",
]);

/**
 * What kind of movement a row is.
 *
 * - `transaction`: money in or out between you and someone else. It is
 *   spending or income, and the only kind counted as either.
 * - `bill_settlement`: paying a credit card's bill from one of your own
 *   accounts. Money leaves the paying account and the card owes less by the
 *   same amount, so nothing was spent: the purchases on the card already were.
 *   Counting it as an expense would count that spending twice.
 * - `transfer`: moving money between two of your own accounts that are not a
 *   card bill, such as topping up a savings account or a recurring deposit.
 *   Like a settlement it is neither spending nor income.
 *
 * Settlements and transfers both have a second leg: `settledAccountId` is the
 * account that receives the money (the card paid, or the account moved to).
 */
export const financeTransactionTypeEnum = pgEnum("finance_transaction_type", [
  "transaction",
  "bill_settlement",
  "transfer",
]);

/**
 * Which way money moved, from the account's side: `debit` leaves a bank
 * account or is charged to a card, `credit` arrives in a bank account or pays
 * a card down. Bank alert emails speak in exactly these terms, so an imported
 * message maps onto it without interpretation.
 */
export const financeTransactionDirectionEnum = pgEnum(
  "finance_transaction_direction",
  ["debit", "credit"],
);

/**
 * Only `confirmed` moves an account's balance. A transaction read out of an
 * email lands as `needs_review`, so a misparsed amount or a duplicate alert
 * never touches a balance until someone has looked at it; `ignored` keeps the
 * row (and so the email is never imported again) without counting it.
 *
 * `awaiting_approval` is a family member's spend on someone else's account,
 * waiting for that owner to approve it. It is not `needs_review` (an import
 * the owner reviews alone): only the approval path in
 * `lib/family/spend-service.ts` may confirm it, and like every status but
 * `confirmed` it posts nothing.
 */
export const financeTransactionStatusEnum = pgEnum(
  "finance_transaction_status",
  ["confirmed", "needs_review", "ignored", "awaiting_approval"],
);

/**
 * Who a confirmed transaction is shared with. `personal` is private to the
 * ledger owner; `family` shares it with the family named by
 * `sharedFamilyId`. Only ordinary spending can be `family` (see
 * `lib/finance/scope.ts`), and only confirmed rows ever count as shared.
 */
export const financeTransactionScopeEnum = pgEnum("finance_transaction_scope", [
  "personal",
  "family",
]);

/** What a new spending row does when nothing else says Personal or Family. */
export const financeFamilyDefaultEnum = pgEnum("finance_family_default", [
  "family",
  "personal",
  "ask",
]);

/** How much of one account an owner lets a family member use. */
export const financeAccountShareLevelEnum = pgEnum(
  "finance_account_share_level",
  ["view", "use"],
);

export const financeTransactionSourceEnum = pgEnum(
  "finance_transaction_source",
  ["manual", "gmail", "statement"],
);

/**
 * What became of one email the importer read: it produced a transaction,
 * it was not a transaction alert (or repeated one already recorded), or it
 * looked like one but could not be parsed.
 */
export const financeEmailImportStatusEnum = pgEnum(
  "finance_email_import_status",
  ["imported", "skipped", "failed"],
);

/** A bank or card issuer. Cash accounts have none. */
export const financeInstitutions = pgTable(
  "finance_institutions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("finance_institutions_user_name_idx").on(
      table.userId,
      table.name,
    ),
  ],
);

/** One credit limit shared by several cards from the same institution. */
export const financeCreditLimitGroups = pgTable(
  "finance_credit_limit_groups",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    institutionId: text("institution_id")
      .notNull()
      .references(() => financeInstitutions.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    creditLimit: bigint("credit_limit", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("finance_credit_limit_groups_user_id_idx").on(table.userId),
  ],
);

/**
 * Something that holds money or owes it. For a credit card `balance` is the
 * outstanding amount; for every other type it is the money held.
 *
 * `creditLimit` is the card's own limit. A card in a limit group may leave it
 * empty (it draws on the pool alone) or set it as a sub-limit inside the pool.
 */
export const financeAccounts = pgTable(
  "finance_accounts",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    institutionId: text("institution_id").references(
      () => financeInstitutions.id,
      { onDelete: "cascade" },
    ),
    type: financeAccountTypeEnum("type").notNull(),
    name: text("name").notNull(),
    /** Last four digits of the account or card number, for recognition. */
    last4: text("last4"),
    currency: text("currency").default("INR").notNull(),
    balance: bigint("balance", { mode: "number" }).default(0).notNull(),
    creditLimit: bigint("credit_limit", { mode: "number" }),
    limitGroupId: text("limit_group_id").references(
      () => financeCreditLimitGroups.id,
      { onDelete: "set null" },
    ),
    /**
     * A card's statement and payment-due days of the month, 1-31. A day past
     * a short month's end means its last day. Only cards have a statement
     * day; a loan's due day is the day its EMI is taken.
     */
    statementDay: smallint("statement_day"),
    dueDay: smallint("due_day"),
    /**
     * The statement date of a card bill the owner marked paid without a
     * payment on record, e.g. one settled before tracking began. The bill
     * reads as paid and balances stay as they are; the next statement
     * replaces it.
     */
    billMarkedPaid: date("bill_marked_paid", { mode: "string" }),
    /** The day a deposit was opened: a recurring deposit's first installment. */
    startDate: date("start_date", { mode: "string" }),
    /** The day a fixed or recurring deposit pays out. Only deposits have one. */
    maturityDate: date("maturity_date", { mode: "string" }),
    /** A deposit's or a loan's yearly interest rate in basis points: 725 is 7.25%. */
    interestRate: integer("interest_rate"),
    /**
     * Whether new spending on this account is shared with the family. Null
     * follows the owner's `familyDefault` preference.
     */
    defaultScope: financeTransactionScopeEnum("default_scope"),
    /** What a recurring deposit takes each month, or a loan's EMI. */
    installment: bigint("installment", { mode: "number" }),
    /** The amount a loan was taken for. Its balance is what is still owed. */
    loanAmount: bigint("loan_amount", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("finance_accounts_user_id_idx").on(table.userId),
    index("finance_accounts_limit_group_id_idx").on(table.limitGroupId),
    check(
      "finance_accounts_card_days",
      sql`(${table.statementDay} is null or ${table.statementDay} between 1 and 31) and (${table.dueDay} is null or ${table.dueDay} between 1 and 31)`,
    ),
    check(
      "finance_accounts_interest_rate",
      sql`${table.interestRate} is null or ${table.interestRate} between 1 and 5000`,
    ),
    check(
      "finance_accounts_positive_amounts",
      sql`(${table.installment} is null or ${table.installment} > 0) and (${table.loanAmount} is null or ${table.loanAmount} > 0)`,
    ),
  ],
);

/** A way to pay that spends from one account: a debit card or a UPI ID. */
export const financeInstruments = pgTable(
  "finance_instruments",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => financeAccounts.id, { onDelete: "cascade" }),
    type: financeInstrumentTypeEnum("type").notNull(),
    label: text("label").notNull(),
    /** The UPI ID (`name@bank`) or the card's last four digits. */
    identifier: text("identifier"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("finance_instruments_user_id_idx").on(table.userId),
    index("finance_instruments_account_id_idx").on(table.accountId),
  ],
);

/**
 * A spending or income category. Stored flat, one row per category, with
 * `parentId` pointing at the category it sits under; a null parent is a
 * top-level category. The tree is assembled in memory (see
 * `lib/finance/categories.ts`), which also refuses a parent that would make a
 * cycle.
 *
 * A subcategory always has its parent's `kind`, so a whole tree is either
 * expense or income.
 */
export const financeCategories = pgTable(
  "finance_categories",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // Deleting a category moves its children up a level first (see the
    // action), so this only fires if that step is ever skipped.
    parentId: text("parent_id").references(
      (): AnyPgColumn => financeCategories.id,
      { onDelete: "set null" },
    ),
    kind: financeCategoryKindEnum("kind").notNull(),
    name: text("name").notNull(),
    /**
     * A need (true) or a want (false). Null takes the parent's answer, and a
     * top-level category left null is a want, so a whole tree is set once.
     */
    essential: boolean("essential"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    // Siblings need distinct names; two top-level categories are siblings
    // too, hence NULLS NOT DISTINCT.
    unique("finance_categories_user_parent_name_key")
      .on(table.userId, table.parentId, table.name)
      .nullsNotDistinct(),
    index("finance_categories_parent_id_idx").on(table.parentId),
  ],
);

/**
 * A Gmail mailbox one Finance account reads, connected by its owner from the
 * Mail page. Separate from `google_connections`, which are site-wide and
 * connected by a site admin: a mailbox is private to the account that added
 * it, and a site connection would hand it to everyone on the install.
 *
 * Holds a grant for `gmail.readonly` only. Reconnecting the same address
 * replaces the token in place, so Google's per-client token limit never sees
 * a stale one left behind.
 */
export const financeMailboxes = pgTable(
  "finance_mailboxes",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Who added it, when a teammate connects on the owner's behalf. */
    addedBy: text("added_by").references(() => user.id, {
      onDelete: "set null",
    }),
    email: text("email").notNull(),
    /** AES-256-GCM envelope under GOOGLE_TOKEN_ENCRYPTION_KEY. Never sent to the browser. */
    refreshTokenEncrypted: text("refresh_token_encrypted").notNull(),
    scope: text("scope").notNull(),
    /** `"active"` or `"needs_reauth"`. */
    status: text("status").default("active").notNull(),
    lastError: text("last_error"),
    /**
     * Gmail's history cursor as of the last automatic sync: a push
     * notification is checked against it, so one that brought no new mail
     * costs a single history call and no search.
     */
    historyId: text("history_id"),
    /**
     * When Gmail stops pushing this mailbox's changes unless the watch is
     * renewed; null while no watch is held. See `mail-automation.ts`.
     */
    watchExpiresAt: timestamp("watch_expires_at", { withTimezone: true }),
    /**
     * When an automatic sync last finished looking, whether or not it found
     * anything. A check that finds no new mail leaves no log row, so this is
     * how the Mail page shows the automation is alive.
     */
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("finance_mailboxes_user_email_idx").on(
      table.userId,
      table.email,
    ),
  ],
);

/**
 * A named Gmail search a Finance account keeps for reuse. Not tied to one
 * mailbox: the same "bank alerts" search runs against whichever is picked.
 *
 * `conditions` is the builder's tree in its compact, id-free form (see
 * `toAiShape`), and is re-validated by `parseMailGroup` on every read, so a
 * field dropped from the builder later never reaches Gmail from an old row.
 * `gmailQuery` is the string it produced when saved, for the list preview.
 */
export const financeMailQueries = pgTable(
  "finance_mail_queries",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    conditions: jsonb("conditions").$type<AiMailCondition>().notNull(),
    gmailQuery: text("gmail_query").notNull(),
    /** Run against every connected mailbox as new mail arrives. */
    autoImport: boolean("auto_import").default(false).notNull(),
    /**
     * Confirm what an automatic run imports when it passes the checks in
     * `autoConfirmable`, rather than leaving it for review. Only meaningful
     * with `autoImport`.
     */
    autoConfirm: boolean("auto_confirm").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    unique("finance_mail_queries_user_name_key").on(table.userId, table.name),
  ],
);

/** Per saved query, what one automatic sync did with it. */
export type MailSyncQueryLog = {
  queryId: string;
  name: string;
  imported: number;
  confirmed: number;
  skipped: number;
  failed: number;
  alreadyRead: number;
};

/**
 * One automatic mail sync of one mailbox (see `mail-automation.ts`), kept so
 * the owner can see what the automation did and why it stopped. A sync whose
 * history check found no new mail leaves no row — that is most of them —
 * only `finance_mailboxes.last_checked_at`.
 *
 * Pruned after 30 days by the worker's retention job.
 */
export const financeMailSyncRuns = pgTable(
  "finance_mail_sync_runs",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Null once the mailbox is removed; `mailboxEmail` still names it. */
    mailboxId: text("mailbox_id").references(() => financeMailboxes.id, {
      onDelete: "set null",
    }),
    mailboxEmail: text("mailbox_email").notNull(),
    /** `"push"`, `"poll"` or `"setup"` (turning a query on). */
    trigger: text("trigger").notNull(),
    /**
     * `"ok"`, `"partial"` (stopped early with mail left unread; the next
     * trigger carries on) or `"failed"` (nothing could be read).
     */
    outcome: text("outcome").notNull(),
    imported: integer("imported").default(0).notNull(),
    confirmed: integer("confirmed").default(0).notNull(),
    skipped: integer("skipped").default(0).notNull(),
    failed: integer("failed").default(0).notNull(),
    alreadyRead: integer("already_read").default(0).notNull(),
    queries: jsonb("queries").$type<MailSyncQueryLog[]>().default([]).notNull(),
    /** Transactions the sync created, for a link to them. */
    transactionIds: jsonb("transaction_ids")
      .$type<string[]>()
      .default([])
      .notNull(),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("finance_mail_sync_runs_user_started_idx").on(
      table.userId,
      table.startedAt,
    ),
  ],
);

/**
 * One Gmail message the importer has read, whatever came of it. Recording
 * skipped and failed messages too is what makes an import idempotent: the
 * next run asks Gmail only for what is not here yet, and a message that
 * failed to parse is visible rather than silently retried forever.
 *
 * Only the headers needed to recognise the email are kept, never its body.
 */
export const financeEmailImports = pgTable(
  "finance_email_imports",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The Google account the mailbox belongs to. */
    connectionId: text("connection_id").references(() => googleConnections.id, {
      onDelete: "set null",
    }),
    /** The Finance mailbox it was read from, so a retry knows where to fetch it. */
    mailboxId: text("mailbox_id").references(() => financeMailboxes.id, {
      onDelete: "set null",
    }),
    gmailMessageId: text("gmail_message_id").notNull(),
    gmailThreadId: text("gmail_thread_id"),
    /**
     * The email's own `Message-ID` header. A Gmail id is per mailbox; this is
     * the same in every mailbox the email reached, so an alert forwarded to a
     * second connected account is still recognised as already read.
     */
    messageIdHeader: text("message_id_header"),
    fromAddress: text("from_address"),
    subject: text("subject"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    status: financeEmailImportStatusEnum("status").notNull(),
    /** Which bank template recognised the message, for tracing a misparse. */
    parser: text("parser"),
    error: text("error"),
    /** When the owner set a failed email aside; reading it again clears it. */
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    // Gmail message ids are unique within a mailbox; per owner is the
    // narrowest key that still survives the connection being replaced.
    uniqueIndex("finance_email_imports_user_message_idx").on(
      table.userId,
      table.gmailMessageId,
    ),
    // One email, one import, across every mailbox: the same alert in two
    // connected accounts has two Gmail ids but one Message-ID. Unique, not
    // just indexed, so two imports racing over it cannot both record it —
    // the check before inserting is not atomic, this is.
    uniqueIndex("finance_email_imports_user_header_key")
      .on(table.userId, table.messageIdHeader)
      .where(sql`${table.messageIdHeader} is not null`),
    // "Resume after the newest message already read."
    index("finance_email_imports_user_received_idx").on(
      table.userId,
      table.receivedAt,
    ),
  ],
);

/**
 * Money in or out of one account. `amount` is always positive; `direction`
 * says which way it went, and what that does to the balance depends on the
 * account type (see `balanceDelta` in `lib/finance/model.ts`).
 *
 * A bill settlement is one row with two legs: `accountId` is the account the
 * payment left (always a debit) and `settledAccountId` is the card it paid
 * down. One row rather than two keeps the pair from ever being half-recorded
 * or half-deleted.
 *
 * `accountId` may be empty only on an imported row whose card or account
 * number matched nothing; confirming it requires choosing one.
 */
export const financeTransactions = pgTable(
  "finance_transactions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accountId: text("account_id").references(() => financeAccounts.id, {
      onDelete: "cascade",
    }),
    instrumentId: text("instrument_id").references(
      () => financeInstruments.id,
      { onDelete: "set null" },
    ),
    categoryId: text("category_id").references(() => financeCategories.id, {
      onDelete: "set null",
    }),
    type: financeTransactionTypeEnum("type").default("transaction").notNull(),
    /**
     * The receiving leg: the card a bill settlement paid, or the account a
     * transfer moved money to. Set exactly when the row is one of those.
     */
    settledAccountId: text("settled_account_id").references(
      () => financeAccounts.id,
      { onDelete: "cascade" },
    ),
    direction: financeTransactionDirectionEnum("direction").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    currency: text("currency").default("INR").notNull(),
    /**
     * A charge made in another currency, as the email printed it (in
     * hundredths, like `amount`). `amount` is then its rupee value at
     * `exchangeRate` — rupees per unit, the published rate for
     * `exchangeRateDate`. All four are set together or not at all.
     */
    originalAmount: bigint("original_amount", { mode: "number" }),
    originalCurrency: text("original_currency"),
    exchangeRate: doublePrecision("exchange_rate"),
    exchangeRateDate: date("exchange_rate_date"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    description: text("description").notNull(),
    /** Who was paid or who paid: a merchant name or a UPI ID. */
    counterparty: text("counterparty"),
    /** The bank's or UPI's reference number, when there is one. */
    reference: text("reference"),
    /** The balance the bank reported after this transaction, if it did. */
    balanceAfter: bigint("balance_after", { mode: "number" }),
    notes: text("notes"),
    status: financeTransactionStatusEnum("status")
      .default("confirmed")
      .notNull(),
    /**
     * Visibility only: changing it never moves a balance. A row awaiting
     * review or ignored is always `personal`; a member's spend awaiting the
     * owner's approval is the one unconfirmed `family` row. A `family` row is bound to the
     * family the owner was in when it was marked, and stays bound if they
     * later move: sharing with the new family is an explicit re-mark.
     */
    scope: financeTransactionScopeEnum("scope").default("personal").notNull(),
    sharedFamilyId: text("shared_family_id").references(
      () => organization.id,
      // Deleting a family resets its rows first (scope and this column
      // together); the check below makes any other deletion refuse.
      { onDelete: "set null" },
    ),
    /** Who spent it when that is not the ledger owner (a member's pending spend). */
    spentByUserId: text("spent_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    source: financeTransactionSourceEnum("source").default("manual").notNull(),
    /**
     * A reconciliation row written by a balance check, not real spending: it
     * only brings the stored balance back to the real one. It stays Personal
     * and out of every Family view, so an account's drift is never shared.
     */
    balanceCheck: boolean("balance_check").default(false).notNull(),
    emailImportId: text("email_import_id").references(
      () => financeEmailImports.id,
      { onDelete: "set null" },
    ),
    /**
     * The payment this imported alert was folded into, when the background
     * sweep or "Find bank alert" merged it into a ticked line's row. The
     * alert stays as ignored history but is spent: it can never match a
     * second payment.
     */
    mergedInto: text("merged_into"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check("finance_transactions_amount_positive", sql`${table.amount} > 0`),
    check(
      "finance_transactions_conversion_shape",
      sql`(${table.originalAmount} is null) = (${table.originalCurrency} is null) and (${table.originalAmount} is null) = (${table.exchangeRate} is null) and (${table.originalAmount} is null) = (${table.exchangeRateDate} is null)`,
    ),
    check(
      "finance_transactions_settlement_shape",
      sql`(${table.type} <> 'transaction') = (${table.settledAccountId} is not null)`,
    ),
    index("finance_transactions_user_occurred_idx").on(
      table.userId,
      table.occurredAt,
    ),
    index("finance_transactions_user_status_idx").on(
      table.userId,
      table.status,
    ),
    check(
      "finance_transactions_scope_family",
      sql`(${table.scope} = 'family') = (${table.sharedFamilyId} is not null)`,
    ),
    // A submission is bound to the family it was made in; the approval
    // checks read that binding.
    check(
      "finance_transactions_awaiting_family",
      // Compared as text: a value added to an enum cannot be used by a
      // constraint in the migration that adds it.
      sql`${table.status}::text <> 'awaiting_approval' or ${table.scope} = 'family'`,
    ),
    index("finance_transactions_family_idx").on(
      table.sharedFamilyId,
      table.status,
      table.occurredAt,
    ),
    index("finance_transactions_account_id_idx").on(table.accountId),
    index("finance_transactions_settled_account_id_idx").on(
      table.settledAccountId,
    ),
    index("finance_transactions_category_id_idx").on(table.categoryId),
    index("finance_transactions_email_import_id_idx").on(table.emailImportId),
    // A bank reference names one movement of money. The same payment often
    // arrives as two emails (the bank's alert and the UPI app's receipt);
    // this is what turns the second into a skipped import, not a duplicate.
    uniqueIndex("finance_transactions_account_reference_idx")
      .on(table.accountId, table.direction, table.reference)
      .where(sql`${table.reference} is not null`),
  ],
);

/**
 * A reusable password for password-protected statements, sealed under
 * GOOGLE_TOKEN_ENCRYPTION_KEY. Owner-scoped and named, so several sources
 * (or several statements of one bank) can share it. Never sent to the browser.
 */
export const financeSecrets = pgTable(
  "finance_secrets",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** AES-256-GCM envelope (see `lib/finance/secrets.ts`). Never sent to the browser. */
    valueEncrypted: text("value_encrypted").notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    unique("finance_secrets_user_name_key").on(table.userId, table.name),
  ],
);

/**
 * A bank's statement mail: which sender, and which account its statements
 * belong to. `accountId` null means the account is found from the statement
 * itself. Deleting a secret that a source uses is refused by the app, so the
 * foreign key is `no action`: a user's delete then cascades to both tables in
 * one statement, which `restrict` would block.
 */
export const financeStatementSources = pgTable(
  "finance_statement_sources",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Which mail it takes, as a mail rule stores it (`parseStatementRule`). */
    conditions: jsonb("conditions").$type<AiMailCondition>().notNull(),
    accountId: text("account_id").references(() => financeAccounts.id, {
      onDelete: "cascade",
    }),
    secretId: text("secret_id").references(() => financeSecrets.id, {
      onDelete: "no action",
    }),
    enabled: boolean("enabled").default(true).notNull(),
    /** When a check of this sender's mail last finished. */
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    /** What that check couldn't do, in words for the owner. */
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    index("finance_statement_sources_user_idx").on(table.userId),
    index("finance_statement_sources_secret_idx").on(table.secretId),
  ],
);

export const financeStatementStatusEnum = pgEnum("finance_statement_status", [
  "reading",
  "needs_password",
  "needs_account",
  "unreadable",
  "not_balanced",
  "duplicate",
  "failed",
  "checked",
  /** An account the owner doesn't want read. */
  "skipped",
]);

/**
 * One account's statement in a PDF read from a mailbox. A `duplicate` row keeps `fileHash`
 * null, so the hash's unique key only ever covers the statement that was
 * kept, and it is hidden from lists. Money here may be negative or zero: an
 * overdrawn account's opening balance is a real figure.
 */
export const financeStatements = pgTable(
  "finance_statements",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sourceId: text("source_id").references(() => financeStatementSources.id, {
      onDelete: "set null",
    }),
    mailboxId: text("mailbox_id").references(() => financeMailboxes.id, {
      onDelete: "set null",
    }),
    gmailMessageId: text("gmail_message_id").notNull(),
    partId: text("part_id").notNull(),
    /** Which of the PDF's accounts, from 0 in printed order. */
    section: integer("section").default(0).notNull(),
    /** How a PDF of several accounts names this one: `Current account ··1234`. */
    accountHint: text("account_hint"),
    fileName: text("file_name").notNull(),
    /** SHA-256 of the PDF bytes; the same statement reaching two mailboxes is kept once. */
    fileHash: text("file_hash"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    accountId: text("account_id").references(() => financeAccounts.id, {
      onDelete: "cascade",
    }),
    status: financeStatementStatusEnum("status").notNull(),
    error: text("error"),
    /** What a refused read found; null once checked, or when no table was read. */
    reading: jsonb("reading").$type<StatementReading>(),
    periodStart: date("period_start", { mode: "string" }),
    periodEnd: date("period_end", { mode: "string" }),
    /** Minor units (paise). May be negative or zero. */
    opening: bigint("opening", { mode: "number" }),
    closing: bigint("closing", { mode: "number" }),
    /** Entries the owner keeps though this statement lacks them. */
    keptTransactionIds: text("kept_transaction_ids")
      .array()
      .default([])
      .notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    /**
     * When the owner deleted it. The row and its lines stay, hidden: the row
     * keeps its mail from being read again, and balance checks and mail
     * imports still go by what the bank's lines prove.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("finance_statements_user_message_part_key").on(
      table.userId,
      table.gmailMessageId,
      table.partId,
      table.section,
    ),
    uniqueIndex("finance_statements_user_hash_key")
      .on(table.userId, table.fileHash, table.section)
      .where(sql`${table.fileHash} is not null`),
    index("finance_statements_user_received_idx").on(
      table.userId,
      table.receivedAt,
    ),
  ],
);

export const financeStatementLineOutcomeEnum = pgEnum(
  "finance_statement_line_outcome",
  ["matched", "added", "unclear", "before_tracking", "dismissed"],
);

/**
 * One line of a statement, in the order the bank printed it. `amount` is
 * always positive; `direction` says which way it went. `transactionId` is the
 * recorded transaction the line was matched or added as, if any.
 */
export const financeStatementLines = pgTable(
  "finance_statement_lines",
  {
    id: text("id").primaryKey(),
    statementId: text("statement_id")
      .notNull()
      .references(() => financeStatements.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    description: text("description").notNull(),
    reference: text("reference"),
    direction: financeTransactionDirectionEnum("direction").notNull(),
    /** Minor units (paise), always positive. */
    amount: bigint("amount", { mode: "number" }).notNull(),
    balanceAfter: bigint("balance_after", { mode: "number" }),
    outcome: financeStatementLineOutcomeEnum("outcome").notNull(),
    transactionId: text("transaction_id").references(
      () => financeTransactions.id,
      { onDelete: "set null" },
    ),
  },
  (table) => [
    unique("finance_statement_lines_statement_position_key").on(
      table.statementId,
      table.position,
    ),
    check("finance_statement_lines_amount_positive", sql`${table.amount} > 0`),
    index("finance_statement_lines_transaction_idx").on(table.transactionId),
  ],
);

/**
 * What fixing an entry took out of a balance check, so changing the entry back
 * puts it back. One with no check says only that an entry read from a statement
 * was confirmed then: a check made since has counted it.
 */
export const financeCheckAdjustments = pgTable(
  "finance_check_adjustments",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => financeAccounts.id, { onDelete: "cascade" }),
    // Neither is a foreign key: undoing has to work after either row is gone.
    transactionId: text("transaction_id").notNull(),
    checkId: text("check_id"),
    /** Minor units taken out of the check; money in is positive. */
    amount: bigint("amount", { mode: "number" }).notNull(),
    /** The check's row, when nothing was left of it and it was removed. */
    removedCheck: jsonb("removed_check").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
  },
  (table) => [
    index("finance_check_adjustments_transaction_idx").on(
      table.userId,
      table.transactionId,
    ),
    index("finance_check_adjustments_check_idx").on(
      table.userId,
      table.checkId,
    ),
  ],
);

/**
 * A bill or receipt attached to a transaction. The file itself lives in the
 * install's storage connectors (Drive, S3 or both, chosen by a site admin);
 * this row is what the app knows about it, and `finance_attachment_copies`
 * says where each copy is.
 *
 * `transactionId` is empty between upload and save: files are uploaded as
 * they are dropped, before the transaction they belong to exists. An upload
 * still unclaimed a day later is swept (see `sweepUnclaimedAttachments`).
 */
export const financeAttachments = pgTable(
  "finance_attachments",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    transactionId: text("transaction_id").references(
      () => financeTransactions.id,
      { onDelete: "cascade" },
    ),
    fileName: text("file_name").notNull(),
    /** Read from the file's own bytes at upload, never the browser's claim. */
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    uploadedBy: text("uploaded_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("finance_attachments_transaction_id_idx").on(table.transactionId),
    index("finance_attachments_user_created_idx").on(
      table.userId,
      table.createdAt,
    ),
  ],
);

/**
 * One stored copy of an attachment: which connector holds it and the
 * connector's own name for it (an S3 key or a Drive file id). Only copies
 * that were actually written get a row, so a preview reads from any row.
 */
export const financeAttachmentCopies = pgTable(
  "finance_attachment_copies",
  {
    attachmentId: text("attachment_id")
      .notNull()
      .references(() => financeAttachments.id, { onDelete: "cascade" }),
    connectorId: text("connector_id")
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    objectRef: text("object_ref").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.attachmentId, table.connectorId] }),
    index("finance_attachment_copies_connector_id_idx").on(table.connectorId),
  ],
);

/**
 * Which part of a month's settlement an item sits in: the bills paid every
 * month (transfers between your own accounts among them, shown as their own
 * step), or the budget, a forecast of what is left if it is spent. A budget
 * line is never paid, so it never links a transaction.
 */
export const financeSettlementSectionEnum = pgEnum(
  "finance_settlement_section",
  ["bills", "budget"],
);

/**
 * A payment that recurs every month (a card bill, rent, a loan EMI, a
 * transfer to savings), kept so each month's settlement starts from the list
 * instead of being typed again.
 *
 * `amount` is the usual amount; null means it changes every month. A card
 * bill with no amount starts from the card's outstanding balance instead.
 * The accounts and category are defaults, so a deleted one leaves the
 * template in place with that field empty rather than deleting it.
 */
export const financeRecurringBills = pgTable(
  "finance_recurring_bills",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: financeTransactionTypeEnum("type").default("transaction").notNull(),
    /** Where the money is paid from. */
    accountId: text("account_id").references(() => financeAccounts.id, {
      onDelete: "set null",
    }),
    /** The card paid or the account moved to, for those two types. */
    targetAccountId: text("target_account_id").references(
      () => financeAccounts.id,
      { onDelete: "set null" },
    ),
    categoryId: text("category_id").references(() => financeCategories.id, {
      onDelete: "set null",
    }),
    amount: bigint("amount", { mode: "number" }),
    /** Family money: each month's line is set aside, then marked sent. */
    sendLater: boolean("send_later").default(false).notNull(),
    position: integer("position").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "finance_recurring_bills_send_later_transfer",
      sql`not ${table.sendLater} or ${table.type} = 'transfer'`,
    ),
    check(
      "finance_recurring_bills_amount_positive",
      sql`${table.amount} is null or ${table.amount} > 0`,
    ),
    index("finance_recurring_bills_user_idx").on(table.userId, table.position),
  ],
);

/**
 * One month's settlement: the checklist of what gets paid at month end, the
 * way a sheet per month in a spreadsheet works. `month` is `YYYY-MM`.
 */
export const financeSettlements = pgTable(
  "finance_settlements",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    month: text("month").notNull(),
    /**
     * When the cycle starts: the moment on salary day it was settled. Its
     * length follows the salary rather than the calendar.
     */
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    /**
     * When it ends, exclusive. Null runs it until the next cycle starts (or
     * on, while it is the latest).
     */
    periodEnd: timestamp("period_end", { withTimezone: true }),
    /** The salary credit that opened the cycle, when one was recorded. */
    salaryTransactionId: text("salary_transaction_id").references(
      (): AnyPgColumn => financeTransactions.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("finance_settlements_user_month_key").on(table.userId, table.month),
    unique("finance_settlements_user_period_start_key").on(
      table.userId,
      table.periodStart,
    ),
    check(
      "finance_settlements_period_order",
      sql`${table.periodEnd} is null or ${table.periodEnd} > ${table.periodStart}`,
    ),
  ],
);

/**
 * One line of a settlement. A bill or transfer is planned until it is paid;
 * paying it creates a real transaction and links it here, so the balance
 * moves through the same ledger as any other transaction. Deleting that
 * transaction clears the link and the line is pending again. A budget line
 * only names an account and an amount for the forecast.
 */
export const financeSettlementItems = pgTable(
  "finance_settlement_items",
  {
    id: text("id").primaryKey(),
    settlementId: text("settlement_id")
      .notNull()
      .references(() => financeSettlements.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    recurringBillId: text("recurring_bill_id").references(
      () => financeRecurringBills.id,
      { onDelete: "set null" },
    ),
    section: financeSettlementSectionEnum("section").default("bills").notNull(),
    name: text("name").notNull(),
    type: financeTransactionTypeEnum("type").default("transaction").notNull(),
    accountId: text("account_id").references(() => financeAccounts.id, {
      onDelete: "set null",
    }),
    targetAccountId: text("target_account_id").references(
      () => financeAccounts.id,
      { onDelete: "set null" },
    ),
    categoryId: text("category_id").references(() => financeCategories.id, {
      onDelete: "set null",
    }),
    /** Null until it is known, as for a card bill before the statement. */
    amount: bigint("amount", { mode: "number" }),
    /**
     * A line priced in another currency, as typed (in hundredths). `amount`
     * is its rupee value at `exchangeRate`, the rate for `exchangeRateDate`;
     * paying it converts again at the rate for the day it is paid. All four
     * are set together or not at all.
     */
    originalAmount: bigint("original_amount", { mode: "number" }),
    originalCurrency: text("original_currency"),
    exchangeRate: doublePrecision("exchange_rate"),
    exchangeRateDate: date("exchange_rate_date"),
    notes: text("notes"),
    position: integer("position").default(0).notNull(),
    transactionId: text("transaction_id").references(
      () => financeTransactions.id,
      { onDelete: "set null" },
    ),
    /**
     * Off: ticking the line marks it done without recording a transaction,
     * for a month entered after the fact whose payments are already in the
     * balances.
     */
    recordTransaction: boolean("record_transaction").default(true).notNull(),
    /** Off: left out of the sheet's totals and the balance forecast. */
    countInTotal: boolean("count_in_total").default(true).notNull(),
    /**
     * Whether the next cycle starts with this line. Only bills and transfers
     * use it: a budget line always carries forward, so the flag is ignored
     * there (and kept true).
     */
    repeats: boolean("repeats").default(true).notNull(),
    /**
     * Family money set aside on salary day and sent a day or two later: a
     * transfer from `accountId` to the parking account `targetAccountId`.
     * Ticking it records the set-aside transfer (`transactionId`, matched
     * like any bill); `sentAt` is when the owner marked it sent, with the
     * later debits from the parking account linked in
     * `finance_settlement_item_sends` (none is allowed).
     */
    sendLater: boolean("send_later").default(false).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    /** Imported transactions the owner said are not this line's payment. */
    dismissedMatches: text("dismissed_matches")
      .array()
      .default(sql`'{}'::text[]`)
      .notNull(),
    /**
     * When the line was linked to a payment that already existed (the bank's
     * alert imported from mail, or a row typed by hand) rather than recording
     * one. Set with `transactionId`: a linked line with this null was
     * recorded by the tick itself and is waiting for the bank's alert, which
     * merges into it when it arrives. Undoing a matched line unlinks the
     * real transaction instead of deleting it.
     */
    matchedAt: timestamp("matched_at", { withTimezone: true }),
    /** When a line that records no transaction was ticked done. */
    doneAt: timestamp("done_at", { withTimezone: true }),
    /**
     * When the payment happened, chosen before it is ticked, as for a past
     * month: ticking dates the transaction (or `doneAt`) here instead of now.
     */
    payAt: timestamp("pay_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    // Family money is a transfer on the bills sheet, sent only once set aside.
    check(
      "finance_settlement_items_send_later_shape",
      sql`(${table.sendLater} or ${table.sentAt} is null) and (not ${table.sendLater} or (${table.section} = 'bills' and ${table.type} = 'transfer'))`,
    ),
    check(
      "finance_settlement_items_amount_positive",
      sql`${table.amount} is null or ${table.amount} > 0`,
    ),
    check(
      "finance_settlement_items_conversion_shape",
      sql`(${table.originalAmount} is null) = (${table.originalCurrency} is null) and (${table.originalAmount} is null) = (${table.exchangeRate} is null) and (${table.originalAmount} is null) = (${table.exchangeRateDate} is null)`,
    ),
    check(
      "finance_settlement_items_budget_unpaid",
      sql`${table.section} <> 'budget' or (${table.transactionId} is null and ${table.doneAt} is null)`,
    ),
    // Done one way or the other, never both.
    check(
      "finance_settlement_items_done_once",
      sql`${table.transactionId} is null or ${table.doneAt} is null`,
    ),
    index("finance_settlement_items_settlement_idx").on(
      table.settlementId,
      table.position,
    ),
    uniqueIndex("finance_settlement_items_transaction_idx")
      .on(table.transactionId)
      .where(sql`${table.transactionId} is not null`),
    // One budget line per category per cycle, so actual spending maps to a
    // single plan.
    uniqueIndex("finance_settlement_items_budget_category_idx")
      .on(table.settlementId, table.categoryId)
      .where(
        sql`${table.section} = 'budget' and ${table.categoryId} is not null`,
      ),
  ],
);

/**
 * A named plan for a whole cycle, saved from a cycle's sheet and used to start
 * or fill another: a bonus month, a month away, a leaner budget.
 */
export const financeSettlementTemplates = pgTable(
  "finance_settlement_templates",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("finance_settlement_templates_user_name_key").on(
      table.userId,
      table.name,
    ),
  ],
);

/**
 * The later debits from a send-later line's parking account that together
 * are the money going out (ATM cash, UPI to family). A transaction is one
 * line's send at most; deleting it drops the link.
 */
export const financeSettlementItemSends = pgTable(
  "finance_settlement_item_sends",
  {
    itemId: text("item_id")
      .notNull()
      .references(() => financeSettlementItems.id, { onDelete: "cascade" }),
    transactionId: text("transaction_id")
      .notNull()
      .references(() => financeTransactions.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.itemId, table.transactionId] }),
    uniqueIndex("finance_settlement_item_sends_transaction_idx").on(
      table.transactionId,
    ),
  ],
);

/**
 * One line of a template: a settlement item with nothing of the month it came
 * from. `amount` is null where it varies, and a card bill with no amount
 * starts at what the card owes, as a recurring bill does. Like a recurring
 * bill, a deleted account or category leaves the line with that field empty.
 */
export const financeSettlementTemplateItems = pgTable(
  "finance_settlement_template_items",
  {
    id: text("id").primaryKey(),
    templateId: text("template_id")
      .notNull()
      .references(() => financeSettlementTemplates.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    recurringBillId: text("recurring_bill_id").references(
      () => financeRecurringBills.id,
      { onDelete: "set null" },
    ),
    section: financeSettlementSectionEnum("section").default("bills").notNull(),
    name: text("name").notNull(),
    type: financeTransactionTypeEnum("type").default("transaction").notNull(),
    accountId: text("account_id").references(() => financeAccounts.id, {
      onDelete: "set null",
    }),
    targetAccountId: text("target_account_id").references(
      () => financeAccounts.id,
      { onDelete: "set null" },
    ),
    categoryId: text("category_id").references(() => financeCategories.id, {
      onDelete: "set null",
    }),
    amount: bigint("amount", { mode: "number" }),
    notes: text("notes"),
    recordTransaction: boolean("record_transaction").default(true).notNull(),
    countInTotal: boolean("count_in_total").default(true).notNull(),
    sendLater: boolean("send_later").default(false).notNull(),
    position: integer("position").default(0).notNull(),
  },
  (table) => [
    check(
      "finance_settlement_template_items_amount_positive",
      sql`${table.amount} is null or ${table.amount} > 0`,
    ),
    index("finance_settlement_template_items_template_idx").on(
      table.templateId,
      table.position,
    ),
  ],
);

/**
 * "Payments to this merchant are this category", learned when a
 * transaction is filed by hand and applied to the next one that arrives
 * uncategorised. `merchantKey` is `merchantKey()` in
 * `lib/finance/categorize.ts`: the payee or description reduced to the words
 * that stay the same from one payment to the next.
 */
export const financeCategoryRules = pgTable(
  "finance_category_rules",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    merchantKey: text("merchant_key").notNull(),
    categoryId: text("category_id")
      .notNull()
      .references(() => financeCategories.id, { onDelete: "cascade" }),
    /** How many transactions it has filed, for the rules list. */
    hits: integer("hits").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("finance_category_rules_user_key_idx").on(
      table.userId,
      table.merchantKey,
    ),
    index("finance_category_rules_category_id_idx").on(table.categoryId),
  ],
);

/**
 * One owner's alert thresholds. A missing row means the defaults in
 * `lib/finance/preferences.ts`, so nothing has to be set up first.
 */
export const financePreferences = pgTable("finance_preferences", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  /** A single spend at or above this is flagged. Minor units. */
  largeSpendThreshold: bigint("large_spend_threshold", {
    mode: "number",
  }).notNull(),
  /** A budget line warns at this share of its plan, 1-100. */
  budgetAlertPercent: integer("budget_alert_percent").notNull(),
  /** Spends below this count as small, for the leaks view. Minor units. */
  smallSpendThreshold: bigint("small_spend_threshold", {
    mode: "number",
  }).notNull(),
  /** Whether the daily summary email is sent. Urgent alerts always are. */
  summaryEnabled: boolean("summary_enabled").default(true).notNull(),
  /** Wall-clock `HH:MM` in the finance time zone the summary goes out at. */
  summaryTime: text("summary_time").default("20:00").notNull(),
  /** The `YYYY-MM-DD` the last summary was claimed for, so it goes once a day. */
  summaryLastDay: text("summary_last_day"),
  /** Whether new spending is shared with the family, or asks each time. */
  familyDefault: financeFamilyDefaultEnum("family_default")
    .default("ask")
    .notNull(),
  /**
   * When the owner last set aside the uncategorised nudge. Only rows added
   * after it count towards the nudge again; null counts every one.
   */
  uncategorisedDismissedAt: timestamp("uncategorised_dismissed_at", {
    withTimezone: true,
  }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/**
 * What an account's owner lets one family member do with it. No row means
 * Hidden. Rows are removed when either person leaves the family or the family
 * or account goes, so rejoining needs a fresh grant. `showBalance` is a
 * separate opt-in: a balance that moves can reveal private spending.
 */
export const financeAccountShare = pgTable(
  "finance_account_share",
  {
    familyId: text("family_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => financeAccounts.id, { onDelete: "cascade" }),
    granteeId: text("grantee_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    level: financeAccountShareLevelEnum("level").notNull(),
    showBalance: boolean("show_balance").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.granteeId] }),
    index("finance_account_share_family_idx").on(table.familyId),
    index("finance_account_share_grantee_idx").on(
      table.granteeId,
      table.familyId,
    ),
  ],
);

export const financeSubscriptionDecisionEnum = pgEnum(
  "finance_subscription_decision",
  ["keep", "cancel"],
);

/**
 * What the owner decided about a repeating payment the app found. `cancel`
 * stays on record so a charge that keeps arriving afterwards can be flagged.
 */
export const financeSubscriptions = pgTable(
  "finance_subscriptions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    merchantKey: text("merchant_key").notNull(),
    label: text("label").notNull(),
    decision: financeSubscriptionDecisionEnum("decision").notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("finance_subscriptions_user_key_idx").on(
      table.userId,
      table.merchantKey,
    ),
  ],
);

/**
 * A review finding the owner looked at and kept as it is: "these are two
 * real payments", "that charge is fine". `key` names the finding
 * (`dup:<ids>` or `flag:<id>`), so the same rows are not raised again.
 */
export const financeReviewDismissals = pgTable(
  "finance_review_dismissals",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.key] })],
);

/**
 * A pgvector `vector` with no fixed width. The width belongs to whichever
 * embedding model a site admin picks, and changes when they pick another;
 * a typed `vector(1536)` would need a migration for that. The cost is no
 * ANN index, which one owner's few thousand rows do not need: an exact scan
 * filtered to one owner and one model is fast and never misses.
 */
const embeddingVector = customType<{ data: number[]; driverData: string }>({
  dataType: () => "vector",
  toDriver: (value) => JSON.stringify(value),
  fromDriver: (value) => value.slice(1, -1).split(",").map(Number),
});

export const financeEmbeddingSourceEnum = pgEnum("finance_embedding_source", [
  "transaction",
  "category",
  "category_rule",
  "settlement_item",
  "recurring_bill",
  "subscription",
]);

/**
 * The meaning of a finance row's words, as the install's embedding model
 * reads them: for filing a transaction like its nearest filed neighbours,
 * searching by meaning, and telling that two payee spellings are one payee.
 * Kept apart from the rows themselves so listing transactions never drags
 * vectors along. See `lib/finance/embeddings.ts` for what text each source
 * contributes, and `embedding-store.ts` for how it is kept current.
 *
 * Exactly one source column is set, and deleting that row deletes this one.
 * `model` names the model that produced the vector: vectors from different
 * models are not comparable, so every lookup filters on it, and switching
 * models re-embeds rows in the background. `contentHash` is the hash of the
 * text that was embedded, so a row whose words did not change is not sent
 * again.
 */
export const financeEmbeddings = pgTable(
  "finance_embeddings",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    source: financeEmbeddingSourceEnum("source").notNull(),
    transactionId: text("transaction_id").references(
      () => financeTransactions.id,
      { onDelete: "cascade" },
    ),
    categoryId: text("category_id").references(() => financeCategories.id, {
      onDelete: "cascade",
    }),
    categoryRuleId: text("category_rule_id").references(
      () => financeCategoryRules.id,
      { onDelete: "cascade" },
    ),
    settlementItemId: text("settlement_item_id").references(
      () => financeSettlementItems.id,
      { onDelete: "cascade" },
    ),
    recurringBillId: text("recurring_bill_id").references(
      () => financeRecurringBills.id,
      { onDelete: "cascade" },
    ),
    subscriptionId: text("subscription_id").references(
      () => financeSubscriptions.id,
      { onDelete: "cascade" },
    ),
    model: text("model").notNull(),
    contentHash: text("content_hash").notNull(),
    embedding: embeddingVector("embedding").notNull(),
    /** When the source row was last compared, embedded or not. */
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "finance_embeddings_one_source",
      sql`num_nonnulls(${table.transactionId}, ${table.categoryId}, ${table.categoryRuleId}, ${table.settlementItemId}, ${table.recurringBillId}, ${table.subscriptionId}) = 1`,
    ),
    check(
      "finance_embeddings_source_shape",
      sql`case ${table.source}
        when 'transaction' then ${table.transactionId} is not null
        when 'category' then ${table.categoryId} is not null
        when 'category_rule' then ${table.categoryRuleId} is not null
        when 'settlement_item' then ${table.settlementItemId} is not null
        when 'recurring_bill' then ${table.recurringBillId} is not null
        when 'subscription' then ${table.subscriptionId} is not null
      end`,
    ),
    uniqueIndex("finance_embeddings_transaction_idx").on(table.transactionId),
    uniqueIndex("finance_embeddings_category_idx").on(table.categoryId),
    uniqueIndex("finance_embeddings_category_rule_idx").on(
      table.categoryRuleId,
    ),
    uniqueIndex("finance_embeddings_settlement_item_idx").on(
      table.settlementItemId,
    ),
    uniqueIndex("finance_embeddings_recurring_bill_idx").on(
      table.recurringBillId,
    ),
    uniqueIndex("finance_embeddings_subscription_idx").on(table.subscriptionId),
    index("finance_embeddings_user_model_source_idx").on(
      table.userId,
      table.model,
      table.source,
    ),
  ],
);

export const financeInstitutionsRelations = relations(
  financeInstitutions,
  ({ many }) => ({
    accounts: many(financeAccounts),
    limitGroups: many(financeCreditLimitGroups),
  }),
);

export const financeCreditLimitGroupsRelations = relations(
  financeCreditLimitGroups,
  ({ one, many }) => ({
    institution: one(financeInstitutions, {
      fields: [financeCreditLimitGroups.institutionId],
      references: [financeInstitutions.id],
    }),
    cards: many(financeAccounts),
  }),
);

export const financeAccountsRelations = relations(
  financeAccounts,
  ({ one, many }) => ({
    institution: one(financeInstitutions, {
      fields: [financeAccounts.institutionId],
      references: [financeInstitutions.id],
    }),
    limitGroup: one(financeCreditLimitGroups, {
      fields: [financeAccounts.limitGroupId],
      references: [financeCreditLimitGroups.id],
    }),
    instruments: many(financeInstruments),
  }),
);

export const financeInstrumentsRelations = relations(
  financeInstruments,
  ({ one }) => ({
    account: one(financeAccounts, {
      fields: [financeInstruments.accountId],
      references: [financeAccounts.id],
    }),
  }),
);

export const financeCategoriesRelations = relations(
  financeCategories,
  ({ one, many }) => ({
    parent: one(financeCategories, {
      fields: [financeCategories.parentId],
      references: [financeCategories.id],
      relationName: "finance_category_parent",
    }),
    children: many(financeCategories, {
      relationName: "finance_category_parent",
    }),
  }),
);

export const financeEmailImportsRelations = relations(
  financeEmailImports,
  ({ one, many }) => ({
    connection: one(googleConnections, {
      fields: [financeEmailImports.connectionId],
      references: [googleConnections.id],
    }),
    transactions: many(financeTransactions),
  }),
);

export const financeTransactionsRelations = relations(
  financeTransactions,
  ({ one }) => ({
    account: one(financeAccounts, {
      fields: [financeTransactions.accountId],
      references: [financeAccounts.id],
    }),
    instrument: one(financeInstruments, {
      fields: [financeTransactions.instrumentId],
      references: [financeInstruments.id],
    }),
    category: one(financeCategories, {
      fields: [financeTransactions.categoryId],
      references: [financeCategories.id],
    }),
    emailImport: one(financeEmailImports, {
      fields: [financeTransactions.emailImportId],
      references: [financeEmailImports.id],
    }),
  }),
);

/**
 * A conversation with the finance assistant. The whole exchange is kept as
 * the model saw it, tool calls and results included, so a chat picked up
 * later goes on from exactly where it stopped; `pending` holds the changes
 * it proposed that are still waiting for approval.
 *
 * `userId` is the account owner whose records the chat reads and edits, as
 * on every finance table; `authorId` is who is chatting, so a teammate's
 * chats stay their own.
 */
export const financeAssistantChats = pgTable(
  "finance_assistant_chats",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    authorId: text("author_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    history: jsonb("history").$type<AgentMessage[]>().default([]).notNull(),
    pending: jsonb("pending").$type<AssistantPendingCall[] | null>(),
    /**
     * The model this chat runs on, picked in the chat; both null to follow
     * the install's text model.
     */
    provider: text("provider"),
    model: text("model"),
    /** Bumped on every save, so two tabs can't both answer one turn. */
    version: integer("version").default(0).notNull(),
    /**
     * Set while approved changes are running, cleared by the save that
     * records their results. Until then no other message may answer those
     * calls, which would mark changes that did run as skipped. It lapses on
     * its own, so a crash mid-run doesn't hold the chat for good.
     */
    runningUntil: timestamp("running_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("finance_assistant_chats_author_idx").on(
      table.authorId,
      table.userId,
      table.updatedAt,
    ),
  ],
);

export type FinanceInstitution = typeof financeInstitutions.$inferSelect;
export type FinanceCreditLimitGroup =
  typeof financeCreditLimitGroups.$inferSelect;
export type FinanceAccount = typeof financeAccounts.$inferSelect;
export type FinanceInstrument = typeof financeInstruments.$inferSelect;
export type FinanceAccountType =
  (typeof financeAccountTypeEnum.enumValues)[number];
export type FinanceInstrumentType =
  (typeof financeInstrumentTypeEnum.enumValues)[number];
export type FinanceCategory = typeof financeCategories.$inferSelect;
export type FinanceCategoryKind =
  (typeof financeCategoryKindEnum.enumValues)[number];
export type FinanceTransaction = typeof financeTransactions.$inferSelect;
export type FinanceTransactionType =
  (typeof financeTransactionTypeEnum.enumValues)[number];
export type FinanceTransactionDirection =
  (typeof financeTransactionDirectionEnum.enumValues)[number];
export type FinanceTransactionStatus =
  (typeof financeTransactionStatusEnum.enumValues)[number];
export type FinanceTransactionScope =
  (typeof financeTransactionScopeEnum.enumValues)[number];
export type FinanceFamilyDefault =
  (typeof financeFamilyDefaultEnum.enumValues)[number];
export type FinanceAccountShareLevel =
  (typeof financeAccountShareLevelEnum.enumValues)[number];
export type FinanceTransactionSource =
  (typeof financeTransactionSourceEnum.enumValues)[number];
export type FinanceEmailImport = typeof financeEmailImports.$inferSelect;
export type FinanceEmailImportStatus =
  (typeof financeEmailImportStatusEnum.enumValues)[number];
export type FinanceAttachment = typeof financeAttachments.$inferSelect;
export type FinanceAttachmentCopy = typeof financeAttachmentCopies.$inferSelect;
export type FinanceRecurringBill = typeof financeRecurringBills.$inferSelect;
export type FinanceSettlement = typeof financeSettlements.$inferSelect;
export type FinanceSettlementItem = typeof financeSettlementItems.$inferSelect;
export type FinanceSettlementTemplate =
  typeof financeSettlementTemplates.$inferSelect;
export type FinanceSettlementTemplateItem =
  typeof financeSettlementTemplateItems.$inferSelect;
export type FinanceCategoryRule = typeof financeCategoryRules.$inferSelect;
export type FinancePreferences = typeof financePreferences.$inferSelect;
export type FinanceSubscription = typeof financeSubscriptions.$inferSelect;
export type FinanceSubscriptionDecision =
  (typeof financeSubscriptionDecisionEnum.enumValues)[number];
export type FinanceSettlementSection =
  (typeof financeSettlementSectionEnum.enumValues)[number];
export type FinanceMailbox = typeof financeMailboxes.$inferSelect;
export type FinanceMailSyncRun = typeof financeMailSyncRuns.$inferSelect;
export type FinanceMailQuery = typeof financeMailQueries.$inferSelect;
export type FinanceEmbedding = typeof financeEmbeddings.$inferSelect;
export type FinanceEmbeddingSource =
  (typeof financeEmbeddingSourceEnum.enumValues)[number];
export type FinanceAssistantChat = typeof financeAssistantChats.$inferSelect;
export type FinanceSecret = typeof financeSecrets.$inferSelect;
export type FinanceStatementSource =
  typeof financeStatementSources.$inferSelect;
export type FinanceStatement = typeof financeStatements.$inferSelect;
export type FinanceStatementStatus =
  (typeof financeStatementStatusEnum.enumValues)[number];
export type FinanceStatementLine = typeof financeStatementLines.$inferSelect;
