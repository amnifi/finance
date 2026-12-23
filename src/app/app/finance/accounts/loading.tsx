import { Skeleton } from "@/components/ui/skeleton";

/** The page's shape while it loads: each balance, tabs, then banks as sections. */
export default function FinanceAccountsLoading() {
  return (
    <div className="space-y-6 sm:space-y-8" aria-busy="true">
      <div className="space-y-3">
        <Skeleton className="h-11 w-40 rounded-lg" />
        <Skeleton className="h-28 rounded-2xl" />
        {/* One column on a phone, wider from `sm`, like the page. */}
        <div className="grid gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 2xl:grid-cols-4">
          {["a", "b", "c"].map((key) => (
            <Skeleton key={key} className="h-[7.5rem] rounded-2xl" />
          ))}
        </div>
      </div>
      <div className="flex items-center gap-3">
        <Skeleton className="h-11 flex-1 rounded-xl sm:max-w-md" />
        <Skeleton className="h-11 w-20 rounded-lg sm:h-9" />
      </div>
      <div className="grid items-start gap-8 lg:grid-cols-2 lg:gap-6">
        {[3, 2].map((rows) => (
          <div key={rows} className="space-y-2.5">
            <Skeleton className="h-11 w-48 rounded-lg" />
            <Skeleton
              className="rounded-2xl"
              style={{ height: `${rows * 4}rem` }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
