/**
 * The currencies a sheet offers. The ledger is kept in rupees: a line in any
 * other currency is converted to INR at the rate for its day (see `fx.ts`),
 * and what was typed is kept beside it.
 */

export const BASE_CURRENCY = "INR";

/** The usual ones, in the order a person in India meets them. */
export const CURRENCIES: readonly { code: string; name: string }[] = [
  { code: "INR", name: "Indian rupee" },
  { code: "USD", name: "US dollar" },
  { code: "EUR", name: "Euro" },
  { code: "GBP", name: "British pound" },
  { code: "AED", name: "UAE dirham" },
  { code: "SGD", name: "Singapore dollar" },
  { code: "AUD", name: "Australian dollar" },
  { code: "CAD", name: "Canadian dollar" },
  { code: "JPY", name: "Japanese yen" },
  { code: "CHF", name: "Swiss franc" },
  { code: "CNY", name: "Chinese yuan" },
  { code: "HKD", name: "Hong Kong dollar" },
  { code: "NZD", name: "New Zealand dollar" },
  { code: "SAR", name: "Saudi riyal" },
  { code: "QAR", name: "Qatari riyal" },
  { code: "KWD", name: "Kuwaiti dinar" },
  { code: "OMR", name: "Omani rial" },
  { code: "BHD", name: "Bahraini dinar" },
  { code: "MYR", name: "Malaysian ringgit" },
  { code: "THB", name: "Thai baht" },
  { code: "IDR", name: "Indonesian rupiah" },
  { code: "PHP", name: "Philippine peso" },
  { code: "VND", name: "Vietnamese dong" },
  { code: "KRW", name: "South Korean won" },
  { code: "TWD", name: "New Taiwan dollar" },
  { code: "LKR", name: "Sri Lankan rupee" },
  { code: "NPR", name: "Nepalese rupee" },
  { code: "BDT", name: "Bangladeshi taka" },
  { code: "PKR", name: "Pakistani rupee" },
  { code: "MVR", name: "Maldivian rufiyaa" },
  { code: "ZAR", name: "South African rand" },
  { code: "EGP", name: "Egyptian pound" },
  { code: "TRY", name: "Turkish lira" },
  { code: "ILS", name: "Israeli shekel" },
  { code: "SEK", name: "Swedish krona" },
  { code: "NOK", name: "Norwegian krone" },
  { code: "DKK", name: "Danish krone" },
  { code: "PLN", name: "Polish zloty" },
  { code: "CZK", name: "Czech koruna" },
  { code: "HUF", name: "Hungarian forint" },
  { code: "RUB", name: "Russian rouble" },
  { code: "BRL", name: "Brazilian real" },
  { code: "MXN", name: "Mexican peso" },
];

/** For a searchable picker: the code, with its name to search by. */
export const CURRENCY_OPTIONS = CURRENCIES.map((c) => ({
  value: c.code,
  label: c.code,
  description: c.name,
  keywords: c.name,
}));

const SYMBOLS: Record<string, string> = {
  "₹": "INR",
  RS: "INR",
  "RS.": "INR",
  $: "USD",
  US$: "USD",
  "€": "EUR",
  "£": "GBP",
  "¥": "JPY",
};

/**
 * Reads a typed or pasted currency: an ISO code in any case, or a common
 * symbol. Null when it is neither.
 */
export function parseCurrency(input: string | null | undefined): string | null {
  const value = input?.trim().toUpperCase();
  if (!value) return null;
  const symbol = SYMBOLS[value];
  if (symbol) return symbol;
  return /^[A-Z]{3}$/.test(value) ? value : null;
}
