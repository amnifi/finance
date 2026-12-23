import { Skeleton } from "@/components/ui/skeleton";

/** The page's shape while it loads: title, search, then the two lists. */
export default function FinanceCategoriesLoading() {
  return (
    <div className="space-y-4" aria-busy="true">
      <div className="flex items-center justify-between gap-2">
        <Skeleton className="h-7 w-36 rounded-xl" />
        <Skeleton className="h-11 w-24 rounded-xl sm:h-8" />
      </div>
      <Skeleton className="h-11 w-full max-w-sm rounded-xl" />
      <div className="grid items-start gap-4 sm:gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] xl:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
        <div className="space-y-3">
          <Skeleton className="h-4 w-24 rounded-lg" />
          <Skeleton className="h-72 rounded-xl" />
          <Skeleton className="h-4 w-20 rounded-lg" />
          <Skeleton className="h-40 rounded-xl" />
        </div>
        <Skeleton className="hidden h-72 rounded-xl lg:block" />
      </div>
    </div>
  );
}
