import type {
  FinanceAccountType,
  FinanceInstrumentType,
  FinanceTransactionDirection,
  FinanceTransactionStatus,
  FinanceTransactionType,
} from "@/lib/db/schema/finance";

/**
 * The zone transaction times are entered, grouped and filtered in. Accounts
 * are rupee accounts and there is no per-user zone yet, so a fixed zone keeps
 * "which day was this" the same on the server, in the browser and in an
 * imported email's timestamp.
 */
export const FINANCE_TIME_ZONE = "Asia/Kolkata";

export const TRANSACTION_TYPE_LABEL: Record<FinanceTransactionType, string> = {
  transaction: "Transaction",
  bill_settlement: "Bill settlement",
  transfer: "Transfer",
};

export const DIRECTION_LABEL: Record<FinanceTransactionDirection, string> = {
  debit: "Money out",
  credit: "Money in",
};

export const TRANSACTION_STATUS_LABEL: Record<
  FinanceTransactionStatus,
  string
> = {
  confirmed: "Confirmed",
  needs_review: "Needs review",
  ignored: "Ignored",
  awaiting_approval: "Awaiting approval",
};

export const ACCOUNT_TYPE_LABEL: Record<FinanceAccountType, string> = {
  savings: "Savings account",
  current: "Current account",
  cash: "Cash",
  credit_card: "Credit card",
  fixed_deposit: "Fixed deposit",
  recurring_deposit: "Recurring deposit",
  loan: "Loan",
};

/**
 * Account types whose balance is money owed rather than money held. Spending
 * raises it, a payment lowers it, and it never counts as money you have.
 */
const LIABILITY_TYPES: readonly FinanceAccountType[] = ["credit_card", "loan"];

export function isLiability(type: FinanceAccountType): boolean {
  return LIABILITY_TYPES.includes(type);
}

/** Account types that lock money away until a maturity date. */
export function isDeposit(type: FinanceAccountType): boolean {
  return type === "fixed_deposit" || type === "recurring_deposit";
}

/** How close a deposit is to paying out before the overview flags it. */
export const MATURITY_NOTICE_DAYS = 30;

/**
 * Reads a typed annual interest rate, `7.25` or `7.25%`, into basis points
 * (725). Null for anything else, or a rate outside 0-50%.
 */
