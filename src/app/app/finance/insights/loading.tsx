import { Skeleton } from "@/components/ui/skeleton";

/**
 * Stand-in for Finance Insights while it loads: header, 12-col hero + 4
 * signal tiles, AI read card, repeating payments, and side-by-side panels.
 */
export default function FinanceInsightsLoading() {
  return (
    <div className="space-y-4 lg:space-y-6" aria-busy="true">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <Skeleton className="h-8 w-56 rounded-xl" />
        <Skeleton className="h-10 w-36 rounded-xl" />
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
        <Skeleton className="min-h-64 rounded-2xl lg:col-span-5" />
        <section
          aria-label="Spending signals"
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:col-span-7 lg:gap-5"
        >
          {["repeating", "small", "rise", "merchant"].map((key) => (
            <Skeleton key={key} className="min-h-40 rounded-2xl" />
          ))}
        </section>
      </div>

      <Skeleton className="h-44 rounded-2xl" />
      <Skeleton className="h-64 rounded-2xl" />

      <div className="grid gap-4 lg:grid-cols-2 lg:gap-6">
        <Skeleton className="h-72 rounded-2xl" />
        <Skeleton className="h-72 rounded-2xl" />
      </div>
    </div>
  );
}
