import { Skeleton } from "@/components/ui/skeleton";

export default function FinanceInsightsLoading() {
  return (
    <div className="space-y-4 lg:space-y-6" aria-busy="true">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <Skeleton className="h-8 w-56 rounded-xl" />
        <Skeleton className="h-10 w-36 rounded-xl" />
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
        <Skeleton className="min-h-64 rounded-2xl lg:col-span-5" />
        <Skeleton className="min-h-80 rounded-3xl lg:col-span-7" />
        <Skeleton className="min-h-72 rounded-3xl lg:col-span-7" />
        <Skeleton className="min-h-72 rounded-3xl lg:col-span-5" />
      </div>
      <Skeleton className="h-20 rounded-2xl" />
      <Skeleton className="h-20 rounded-2xl" />
    </div>
  );
}
