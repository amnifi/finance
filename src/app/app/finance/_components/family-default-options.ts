import type { FinanceFamilyDefault } from "@/lib/db/schema/finance";

/** The three answers to "how is new spending marked?", with what each means.
 * Shared by the Family default dialog and the family setup flow. */
export const FAMILY_DEFAULTS: { value: FinanceFamilyDefault; label: string }[] =
  [
    { value: "family", label: "Default to Family" },
    { value: "personal", label: "Default to Personal" },
    { value: "ask", label: "Ask each time" },
  ];

export const FAMILY_DEFAULT_HINT: Record<FinanceFamilyDefault, string> = {
  family:
    "New spending is shared with your family unless an account or a transaction says otherwise.",
  personal:
    "New spending stays private unless an account or a transaction says otherwise.",
  ask: "You choose Personal or Family each time you confirm spending. Imported mail that would confirm itself waits for review instead.",
};
