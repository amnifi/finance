import { Skeleton } from "@/components/ui/skeleton";
import { MailTabs } from "../_components/mail-tabs";

/** The tabs stay put while Overview, Rules or History loads under them. */
export default function FinanceMailLoading() {
  return (
    <div className="space-y-6" aria-busy="true">
      <MailTabs />
      <div className="max-w-3xl space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-24 w-full rounded-2xl" />
        ))}
      </div>
    </div>
  );
}