export function parseRate(input: string): number | null {
  const cleaned = input.trim().replace(/%$/, "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const bp = Math.round(Number(cleaned) * 100);
  return bp > 0 && bp <= 5000 ? bp : null;
}

/** Basis points back to the plain number an input field shows. */
export function rateInputValue(bp: number | null | undefined): string {
  return bp == null ? "" : String(bp / 100);
}

export function formatRate(bp: number): string {
  return `${(bp / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;
}

export type MaturityProjection = {
  /** What the deposit pays out on its maturity date. */
  amount: number;
  /** Everything put in by maturity: the deposit, or every installment. */
  invested: number;
  interest: number;
  /** A recurring deposit's installments: all of them, and those due so far. */
  installments: { total: number; paid: number } | null;
};

const YEAR_DAYS = 365;

function dayNumber(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) / 86_400_000;
}

/** Whole months from one `YYYY-MM-DD` to a later one. */
function monthsBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0);
}

/**
 * What a deposit is projected to pay out, compounding quarterly as Indian
 * banks do. Null when something it needs is missing, or the deposit has
 * already matured.
 *
 * - A recurring deposit pays its installment every month from the start date
 *   to maturity, and each installment earns from the month it is paid. The
 *   balance plays no part: it already holds the interest earned so far.
 * - A fixed deposit grows its balance, the amount deposited, from the start
 *   date. Without a start date the balance is taken as its value today.
 */
export function projectMaturity(
  deposit: {
    type: FinanceAccountType;
    balance: number;
    interestRate: number | null;
    installment: number | null;
    startDate: string | null;
    maturityDate: string | null;
  },
  today: string,
): MaturityProjection | null {
  if (!isDeposit(deposit.type)) return null;
  const { interestRate, maturityDate, startDate } = deposit;
  if (interestRate == null || !maturityDate || maturityDate <= today) {
    return null;
  }
  const quarterly = interestRate / 10_000 / 4;
  const result = (
    amount: number,
    invested: number,
    installments: MaturityProjection["installments"] = null,
  ): MaturityProjection => {
    const rounded = Math.round(amount);
    return {
      amount: rounded,
      invested,
      interest: rounded - invested,
      installments,
    };
  };

  if (deposit.type === "recurring_deposit") {
    const installment = deposit.installment;
    if (!installment || !startDate || startDate >= maturityDate) return null;
    const total = monthsBetween(startDate, maturityDate);
    if (total <= 0) return null;
    // The installment paid in month `k` before maturity earns for `k` months.
    let amount = 0;
    for (let k = 1; k <= total; k++) {
      amount += installment * (1 + quarterly) ** (k / 3);
    }
    const paid =
      today < startDate
        ? 0
        : Math.min(total, monthsBetween(startDate, today) + 1);
    return result(amount, installment * total, { total, paid });
  }

  const from = startDate && startDate < maturityDate ? startDate : today;
  const days = dayNumber(maturityDate) - dayNumber(from);
  const principal = Math.max(0, deposit.balance);
  return result(
    principal * (1 + quarterly) ** ((4 * days) / YEAR_DAYS),
    principal,
  );
}

/** Account types that carry an interest rate. */
export function hasInterestRate(type: FinanceAccountType): boolean {
  return isDeposit(type) || type === "loan";
}

/**
 * The interest a loan charges over the next month, on a reducing balance:
 * a twelfth of the yearly rate on what is still owed.
 */
export function monthlyLoanInterest(loan: {
  balance: number;
  interestRate: number | null;
}): number | null {
  if (loan.interestRate == null || loan.balance <= 0) return null;
  return Math.round((loan.balance * loan.interestRate) / 10_000 / 12);
}

/** `day` of a `YYYY-MM` month, held to the month's last day. */
function dayOfMonth(month: string, day: number): string {
  const [year, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return `${month}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

function addMonths(month: string, count: number): string {
  let result = month;
  for (let i = 0; i < count; i++) result = nextMonth(result);
  return result;
}

export type LoanSchedule =
  | {
      endless: false;
      /** EMIs still to pay, the last one usually smaller. */
      emisLeft: number;
      /** The next EMI's date, when the loan has an EMI day. */
      nextEmi: string | null;
      /** The month the last EMI falls in. */
      lastEmiMonth: string;
      /** How the next EMI splits between interest and the principal. */
      nextInterest: number;
      nextPrincipal: number;
      /** Interest still to be paid over the rest of the loan. */
      interestLeft: number;
    }
  /** The EMI does not cover the month's interest, so the loan never ends. */
  | { endless: true };

/** Longer than any loan runs: 50 years of EMIs. */
const MAX_EMIS = 600;

/**
 * What is left of a loan repaid by a fixed EMI on a reducing balance: each
 * month a twelfth of the yearly rate is charged on what is owed, and the rest
 * of the EMI pays the principal down. Null without an EMI or a balance.
 */
export function loanSchedule(
  loan: {
    balance: number;
    interestRate: number | null;
    installment: number | null;
    dueDay: number | null;
  },
  today: string,
): LoanSchedule | null {
  const emi = loan.installment;
  if (!emi || loan.balance <= 0) return null;
  const monthly = (loan.interestRate ?? 0) / 10_000 / 12;

  let owed = loan.balance;
  let emisLeft = 0;
  let interestLeft = 0;
  let nextInterest = 0;
  let nextPrincipal = 0;
  while (owed > 0) {
    const interest = Math.round(owed * monthly);
    if (emi <= interest || emisLeft >= MAX_EMIS) return { endless: true };
    const principal = Math.min(owed, emi - interest);
    if (emisLeft === 0) {
      nextInterest = interest;
      nextPrincipal = principal;
    }
    owed -= principal;
    interestLeft += interest;
    emisLeft++;
  }

  const month = today.slice(0, 7);
  const thisMonth = loan.dueDay ? dayOfMonth(month, loan.dueDay) : null;
  // This month's EMI is still ahead until its day has passed.
  const firstMonth = thisMonth && thisMonth >= today ? month : nextMonth(month);
  return {
    endless: false,
    emisLeft,
    nextEmi: loan.dueDay ? dayOfMonth(firstMonth, loan.dueDay) : null,
    lastEmiMonth: addMonths(firstMonth, emisLeft - 1),
    nextInterest,
    nextPrincipal,
    interestLeft,
  };
}

/** `2027-03` as `Mar 2027`. */
export function formatMonthShort(month: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC",
    month: "short",
    year: "numeric",
  }).format(new Date(`${month}-15T00:00:00Z`));
}

