import { Skeleton } from "@/components/ui/skeleton";

/** The settlement's shape while it loads: hero, figures, then the sheet. */
export default function FinanceSettlementLoading() {
  return (
    <div className="space-y-4 sm:space-y-6" aria-busy="true">
      <Skeleton className="h-56 rounded-3xl sm:h-52" />
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {["bills", "transfers", "budget", "left"].map((key) => (
          <Skeleton key={key} className="h-28 rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-64 rounded-2xl" />
      <Skeleton className="h-96 rounded-2xl" />
    </div>
  );
}
