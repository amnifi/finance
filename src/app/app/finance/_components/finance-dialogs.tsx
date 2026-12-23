"use client";

import {
  ArrowLeftRight,
  Building2,
  ChevronDown,
  CreditCard,
  Layers,
  Smartphone,
  Tag,
} from "lucide-react";
import { useId, useMemo, useState } from "react";
import type {
  FinanceAccount,
  FinanceAccountType,
  FinanceCategory,
  FinanceCategoryKind,
  FinanceCreditLimitGroup,
  FinanceInstitution,
  FinanceInstrument,
  FinanceInstrumentType,
  FinanceTransaction,
  FinanceTransactionDirection,
  FinanceTransactionType,
} from "@/lib/db/schema/finance";
import { CATEGORY_KIND_LABEL, descendantIds } from "@/lib/finance/categories";
import type { FamilyScope } from "@/lib/finance/family-scope";
import {
  ACCOUNT_TYPE_LABEL,
  amountInputValue,
  canFund,
  DIRECTION_LABEL,
  FINANCE_TIME_ZONE,
  formatMoney,
  hasInterestRate,
  INSTRUMENT_TYPE_LABEL,
  isDeposit,
  isLiability,
  parseAmount,
  rateInputValue,
  SHARE_WITH_CARD_PREFIX,
  TRANSACTION_TYPE_LABEL,
} from "@/lib/finance/model";
import { effectiveScope, type ScopeChoice } from "@/lib/finance/scope";
import { cn } from "@/lib/utils";
import { formatWallClock } from "@/lib/wall-clock";
import {
  saveAccount,
  saveCategory,
  saveInstitution,
  saveInstrument,
  saveLimitGroup,
  saveTransaction,
} from "../actions";
import type { AccountChoice } from "./account-select";
import { type BillFile, type BillLimits, BillUploader } from "./bill-uploader";
import {
  AccountField,
  CategoryField,
  FormDialog,
  SegmentedField,
  SelectField,
  type SubmitQuestion,
  TextField,
} from "./form-dialog";
import { ScopeToggle } from "./scope-controls";

type Trigger = { trigger: React.ReactElement };

export function InstitutionDialog({
  trigger,
  institution,
}: Trigger & { institution?: Pick<FinanceInstitution, "id" | "name"> }) {
  const id = useId();
  return (
    <FormDialog
      trigger={trigger}
      icon={Building2}
      title={institution ? `Rename ${institution.name}` : "Add a bank"}
      description="A bank or card issuer that holds your accounts."
      submitLabel={institution ? "Save" : "Add bank"}
      successMessage={institution ? "Bank renamed" : "Bank added"}
      action={saveInstitution}
    >
      {institution ? (
        <input type="hidden" name="id" value={institution.id} />
      ) : null}
      <TextField
        id={`${id}-name`}
        name="name"
        label="Name"
        placeholder="HDFC Bank…"
        defaultValue={institution?.name}
        maxLength={80}
        required
      />
    </FormDialog>
  );
}

export function LimitGroupDialog({
  trigger,
  group,
  institutions,
  institutionId,
}: Trigger & {
  group?: Pick<
    FinanceCreditLimitGroup,
    "id" | "name" | "creditLimit" | "institutionId"
  >;
  institutions: Pick<FinanceInstitution, "id" | "name">[];
  /** Preselects the bank when opened from that bank's card. */
  institutionId?: string;
}) {
  const id = useId();
  return (
    <FormDialog
      trigger={trigger}
      icon={Layers}
      tone="violet"
      title={group ? `Edit ${group.name}` : "Add a shared limit"}
      description="One credit limit that several cards from the same bank draw on."
      submitLabel={group ? "Save" : "Add shared limit"}
      successMessage={group ? "Shared limit saved" : "Shared limit added"}
      action={saveLimitGroup}
    >
      {group ? <input type="hidden" name="id" value={group.id} /> : null}
      <SelectField
        id={`${id}-bank`}
        name="institutionId"
        label="Bank"
        defaultValue={group?.institutionId ?? institutionId}
        disabled={Boolean(group)}
        hint={
          group ? "A shared limit stays with the bank that set it." : undefined
        }
        required
      >
        <option value="">Choose a bank</option>
        {institutions.map((i) => (
          <option key={i.id} value={i.id}>
            {i.name}
          </option>
        ))}
      </SelectField>
      <TextField
        id={`${id}-name`}
        name="name"
        label="Name"
        placeholder="HDFC combined limit…"
        defaultValue={group?.name}
        maxLength={80}
        required
      />
      <TextField
        id={`${id}-limit`}
        name="creditLimit"
        label="Shared credit limit (₹)"
        placeholder="300000…"
        inputMode="decimal"
        defaultValue={amountInputValue(group?.creditLimit)}
        required
      />
    </FormDialog>
  );
}