/** How much of a loan has been repaid, for a progress bar. */
export function loanRepayment(loan: {
  balance: number;
  loanAmount: number | null;
}): { repaid: number; percent: number } | null {
  if (!loan.loanAmount || loan.loanAmount <= 0) return null;
  const repaid = Math.max(0, loan.loanAmount - Math.max(0, loan.balance));
  return {
    repaid,
    percent: Math.min(100, (repaid / loan.loanAmount) * 100),
  };
}

export const INSTRUMENT_TYPE_LABEL: Record<FinanceInstrumentType, string> = {
  debit_card: "Debit card",
  upi: "UPI",
};

/**
 * Which account types each instrument may spend from. A debit card draws on a
 * bank account; UPI can also sit on a RuPay credit card.
 */
export const INSTRUMENT_SOURCES: Record<
  FinanceInstrumentType,
  readonly FinanceAccountType[]
> = {
  debit_card: ["savings", "current"],
  upi: ["savings", "current", "credit_card"],
};

export function canFund(
  instrument: FinanceInstrumentType,
  account: FinanceAccountType,
): boolean {
  return INSTRUMENT_SOURCES[instrument].includes(account);
}

/**
 * Parses a typed amount into minor units (paise). Accepts Indian and Western
 * grouping (`1,50,000.5`, `150,000.50`) and a leading minus. Returns null for
 * anything else, including more than two decimal places.
 */
export function parseAmount(input: string): number | null {
  const cleaned = input.trim().replace(/[,\s₹]/g, "");
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const negative = cleaned.startsWith("-");
  const [whole, fraction = ""] = cleaned.replace("-", "").split(".");
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(minor)) return null;
  return negative ? -minor : minor;
}

/** Minor units back to the plain string an input field shows. */
export function amountInputValue(minor: number | null | undefined): string {
  if (minor == null) return "";
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const fraction = abs % 100;
  return `${sign}${Math.floor(abs / 100)}${fraction ? `.${String(fraction).padStart(2, "0")}` : ""}`;
}

export function formatMoney(minor: number, currency = "INR"): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency,
    maximumFractionDigits: minor % 100 === 0 ? 0 : 2,
  }).format(minor / 100);
}

/**
 * Clears a row's conversion. An amount typed over a converted one is no
 * longer that charge at that rate, so the record of it goes too.
 */
export const NO_CONVERSION = {
  originalAmount: null,
  originalCurrency: null,
  exchangeRate: null,
  exchangeRateDate: null,
} as const;

/**
 * What a charge in another currency was, for a row converted to rupees on
 * import: `USD 12.99 at ₹96.19 (5 Oct 2026 rate)`. Null for a rupee row.
 */
export function conversionLabel(row: {
  originalAmount: number | null;
  originalCurrency: string | null;
  exchangeRate: number | null;
  exchangeRateDate: string | null;
}): string | null {
  const { originalAmount, originalCurrency, exchangeRate, exchangeRateDate } =
    row;
  if (originalAmount == null || !originalCurrency || !exchangeRate) return null;
  const printed = `${originalCurrency} ${(originalAmount / 100).toLocaleString(
    "en-IN",
    { minimumFractionDigits: 2, maximumFractionDigits: 2 },
  )}`;
  const rate = `₹${exchangeRate.toLocaleString("en-IN", { maximumFractionDigits: 4 })}`;
  const day = exchangeRateDate
    ? new Date(`${exchangeRateDate}T00:00:00Z`).toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      })
    : null;
  return `${printed} at ${rate} per ${originalCurrency}${day ? ` (${day} rate)` : ""}`;
}

type AccountShape = {
  type: FinanceAccountType;
  institutionId: string | null;
  creditLimit: number | null;
  limitGroupId: string | null;
};

type GroupShape = { id: string; institutionId: string };

/**
 * A `limitGroupId` form value naming a standalone card instead of a pool:
 * saving starts a new shared limit from that card's limit and puts both
 * cards in it.
 */
export const SHARE_WITH_CARD_PREFIX = "card:";

/**
 * The rules an account must satisfy, independent of the database. Returns the
 * message to show, or null when the account is valid.
 */
