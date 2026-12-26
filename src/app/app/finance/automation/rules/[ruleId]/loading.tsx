import { Skeleton } from "@/components/ui/skeleton";
import { MailHeader } from "../../../_components/mail-tabs";

/** Mirrors a rule's page: name, then its three steps. */
export default function FinanceMailRuleLoading() {
  return (
    <div className="space-y-5" aria-busy="true">
      <MailHeader />
      <Skeleton className="h-11 w-24" />
      <Skeleton className="h-16 w-full" />
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-44 w-full rounded-2xl" />
      ))}
    </div>
  );
}
