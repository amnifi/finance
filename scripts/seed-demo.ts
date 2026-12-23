/**
 * Fills a fresh install with a believable demo: two people in one family,
 * about six months of Finance history ending today, and the cycles, bills
 * and sharing that make every Finance page show something.
 *
 *   DEMO_PASSWORD='...' pnpm db:seed:demo            # first run
 *   DEMO_PASSWORD='...' pnpm db:seed:demo --reset    # wipe the demo and rebuild
 *
 * Inside the production image (no .env file, variables already set):
 *
 *   DEMO_PASSWORD='...' pnpm exec tsx scripts/seed-demo.ts --reset
 *
 * Options (each also readable from the environment):
 *
 *   --email <addr>     DEMO_EMAIL          owner login   (demo@example.com)
 *   --partner <addr>   DEMO_PARTNER_EMAIL  member login  (partner@example.com)
 *   --password <pw>    DEMO_PASSWORD       both logins; required
 *   --months <n>       DEMO_MONTHS         history length, 1-24 (6)
 *   --seed <n>         DEMO_SEED           random seed, same seed same data (42)
 *   --reset            delete both demo accounts, and everything they own, first
 *
 * Every date is relative to the day it runs, so a nightly `--reset` keeps the
 * demo current. It touches only the two demo accounts: `--reset` refuses an
 * address that belongs to a site admin, and nothing else is deleted.
 *
 * Names of banks, employers and merchants are made up.
 *
 * Rows are written directly, not through the server actions: those need a
 * signed-in session and write an audit entry per row. Balances are worked out
 * with the same `postings` the ledger uses, so every stored balance equals
 * its opening amount plus the confirmed rows that touch it.
 */

import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { eq, inArray } from "drizzle-orm";
import { auth } from "../src/lib/auth";
import { closeDb, db } from "../src/lib/db";
import { appAccess } from "../src/lib/db/schema/access";
import { member, user } from "../src/lib/db/schema/auth";
import {
  type FinanceAccountType,
  financeAccountShare,
  financeAccounts,
  financeCategories,
  financeCreditLimitGroups,
  financeInstitutions,
  financeInstruments,
  financePreferences,
  financeRecurringBills,
  financeSettlementItems,
  financeSettlements,
  financeTransactions,
} from "../src/lib/db/schema/finance";
import { dissolve } from "../src/lib/family/membership";
import {
  addDays,
  defaultCycleMonth,
  lastWeekday,
  shiftMonth,
} from "../src/lib/finance/cycle";
import { financeDayKey, postings } from "../src/lib/finance/model";
import { DEFAULT_FINANCE_PREFS } from "../src/lib/finance/preferences";
import { addDefaultCategories } from "../src/lib/finance/seed";
import {
  newFinanceAccountId,
  newFinanceInstitutionId,
  newFinanceInstrumentId,
  newFinanceLimitGroupId,
  newFinanceRecurringBillId,
  newFinanceSettlementId,
  newFinanceSettlementItemId,
  newFinanceTransactionId,
} from "../src/lib/ids";

// ---------------------------------------------------------------------------
// options
// ---------------------------------------------------------------------------