export function validateAccount(
  account: AccountShape,
  group: GroupShape | null,
): string | null {
  if (account.type === "cash") {
    if (account.institutionId) return "Cash is not held at a bank.";
  } else if (!account.institutionId) {
    return "Choose the bank that holds this account.";
  }

  if (account.type !== "credit_card") {
    if (account.limitGroupId || account.creditLimit != null) {
      return "Only credit cards have a credit limit.";
    }
    return null;
  }

  if (account.creditLimit != null && account.creditLimit <= 0) {
    return "A credit limit must be more than zero.";
  }
  if (account.limitGroupId) {
    if (!group) return "That shared limit no longer exists.";
    if (group.institutionId !== account.institutionId) {
      return "A card can only share a limit with cards from the same bank.";
    }
    return null;
  }
  if (account.creditLimit == null) {
    return "Enter the card's credit limit, or add it to a shared limit.";
  }
  return null;
}

export type CardLike = {
  id: string;
  type: FinanceAccountType;
  balance: number;
  creditLimit: number | null;
  limitGroupId: string | null;
  dueDay?: number | null;
};

export type LimitGroupLike = { id: string; creditLimit: number };

export type LimitUsage = {
  limit: number;
  used: number;
  /** Never negative: an over-limit card has nothing left, not a debt of credit. */
  available: number;
  /** 0-100, capped, for a progress bar. */
  percent: number;
};

function usage(limit: number, used: number): LimitUsage {
  const available = Math.max(0, limit - used);
  const percent =
    limit > 0 ? Math.min(100, Math.max(0, (used / limit) * 100)) : 100;
  return { limit, used, available, percent };
}

/**
 * Which card's bill each credit card is on, by card id. Cards on a shared
 * limit usually print one statement between them: a pooled card with no due
 * day of its own is billed with the one pool member that has one, so its
 * spending and the payments made to its partner meet on a single bill. A pool
 * whose members each carry their own due day keeps a bill per card.
 */
export function billCards(
  cards: readonly {
    id: string;
    type: string;
    limitGroupId: string | null;
    dueDay?: number | null;
  }[],
): Map<string, string> {
  const credit = cards.filter((c) => c.type === "credit_card");
  const billed = new Map<string, string[]>();
  for (const card of credit) {
    if (!card.limitGroupId || !card.dueDay) continue;
    billed.set(card.limitGroupId, [
      ...(billed.get(card.limitGroupId) ?? []),
      card.id,
    ]);
  }
  const bills = new Map<string, string>();
  for (const card of credit) {
    const pool = card.limitGroupId ? billed.get(card.limitGroupId) : undefined;
    bills.set(
      card.id,
      !card.dueDay && pool?.length === 1 ? (pool[0] ?? card.id) : card.id,
    );
  }
  return bills;
}

/**
 * What the cards owe across their bills. Within one statement a card's
 * credit offsets its partner's debt; a credit on one bill pays nothing on
 * another, so each bill counts from zero up.
 */
export function owedOnBills(
  cards: readonly { id: string; balance: number }[],
  bills: ReadonlyMap<string, string>,
): number {
  const net = new Map<string, number>();
  for (const card of cards) {
    const bill = bills.get(card.id) ?? card.id;
    net.set(bill, (net.get(bill) ?? 0) + card.balance);
  }
  return [...net.values()].reduce((sum, n) => sum + Math.max(0, n), 0);
}

/** What the credit cards among `accounts` owe, netted within each bill. */
export function cardsOwed(accounts: readonly CardLike[]): number {
  const cards = accounts.filter((a) => a.type === "credit_card");
  return owedOnBills(cards, billCards(cards));
}

/** What cards and loans owe; an overpaid loan or bill counts as nothing. */
export function liabilitiesOwed(accounts: readonly CardLike[]): number {
  return accounts
    .filter((a) => a.type === "loan")
    .reduce((sum, a) => sum + Math.max(0, a.balance), cardsOwed(accounts));
}

/**
 * The balance of the bill `card` is on. The same as the card's own balance
 * unless it shares a statement, where a payment lands on one card while the
 * spending sits on its partner and neither figure means anything alone.
 */
export function billBalance(
  card: CardLike,
  accounts: readonly CardLike[],
): number {
  const cards = accounts.filter((a) => a.type === "credit_card");
  const bills = billCards(cards);
  const bill = bills.get(card.id);
  if (!bill) return card.balance;
  return cards
    .filter((c) => bills.get(c.id) === bill)
    .reduce((sum, c) => sum + c.balance, 0);
}

