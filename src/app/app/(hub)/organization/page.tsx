import { Building2, ShieldCheck, SlidersHorizontal, Users } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { UrlTabs } from "@/components/app-shell/url-tabs";
import {
  IconTile,
  PageHeader,
  StatusPill,
} from "@/components/brand/primitives";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { isSiteAdmin } from "@/lib/admin/roles";
import { hasApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import {
  canCreateFamily,
  FAMILY_CREATE_DENIED_ERROR,
} from "@/lib/capabilities";
import { type Family, getFamilyFor } from "@/lib/family/access";
import { FAMILY_MEMBER_LIMIT, roleAtLeast } from "@/lib/family/limits";
import {
  listAllFamilies,
  listFamilyInvitations,
  listMyInvitations,
} from "@/lib/family/service";
import {
  familySharingState,
  SITE_FAMILIES_OFF_MESSAGE,
} from "@/lib/family/sharing";
import { loadFamilyScope } from "@/lib/finance/family-scope";
import { loadFinance } from "@/lib/finance/queries";
import { AddMemberDialog } from "./_components/add-member-dialog";
import { AllFamilies } from "./_components/all-families";
import { CreateFamilyCard } from "./_components/create-family-card";
import { FamilySharingSwitch } from "./_components/family-sharing-switch";
import { LeaveOrDelete } from "./_components/leave-or-delete";
import { MembersList } from "./_components/members-list";
import { MyInvitations } from "./_components/my-invitations";
import { PendingInvitations } from "./_components/pending-invitations";
import { RenameFamilyDialog } from "./_components/rename-family-dialog";
import { FamilyRolePill } from "./_components/role-pill";
import { SharingSettings } from "./_components/sharing-settings";

export const metadata: Metadata = {
  title: "Family",
};

export const dynamic = "force-dynamic";

const TRIGGER_CLASS =
  "gap-1.5 px-2.5 pointer-coarse:min-h-11 [&_svg]:size-4 data-active:[&_svg]:text-primary";

/** Shown to everyone while a site admin has Families off. */
function SiteOffNotice() {
  return (
    <Card>
      <CardHeader className="flex items-start gap-3">
        <IconTile icon={Users} tone="brand" />
        <div className="min-w-0 space-y-1">
          <CardTitle>{SITE_FAMILIES_OFF_MESSAGE}</CardTitle>
          <CardDescription className="text-pretty">
            Nobody can create a family, add people or share spending right now.
            Everyone keeps their own Finance, and families, marks and sharing
            choices are kept for when it is turned back on.
          </CardDescription>
        </div>
      </CardHeader>
    </Card>
  );
}

/** The family's own switch: the owner changes it, everyone else reads it. */
function FamilySettingsCard({
  enabled,
  isOwner,
}: {
  enabled: boolean;
  isOwner: boolean;
}) {
  return (
    <Card>
      <CardHeader className="flex items-start gap-3">
        <IconTile icon={SlidersHorizontal} tone="brand" />
        <div className="min-w-0 space-y-1">
          <CardTitle>Family settings</CardTitle>
          <CardDescription className="text-pretty">
            Applies to everyone in the family.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <FamilySharingSwitch enabled={enabled} readOnly={!isOwner} />
      </CardContent>
    </Card>
  );
}

async function SharingCard({
  user,
}: {
  user: { id: string; role?: string | null };
}) {
  if (!(await hasApp(user, "finance"))) {
    return (
      <p className="text-xs text-muted-foreground">
        Sharing your spending with the family needs the Finance app.
      </p>
    );
  }
  const data = await loadFinance(user.id);
  const scope = await loadFamilyScope(user.id, data.accounts, {
    includeOff: true,
  });
  if (!scope) return null;
  return (
    <SharingSettings
      sharingEnabled={scope.sharingEnabled}
      familyDefault={scope.familyDefault}
      accounts={data.accounts.map((a) => ({
        id: a.id,
        name: a.name,
        defaultScope: a.defaultScope,
      }))}
    />
  );
}

async function FamilyView({
  family,
  user,
  sharing,
}: {
  family: Family;
  user: { id: string; role?: string | null };
  sharing: { site: boolean; family: boolean };
}) {
  const myId = user.id;
  const manages = roleAtLeast(family.role, "admin");
  const sent = manages
    ? await listFamilyInvitations({ id: myId }).then((r) =>
        r.ok ? r.data : [],
      )
    : [];
  const full = family.members.length >= FAMILY_MEMBER_LIMIT;

  return (
    <div className="space-y-4 lg:space-y-6">
      <section className="surface flex flex-col gap-4 rounded-2xl p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <IconTile icon={Building2} tone="brand" size="md" />
          <div className="min-w-0 space-y-1.5">
            <h2 className="truncate text-lg font-bold tracking-tight text-foreground sm:text-xl">
              {family.name}
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <FamilyRolePill role={family.role} />
              <span className="text-xs text-muted-foreground tabular-nums">
                {family.members.length} of {FAMILY_MEMBER_LIMIT} people
              </span>
            </div>
          </div>
        </div>
        {manages ? (
          <div className="flex flex-wrap items-center gap-2">
            <RenameFamilyDialog name={family.name} />
            {sharing.site ? (
              <AddMemberDialog
                canAddAdmins={family.role === "owner"}
                full={full}
              />
            ) : null}
          </div>
        ) : null}
      </section>

      {sharing.site ? null : <SiteOffNotice />}

      {manages && full ? (
        <p className="text-xs text-muted-foreground">
          This family is full. Remove someone to add another person.
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Members</CardTitle>
          <CardDescription>
            Everyone here keeps their own Finance.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <MembersList
            members={family.members}
            myId={myId}
            myRole={family.role}
            familyName={family.name}
          />
        </CardContent>
      </Card>

      {sharing.site ? (
        <FamilySettingsCard
          enabled={sharing.family}
          isOwner={family.role === "owner"}
        />
      ) : null}

      <SharingCard user={user} />

      {sent.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Pending invitations</CardTitle>
            <CardDescription>Waiting for the person to accept.</CardDescription>
          </CardHeader>
          <CardContent>
            <PendingInvitations invitations={sent} />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>
            {family.role === "owner" ? "Leave or delete" : "Leave family"}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <LeaveOrDelete role={family.role} familyName={family.name} />
        </CardContent>
      </Card>
    </div>
  );
}

async function NoFamilyView({
  userId,
  mayCreate,
  siteOn,
}: {
  userId: string;
  mayCreate: boolean;
  siteOn: boolean;
}) {
  // Creating a family and accepting an invitation are both closed.
  if (!siteOn) return <SiteOffNotice />;
  const invitations = await listMyInvitations({ id: userId });
  return (
    <div className="space-y-4 lg:space-y-6">
      {mayCreate ? (
        <CreateFamilyCard />
      ) : (
        <Card>
          <CardHeader className="flex items-start gap-3">
            <IconTile icon={Users} tone="brand" />
            <div className="min-w-0 space-y-1">
              <CardTitle>You’re not in a family yet</CardTitle>
              <CardDescription className="text-pretty">
                {FAMILY_CREATE_DENIED_ERROR}
              </CardDescription>
            </div>
          </CardHeader>
        </Card>
      )}
      {invitations.length > 0 ? (
        <MyInvitations
          invitations={invitations.map((invite) => ({
            id: invite.id,
            familyName: invite.familyName,
            inviterName: invite.inviterName,
            role: invite.role,
          }))}
        />
      ) : null}
    </div>
  );
}

export default async function OrganizationPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/login");
  const { id, role } = session.user;

  const siteAdmin = isSiteAdmin(role);
  const [family, all, mayCreate] = await Promise.all([
    getFamilyFor(id),
    siteAdmin ? listAllFamilies() : null,
    canCreateFamily(session.user),
  ]);
  const sharing = await familySharingState(family?.familyId ?? null);

  const mine = family ? (
    <FamilyView family={family} user={session.user} sharing={sharing} />
  ) : (
    <NoFamilyView userId={id} mayCreate={mayCreate} siteOn={sharing.site} />
  );

  if (!siteAdmin) {
    return (
      <div className="space-y-4 lg:space-y-6">
        <PageHeader icon={Users} tone="brand" title="Family" />
        {mine}
      </div>
    );
  }

  const { tab: requested } = await searchParams;
  const tab = requested === "all" ? "all" : "mine";
  const families = all?.ok ? all.data : [];

  return (
    <div className="space-y-4 lg:space-y-6">
      <PageHeader
        icon={Users}
        tone="brand"
        title="Family"
        badge={
          <StatusPill tone="violet" icon={ShieldCheck}>
            Site admin
          </StatusPill>
        }
      />
      {sharing.site ? null : (
        <p className="text-xs text-pretty text-muted-foreground">
          Families are turned off in Settings. You can still manage membership
          here.
        </p>
      )}
      <UrlTabs tab={tab} className="gap-4">
        <TabsList
          variant="line"
          className="flex w-full items-center gap-1 overflow-x-auto border-b border-border/60 sm:w-fit"
        >
          <TabsTrigger value="mine" className={TRIGGER_CLASS}>
            <Users />
            My family
          </TabsTrigger>
          <TabsTrigger value="all" className={TRIGGER_CLASS}>
            <ShieldCheck />
            All families ({families.length})
          </TabsTrigger>
        </TabsList>
        <TabsContent value="mine">{mine}</TabsContent>
        <TabsContent value="all">
          {all && !all.ok ? (
            <p className="text-sm text-destructive">{all.error}</p>
          ) : (
            <AllFamilies
              families={families.map((f) => ({
                familyId: f.familyId,
                name: f.name,
                memberCount: f.memberCount,
                pendingInvitations: f.pendingInvitations,
                sharingEnabled: f.sharingEnabled,
                owner: f.owner
                  ? { name: f.owner.name, email: f.owner.email }
                  : null,
                members: f.members,
              }))}
            />
          )}
        </TabsContent>
      </UrlTabs>
    </div>
  );
}
