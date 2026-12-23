import { redirect } from "next/navigation";

/** Batch entry is now the transactions sheet itself; old links land there. */
export default function FinanceBatchEntryPage() {
  redirect("/app/finance/transactions");
}