/** Pool usage: what its cards owe, netted within each bill. */
export function groupUsage(
  group: LimitGroupLike,
  accounts: readonly CardLike[],
): LimitUsage {
  return usage(
    group.creditLimit,
    cardsOwed(accounts.filter((a) => a.limitGroupId === group.id)),
  );
}

/**
 * What one card can still spend. In a pool that is the pool's remainder,
 * further capped by the card's own sub-limit when it has one.
 */
export function cardUsage(
  card: CardLike,
  groups: readonly LimitGroupLike[],
  accounts: readonly CardLike[],
): LimitUsage | null {
  if (card.type !== "credit_card") return null;
  const used = Math.max(0, billBalance(card, accounts));
  const group = card.limitGroupId
    ? groups.find((g) => g.id === card.limitGroupId)
    : undefined;

  if (!group) {
    return card.creditLimit == null ? null : usage(card.creditLimit, used);
  }

  const pool = groupUsage(group, accounts);
  if (card.creditLimit == null) {
    return { ...usage(group.creditLimit, used), available: pool.available };
  }
  const own = usage(card.creditLimit, used);
  return { ...own, available: Math.min(own.available, pool.available) };
}

export type FinanceTotals = {
  /** Money held in bank accounts, deposits and cash. */
  held: number;
  /** Owed on credit cards. */
  outstanding: number;
  /** Owed on loans. */
  loans: number;
  /** Credit still spendable, each shared pool counted once. */
  availableCredit: number;
  totalCredit: number;
};

export function financeTotals(
  accounts: readonly CardLike[],
  groups: readonly LimitGroupLike[],
): FinanceTotals {
  let held = 0;
  let loans = 0;
  let availableCredit = 0;
  let totalCredit = 0;

  for (const account of accounts) {
    if (account.type === "loan") {
      loans += Math.max(0, account.balance);
      continue;
    }
    if (account.type !== "credit_card") {
      held += account.balance;
      continue;
    }
    // Pooled cards are counted through their group below, so a shared limit
    // is not added once per card.
    if (!account.limitGroupId && account.creditLimit != null) {
      const own = usage(account.creditLimit, Math.max(0, account.balance));
      totalCredit += own.limit;
      availableCredit += own.available;
    }
  }

  for (const group of groups) {
    const pool = groupUsage(group, accounts);
    totalCredit += pool.limit;
    availableCredit += pool.available;
  }

  return {
    held,
    outstanding: cardsOwed(accounts),
    loans,
    availableCredit,
    totalCredit,
  };
}

/**
 * How a confirmed transaction moves its account's stored balance. A bank
 * account's balance is money held, so a debit lowers it; a card's or a loan's
 * balance is money owed, so a debit (a purchase, a disbursement) raises it and
 * a credit (a payment or a refund) lowers it.
 */
export function balanceDelta(
  accountType: FinanceAccountType,
  direction: FinanceTransactionDirection,
  amount: number,
): number {
  const raises = isLiability(accountType)
    ? direction === "debit"
    : direction === "credit";
  return raises ? amount : -amount;
}

