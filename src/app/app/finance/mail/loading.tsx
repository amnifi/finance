import { Skeleton } from "@/components/ui/skeleton";
import { MailHeader } from "../_components/mail-tabs";

/** The tabs stay put while a Mail page loads under them. */
export default function FinanceMailLoading() {
  return (
    <div className="space-y-5" aria-busy="true">
      <MailHeader />
      <div className="space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-24 w-full rounded-2xl" />
        ))}
      </div>
    </div>
  );
}
