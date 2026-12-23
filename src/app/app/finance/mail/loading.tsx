import { Skeleton } from "@/components/ui/skeleton";

/** Mirrors the Mail overview: status header, needs-you queue, activity rail, rules. */
export default function FinanceMailLoading() {
  return (
    <div className="space-y-6" aria-busy="true">
      {/* Status header */}
      <Skeleton className="h-28 w-full rounded-2xl sm:h-20" />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <div className="min-w-0 space-y-6">
          {/* Needs you */}
          <div className="space-y-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-14 w-full rounded-2xl" />
            <Skeleton className="h-14 w-full rounded-2xl" />
          </div>

          {/* Activity rail */}
          <div className="space-y-3">
            <Skeleton className="h-4 w-20" />
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex gap-3">
                <Skeleton className="mt-1 size-3 shrink-0 rounded-full" />
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton className="h-3.5 w-2/3" />
                  <Skeleton className="h-3 w-1/3" />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Rules */}
        <div className="space-y-2 lg:order-none">
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-20 w-full rounded-2xl" />
        </div>
      </div>
    </div>
  );
}
