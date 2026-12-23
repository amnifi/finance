import {
  MailWarning,
  MonitorSmartphone,
  ShieldCheck,
  ShieldX,
  UserRound,
  Users,
} from "lucide-react";
import { StatusPill } from "@/components/brand/primitives";
import { FilteredEmpty } from "@/components/data/filtered-empty";
import { RelativeTime } from "@/components/data/relative-time";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { AdminUserRow } from "@/lib/admin/queries";
import { subApps } from "@/lib/apps";
import type { FamilyRole } from "@/lib/family/limits";
import { initials } from "@/lib/initials";
import { UserRowActions } from "./user-row-actions";

function Identity({ user }: { user: AdminUserRow }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar className="size-9 shrink-0">
        {user.image ? <AvatarImage src={user.image} alt={user.name} /> : null}
        <AvatarFallback className="bg-primary/10 text-xs font-bold text-primary">
          {initials(user.name, user.email)}
        </AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-foreground">
          {user.name || user.email}
        </p>
        <p className="truncate text-xs text-muted-foreground">{user.email}</p>
      </div>
    </div>
  );
}

function RolePill({ user }: { user: AdminUserRow }) {
  return (
    <StatusPill
      tone={user.isAdmin ? "violet" : "slate"}
      icon={user.isAdmin ? ShieldCheck : UserRound}
    >
      {user.isAdmin ? "Admin" : "User"}
    </StatusPill>
  );
}

/** What the user can open. An admin has everything by role. */
function AppPills({ user }: { user: AdminUserRow }) {
  if (user.isAdmin) {
    return <span className="text-xs text-muted-foreground">All apps</span>;
  }
  const held = subApps.filter((app) => user.apps.includes(app.slug));
  if (held.length === 0) {
    return <span className="text-xs text-muted-foreground">No apps</span>;
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {held.map((app) => (
        <StatusPill key={app.slug} tone={app.tone} icon={app.icon}>
          {app.name}
        </StatusPill>
      ))}
    </div>
  );
}

/** Whether the person may start a family; shown beside their apps. */
function FamilyCreationPill({ user }: { user: AdminUserRow }) {
  if (!user.canCreateFamily) {
    return (
      <span className="text-xs text-muted-foreground">
        Can't create a family
      </span>
    );
  }
  return (
    <StatusPill tone="emerald" icon={Users}>
      Can create a family
    </StatusPill>
  );
}

type FamilyInfo = { name: string; role: FamilyRole };

/** The family a user belongs to, if any. */
function FamilyCell({ info }: { info: FamilyInfo | undefined }) {
  if (!info) {
    return <span className="text-xs text-muted-foreground">No family</span>;
  }
  return (
    <div className="min-w-0">
      <p className="truncate text-xs font-medium text-foreground">
        {info.name}
      </p>
      <p className="text-xs text-muted-foreground capitalize">{info.role}</p>
    </div>
  );
}

function StatusPills({ user }: { user: AdminUserRow }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {user.banned ? (
        <StatusPill
          tone="rose"
          icon={ShieldX}
          title={
            user.banReason ? `Reason: ${user.banReason}` : "No reason recorded"
          }
        >
          Banned
        </StatusPill>
      ) : null}
      {user.emailVerified ? null : (
        <StatusPill tone="amber" icon={MailWarning}>
          Unverified
        </StatusPill>
      )}
      {user.activeSessions > 0 ? (
        <StatusPill tone="emerald" icon={MonitorSmartphone} dot>
          {user.activeSessions} signed in
        </StatusPill>
      ) : null}
      {!user.banned && user.emailVerified && user.activeSessions === 0 ? (
        <span className="text-xs text-muted-foreground">Signed out</span>
      ) : null}
    </div>
  );
}

/** Stacked cards on phones, a table from `md:` up — the same split the fleet
 * list uses, so both layouts stay driven by one row type. */
export function UsersTable({
  users,
  families,
  currentUserId,
  hasFilters,
}: {
  users: AdminUserRow[];
  families: Record<string, FamilyInfo>;
  currentUserId: string;
  hasFilters: boolean;
}) {
  if (users.length === 0) {
    return (
      <FilteredEmpty
        icon={Users}
        itemLabel="users"
        hasFilters={hasFilters}
        clearHref="/app/admin"
        emptyDescription="Create the first account with the New user button above — sign-up is disabled, so accounts only exist once an admin makes them."
      />
    );
  }

  return (
    <>
      {/* Phones: stacked cards */}
      <ul className="grid gap-3 md:hidden">
        {users.map((user) => (
          <li key={user.id} className="surface space-y-3 rounded-2xl p-4">
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <Identity user={user} />
              </div>
              <UserRowActions user={user} isSelf={user.id === currentUserId} />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <RolePill user={user} />
              <StatusPills user={user} />
            </div>
            <AppPills user={user} />
            <FamilyCreationPill user={user} />
            <FamilyCell info={families[user.id]} />
            <p className="text-xs text-muted-foreground tabular-nums">
              Joined <RelativeTime date={user.createdAt} />
            </p>
          </li>
        ))}
      </ul>

      {/* Tablet and up: table */}
      <div className="surface hidden overflow-hidden rounded-2xl md:block">
        <Table>
          <TableCaption className="sr-only">
            Finance accounts with role, status, active sessions and sign-up date
          </TableCaption>
          <TableHeader>
            <TableRow className="border-border/80 bg-muted/40 text-xs font-semibold text-muted-foreground hover:bg-muted/40">
              <TableHead className="px-5 py-3">User</TableHead>
              <TableHead className="px-4 py-3">Role</TableHead>
              <TableHead className="px-4 py-3">Apps</TableHead>
              <TableHead className="px-4 py-3">Family</TableHead>
              <TableHead className="px-4 py-3">Can create</TableHead>
              <TableHead className="px-4 py-3">Status</TableHead>
              <TableHead className="px-4 py-3">Joined</TableHead>
              <TableHead className="px-5 py-3 text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="divide-y divide-border/60">
            {users.map((user) => (
              <TableRow key={user.id} className="border-border/60">
                <TableCell className="px-5 py-3.5">
                  <Identity user={user} />
                </TableCell>
                <TableCell className="px-4 py-3.5">
                  <RolePill user={user} />
                </TableCell>
                <TableCell className="px-4 py-3.5">
                  <AppPills user={user} />
                </TableCell>
                <TableCell className="px-4 py-3.5">
                  <FamilyCell info={families[user.id]} />
                </TableCell>
                <TableCell className="px-4 py-3.5">
                  <FamilyCreationPill user={user} />
                </TableCell>
                <TableCell className="px-4 py-3.5">
                  <StatusPills user={user} />
                </TableCell>
                <TableCell className="px-4 py-3.5 text-xs text-muted-foreground tabular-nums">
                  <RelativeTime date={user.createdAt} />
                </TableCell>
                <TableCell className="px-5 py-3.5 text-right">
                  <UserRowActions
                    user={user}
                    isSelf={user.id === currentUserId}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
