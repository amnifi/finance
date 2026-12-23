import { Skeleton } from "@/components/ui/skeleton";

/**
 * Stand-in for the Finance overview while its server components stream in.
 * Mirrors FinancePage: one column on a phone, and at lg a 12-column grid with
 * the hero beside its figures, the chart beside the accounts, then the
 * transactions.
 */
export default function FinanceLoading() {
  return (
    <div
      aria-busy="true"
      className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 lg:col-span-12">
        <Skeleton className="h-8 w-48 rounded-xl" />
        <div className="flex flex-wrap items-center gap-2">
          <Skeleton className="h-11 w-28 rounded-xl" />
          <Skeleton className="h-11 w-32 rounded-xl" />
        </div>
      </header>

      <Skeleton className="min-h-64 rounded-2xl lg:col-span-5" />
      <section
        aria-label="Cycle figures"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:col-span-7 lg:gap-5"
      >
        {["spent", "safe", "bills", "review"].map((key) => (
          <Skeleton key={key} className="min-h-40 rounded-2xl" />
        ))}
      </section>

      <div className="flex gap-3 overflow-hidden lg:hidden">
        <Skeleton className="h-24 w-40 shrink-0 rounded-2xl" />
        <Skeleton className="h-24 w-40 shrink-0 rounded-2xl" />
        <Skeleton className="h-24 w-40 shrink-0 rounded-2xl" />
      </div>

      <Skeleton className="h-96 rounded-2xl lg:col-span-8" />
      <Skeleton className="hidden h-96 rounded-2xl lg:col-span-4 lg:block" />

      <Skeleton className="h-72 rounded-2xl lg:col-span-12" />

      <Skeleton className="h-64 rounded-2xl lg:col-span-7" />
      <Skeleton className="h-64 rounded-2xl lg:col-span-5" />
    </div>
  );
}
