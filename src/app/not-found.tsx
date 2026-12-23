import { Compass } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/brand/primitives";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export default function NotFound() {
  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <EmptyState
        icon={Compass}
        tone="slate"
        headingLevel={1}
        title="Page not found"
        description="The page you’re looking for doesn’t exist or may have moved."
        action={
          <Link
            href="/app/finance"
            className={cn(buttonVariants({ size: "lg" }))}
          >
            Back to Finance
          </Link>
        }
      />
    </main>
  );
}