/** `YYYY-MM-DD` of an instant, read in the finance zone. */
export function financeDayKey(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: FINANCE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** `YYYY-MM` for a month filter, or null when it is not one. */
export function parseMonth(value: string | undefined): string | null {
  if (!value || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return null;
  return value;
}

/** The month after `YYYY-MM`, for an exclusive upper bound. */
export function nextMonth(month: string): string {
  const [year, m] = month.split("-").map(Number);
  return m === 12
    ? `${year + 1}-01`
    : `${year}-${String(m + 1).padStart(2, "0")}`;
}

export type PostingRow = {
  type: FinanceTransactionType;
  status: FinanceTransactionStatus;
  direction: FinanceTransactionDirection;
  amount: number;
  accountId: string | null;
  settledAccountId: string | null;
};

export type Posting = { accountId: string; delta: number };

/**
 * The balance changes one row makes. Nothing until it is confirmed; then one
 * leg on its account, and for a bill settlement or a transfer a second leg
 * crediting the card it paid or the account it moved money to. `typeOf` looks up an account's type; a leg whose account is
 * gone is left out, since deleting an account deletes its rows with it.
 */
export function postings(
  row: PostingRow,
  typeOf: (accountId: string) => FinanceAccountType | undefined,
): Posting[] {
  if (row.status !== "confirmed") return [];
  const legs: [string | null, FinanceTransactionDirection][] = [
    [row.accountId, row.direction],
  ];
  if (row.type !== "transaction") {
    legs.push([row.settledAccountId, "credit"]);
  }
  return legs.flatMap(([accountId, direction]) => {
    const type = accountId ? typeOf(accountId) : undefined;
    return accountId && type
      ? [{ accountId, delta: balanceDelta(type, direction, row.amount) }]
      : [];
  });
}

/**
 * A bill settlement pays a credit card from money you hold. Returns the
 * message to show, or null when the pair is valid.
 */
export function validateSettlement(
  from: { id: string; type: FinanceAccountType },
  card: { id: string; type: FinanceAccountType },
): string | null {
  if (card.type !== "credit_card") return "Choose the credit card being paid.";
  if (isLiability(from.type)) {
    return "Pay the bill from a bank account or cash, not a card or a loan.";
  }
  if (from.id === card.id) return "An account can't pay itself.";
  return null;
}

/**
 * A transfer moves money you hold into another account you hold, or pays a
 * loan down. Paying a card is a bill settlement instead. A card is not a
 * source of transfers; a loan is, for a disbursement into a bank account.
 * Returns the message to show, or null when the pair is valid.
 */
export function validateTransfer(
  from: { id: string; type: FinanceAccountType },
  to: { id: string; type: FinanceAccountType },
): string | null {
  if (from.id === to.id) return "Choose two different accounts.";
  if (to.type === "credit_card") {
    return "Paying a card is a bill settlement, not a transfer.";
  }
  if (from.type === "credit_card") {
    return "Move money from a bank account or cash, not a card.";
  }
  if (from.type === "loan" && to.type === "loan") {
    return "A loan can't pay another loan.";
  }
  return null;
}

/** The pair rule for whichever two-legged type `type` is. */
export function validateCounterpart(
  type: Exclude<FinanceTransactionType, "transaction">,
  from: { id: string; type: FinanceAccountType },
  to: { id: string; type: FinanceAccountType },
): string | null {
  return type === "bill_settlement"
    ? validateSettlement(from, to)
    : validateTransfer(from, to);
}

const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

/**
 * Reads a typed or pasted date into `YYYY-MM-DD`. Day-first, as dates are
 * written in India and as a spreadsheet copies them: `15/09/2026`,
 * `15-9-26`, `15.09.2026`, `15-Sep-2026`, `15 Sep`, and ISO `2026-09-15`.
 * A missing year is `defaultYear`. Returns null for anything that is not a
 * real calendar date.
 */
export function parseDateInput(
  input: string,
  defaultYear: number,
): string | null {
  const value = input.trim().toLowerCase();
  let year: number;
  let month: number;
  let day: number;

  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  const numeric = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(
    value,
  );
  const named =
    /^(\d{1,2})[\s/.-]*([a-z]{3})[a-z]*\.?(?:[\s/.,-]+(\d{2}|\d{4}))?$/.exec(
      value,
    );
  if (iso) {
    [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  } else if (numeric) {
    day = Number(numeric[1]);
    month = Number(numeric[2]);
    year = numeric[3] ? Number(numeric[3]) : defaultYear;
  } else if (named) {
    day = Number(named[1]);
    month = MONTHS.indexOf(named[2]) + 1;
    year = named[3] ? Number(named[3]) : defaultYear;
  } else {
    return null;
  }
  if (year < 100) year += 2000;
  if (month < 1 || month > 12 || day < 1) return null;
  // Day 0 of the next month is the last day of this one.
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > lastDay) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** `YYYY-MM-DD` as a reader writes it: `15 Mar 2027`. */
export function formatDayWithYear(day: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(`${day}T00:00:00Z`));
}

/** `YYYY-MM-DD` back to the day-first form the batch grid shows. */
export function formatDateInput(day: string): string {
  const [year, month, date] = day.split("-");
  return `${date}/${month}/${year}`;
}

/**
 * Reads a typed or pasted direction. Blank is money out, the common case;
 * anything unrecognised is null so the cell can be flagged.
 */
export function parseDirection(
  input: string,
): FinanceTransactionDirection | null {
  const value = input.trim().toLowerCase();
  if (
    ["", "out", "debit", "dr", "-", "expense", "money out", "paid"].includes(
      value,
    )
  ) {
    return "debit";
  }
  if (
    ["in", "credit", "cr", "+", "income", "money in", "received"].includes(
      value,
    )
  ) {
    return "credit";
  }
  return null;
}

function normalizeName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Finds the one item a typed or pasted name means: an exact name first, then
 * the only name that starts with it, then the only name that contains it.
 * `names` lists every name an item answers to (an account also answers to its
 * last four digits). Null when nothing matches or the match is ambiguous, so
 * a guess is never filed under the wrong account.
 */
export function matchByName<T>(
  input: string,
  items: readonly T[],
  names: (item: T) => (string | null | undefined)[],
): T | null {
  const wanted = normalizeName(input);
  if (!wanted) return null;
  const named = items.map((item) => ({
    item,
    names: names(item)
      .filter((n): n is string => Boolean(n))
      .map(normalizeName),
  }));
  for (const test of [
    (n: string) => n === wanted,
    (n: string) => n.startsWith(wanted),
    (n: string) => n.includes(wanted),
  ]) {
    const hits = named.filter((entry) => entry.names.some(test));
    if (hits.length === 1) return hits[0].item;
    if (hits.length > 1) return null;
  }
  return null;
}

/**
 * The three parts of a month's settlement sheet. Bills and transfers are paid
 * and become transactions; the budget is only a forecast of what is left if
 * it is spent, so it never touches a balance.
 */
export type SettlementPart = "bills" | "transfer" | "budget";

export type PlannedPayment = {
  type: FinanceTransactionType;
  section: "bills" | "budget";
  accountId: string | null;
  targetAccountId: string | null;
  amount: number | null;
  /** Paid already, so the account's balance includes it. */
  done: boolean;
};

/**
 * Which part of the sheet an item belongs to. A transfer is stored as a bill
 * of type `transfer`, so the sheet shows it as its own step without a
 * separate section in the database.
 */
export function settlementPart(item: {
  section: "bills" | "budget";
  type: FinanceTransactionType;
}): SettlementPart {
  if (item.section === "budget") return "budget";
  return item.type === "transfer" ? "transfer" : "bills";
}

export type AccountProjection = {
  accountId: string;
  /** The stored balance now, paid items included. */
  current: number;
  /** What the bills still to pay move, negative for money out. */
  bills: number;
  /** What the transfers still to make move, in or out. */
  transfers: number;
  /** Once every pending bill and transfer is paid. */
  afterSettlement: number;
  /** What the budget plans to spend from it, as a negative. */
  budget: number;
  /** What would be left if the budget were spent too. */
  afterBudget: number;
};

/**
 * What each account will hold once a month's pending items are paid, the
 * balance rows of a settlement sheet. Paid items are already in the balance,
 * so only pending ones with a known amount move it, through the same postings
 * a confirmed transaction would make. Budget lines are never paid: each one
 * is taken off its account as a forecast.
 */
export function projectSettlement(
  accounts: readonly {
    id: string;
    type: FinanceAccountType;
    balance: number;
  }[],
  items: readonly PlannedPayment[],
): AccountProjection[] {
  const typeOf = (id: string) => accounts.find((a) => a.id === id)?.type;
  const projected = new Map(
    accounts.map((a) => [
      a.id,
      {
        accountId: a.id,
        current: a.balance,
        bills: 0,
        transfers: 0,
        afterSettlement: a.balance,
        budget: 0,
        afterBudget: a.balance,
      },
    ]),
  );
  for (const item of items) {
    if (!item.amount || !item.accountId) continue;
    const part = settlementPart(item);
    if (part === "budget") {
      const entry = projected.get(item.accountId);
      const type = typeOf(item.accountId);
      if (!entry || !type) continue;
      const delta = balanceDelta(type, "debit", item.amount);
      entry.budget += delta;
      entry.afterBudget += delta;
      continue;
    }
    if (item.done) continue;
    const legs = postings(
      {
        type: item.type,
        status: "confirmed",
        direction: "debit",
        amount: item.amount,
        accountId: item.accountId,
        settledAccountId:
          item.type === "transaction" ? null : item.targetAccountId,
      },
      typeOf,
    );
    for (const { accountId, delta } of legs) {
      const entry = projected.get(accountId);
      if (!entry) continue;
      if (part === "transfer") entry.transfers += delta;
      else entry.bills += delta;
      entry.afterSettlement += delta;
      entry.afterBudget += delta;
    }
  }
  return [...projected.values()];
}

/** `YYYY-MM-DDTHH:mm` in the finance zone, for a datetime-local input. */
export function toWallClock(at: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: FINANCE_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
