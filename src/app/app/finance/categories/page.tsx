import { asc, eq } from "drizzle-orm";
import { Tags } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { IconTile, PageHeader } from "@/components/brand/primitives";
import { hasApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { financeCategoryRules } from "@/lib/db/schema/finance";
import { loadCategories, loadCategoryUsage } from "@/lib/finance/queries";
import {
  CategoriesToolbar,
  CategoriesView,
  CategoryRulesList,
  SeedCategoriesButton,
} from "../_components/categories-view";

export const metadata: Metadata = {
  title: "Categories",
  description:
    "Organise your expense and income categories, and the merchant rules that file transactions.",
};

export const dynamic = "force-dynamic";

export default async function FinanceCategoriesPage() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/login");
  if (!(await hasApp(session.user, "finance"))) redirect("/app");
  const ownerId = session.user.id;
  const [categories, rules, usage] = await Promise.all([
    loadCategories(ownerId),
    db
      .select({
        id: financeCategoryRules.id,
        merchantKey: financeCategoryRules.merchantKey,
        categoryId: financeCategoryRules.categoryId,
      })
      .from(financeCategoryRules)
      .where(eq(financeCategoryRules.userId, ownerId))
      .orderBy(asc(financeCategoryRules.merchantKey)),
    loadCategoryUsage(ownerId),
  ]);

  if (categories.length === 0) {
    return (
      <div className="space-y-4 sm:space-y-6">
        <PageHeader title="Categories" />
        <div className="mx-auto flex w-full max-w-md flex-col items-center gap-3 rounded-2xl border border-border/70 bg-card p-6 text-center">
          <IconTile icon={Tags} tone="amber" size="lg" />
          <h2 className="text-lg font-semibold tracking-tight text-balance">
            No categories yet
          </h2>
          <p className="text-pretty text-sm text-muted-foreground">
            Start from a suggested set of everyday expense and income
            categories, or build your own from scratch.
          </p>
          <div className="flex flex-wrap justify-center gap-2 pt-1">
            <SeedCategoriesButton />
            <CategoriesToolbar categories={categories} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <CategoriesView
      categories={categories}
      usage={usage}
      aside={<CategoryRulesList rules={rules} categories={categories} />}
    />
  );
}
