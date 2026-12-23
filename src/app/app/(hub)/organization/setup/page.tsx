import { Users } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/brand/primitives";
import { hasApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import { canCreateFamily } from "@/lib/capabilities";
import { db } from "@/lib/db";
import { getFamilyFor } from "@/lib/family/access";
import { listFamilyInvitations } from "@/lib/family/service";
import {
  parseSetupStep,
  resolveSetupStep,
  type SetupStep,
  setupSteps,
} from "@/lib/family/setup-steps";
import { familySharingState } from "@/lib/family/sharing";
import { loadFinance } from "@/lib/finance/queries";
import { loadScopeContext } from "@/lib/finance/scope-store";
import { loadAccountGrants } from "@/lib/finance/sharing";
import { DefaultStep } from "./_components/default-step";
import { DoneStep } from "./_components/done-step";
import { NameStep } from "./_components/name-step";
import { PeopleStep } from "./_components/people-step";
import {
  SetupFooter,
  SetupNextLink,
  SetupProgress,
} from "./_components/setup-chrome";
import { ShareStep } from "./_components/share-step";

export const metadata: Metadata = {
  title: "Set up your family",
};

export const dynamic = "force-dynamic";

/** How step 5 words the default. */
const DEFAULT_SUMMARY = {
  family: "marked Family by default",
  personal: "marked Personal by default",
  ask: "you choose each time",
} as const;

export default async function FamilySetupPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/login");
  const me = session.user;

  const [family, mayCreate, hasFinance, site, { step: raw }] =
    await Promise.all([
      getFamilyFor(me.id),
      canCreateFamily(me),
      hasApp(me, "finance"),
      familySharingState(null),
      searchParams,
    ]);

  const decision = resolveSetupStep(
    {
      role: family?.role ?? null,
      mayCreate,
      hasFinance,
      familiesOn: site.site,
    },
    parseSetupStep(raw),
  );
  if (decision.kind === "redirect") redirect(decision.to);
  const step: SetupStep = decision.step;
  const steps = setupSteps(hasFinance);
  const sharing = family
    ? await familySharingState(family.familyId)
    : { enabled: true };

  return (
    <div className="mx-auto w-full max-w-xl space-y-4 lg:space-y-6">
      <PageHeader icon={Users} tone="brand" title="Set up your family" />
      <SetupProgress steps={steps} step={step} />
      {
        await renderStep({
          step,
          steps,
          userId: me.id,
          family,
          sharingEnabled: sharing.enabled,
        })
      }
    </div>
  );
}

async function renderStep({
  step,
  steps,
  userId,
  family,
  sharingEnabled,
}: {
  step: SetupStep;
  steps: SetupStep[];
  userId: string;
  family: Awaited<ReturnType<typeof getFamilyFor>>;
  sharingEnabled: boolean;
}) {
  if (step === 1 || !family) return <NameStep steps={steps} />;

  const others = family.members
    .filter((m) => m.userId !== userId)
    .map((m) => ({ id: m.userId, name: m.name }));

  if (step === 2) {
    const sent = await listFamilyInvitations({ id: userId }).then((r) =>
      r.ok ? r.data : [],
    );
    const added = others.length + sent.length > 0;
    return (
      <>
        <PeopleStep
          people={family.members.map((m) => ({
            id: m.userId,
            name: m.name,
            email: m.email,
            role: m.role,
            you: m.userId === userId,
          }))}
          invites={sent.map((i) => ({ id: i.id, email: i.email }))}
        />
        <SetupFooter
          step={2}
          steps={steps}
          skipLabel={null}
          primary={
            <SetupNextLink step={2} steps={steps}>
              {added ? "Continue" : "Skip for now"}
            </SetupNextLink>
          }
        />
      </>
    );
  }

  if (step === 3) {
    const { familyDefault } = await loadScopeContext(db, userId);
    return (
      <DefaultStep
        value={familyDefault}
        steps={steps}
        sharingEnabled={sharingEnabled}
      />
    );
  }

  if (step === 4) {
    const [finance, grants] = await Promise.all([
      loadFinance(userId),
      loadAccountGrants(userId),
    ]);
    return (
      <>
        <ShareStep
          members={others}
          sharingOff={!sharingEnabled}
          accounts={finance.accounts.map((a) => ({
            id: a.id,
            name: a.name,
            defaultScope: a.defaultScope,
            grants: grants.get(a.id) ?? [],
          }))}
        />
        <SetupFooter
          step={4}
          steps={steps}
          skipLabel={others.length === 0 ? "Skip" : null}
          primary={
            <SetupNextLink step={4} steps={steps}>
              {others.length === 0 ? "Continue" : "Done sharing"}
            </SetupNextLink>
          }
        />
      </>
    );
  }

  const hasFinance = steps.includes(3);
  const sent = await listFamilyInvitations({ id: userId }).then((r) =>
    r.ok ? r.data : [],
  );
  let finance = null;
  if (hasFinance) {
    const [{ familyDefault }, grants] = await Promise.all([
      loadScopeContext(db, userId),
      loadAccountGrants(userId),
    ]);
    finance = {
      defaultLabel: DEFAULT_SUMMARY[familyDefault],
      sharedAccounts: [...grants.values()].filter((g) => g.length > 0).length,
      sharingEnabled,
    };
  }
  return (
    <>
      <DoneStep
        summary={{
          familyName: family.name,
          people: family.members.length,
          invited: sent.length,
          finance,
        }}
      />
      <SetupFooter step={5} steps={steps} skipLabel={null} primary={null} />
    </>
  );
}
