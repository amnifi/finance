import { ArrowRight, Sparkles } from "lucide-react";
import Link from "next/link";
import { IconTile } from "@/components/brand/primitives";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { SETUP_PATH } from "@/lib/family/setup-steps";
import { cn } from "@/lib/utils";
import { CreateFamilyForm } from "./create-family-form";

/** The Family page for someone allowed to create a family and in none yet:
 * the guided setup first, a plain name box for people who want neither. */
export function CreateFamilyCard() {
  return (
    <Card>
      <CardHeader className="flex items-start gap-3">
        <IconTile icon={Sparkles} tone="brand" />
        <div className="min-w-0 space-y-1">
          <CardTitle>Set up your family</CardTitle>
          <CardDescription className="text-pretty">
            A family is a small group of people who use Finance together.
            Everyone keeps their own Finance. Sharing comes later, one
            transaction or account at a time. Setup takes a couple of minutes.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <Link
          href={SETUP_PATH}
          className={cn(
            buttonVariants({ variant: "accent" }),
            "h-11 w-full gap-2 sm:h-9 sm:w-fit",
          )}
        >
          Set up your family
          <ArrowRight className="size-4" />
        </Link>
        <details className="group">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm text-muted-foreground underline-offset-4 hover:underline">
            Or just name it now
          </summary>
          <div className="pt-2">
            <CreateFamilyForm />
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
