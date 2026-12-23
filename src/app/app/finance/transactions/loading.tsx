import { Skeleton } from "@/components/ui/skeleton";

/** The page's shape while it loads: hero with its figures, sheet, balances. */
export default function FinanceTransactionsLoading() {
  return (
    <div className="space-y-4 sm:space-y-6" aria-busy="true">
      <Skeleton className="h-72 rounded-2xl sm:h-64 lg:h-44" />
      <div className="grid gap-4 sm:gap-6 2xl:grid-cols-[minmax(0,1fr)_18rem]">
        <Skeleton className="h-64 rounded-2xl lg:order-last lg:h-96" />
        <div className="min-w-0 space-y-4">
          <Skeleton className="h-16 rounded-2xl" />
          <Skeleton className="h-[28rem] rounded-2xl" />
        </div>
      </div>
    </div>
  );
}