const { values: args } = parseArgs({
  options: {
    email: { type: "string" },
    partner: { type: "string" },
    password: { type: "string" },
    months: { type: "string" },
    seed: { type: "string" },
    reset: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (args.help) {
  console.log(
    "Usage: pnpm db:seed:demo [--reset] [--email a] [--partner b] [--password p] [--months n] [--seed n]\nSee the comment at the top of scripts/seed-demo.ts.",
  );
  process.exit(0);
}

const OWNER_EMAIL = (
  args.email ??
  process.env.DEMO_EMAIL ??
  "demo@example.com"
).toLowerCase();
const PARTNER_EMAIL = (
  args.partner ??
  process.env.DEMO_PARTNER_EMAIL ??
  "partner@example.com"
).toLowerCase();
const PASSWORD = args.password ?? process.env.DEMO_PASSWORD ?? "";
const MONTHS = Number(args.months ?? process.env.DEMO_MONTHS ?? 6);
const SEED = Number(args.seed ?? process.env.DEMO_SEED ?? 42);

function usage(message: string): never {
  console.error(`seed-demo: ${message}`);
  process.exit(2);
}
if (PASSWORD.length < 8) {
  usage("set DEMO_PASSWORD (or --password), at least 8 characters");
}
if (!Number.isInteger(MONTHS) || MONTHS < 1 || MONTHS > 24) {
  usage("--months must be a whole number from 1 to 24");
}
if (!Number.isInteger(SEED)) usage("--seed must be a whole number");
if (OWNER_EMAIL === PARTNER_EMAIL) {
  usage("the owner and partner need different emails");
}

// Refuse to write demo data into anything but a local database: localhost or
// 127.0.0.1. Only the host is printed: the URL carries the password.
const DB_HOST = (() => {
  try {
    return new URL(process.env.DATABASE_URL ?? "").hostname;
  } catch {
    return "";
  }
})();
const DB_HOST_OK = DB_HOST === "localhost" || DB_HOST === "127.0.0.1";
if (!DB_HOST_OK && process.env.DEMO_SEED_ALLOW !== "1") {
  usage(
    `refusing to seed demo data into database host "${DB_HOST || "(unreadable DATABASE_URL)"}". Set DEMO_SEED_ALLOW=1 to override.`,
  );
}

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

/** mulberry32: tiny, seedable, good enough for fake spending. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    chance: (p: number) => next() < p,
    int: (min: number, max: number) =>
      Math.floor(min + next() * (max - min + 1)),
    /** Rupees between min and max, rounded to `step`, returned in paise. */
    amount: (min: number, max: number, step = 1) =>
      Math.round((min + next() * (max - min)) / step) * step * 100,
    pick: <T>(items: readonly T[]): T =>
      items[Math.floor(next() * items.length)],
  };
}

const paise = (rupees: number) => Math.round(rupees * 100);
const inr = (minor: number) =>
  `₹${(minor / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** A wall-clock moment in Asia/Kolkata. */
const at = (day: string, time: string) => {
  const [h, m] = time.split(":");
  return new Date(
    `${day}T${h.padStart(2, "0")}:${m.padStart(2, "0")}:00+05:30`,
  );
};
const dom = (day: string) => Number(day.slice(8, 10));

const NOW = new Date();
const TODAY = financeDayKey(NOW);
/** History starts on the 1st, `MONTHS` months back. */
const START = `${shiftMonth(TODAY.slice(0, 7), -MONTHS)}-01`;

// ---------------------------------------------------------------------------
// reset
// ---------------------------------------------------------------------------

async function reset() {
  const people = await db
    .select({ id: user.id, email: user.email, role: user.role })
    .from(user)
    .where(inArray(user.email, [OWNER_EMAIL, PARTNER_EMAIL]));
  if (people.length === 0) return;
  const admin = people.find((p) => p.role?.split(",").includes("admin"));
  if (admin) {
    usage(
      `${admin.email} is a site admin; refusing to delete it. Pick other demo emails.`,
    );
  }
  const ids = people.map((p) => p.id);
  await db.transaction(async (tx) => {
    const families = await tx
      .selectDistinct({ id: member.organizationId })
      .from(member)
      .where(inArray(member.userId, ids));
    for (const family of families) {
      const others = await tx
        .select({ userId: member.userId })
        .from(member)
        .where(eq(member.organizationId, family.id));
      if (others.some((o) => !ids.includes(o.userId))) {
        throw new Error(
          "A demo account shares a family with someone outside the demo; resolve that by hand.",
        );
      }
      await dissolve(tx, family.id);
    }
    // Every Finance row cascades from its owner.
    await tx.delete(user).where(inArray(user.id, ids));
  });
  console.log(`Removed ${people.map((p) => p.email).join(", ")}`);
}

// ---------------------------------------------------------------------------
// people and the family
// ---------------------------------------------------------------------------

async function createPerson(email: string, name: string): Promise<string> {
  const [existing] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, email));
  if (existing) {
    usage(`${email} already exists. Run again with --reset to rebuild it.`);
  }
  const created = await auth.api.createUser({
    body: {
      email,
      password: PASSWORD,
      name,
      role: "user",
      data: { emailVerified: true },
    },
  });
  const id = created.user.id;
  await db.insert(appAccess).values({ userId: id, app: "finance" });
  return id;
}

async function createFamily(ownerId: string, partnerId: string) {
  const family = await auth.api.createOrganization({
    body: {
      name: "The Rao household",
      slug: `family-${randomUUID()}`,
      userId: ownerId,
    },
  });
  if (!family) throw new Error("Could not create the demo family");
  await auth.api.addMember({
    body: { userId: partnerId, organizationId: family.id, role: "admin" },
  });
  return family.id;
}

// ---------------------------------------------------------------------------
// one person's ledger
// ---------------------------------------------------------------------------

type TxRow = typeof financeTransactions.$inferInsert & {
  id: string;
  amount: number;
  occurredAt: Date;
  /** Which recurring bill this row pays, for linking settlement lines. */
  bill?: string;
};
type AccountRow = typeof financeAccounts.$inferInsert & {
  id: string;
  type: FinanceAccountType;
  balance: number;
};

class Ledger {
  readonly institutions: (typeof financeInstitutions.$inferInsert)[] = [];
  readonly groups: (typeof financeCreditLimitGroups.$inferInsert)[] = [];
  readonly accounts: AccountRow[] = [];
  readonly instruments: (typeof financeInstruments.$inferInsert)[] = [];
  readonly rows: TxRow[] = [];
  private refs = 0;

  constructor(
    readonly userId: string,
    readonly categories: Map<string, string>,
    readonly familyId: string,
  ) {}

  bank(name: string) {
    const id = newFinanceInstitutionId();
    this.institutions.push({ id, userId: this.userId, name });
    return id;
  }

  account(fields: Omit<AccountRow, "id" | "userId">) {
    const row = { ...fields, id: newFinanceAccountId(), userId: this.userId };
    this.accounts.push(row);
    return row;
  }

  instrument(
    account: AccountRow,
    type: "debit_card" | "upi",
    label: string,
    identifier: string,
  ) {
    const id = newFinanceInstrumentId();
    this.instruments.push({
      id,
      userId: this.userId,
      accountId: account.id,
      type,
      label,
      identifier,
    });
    return id;
  }

  category(path: string): string {
    const id = this.categories.get(path);
    if (!id) throw new Error(`No category "${path}"`);
    return id;
  }

  /** A unique UPI-style reference, so the account/reference index holds. */
  ref() {
    this.refs += 1;
    return String(400000000000 + this.refs * 7919);
  }

  add(row: Omit<TxRow, "id" | "userId">) {
    if (row.occurredAt.getTime() > NOW.getTime()) return null;
    const full: TxRow = {
      ...row,
      id: newFinanceTransactionId(),
      userId: this.userId,
    };
    this.rows.push(full);
    return full;
  }

  spend(
    from: { account: AccountRow; instrumentId?: string | null },
    when: Date,
    rupeesMinor: number,
    description: string,
    category: string | null,
    extra: Partial<TxRow> = {},
  ) {
    const upi =
      Boolean(from.instrumentId) && from.account.type !== "credit_card";
    return this.add({
      accountId: from.account.id,
      instrumentId: from.instrumentId ?? null,
      categoryId: category ? this.category(category) : null,
      direction: "debit",
      amount: rupeesMinor,
      occurredAt: when,
      description,
      counterparty: description,
      reference: upi ? this.ref() : null,
      ...extra,
    });
  }

  income(
    to: AccountRow,
    when: Date,
    amount: number,
    description: string,
    category: string,
    extra: Partial<TxRow> = {},
  ) {
    return this.add({
      accountId: to.id,
      categoryId: this.category(category),
      direction: "credit",
      amount,
      occurredAt: when,
      description,
      counterparty: description,
      ...extra,
    });
  }

  move(
    type: "transfer" | "bill_settlement",
    from: AccountRow,
    to: AccountRow,
    when: Date,
    amount: number,
    description: string,
    bill?: string,
  ) {
    return this.add({
      type,
      accountId: from.id,
      settledAccountId: to.id,
      direction: "debit",
      amount,
      occurredAt: when,
      description,
      bill,
    });
  }

  /** Shares a confirmed spend with the family. */
  family(row: TxRow | null) {
    if (row && row.status !== "needs_review") {
      row.scope = "family";
      row.sharedFamilyId = this.familyId;
    }
    return row;
  }

  /** Applies every confirmed row to the opening balances. */
  settleBalances() {
    const typeOf = (id: string) => this.accounts.find((a) => a.id === id)?.type;
    for (const row of this.rows) {
      const posting = {
        status: row.status ?? "confirmed",
        type: row.type ?? "transaction",
        accountId: row.accountId ?? null,
        settledAccountId: row.settledAccountId ?? null,
        direction: row.direction,
        amount: row.amount,
      };
      for (const { accountId, delta } of postings(posting, typeOf)) {
        const account = this.accounts.find((a) => a.id === accountId);
        if (account) account.balance += delta;
      }
    }
  }

  async write() {
    this.settleBalances();
    const rows = this.rows
      .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
      .map(({ bill: _, ...row }) => ({ ...row, createdAt: row.occurredAt }));
    await db.transaction(async (tx) => {
      if (this.institutions.length) {
        await tx.insert(financeInstitutions).values(this.institutions);
      }
      if (this.groups.length) {
        await tx.insert(financeCreditLimitGroups).values(this.groups);
      }
      await tx.insert(financeAccounts).values(this.accounts);
      if (this.instruments.length) {
        await tx.insert(financeInstruments).values(this.instruments);
      }
      for (let i = 0; i < rows.length; i += 500) {
        await tx.insert(financeTransactions).values(rows.slice(i, i + 500));
      }
    });
  }
}

async function categoryMap(userId: string) {
  await addDefaultCategories(userId);
  const rows = await db
    .select({
      id: financeCategories.id,
      name: financeCategories.name,
      parentId: financeCategories.parentId,
    })
    .from(financeCategories)
    .where(eq(financeCategories.userId, userId));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const map = new Map<string, string>();
  for (const row of rows) {
    const parent = row.parentId ? byId.get(row.parentId) : null;
    map.set(parent ? `${parent.name} > ${row.name}` : row.name, row.id);
  }
  // Need or want, so the insights split has both sides.
  const essentials = [
    "Food & dining > Groceries",
    "Housing",
    "Bills & utilities",
    "Health",
    "Transport > Fuel",
    "Transport > Public transport",
    "Education",
    "Financial",
  ];
  const ids = essentials.map((p) => map.get(p)).filter(Boolean) as string[];
  if (ids.length) {
    await db
      .update(financeCategories)
      .set({ essential: true })
      .where(inArray(financeCategories.id, ids));
  }
  return map;
}

/** Every day from `START` to today, inclusive. */
function days(): string[] {
  const out: string[] = [];
  for (let d = START; d <= TODAY; d = addDays(d, 1)) out.push(d);
  return out;
}

/** The latest day on or before `day` that falls on day-of-month `n`. */
function previousOnDay(day: string, n: number): string {
  let d = day;
  while (dom(d) !== n) d = addDays(d, -1);
  return d;
}

// ---------------------------------------------------------------------------
// the owner: Ananya
// ---------------------------------------------------------------------------

type Bill = {
  key: string;
  name: string;
  type: "transaction" | "transfer" | "bill_settlement";
  from: AccountRow;
  to?: AccountRow;
  category?: string;
  amount: number | null;
};

async function buildOwner(userId: string, familyId: string) {
  const r = rng(SEED);
  const L = new Ledger(userId, await categoryMap(userId), familyId);

  const ivb = L.bank("Indus Valley Bank");
  const coastal = L.bank("Coastal Bank");
  const northstar = L.bank("Northstar Bank");

  const salary = L.account({
    institutionId: ivb,
    type: "savings",
    name: "Salary account",
    last4: "4821",
    balance: paise(1_12_400),
    defaultScope: "personal",
  });
  const joint = L.account({
    institutionId: coastal,
    type: "savings",
    name: "Household account",
    last4: "9034",
    balance: paise(41_250),
    defaultScope: "family",
  });
  const cash = L.account({
    type: "cash",
    name: "Wallet",
    balance: paise(3_200),
  });

  const groupId = newFinanceLimitGroupId();
  L.groups.push({
    id: groupId,
    userId,
    institutionId: ivb,
    name: "Indus Valley shared limit",
    creditLimit: paise(3_00_000),
  });
  const millennia = L.account({
    institutionId: ivb,
    type: "credit_card",
    name: "IVB Millennia",
    last4: "1188",
    balance: 0,
    limitGroupId: groupId,
    statementDay: 18,
    dueDay: 5,
  });
  const rewards = L.account({
    institutionId: ivb,
    type: "credit_card",
    name: "IVB Rewards",
    last4: "5520",
    balance: 0,
    limitGroupId: groupId,
    creditLimit: paise(75_000),
    statementDay: 18,
    dueDay: 5,
  });
  const nscard = L.account({
    institutionId: northstar,
    type: "credit_card",
    name: "Northstar Platinum",
    last4: "3307",
    balance: 0,
    creditLimit: paise(1_50_000),
    statementDay: 2,
    dueDay: 22,
  });

  const fdStart = addDays(START, -120);
  L.account({
    institutionId: coastal,
    type: "fixed_deposit",
    name: "Coastal FD",
    last4: "7710",
    balance: paise(2_00_000),
    startDate: fdStart,
    maturityDate: addDays(fdStart, 730),
    interestRate: 710,
  });
  const rdStart = addDays(START, -365);
  const rd = L.account({
    institutionId: ivb,
    type: "recurring_deposit",
    name: "IVB Recurring deposit",
    last4: "6604",
    balance: paise(60_000),
    startDate: rdStart,
    maturityDate: addDays(rdStart, 1095),
    interestRate: 650,
    installment: paise(5_000),
  });
  const loan = L.account({
    institutionId: northstar,
    type: "loan",
    name: "Car loan",
    last4: "0912",
    balance: paise(4_52_000),
    loanAmount: paise(6_50_000),
    installment: paise(14_250),
    interestRate: 895,
    dueDay: 5,
  });

  const debit = L.instrument(salary, "debit_card", "IVB debit card", "7310");
  const upi = L.instrument(salary, "upi", "IVB UPI", "ananya@ivb");
  const jointUpi = L.instrument(
    joint,
    "upi",
    "Household UPI",
    "raohome@coastal",
  );

  const pay = {
    upi: { account: salary, instrumentId: upi },
    debit: { account: salary, instrumentId: debit },
    joint: { account: joint, instrumentId: jointUpi },
    cash: { account: cash },
    millennia: { account: millennia },
    rewards: { account: rewards },
    northstar: { account: nscard },
  };
  const anyCard = () =>
    r.pick([pay.millennia, pay.millennia, pay.rewards, pay.northstar]);
  const anyWay = () =>
    r.pick([
      pay.upi,
      pay.upi,
      pay.millennia,
      pay.rewards,
      pay.northstar,
      pay.debit,
    ]);

  const bills: Bill[] = [
    {
      key: "joint",
      name: "Household account top-up",
      type: "transfer",
      from: salary,
      to: joint,
      amount: paise(45_000),
    },
    {
      key: "rent",
      name: "Rent",
      type: "transaction",
      from: joint,
      category: "Housing > Rent",
      amount: paise(32_000),
    },
    {
      key: "rd",
      name: "Recurring deposit",
      type: "transfer",
      from: salary,
      to: rd,
      amount: paise(5_000),
    },
    {
      key: "emi",
      name: "Car loan EMI",
      type: "transfer",
      from: salary,
      to: loan,
      amount: paise(14_250),
    },
    {
      key: "millennia",
      name: "IVB Millennia bill",
      type: "bill_settlement",
      from: salary,
      to: millennia,
      amount: null,
    },
    {
      key: "rewards",
      name: "IVB Rewards bill",
      type: "bill_settlement",
      from: salary,
      to: rewards,
      amount: null,
    },
    {
      key: "northstar",
      name: "Northstar Platinum bill",
      type: "bill_settlement",
      from: salary,
      to: nscard,
      amount: null,
    },
    {
      key: "power",
      name: "Electricity",
      type: "transaction",
      from: joint,
      category: "Bills & utilities > Electricity",
      amount: null,
    },
    {
      key: "gym",
      name: "Gym membership",
      type: "transaction",
      from: salary,
      category: "Health > Fitness",
      amount: paise(2_500),
    },
    {
      key: "sip",
      name: "Index fund SIP",
      type: "transaction",
      from: salary,
      category: "Financial",
      amount: paise(10_000),
    },
  ];

  const tripStart = addDays(TODAY, -52);
  const salaryRows: TxRow[] = [];

  for (const day of days()) {
    const d = dom(day);
    const month = day.slice(0, 7);

    // --- money in
    if (day === lastWeekday(month)) {
      const row = L.income(
        salary,
        at(day, "09:30"),
        paise(1_42_500),
        "Brightline Labs Pvt Ltd",
        "Salary > Base pay",
        {
          description: "Salary credit - Brightline Labs",
          reference: L.ref(),
        },
      );
      if (row) salaryRows.push(row);
      if (["03", "06", "09", "12"].includes(month.slice(5))) {
        L.income(
          salary,
          at(day, "06:00"),
          r.amount(1_100, 1_900),
          "Indus Valley Bank",
          "Investments > Interest",
          {
            description: "Savings interest",
          },
        );
      }
      if (month.slice(5) === "03") {
        L.income(
          salary,
          at(day, "09:31"),
          paise(85_000),
          "Brightline Labs Pvt Ltd",
          "Salary > Bonus",
          {
            description: "Annual bonus - Brightline Labs",
          },
        );
      }
    }

    // --- the monthly bills, a day or two after salary
    if (d === 1) {
      L.move(
        "transfer",
        salary,
        joint,
        at(day, "10:05"),
        paise(45_000),
        "Top-up to household account",
        "joint",
      );
      L.family(
        L.spend(
          pay.joint,
          at(day, "10:20"),
          paise(32_000),
          "Rent - Mr. K. Menon",
          "Housing > Rent",
          { bill: "rent" },
        ),
      );
      L.spend(
        pay.upi,
        at(day, "11:00"),
        paise(10_000),
        "Index fund SIP",
        "Financial",
        { bill: "sip", counterparty: "Harbor Mutual Fund" },
      );
    }
    if (d === 2)
      L.move(
        "transfer",
        salary,
        cash,
        at(day, "18:40"),
        paise(2_000),
        "ATM withdrawal",
      );
    if (d === 3)
      L.spend(
        pay.upi,
        at(day, "07:15"),
        paise(2_500),
        "FitZone Gym",
        "Health > Fitness",
        { bill: "gym" },
      );
    if (d === 5) {
      L.move(
        "transfer",
        salary,
        rd,
        at(day, "06:00"),
        paise(5_000),
        "RD instalment",
        "rd",
      );
      L.move(
        "transfer",
        salary,
        loan,
        at(day, "06:05"),
        paise(14_250),
        "Car loan EMI",
        "emi",
      );
    }
    if (d === 8)
      L.spend(
        pay.northstar,
        at(day, "08:00"),
        paise(599),
        "Skyline Mobile postpaid",
        "Bills & utilities > Mobile",
      );
    if (d === 10)
      L.spend(
        pay.millennia,
        at(day, "08:00"),
        paise(999),
        "Fibrenet broadband",
        "Bills & utilities > Internet",
      );
    if (d === 12) {
      const month0 = Number(day.slice(5, 7));
      const summer = month0 >= 3 && month0 <= 6;
      L.family(
        L.spend(
          pay.joint,
          at(day, "19:10"),
          summer ? r.amount(2_800, 3_600) : r.amount(1_500, 2_300),
          "City Power Distribution",
          "Bills & utilities > Electricity",
          { bill: "power" },
        ),
      );
    }
    if (d === 14)
      L.family(
        L.spend(
          pay.joint,
          at(day, "09:00"),
          paise(1_150),
          "Cooking gas refill",
          "Bills & utilities > Cooking gas",
        ),
      );
    if (d === 15) {
      L.spend(
        pay.rewards,
        at(day, "00:30"),
        paise(649),
        "StreamFlix",
        "Entertainment > Subscriptions",
      );
      L.spend(
        pay.rewards,
        at(day, "00:32"),
        paise(119),
        "TuneBox music",
        "Entertainment > Subscriptions",
      );
    }
    if (d === 20) {
      // A dollar subscription, converted the way an imported charge is.
      const rate = 84 + r.next() * 1.5;
      L.spend(
        pay.northstar,
        at(day, "03:10"),
        Math.round(9.99 * rate * 100),
        "CloudNotes Pro (USD)",
        "Entertainment > Subscriptions",
        {
          originalAmount: 999,
          originalCurrency: "USD",
          exchangeRate: Math.round(rate * 10_000) / 10_000,
          exchangeRateDate: addDays(day, -1),
        },
      );
    }
    if (d === 6 || d === 21)
      L.spend(
        pay.northstar,
        at(day, "08:45"),
        r.amount(2_400, 3_400, 10),
        "Highway Fuels",
        "Transport > Fuel",
      );

    // --- card bills: pay last statement's charges before the due day
    if (d === 3) {
      const statement = previousOnDay(addDays(day, -1), 18);
      for (const card of [millennia, rewards]) {
        const owed = billed(
          L,
          card.id,
          previousOnDay(addDays(statement, -1), 18),
          statement,
        );
        if (owed > 0) {
          L.move(
            "bill_settlement",
            salary,
            card,
            at(day, "12:00"),
            owed,
            `${card.name} bill payment`,
            card === millennia ? "millennia" : "rewards",
          );
        }
      }
    }
    if (d === 20) {
      const statement = previousOnDay(day, 2);
      const owed = billed(
        L,
        nscard.id,
        previousOnDay(addDays(statement, -1), 2),
        statement,
      );
      if (owed > 0) {
        L.move(
          "bill_settlement",
          salary,
          nscard,
          at(day, "12:30"),
          owed,
          "Northstar Platinum bill payment",
          "northstar",
        );
      }
    }

    // --- everyday spending
    if (r.chance(0.2)) {
      L.family(
        L.spend(
          r.pick([pay.joint, pay.joint, pay.millennia]),
          at(day, `${r.int(10, 20)}:${r.int(10, 59)}`),
          r.amount(900, 3_800, 10),
          r.pick(["FreshCart", "Nilgiri Supermarket", "Daily Basket"]),
          "Food & dining > Groceries",
        ),
      );
    }
    if (r.chance(0.32)) {
      L.spend(
        r.pick([pay.millennia, pay.upi]),
        at(day, `${r.int(19, 22)}:${r.int(10, 59)}`),
        r.amount(240, 920, 1),
        r.pick(["QuickBite", "Tiffin Express", "Biryani Box"]),
        "Food & dining > Food delivery",
      );
    }
    if (r.chance(0.35)) {
      L.spend(
        r.pick([pay.upi, pay.upi, pay.cash]),
        at(day, `${r.int(8, 17)}:${r.int(10, 59)}`),
        r.amount(60, 340, 5),
        r.pick([
          "Third Wave Cafe",
          "Chai Point stall",
          "Brew & Bean",
          "Corner bakery",
        ]),
        "Food & dining > Snacks & coffee",
      );
    }
    if (r.chance(0.18)) {
      L.spend(
        r.pick([pay.upi, pay.northstar]),
        at(day, `${r.int(8, 22)}:${r.int(10, 59)}`),
        r.amount(160, 680, 1),
        r.pick(["RideNow", "AutoGo"]),
        "Transport > Cabs & autos",
      );
    }
    if (r.chance(0.07)) {
      L.spend(
        anyCard(),
        at(day, `${r.int(19, 22)}:${r.int(10, 59)}`),
        r.amount(1_200, 4_800, 10),
        r.pick([
          "Coastal Kitchen",
          "The Spice Route",
          "Olive & Basil",
          "Dosa Republic",
        ]),
        "Food & dining > Restaurants",
      );
    }
    if (r.chance(0.05)) {
      L.spend(
        anyWay(),
        at(day, `${r.int(10, 21)}:${r.int(10, 59)}`),
        r.amount(180, 1_400, 1),
        "Wellness Pharmacy",
        "Health > Medicines",
      );
    }
    if (r.chance(0.06)) {
      const [merchant, category, min, max] = r.pick([
        ["Trendline Apparel", "Shopping > Clothing", 1_200, 5_500],
        ["Gadget Hub", "Shopping > Electronics", 900, 12_000],
        ["HomeNeeds", "Shopping > Household supplies", 400, 2_200],
        ["Glow Salon", "Shopping > Personal care", 500, 1_800],
      ] as const);
      L.spend(
        anyCard(),
        at(day, `${r.int(11, 21)}:${r.int(10, 59)}`),
        r.amount(min, max, 10),
        merchant,
        category,
      );
    }
    if (r.chance(0.2)) {
      L.spend(
        pay.cash,
        at(day, `${r.int(7, 20)}:${r.int(10, 59)}`),
        r.amount(40, 260, 5),
        r.pick(["Vegetable vendor", "Auto fare", "Flower stall", "Parking"]),
        r.pick([
          "Food & dining > Groceries",
          "Transport > Cabs & autos",
          "Transport > Parking & tolls",
        ]),
      );
    }
    if (r.chance(0.025)) {
      L.spend(
        anyCard(),
        at(day, "20:00"),
        r.amount(400, 1_600, 10),
        "Cineplex",
        "Entertainment > Movies & events",
      );
    }
    if (d === 25 && r.chance(0.5)) {
      L.spend(
        pay.upi,
        at(day, "12:00"),
        paise(r.pick([500, 1_000, 1_500])),
        "Annamrita Foundation",
        "Family & giving > Donations",
      );
    }
  }

  // --- one-offs that give the insights something to talk about
  const trip = (offset: number, time: string) =>
    at(addDays(tripStart, offset), time);
  L.spend(
    pay.millennia,
    trip(-20, "21:40"),
    paise(14_820),
    "SkyWays airlines",
    "Travel > Flights & trains",
  );
  L.spend(
    pay.millennia,
    trip(0, "14:00"),
    paise(18_640),
    "Seabreeze Resort, Goa",
    "Travel > Hotels",
  );
  L.spend(
    pay.rewards,
    trip(1, "13:30"),
    paise(3_420),
    "Fisherman's Wharf",
    "Food & dining > Restaurants",
  );
  L.spend(
    pay.upi,
    trip(2, "10:00"),
    paise(2_600),
    "Scooter rental",
    "Travel > Holidays",
  );
  L.income(
    joint,
    at(addDays(TODAY, -75), "16:20"),
    paise(28_000),
    "Pixel & Co",
    "Business > Freelance",
    {
      description: "Freelance design invoice #108",
      reference: L.ref(),
    },
  );
  L.income(
    rewards,
    at(addDays(TODAY, -19), "11:00"),
    paise(1_299),
    "Trendline Apparel",
    "Other income > Refunds & cashback",
    {
      description: "Refund - returned jacket",
    },
  );
  L.spend(
    pay.northstar,
    at(addDays(TODAY, -33), "18:00"),
    paise(4_999),
    "Birthday gift - Gadget Hub",
    "Family & giving > Gifts",
  );
  L.spend(
    pay.upi,
    at(addDays(TODAY, -40), "11:00"),
    paise(1_200),
    "Dr. Iyer clinic",
    "Health > Doctor",
  );
  L.spend(
    pay.upi,
    at(addDays(TODAY, -61), "09:30"),
    paise(18_500),
    "Shield Health insurance",
    "Financial > Insurance premiums",
  );

  // Nothing filed yet: the uncategorised nudge has something to show.
  L.spend(
    pay.upi,
    at(addDays(TODAY, -3), "13:05"),
    paise(450),
    "UPI to 98xxxxx210",
    null,
  );
  L.spend(
    pay.millennia,
    at(addDays(TODAY, -6), "16:40"),
    paise(2_340),
    "AMZ*Marketplace",
    null,
  );

  // Waiting for review, the way mail imports land.
  for (const [offset, merchant, amount, category] of [
    [-1, "QuickBite", 612, "Food & dining > Food delivery"],
    [-1, "RideNow", 287, "Transport > Cabs & autos"],
    [-2, "FreshCart", 2_145, "Food & dining > Groceries"],
    [0, "Third Wave Cafe", 240, "Food & dining > Snacks & coffee"],
  ] as const) {
    L.spend(
      r.pick([pay.millennia, pay.upi]),
      at(addDays(TODAY, offset), "08:10"),
      paise(amount),
      merchant,
      category,
      {
        status: "needs_review",
      },
    );
  }

  await L.write();
  await writeBills(userId, bills, L);
  await writeCycles(userId, bills, L, salaryRows, {
    "Food & dining > Groceries": 12_000,
    "Food & dining > Food delivery": 5_000,
    "Food & dining > Restaurants": 5_000,
    "Food & dining > Snacks & coffee": 2_000,
    "Transport > Fuel": 6_000,
    "Transport > Cabs & autos": 2_500,
    Shopping: 6_000,
    Entertainment: 2_500,
  });
  return { ledger: L, accounts: { joint, millennia } };
}

/** Confirmed card charges less refunds after `from` up to the end of `to`. */
function billed(L: Ledger, cardId: string, from: string, to: string): number {
  let total = 0;
  for (const row of L.rows) {
    if (
      row.accountId !== cardId ||
      (row.type ?? "transaction") !== "transaction"
    )
      continue;
    if (row.status && row.status !== "confirmed") continue;
    const day = financeDayKey(row.occurredAt);
    if (day <= from || day > to) continue;
    total += row.direction === "debit" ? row.amount : -row.amount;
  }
  return total;
}

async function writeBills(userId: string, bills: Bill[], L: Ledger) {
  await db.insert(financeRecurringBills).values(
    bills.map((bill, position) => ({
      id: newFinanceRecurringBillId(),
      userId,
      name: bill.name,
      type: bill.type,
      accountId: bill.from.id,
      targetAccountId: bill.to?.id ?? null,
      categoryId: bill.category ? L.category(bill.category) : null,
      amount: bill.amount,
      position,
    })),
  );
}

/**
 * One settlement per salary, starting the moment it landed, with each bill
 * linked to the row that paid it and a budget line per main category.
 */
async function writeCycles(
  userId: string,
  bills: Bill[],
  L: Ledger,
  salaries: TxRow[],
  budget: Record<string, number>,
) {
  const recurring = await db
    .select({ id: financeRecurringBills.id, name: financeRecurringBills.name })
    .from(financeRecurringBills)
    .where(eq(financeRecurringBills.userId, userId));
  const billId = new Map(recurring.map((b) => [b.name, b.id]));

  const ordered = [...salaries].sort(
    (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime(),
  );
  for (const [index, salary] of ordered.entries()) {
    const start = salary.occurredAt;
    const end = ordered[index + 1]?.occurredAt ?? null;
    const inCycle = (row: TxRow) =>
      row.occurredAt >= start && (!end || row.occurredAt < end);
    const settlementId = newFinanceSettlementId();
    const items: (typeof financeSettlementItems.$inferInsert)[] = [];

    for (const bill of bills) {
      const paid = L.rows.find((row) => row.bill === bill.key && inCycle(row));
      const cardOwed =
        bill.type === "bill_settlement" && bill.to
          ? Math.max(bill.to.balance, 0)
          : null;
      items.push({
        id: newFinanceSettlementItemId(),
        settlementId,
        userId,
        recurringBillId: billId.get(bill.name) ?? null,
        section: "bills",
        name: bill.name,
        type: bill.type,
        accountId: bill.from.id,
        targetAccountId: bill.to?.id ?? null,
        categoryId: bill.category ? L.category(bill.category) : null,
        amount: paid?.amount ?? bill.amount ?? (cardOwed || null),
        transactionId: paid?.id ?? null,
        position: items.length,
      });
    }
    for (const [category, rupees] of Object.entries(budget)) {
      items.push({
        id: newFinanceSettlementItemId(),
        settlementId,
        userId,
        section: "budget",
        name: category.split(" > ").at(-1) ?? category,
        type: "transaction",
        accountId: null,
        categoryId: L.category(category),
        amount: paise(rupees),
        position: items.length,
      });
    }

    await db.transaction(async (tx) => {
      await tx.insert(financeSettlements).values({
        id: settlementId,
        userId,
        month: defaultCycleMonth(financeDayKey(start)),
        periodStart: start,
        salaryTransactionId: salary.id,
      });
      await tx.insert(financeSettlementItems).values(items);
    });
  }
}

// ---------------------------------------------------------------------------
// the partner: Rohan, a lighter ledger of his own
// ---------------------------------------------------------------------------

async function buildPartner(userId: string, familyId: string) {
  const r = rng(SEED + 1);
  const L = new Ledger(userId, await categoryMap(userId), familyId);
  const bank = L.bank("Coastal Bank");
  const savings = L.account({
    institutionId: bank,
    type: "savings",
    name: "Coastal savings",
    last4: "2207",
    balance: paise(52_000),
  });
  const card = L.account({
    institutionId: L.bank("Northstar Bank"),
    type: "credit_card",
    name: "Northstar Classic",
    last4: "6631",
    balance: 0,
    creditLimit: paise(80_000),
    statementDay: 10,
    dueDay: 28,
  });
  const upi = L.instrument(savings, "upi", "Coastal UPI", "rohan@coastal");
  const pay = {
    upi: { account: savings, instrumentId: upi },
    card: { account: card },
  };

  for (const day of days()) {
    const d = dom(day);
    if (day === lastWeekday(day.slice(0, 7))) {
      L.income(
        savings,
        at(day, "10:15"),
        paise(78_000),
        "Meridian Schools Trust",
        "Salary > Base pay",
        {
          description: "Salary credit - Meridian Schools",
          reference: L.ref(),
        },
      );
    }
    if (d === 7)
      L.spend(
        pay.upi,
        at(day, "09:00"),
        paise(4_200),
        "Little Steps daycare",
        "Family & giving > Childcare",
        { scope: "family", sharedFamilyId: familyId },
      );
    if (d === 2)
      L.spend(
        pay.upi,
        at(day, "11:00"),
        paise(25_000),
        "Index fund SIP",
        "Financial",
        { counterparty: "Harbor Mutual Fund" },
      );
    if (d === 4)
      L.spend(
        pay.upi,
        at(day, "10:00"),
        paise(6_500),
        "Parents' household support",
        "Family & giving > Gifts",
      );
    if (d === 16 && ["01", "04", "07", "10"].includes(day.slice(5, 7))) {
      L.family(
        L.spend(
          pay.upi,
          at(day, "11:30"),
          paise(18_000),
          "Greenfield Public School - term fee",
          "Education > School & college fees",
        ),
      );
    }
    if (d === 9)
      L.spend(
        pay.card,
        at(day, "08:00"),
        paise(449),
        "Skyline Mobile postpaid",
        "Bills & utilities > Mobile",
      );
    if (d === 26) {
      const statement = previousOnDay(day, 10);
      const owed = billed(
        L,
        card.id,
        previousOnDay(addDays(statement, -1), 10),
        statement,
      );
      if (owed > 0)
        L.move(
          "bill_settlement",
          savings,
          card,
          at(day, "12:00"),
          owed,
          "Northstar Classic bill payment",
        );
    }
    if (r.chance(0.12)) {
      L.family(
        L.spend(
          r.pick([pay.upi, pay.card]),
          at(day, "18:30"),
          r.amount(700, 2_600, 10),
          r.pick(["FreshCart", "Daily Basket"]),
          "Food & dining > Groceries",
        ),
      );
    }
    if (r.chance(0.2)) {
      L.spend(
        pay.upi,
        at(day, `${r.int(8, 18)}:${r.int(10, 59)}`),
        r.amount(30, 120, 5),
        "Metro card recharge",
        "Transport > Public transport",
      );
    }
    if (r.chance(0.08)) {
      L.spend(
        pay.card,
        at(day, "20:30"),
        r.amount(300, 900, 1),
        r.pick(["QuickBite", "Biryani Box"]),
        "Food & dining > Food delivery",
      );
    }
    if (r.chance(0.04)) {
      L.spend(
        pay.card,
        at(day, "15:00"),
        r.amount(250, 1_800, 10),
        "Pages & Co bookstore",
        "Education > Books",
      );
    }
  }
  await L.write();
  return { ledger: L, savings };
}

// ---------------------------------------------------------------------------
// sharing between them
// ---------------------------------------------------------------------------

async function writeSharing(
  familyId: string,
  ownerId: string,
  partnerId: string,
  owner: Awaited<ReturnType<typeof buildOwner>>,
  partner: Awaited<ReturnType<typeof buildPartner>>,
) {
  await db.insert(financePreferences).values([
    { userId: ownerId, ...DEFAULT_FINANCE_PREFS, familyDefault: "personal" },
    { userId: partnerId, ...DEFAULT_FINANCE_PREFS, familyDefault: "ask" },
  ]);
  await db.insert(financeAccountShare).values([
    // The household account is joint in practice: Rohan can spend from it.
    {
      familyId,
      accountId: owner.accounts.joint.id,
      granteeId: partnerId,
      level: "use",
      showBalance: true,
    },
    {
      familyId,
      accountId: owner.accounts.millennia.id,
      granteeId: partnerId,
      level: "view",
    },
    {
      familyId,
      accountId: partner.savings.id,
      granteeId: ownerId,
      level: "view",
    },
  ]);
  // A spend Rohan made on the household account, waiting for Ananya.
  await db.insert(financeTransactions).values({
    id: newFinanceTransactionId(),
    userId: ownerId,
    accountId: owner.accounts.joint.id,
    type: "transaction",
    direction: "debit",
    amount: paise(1_850),
    occurredAt: at(addDays(TODAY, -1), "17:20"),
    description: "School books for Meera",
    status: "awaiting_approval",
    scope: "family",
    sharedFamilyId: familyId,
    spentByUserId: partnerId,
    source: "manual",
  });
}

// ---------------------------------------------------------------------------

async function main() {
  if (args.reset) await reset();

  const ownerId = await createPerson(OWNER_EMAIL, "Ananya Rao");
  const partnerId = await createPerson(PARTNER_EMAIL, "Rohan Rao");
  const familyId = await createFamily(ownerId, partnerId);

  const owner = await buildOwner(ownerId, familyId);
  const partner = await buildPartner(partnerId, familyId);
  await writeSharing(familyId, ownerId, partnerId, owner, partner);

  console.log(`\nDemo ready: ${START} to ${TODAY}, seed ${SEED}\n`);
  console.log(`  Owner   ${OWNER_EMAIL}  (Ananya Rao, family owner)`);
  console.log(`  Partner ${PARTNER_EMAIL}  (Rohan Rao, family admin)`);
  console.log("  Password: the one you passed\n");
  for (const [who, L] of [
    ["Ananya", owner.ledger],
    ["Rohan", partner.ledger],
  ] as const) {
    console.log(`  ${who}: ${L.rows.length} transactions`);
    for (const a of L.accounts) {
      console.log(
        `    ${a.name.padEnd(24)} ${a.type.padEnd(18)} ${inr(a.balance)}`,
      );
    }
  }
}

main()
  .then(async () => {
    await closeDb();
    process.exit(0);
  })
  .catch(async (error) => {
    console.error(error);
    await closeDb().catch(() => {});
    process.exit(1);
  });
