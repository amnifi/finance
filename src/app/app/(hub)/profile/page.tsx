import {
  Mail,
  MailCheck,
  MailWarning,
  MonitorSmartphone,
  ShieldCheck,
  TriangleAlert,
  UserCog,
  UserRound,
  Users,
} from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AccountsCard } from "@/app/app/(hub)/profile/_components/accounts-card";
import { ConnectedAppsCard } from "@/app/app/(hub)/profile/_components/connected-apps-card";
import { DangerZoneCard } from "@/app/app/(hub)/profile/_components/danger-zone-card";
import { EmailCard } from "@/app/app/(hub)/profile/_components/email-card";
import { PasswordCard } from "@/app/app/(hub)/profile/_components/password-card";
import { ProfileDetailsCard } from "@/app/app/(hub)/profile/_components/profile-details-card";
import { SessionsCard } from "@/app/app/(hub)/profile/_components/sessions-card";
import { UsageAnalyticsCard } from "@/app/app/(hub)/profile/_components/usage-analytics-card";
import { listConnectedApps } from "@/app/app/(hub)/profile/connected-apps-actions";
import { UrlTabs } from "@/components/app-shell/url-tabs";
import { PageHeader, StatusPill } from "@/components/brand/primitives";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { auth } from "@/lib/auth";
import { getFamilyFor } from "@/lib/family/access";
import { FAMILY_MEMBER_LIMIT } from "@/lib/family/limits";
import {
  familySharingState,
  SITE_FAMILIES_OFF_MESSAGE,
} from "@/lib/family/sharing";
import { initials } from "@/lib/initials";
import { turnstileSiteKey } from "@/lib/security/turnstile";
import { googleSignInConfigured } from "@/lib/settings/signup";

export const metadata: Metadata = {
  title: "Profile & Preferences",
};

const ALL_TABS = [
  "profile",
  "security",
  "sessions",
  "family",
  "danger",
] as const;
type ProfileTab = (typeof ALL_TABS)[number];

const TRIGGER_CLASS =
  "gap-1.5 px-2.5 pointer-coarse:min-h-11 [&_svg]:size-4 data-active:[&_svg]:text-primary";

export default async function ProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const headersList = await headers();
  const [session, connectedApps] = await Promise.all([
    auth.api.getSession({ headers: headersList }),
    listConnectedApps().catch(() => []),
  ]);
  if (!session?.user) redirect("/login");
  const family = await getFamilyFor(session.user.id);
  const familiesOn = (await familySharingState(null)).site;

  const { name, email, image, emailVerified, role } = session.user;

  const { tab: requestedTab } = await searchParams;
  const tab: ProfileTab = ALL_TABS.includes(requestedTab as ProfileTab)
    ? (requestedTab as ProfileTab)
    : "profile";

  const isAdmin = role?.toLowerCase() === "admin";
  const roleLabel = isAdmin
    ? "Admin"
    : role
      ? role.charAt(0).toUpperCase() + role.slice(1)
      : "Member";

  return (
    <div className="space-y-4 lg:space-y-6">
      <PageHeader
        icon={UserCog}
        tone="violet"
        title="Profile & Preferences"
        description="Manage your account details, security, and sessions."
      />

      <section className="surface flex flex-col gap-4 rounded-2xl p-5 sm:flex-row sm:items-center sm:gap-5">
        <Avatar className="size-16 shrink-0 sm:size-20">
          {image ? <AvatarImage src={image} alt={name} /> : null}
          <AvatarFallback className="bg-primary/10 text-lg font-bold text-primary">
            {initials(name, email)}
          </AvatarFallback>
        </Avatar>

        <div className="min-w-0 flex-1 space-y-1.5">
          <h2 className="truncate text-lg font-bold tracking-tight text-foreground sm:text-xl">
            {name || email}
          </h2>
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <Mail className="size-3.5 shrink-0" />
            <span className="truncate">{email}</span>
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {emailVerified ? (
              <StatusPill tone="emerald" icon={MailCheck}>
                Email verified
              </StatusPill>
            ) : (
              <StatusPill tone="amber" icon={MailWarning}>
                Email unverified
              </StatusPill>
            )}
            <StatusPill
              tone={isAdmin ? "violet" : "slate"}
              icon={isAdmin ? ShieldCheck : UserRound}
            >
              {roleLabel}
            </StatusPill>
          </div>
        </div>
      </section>

      <UrlTabs tab={tab} className="gap-4">
        <TabsList
          variant="line"
          className="flex w-full items-center gap-1 overflow-x-auto border-b border-border/60 sm:w-fit"
        >
          <TabsTrigger value="profile" className={TRIGGER_CLASS}>
            <UserRound />
            Profile
          </TabsTrigger>
          <TabsTrigger value="security" className={TRIGGER_CLASS}>
            <ShieldCheck />
            Security
          </TabsTrigger>
          <TabsTrigger value="sessions" className={TRIGGER_CLASS}>
            <MonitorSmartphone />
            Sessions
          </TabsTrigger>
          <TabsTrigger value="family" className={TRIGGER_CLASS}>
            <Users />
            Family
          </TabsTrigger>
          <TabsTrigger
            value="danger"
            className={`${TRIGGER_CLASS} data-active:[&_svg]:text-destructive dark:data-active:[&_svg]:text-destructive`}
          >
            <TriangleAlert />
            Danger zone
          </TabsTrigger>
        </TabsList>

        <TabsContent value="profile" className="space-y-4 lg:space-y-6">
          <ProfileDetailsCard user={{ name, email, image: image ?? null }} />
          <UsageAnalyticsCard />
        </TabsContent>

        <TabsContent value="security" className="space-y-4 lg:space-y-6">
          <EmailCard email={email} emailVerified={emailVerified} />
          <PasswordCard />
        </TabsContent>

        <TabsContent value="sessions" className="space-y-4 lg:space-y-6">
          <SessionsCard turnstileSiteKey={turnstileSiteKey()} />
          <ConnectedAppsCard apps={connectedApps} />
          <AccountsCard googleEnabled={googleSignInConfigured(process.env)} />
        </TabsContent>

        <TabsContent value="family" className="space-y-4 lg:space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Family</CardTitle>
              <CardDescription>
                {family
                  ? `${family.members.length} of ${FAMILY_MEMBER_LIMIT} people.`
                  : "Create a family or accept an invitation to join one."}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              {family ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-semibold text-foreground">
                    {family.name}
                  </span>
                  <StatusPill tone="slate">
                    {family.role.charAt(0).toUpperCase() + family.role.slice(1)}
                  </StatusPill>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {familiesOn ? "Not in a family" : SITE_FAMILIES_OFF_MESSAGE}
                </p>
              )}
              {family || familiesOn || isAdmin ? (
                <Link
                  href="/app/organization"
                  className={buttonVariants({
                    variant: "outline",
                    className: "w-full sm:w-auto",
                  })}
                >
                  {family ? "Open family" : "Set up a family"}
                </Link>
              ) : null}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="danger" className="space-y-4 lg:space-y-6">
          <DangerZoneCard />
        </TabsContent>
      </UrlTabs>
    </div>
  );
}