type AccountFormValues = Pick<
  FinanceAccount,
  | "id"
  | "type"
  | "name"
  | "last4"
  | "institutionId"
  | "balance"
  | "currency"
  | "creditLimit"
  | "limitGroupId"
  | "statementDay"
  | "dueDay"
  | "startDate"
  | "maturityDate"
  | "interestRate"
  | "installment"
  | "loanAmount"
>;

const NAME_PLACEHOLDER: Record<FinanceAccountType, string> = {
  savings: "Salary account",
  current: "Business account",
  cash: "Wallet",
  credit_card: "Regalia",
  fixed_deposit: "Tax-saver FD",
  recurring_deposit: "Monthly RD",
  loan: "Home loan",
};

export function AccountDialog({
  trigger,
  account,
  institutions,
  limitGroups,
  accounts,
  institutionId,
}: Trigger & {
  account?: AccountFormValues;
  institutions: Pick<FinanceInstitution, "id" | "name">[];
  limitGroups: Pick<FinanceCreditLimitGroup, "id" | "name" | "institutionId">[];
  accounts: Pick<
    FinanceAccount,
    "id" | "type" | "name" | "institutionId" | "creditLimit" | "limitGroupId"
  >[];
  institutionId?: string | null;
}) {
  const id = useId();
  const [type, setType] = useState<FinanceAccountType>(
    account?.type ?? "savings",
  );
  const [bank, setBank] = useState(
    account?.institutionId ?? institutionId ?? "",
  );
  const bankGroups = limitGroups.filter((g) => g.institutionId === bank);
  const bankCards = accounts.filter(
    (a) =>
      a.type === "credit_card" &&
      a.institutionId === bank &&
      a.id !== account?.id,
  );
  // A card on its own can be picked directly: saving starts a shared limit
  // from that card's limit, so nobody has to create the pool first.
  const standaloneCards = bankCards.filter(
    (a) => a.limitGroupId === null && a.creditLimit != null,
  );
  const membersOf = (groupId: string) =>
    bankCards.filter((a) => a.limitGroupId === groupId).map((a) => a.name);
  const isCard = type === "credit_card";
  const owes = isLiability(type);

  // A bank, cash or deposit balance that changes on edit is money that moved
  // without being recorded, so ask before it is overwritten.
  const ask = (formData: FormData): SubmitQuestion | null => {
    if (!account || owes || type !== account.type) return null;
    const balance = parseAmount(String(formData.get("balance") ?? "") || "0");
    if (balance == null || balance === account.balance) return null;
    const gap = balance - account.balance;
    const money = formatMoney(Math.abs(gap), account.currency);
    return {
      message: `The balance goes from ${formatMoney(account.balance, account.currency)} to ${formatMoney(balance, account.currency)}. Record the ${money} ${gap < 0 ? "missing as Unaccounted spending" : "found as money in"}?`,
      choices: [
        {
          label: "Record transaction",
          fields: { recordBalanceChange: "1" },
        },
        { label: "Just correct the balance" },
      ],
    };
  };

  return (
    <FormDialog
      trigger={trigger}
      icon={CreditCard}
      title={account ? `Edit ${account.name}` : "Add an account"}
      description="A bank account, deposit or cash balance, a credit card, or a loan."
      submitLabel={account ? "Save" : "Add account"}
      successMessage={account ? "Account saved" : "Account added"}
      action={saveAccount}
      ask={ask}
    >
      {account ? <input type="hidden" name="id" value={account.id} /> : null}
      <SelectField
        id={`${id}-type`}
        name="type"
        label="Type"
        value={type}
        onValueChange={(v) => setType(v as FinanceAccountType)}
      >
        {Object.entries(ACCOUNT_TYPE_LABEL).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </SelectField>

      {type === "cash" ? null : (
        <SelectField
          id={`${id}-bank`}
          name="institutionId"
          label={type === "loan" ? "Lender" : "Bank"}
          value={bank}
          onValueChange={setBank}
          required
        >
          <option value="">
            {type === "loan" ? "Choose the lender" : "Choose a bank"}
          </option>
          {institutions.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </SelectField>
      )}

      <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
        <TextField
          id={`${id}-name`}
          name="name"
          label="Name"
          placeholder={NAME_PLACEHOLDER[type]}
          defaultValue={account?.name}
          maxLength={80}
          required
        />
        {type === "cash" ? null : (
          <TextField
            id={`${id}-last4`}
            name="last4"
            label="Last 4 digits"
            spellCheck={false}
            placeholder="1234…"
            inputMode="numeric"
            maxLength={4}
            defaultValue={account?.last4 ?? ""}
          />
        )}
      </div>

      {type === "loan" ? (
        <TextField
          id={`${id}-loan-amount`}
          name="loanAmount"
          label="Initial loan amount (₹)"
          placeholder="2500000…"
          inputMode="decimal"
          defaultValue={amountInputValue(account?.loanAmount)}
          hint="What the loan was taken for, to show how much is repaid."
        />
      ) : null}

      <TextField
        id={`${id}-balance`}
        name="balance"
        label={
          owes
            ? type === "loan"
              ? "Current outstanding (₹)"
              : "Amount owed (₹)"
            : type === "fixed_deposit"
              ? "Amount deposited (₹)"
              : "Balance (₹)"
        }
        placeholder="0"
        inputMode="decimal"
        defaultValue={amountInputValue(account?.balance)}
        hint={
          type === "fixed_deposit"
            ? "The principal. With the start date, rate and maturity date it gives the payout."
            : type === "recurring_deposit"
              ? "What the RD holds today. The payout is worked out from the installment, rate and dates."
              : undefined
        }
      />

      {isCard ? (
        <>
          <SelectField
            key={bank}
            id={`${id}-group`}
            name="limitGroupId"
            label="Shared limit"
            defaultValue={account?.limitGroupId ?? ""}
            hint={
              bankGroups.length === 0 && standaloneCards.length === 0
                ? "This bank has no other credit cards to share a limit with."
                : undefined
            }
          >
            <option value="">Doesn’t share its limit</option>
            {bankGroups.map((g) => {
              const members = membersOf(g.id);
              return (
                <option key={g.id} value={g.id}>
                  {members.length > 0
                    ? `${g.name} · ${members.join(", ")}`
                    : g.name}
                </option>
              );
            })}
            {standaloneCards.map((a) => (
              <option key={a.id} value={`${SHARE_WITH_CARD_PREFIX}${a.id}`}>
                Share with {a.name} · {formatMoney(a.creditLimit ?? 0)}
              </option>
            ))}
          </SelectField>
          <TextField
            id={`${id}-limit`}
            name="creditLimit"
            label="Card’s own limit (₹)"
            placeholder="200000…"
            inputMode="decimal"
            defaultValue={amountInputValue(account?.creditLimit)}
            hint="Required unless the card shares a limit. On a shared card, this caps the card inside the shared limit."
          />
          <div className="grid grid-cols-2 gap-3">
            <TextField
              id={`${id}-statement`}
              name="statementDay"
              type="number"
              min={1}
              max={31}
              label="Statement day"
              placeholder="15"
              defaultValue={account?.statementDay ?? ""}
            />
            <TextField
              id={`${id}-due`}
              name="dueDay"
              type="number"
              min={1}
              max={31}
              label="Payment due day"
              placeholder="5"
              defaultValue={account?.dueDay ?? ""}
            />
          </div>
          <p className="-mt-2 text-xs text-muted-foreground text-pretty">
            Days of the month, from the card’s statement. With a due day you are
            reminded before the bill is due.
          </p>
        </>
      ) : null}

      {isDeposit(type) ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <TextField
              id={`${id}-start`}
              name="startDate"
              type="date"
              label="Start date"
              defaultValue={account?.startDate ?? ""}
            />
            <TextField
              id={`${id}-maturity`}
              name="maturityDate"
              type="date"
              label="Maturity date"
              defaultValue={account?.maturityDate ?? ""}
            />
          </div>
          <p className="-mt-2 text-xs text-muted-foreground text-pretty">
            {type === "recurring_deposit"
              ? "The start date is the first installment’s day."
              : "The day the deposit was opened."}{" "}
            The overview flags the deposit a month before it matures.
          </p>
        </>
      ) : null}

      {hasInterestRate(type) ? (
        <div className="grid grid-cols-2 gap-3">
          <TextField
            id={`${id}-rate`}
            name="interestRate"
            label="Interest rate (% a year)"
            placeholder="7.25…"
            inputMode="decimal"
            defaultValue={rateInputValue(account?.interestRate)}
          />
          {type === "recurring_deposit" || type === "loan" ? (
            <TextField
              id={`${id}-installment`}
              name="installment"
              label={type === "loan" ? "EMI (₹)" : "Monthly installment (₹)"}
              placeholder={type === "loan" ? "21700" : "5000"}
              inputMode="decimal"
              defaultValue={amountInputValue(account?.installment)}
            />
          ) : null}
        </div>
      ) : null}

      {type === "loan" ? (
        <TextField
          id={`${id}-emi-day`}
          name="dueDay"
          type="number"
          min={1}
          max={31}
          label="EMI day"
          placeholder="5"
          defaultValue={account?.dueDay ?? ""}
          hint="The day of the month the EMI is taken. With the EMI and the rate, the app works out how many EMIs are left."
        />
      ) : null}
    </FormDialog>
  );
}

export function InstrumentDialog({
  trigger,
  instrument,
  accounts,
  accountId,
}: Trigger & {
  instrument?: Pick<
    FinanceInstrument,
    "id" | "type" | "label" | "identifier" | "accountId"
  >;
  accounts: AccountChoice[];
  accountId?: string;
}) {
  const id = useId();
  const [type, setType] = useState<FinanceInstrumentType>(
    instrument?.type ?? "upi",
  );
  const sources = accounts.filter((a) => canFund(type, a.type));
  const isUpi = type === "upi";

  return (
    <FormDialog
      trigger={trigger}
      icon={Smartphone}
      tone="fuchsia"
      title={instrument ? `Edit ${instrument.label}` : "Add a payment method"}
      description="A debit card or UPI ID. It spends from the account it’s linked to."
      submitLabel={instrument ? "Save" : "Add payment method"}
      successMessage={
        instrument ? "Payment method saved" : "Payment method added"
      }
      action={saveInstrument}
    >
      {instrument ? (
        <input type="hidden" name="id" value={instrument.id} />
      ) : null}
      <SelectField
        id={`${id}-type`}
        name="type"
        label="Type"
        value={type}
        onValueChange={(v) => setType(v as FinanceInstrumentType)}
      >
        {Object.entries(INSTRUMENT_TYPE_LABEL).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </SelectField>
      <AccountField
        key={`account-${type}`}
        id={`${id}-account`}
        name="accountId"
        label="Spends from"
        defaultValue={instrument?.accountId ?? accountId ?? ""}
        hint={
          isUpi
            ? "A bank account, or a RuPay credit card."
            : "A savings or current account."
        }
        required
        accounts={sources}
        extra={[{ value: "", label: "Choose an account" }]}
      />
      <TextField
        id={`${id}-label`}
        name="label"
        label="Name"
        placeholder={isUpi ? "GPay" : "Debit card"}
        defaultValue={instrument?.label}
        maxLength={80}
        required
      />
      <TextField
        key={`identifier-${type}`}
        id={`${id}-identifier`}
        name="identifier"
        label={isUpi ? "UPI ID" : "Last 4 digits"}
        spellCheck={false}
        autoCapitalize="none"
        placeholder={isUpi ? "name@okhdfcbank" : "1234"}
        inputMode={isUpi ? "email" : "numeric"}
        maxLength={isUpi ? 80 : 4}
        defaultValue={
          instrument?.type === type ? (instrument.identifier ?? "") : ""
        }
      />
    </FormDialog>
  );
}

type CategoryFormValues = Pick<
  FinanceCategory,
  "id" | "name" | "parentId" | "kind"
>;

export function CategoryDialog({
  trigger,
  category,
  categories,
  parentId,
  kind: initialKind = "expense",
}: Trigger & {
  category?: CategoryFormValues;
  categories: CategoryFormValues[];
  /** Preselects the parent when opened from that category's row. */
  parentId?: string;
  /** Preselects the kind when opened from the expense or income section. */
  kind?: FinanceCategoryKind;
}) {
  const id = useId();
  const [parent, setParent] = useState(category?.parentId ?? parentId ?? "");
  const [kind, setKind] = useState<FinanceCategoryKind>(
    category?.kind ?? initialKind,
  );

  // Every category except this one and those below it.
  const options = useMemo(() => {
    const blocked = category
      ? new Set([category.id, ...descendantIds(categories, category.id)])
      : new Set<string>();
    return categories.filter((c) => !blocked.has(c.id));
  }, [categories, category]);
  const parentKind = categories.find((c) => c.id === parent)?.kind;

  return (
    <FormDialog
      trigger={trigger}
      icon={Tag}
      tone={(parentKind ?? kind) === "income" ? "emerald" : "rose"}
      title={
        category
          ? `Edit ${category.name}`
          : parentId
            ? "Add a subcategory"
            : "Add a category"
      }
      description="Group spending and income. A category can sit under another one."
      submitLabel={category ? "Save" : "Add category"}
      successMessage={category ? "Category saved" : "Category added"}
      action={saveCategory}
    >
      {category ? <input type="hidden" name="id" value={category.id} /> : null}
      <TextField
        id={`${id}-name`}
        name="name"
        label="Name"
        placeholder={kind === "income" ? "Salary" : "Groceries"}
        defaultValue={category?.name}
        maxLength={80}
        required
      />
      <CategoryField
        id={`${id}-parent`}
        name="parentId"
        label="Parent"
        value={parent}
        onValueChange={setParent}
        categories={options}
        extra={[{ value: "", label: "None (top level)" }]}
        hint={
          parentKind
            ? `A subcategory is always ${CATEGORY_KIND_LABEL[parentKind].toLowerCase()}, like its parent.`
            : undefined
        }
      />
      {parentKind ? null : (
        <SelectField
          id={`${id}-kind`}
          name="kind"
          label="Kind"
          value={kind}
          onValueChange={(v) => setKind(v as FinanceCategoryKind)}
          hint={
            category && kind !== category.kind
              ? "Its subcategories change with it."
              : undefined
          }
        >
          {Object.entries(CATEGORY_KIND_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </SelectField>
      )}
    </FormDialog>
  );
}

const TRANSACTION_TYPES: FinanceTransactionType[] = [
  "transaction",
  "bill_settlement",
  "transfer",
];
const DIRECTIONS: FinanceTransactionDirection[] = ["debit", "credit"];

/** Which category tree a transaction's direction draws from first. */
const DIRECTION_KIND: Record<FinanceTransactionDirection, FinanceCategoryKind> =
  {
    debit: "expense",
    credit: "income",
  };

export function TransactionDialog({
  trigger,
  transaction,
  emailSubject,
  accounts,
  instruments,
  categories,
  bills = [],
  billLimits,
  family,
}: Trigger & {
  transaction?: FinanceTransaction;
  family: FamilyScope | null;
  /** Bills already attached to `transaction`. */
  bills?: BillFile[];
  billLimits: BillLimits;
  /** Subject of the email an imported transaction was read from. */
  emailSubject?: string | null;
  accounts: AccountChoice[];
  instruments: Pick<FinanceInstrument, "id" | "label" | "accountId">[];
  categories: CategoryFormValues[];
}) {
  const id = useId();
  const [type, setType] = useState<FinanceTransactionType>(
    transaction?.type ?? "transaction",
  );
  const settlement = type === "bill_settlement";
  const transfer = type === "transfer";
  const twoLeg = settlement || transfer;
  const [direction, setDirection] = useState<FinanceTransactionDirection>(
    transaction?.direction ?? "debit",
  );
  const [account, setAccount] = useState(transaction?.accountId ?? "");
  // Read once: a default that changed every render would remount the input
  // (see TextField) each time the minute ticked over.
  const [when] = useState(() =>
    formatWallClock(transaction?.occurredAt ?? new Date(), FINANCE_TIME_ZONE),
  );
  const accountInstruments = instruments.filter((i) => i.accountId === account);
  const cards = accounts.filter((a) => a.type === "credit_card");
  // A bill or a transfer is paid from money held; any account can take a
  // transaction. A transfer lands in another account that holds money, or
  // pays a loan down.
  const held = accounts.filter((a) => !isLiability(a.type));
  const sources = twoLeg ? held : accounts;
  const targets = settlement
    ? cards
    : accounts.filter((a) => a.type !== "credit_card" && a.id !== account);

  // The tree that matches the direction comes first; the other stays
  // available for a refund booked against an expense, and the like.
  const preferred = DIRECTION_KIND[direction];
  const kinds: FinanceCategoryKind[] =
    preferred === "expense" ? ["expense", "income"] : ["income", "expense"];

  const reviewing = transaction?.status === "needs_review";

  // Personal or Family. A row already confirmed keeps its scope unless this
  // is touched, so only a pick is sent; a new or reviewed row sends what the
  // rule preselects, so the person sees exactly what will be saved.
  const [pickedScope, setPickedScope] = useState<ScopeChoice | null>(null);
  const confirmedBefore = transaction?.status === "confirmed";
  const ruled = effectiveScope({
    choice: pickedScope,
    accountDefault: family?.accountDefaults[account] ?? null,
    familyDefault: family?.familyDefault ?? "ask",
    familyId: family?.familyId ?? null,
    row: {
      type,
      direction: twoLeg ? "debit" : direction,
      balanceCheck: transaction?.balanceCheck,
    },
  });
  const scopeReason =
    family && transaction?.balanceCheck
      ? "Balance adjustments stay Personal."
      : family && twoLeg
        ? "Transfers and card bills stay Personal."
        : family && direction === "credit" && !twoLeg
          ? "Money in stays Personal."
          : null;
  const shownScope: ScopeChoice | null =
    pickedScope ??
    (confirmedBefore && transaction
      ? transaction.scope
      : ruled.kind === "needs_choice"
        ? null
        : ruled.kind === "family"
          ? "family"
          : "personal");
  const sendScope: ScopeChoice | null =
    !family || scopeReason
      ? null
      : (pickedScope ?? (confirmedBefore ? null : shownScope));
  const mustChoose =
    !scopeReason &&
    !confirmedBefore &&
    ruled.kind === "needs_choice" &&
    pickedScope === null;
  const [moreOpen, setMoreOpen] = useState(
    Boolean(
      transaction?.counterparty ||
        transaction?.reference ||
        transaction?.notes ||
        transaction?.balanceAfter != null,
    ),
  );

  return (
    <FormDialog
      trigger={trigger}
      icon={ArrowLeftRight}
      tone={
        settlement
          ? "sky"
          : transfer
            ? "violet"
            : direction === "credit"
              ? "emerald"
              : "rose"
      }
      title={
        reviewing
          ? "Review transaction"
          : transaction
            ? "Edit transaction"
            : "Add a transaction"
      }
      description={
        emailSubject
          ? `From the email \u201c${emailSubject}\u201d. Check it before confirming.`
          : settlement
            ? "Paying a card’s bill. Not counted as spending."
            : transfer
              ? "Moving money between your own accounts. Not counted as spending."
              : "Confirmed transactions update the account’s balance."
      }
      submitLabel={reviewing ? "Confirm" : transaction ? "Save" : "Add"}
      successMessage={
        reviewing
          ? "Transaction confirmed"
          : transaction
            ? "Transaction saved"
            : "Transaction added"
      }
      action={saveTransaction}
      size="wide"
      submitDisabled={mustChoose}
    >
      {transaction ? (
        <input type="hidden" name="id" value={transaction.id} />
      ) : null}
      {sendScope ? (
        <input type="hidden" name="scope" value={sendScope} />
      ) : null}

      <div className="grid gap-3 md:grid-cols-2">
        <SegmentedField
          name="type"
          label="Type"
          value={type}
          onChange={setType}
          options={TRANSACTION_TYPES.map((value) => ({
            value,
            label: TRANSACTION_TYPE_LABEL[value],
          }))}
        />
        {twoLeg ? null : (
          <SegmentedField
            name="direction"
            label="Direction"
            value={direction}
            onChange={setDirection}
            options={DIRECTIONS.map((value) => ({
              value,
              label: DIRECTION_LABEL[value],
            }))}
          />
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <TextField
          id={`${id}-amount`}
          name="amount"
          label="Amount (₹)"
          placeholder="0"
          inputMode="decimal"
          defaultValue={amountInputValue(transaction?.amount)}
          required
        />
        <TextField
          id={`${id}-when`}
          name="occurredAt"
          type="datetime-local"
          label="When (IST)"
          defaultValue={when}
          required
        />
        <div className="col-span-2 md:col-span-1">
          <TextField
            id={`${id}-description`}
            name="description"
            label="Description"
            placeholder={
              settlement
                ? "Credit card bill"
                : transfer
                  ? "Transfer"
                  : direction === "credit"
                    ? "Salary"
                    : "Groceries"
            }
            defaultValue={transaction?.description}
            maxLength={80}
            required={!twoLeg}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <AccountField
          id={`${id}-account`}
          name="accountId"
          label={settlement ? "Paid from" : transfer ? "From" : "Account"}
          value={account}
          onValueChange={setAccount}
          required
          accounts={sources}
          extra={[{ value: "", label: "Choose" }]}
        />
        <SelectField
          key={account}
          id={`${id}-instrument`}
          name="instrumentId"
          label="Paid with"
          defaultValue={
            transaction?.accountId === account
              ? (transaction?.instrumentId ?? "")
              : ""
          }
          disabled={accountInstruments.length === 0}
        >
          <option value="">
            {accountInstruments.length === 0 ? "\u2014" : "The account"}
          </option>
          {accountInstruments.map((i) => (
            <option key={i.id} value={i.id}>
              {i.label}
            </option>
          ))}
        </SelectField>
        <div className="col-span-2 md:col-span-1">
          {twoLeg ? (
            <AccountField
              key={type}
              id={`${id}-card`}
              name="settledAccountId"
              label={settlement ? "Card being paid" : "To"}
              defaultValue={
                transaction?.type === type
                  ? (transaction?.settledAccountId ?? "")
                  : ""
              }
              hint={
                settlement && cards.length === 0
                  ? "Add a credit card first."
                  : undefined
              }
              required
              accounts={targets}
              extra={[
                {
                  value: "",
                  label: settlement ? "Choose a card" : "Choose an account",
                },
              ]}
            />
          ) : (
            <CategoryField
              id={`${id}-category`}
              name="categoryId"
              label="Category"
              defaultValue={transaction?.categoryId ?? ""}
              categories={categories}
              kinds={kinds}
              extra={[{ value: "", label: "Uncategorised" }]}
            />
          )}
        </div>
        {transfer ? (
          <div className="col-span-2 md:col-span-1">
            <CategoryField
              id={`${id}-category`}
              name="categoryId"
              label="Category"
              defaultValue={transaction?.categoryId ?? ""}
              categories={categories}
              extra={[{ value: "", label: "Uncategorised" }]}
            />
          </div>
        ) : null}
      </div>

      {/* The optional details stay in the form while collapsed (hidden,
          not unmounted), so editing a row never drops a saved value. */}
      <ScopeToggle
        value={shownScope}
        onChange={setPickedScope}
        family={family}
        reason={scopeReason}
      />

      <button
        type="button"
        aria-expanded={moreOpen}
        aria-controls={`${id}-more`}
        onClick={() => setMoreOpen((open) => !open)}
        className="-my-1 flex min-h-9 items-center gap-1 justify-self-start text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        <ChevronDown
          className={cn(
            "size-3.5 transition-transform",
            moreOpen && "rotate-180",
          )}
        />
        {twoLeg ? "Reference and notes" : "Payee, reference and notes"}
      </button>
      <div
        id={`${id}-more`}
        className={cn(
          "grid grid-cols-2 gap-3 md:grid-cols-3",
          !moreOpen && "hidden",
        )}
      >
        {twoLeg ? null : (
          <div className="col-span-2 md:col-span-1">
            <TextField
              id={`${id}-counterparty`}
              name="counterparty"
              label={direction === "credit" ? "From" : "Paid to"}
              placeholder={direction === "credit" ? "Employer" : "merchant@upi"}
              defaultValue={transaction?.counterparty ?? ""}
              maxLength={80}
            />
          </div>
        )}
        <TextField
          id={`${id}-reference`}
          name="reference"
          label="Reference"
          spellCheck={false}
          placeholder="Reference no…"
          defaultValue={transaction?.reference ?? ""}
          maxLength={80}
        />
        <TextField
          id={`${id}-notes`}
          name="notes"
          label="Notes"
          defaultValue={transaction?.notes ?? ""}
          maxLength={500}
        />
        <TextField
          id={`${id}-balance-after`}
          name="balanceAfter"
          label="Balance after (₹)"
          placeholder="From the bank’s SMS…"
          inputMode="decimal"
          defaultValue={amountInputValue(transaction?.balanceAfter)}
          hint="Optional. Lets the app notice a missing transaction."
        />
      </div>

      <BillUploader bills={bills} limits={billLimits} />
    </FormDialog>
  );
}
