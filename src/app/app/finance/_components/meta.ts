import type { LucideIcon } from "lucide-react";
import {
  Banknote,
  BriefcaseBusiness,
  CalendarSync,
  CreditCard,
  HandCoins,
  Landmark,
  Smartphone,
  Vault,
} from "lucide-react";
import type { Tone } from "@/components/brand/tone";
import type {
  FinanceAccountType,
  FinanceInstrumentType,
} from "@/lib/db/schema/finance";

export const ACCOUNT_TYPE_META: Record<
  FinanceAccountType,
  { icon: LucideIcon; tone: Tone }
> = {
  savings: { icon: Landmark, tone: "emerald" },
  current: { icon: BriefcaseBusiness, tone: "sky" },
  cash: { icon: Banknote, tone: "teal" },
  credit_card: { icon: CreditCard, tone: "rose" },
  fixed_deposit: { icon: Vault, tone: "indigo" },
  recurring_deposit: { icon: CalendarSync, tone: "violet" },
  loan: { icon: HandCoins, tone: "orange" },
};

export const INSTRUMENT_TYPE_META: Record<
  FinanceInstrumentType,
  { icon: LucideIcon; tone: Tone }
> = {
  debit_card: { icon: CreditCard, tone: "orange" },
  upi: { icon: Smartphone, tone: "fuchsia" },
};
