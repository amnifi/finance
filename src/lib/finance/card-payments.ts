/**
 * Recognising a credit card bill payment from the words an alert uses, and
 * working out which card it paid. Pure: the mail importer feeds it text and
 * the current card dues.
 *
 * A bank's debit "UPI to CRED Club" is not spending: it is the owner paying
 * a card bill, which is a `bill_settlement` from the bank to the card. The
 * card's own "payment received" mail is the other half of the same payment,
 * never income or a refund. `categorize.ts` files spending under categories;
 * a bill payment has no category, so this is a separate, small list.
 */

/** Payees and wordings that mean "this money paid a credit card bill". */
export const CARD_PAYEES: readonly { name: string; pattern: RegExp }[] = [
  { name: "CRED", pattern: /\bcred(?:\s*club)?\b/i },
  {
    name: "Slice",
    pattern:
      /\bslice\s+small\s+finance\b|\bsliceit\b|\bslice\s+(?:card|bill|credit)\b/i,
  },
  {
    name: "Credit card payment",
    pattern:
      /\bcredit\s*card\s*(?:bill\s*)?(?:payment|pmt|bill|autopay|repayment)s?\b|\bcc\s*(?:bill\s*)?(?:payment|pmt|autopay)\b|\bcard\s+bill\b/i,
  },
  {
    name: "BillDesk card payment",
    pattern: /\bbill\s*desk\b[\s\S]*\bcard\b|\bcard\b[\s\S]*\bbill\s*desk\b/i,
  },
];

/** The card-bill payee a debit's wording names, or null for anything else. */
export function cardPayee(
  ...parts: readonly (string | null | undefined)[]
): string | null {
  const text = parts.filter(Boolean).join(" ");
  if (!text) return null;
  return CARD_PAYEES.find((p) => p.pattern.test(text))?.name ?? null;
}

/** What a card's own "payment received" mail says. */
const RECEIPT =
  /\bpayment\s+(?:received|credited|successful|posted)\b|\bbill\s+payment\b|\bthank\s+you\s+for\s+(?:your\s+)?payment\b|\bpayment\s+towards\b/i;

/**
 * Whether a credit on a card reads as a bill payment arriving rather than a
 * refund: the payee's name (CRED paying the card) or receipt wording.
 */
export function isCardPaymentCredit(
  ...parts: readonly (string | null | undefined)[]
): boolean {
  const text = parts.filter(Boolean).join(" ");
  return Boolean(text) && (RECEIPT.test(text) || cardPayee(text) !== null);
}

/** Card digits an alert prints: "ending 4242", "xx4242", "card no. 4242". */
export function cardDigitsIn(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(
    /(?:x{2,}|\*{2,}|ending(?:\s+in|\s+with)?|card(?:\s+no\.?|\s+number)?)\s*[:-]?\s*(\d{4})\b/gi,
  )) {
    found.add(match[1]);
  }
  return [...found];
}

export type CardFacts = { id: string; last4: string | null };
export type DueFacts = { cardId: string; remaining: number; billed: number };

export type CardResolution =
  | { ok: true; cardId: string; by: "digits" | "amount" }
  | { ok: false; reason: string };

/**
 * Which card a bank debit paid. Card digits in the alert decide it when they
 * name one card; otherwise the amount must equal exactly one bill's balance
 * still to pay (or, for a payment already made, what it billed). Anything
 * less certain is left unresolved for the owner rather than guessed.
 */
export function resolveCardPaid(input: {
  amount: number;
  text: string;
  cards: readonly CardFacts[];
  dues: readonly DueFacts[];
}): CardResolution {
  const digits = cardDigitsIn(input.text);
  if (digits.length > 0) {
    const named = input.cards.filter(
      (card) => card.last4 && digits.includes(card.last4),
    );
    if (named.length === 1) {
      return { ok: true, cardId: named[0].id, by: "digits" };
    }
  }
  for (const field of ["remaining", "billed"] as const) {
    const equal = input.dues.filter((due) => due[field] === input.amount);
    if (equal.length === 1) {
      return { ok: true, cardId: equal[0].cardId, by: "amount" };
    }
    if (equal.length > 1) {
      return { ok: false, reason: "More than one card bill is that amount." };
    }
  }
  return { ok: false, reason: "No card's bill is that amount." };
}

export type AlertClass =
  | { kind: "ordinary" }
  /** Money out to a card bill payee; `cardId` null when it can't be told. */
  | { kind: "card-bill"; payee: string; cardId: string | null }
  /** Money in on a card that reads as a bill payment arriving. */
  | { kind: "card-credit" };

/**
 * Reads an imported alert for what it is. `words` is the payee and
 * description; `text` is the whole mail, searched only for card digits. A
 * debit from a card or loan is never a bill payment to a card.
 */
export function classifyAlert(input: {
  direction: "debit" | "credit";
  accountType: string | null;
  amount: number;
  words: string;
  text: string;
  cards: readonly CardFacts[];
  dues: readonly DueFacts[];
}): AlertClass {
  if (input.direction === "credit") {
    return input.accountType === "credit_card" &&
      isCardPaymentCredit(input.words)
      ? { kind: "card-credit" }
      : { kind: "ordinary" };
  }
  if (input.accountType === "credit_card" || input.accountType === "loan") {
    return { kind: "ordinary" };
  }
  const payee = cardPayee(input.words);
  if (!payee) return { kind: "ordinary" };
  const resolved = resolveCardPaid({
    amount: input.amount,
    text: `${input.words} ${input.text}`,
    cards: input.cards,
    dues: input.dues,
  });
  return {
    kind: "card-bill",
    payee,
    cardId: resolved.ok ? resolved.cardId : null,
  };
}
