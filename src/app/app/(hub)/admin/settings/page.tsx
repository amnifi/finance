import { and, eq, inArray } from "drizzle-orm";
import { Cloud, Settings, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PendingLink } from "@/components/app-shell/nav-progress";
import { PageHeader, StatusPill } from "@/components/brand/primitives";
import { buttonVariants } from "@/components/ui/button";
import { getSiteAdminSession } from "@/lib/admin/guard";
import { db } from "@/lib/db";
import { connectors } from "@/lib/db/schema/connectors";
import { BILL_CONNECTOR_TYPES } from "@/lib/finance/attachments";
import { providerIds, toAiSettingsView } from "@/lib/settings/ai";
import { googleSignInConfigured } from "@/lib/settings/signup";
import {
  getAiSettings,
  getBillUploadSettings,
  getFamilySiteSettings,
  getNotificationSettings,
  getSignupSettings,
  getWebSearchSettings,
} from "@/lib/settings/store";
import { webSearchStatus } from "@/lib/settings/web-search";
import { cn } from "@/lib/utils";
import { AdminSettingsWorkspace } from "../_components/admin-settings-workspace";
import { AiSettingsForm } from "../_components/ai-settings-form";
import { BillUploadSettingsForm } from "../_components/bill-upload-settings-form";
import { FamilySettingsForm } from "../_components/family-settings-form";
import { NotificationSettingsForm } from "../_components/notification-settings-form";
import { parseSettingsTab } from "../_components/settings-tabs";
import { SignupSettingsForm } from "../_components/signup-settings-form";
import { WebSearchSettingsForm } from "../_components/web-search-settings-form";

export const metadata: Metadata = {
  title: "Settings",
};

export const dynamic = "force-dynamic";

function formatHost(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export default async function AdminSettingsPage({
  searchParams,
}: PageProps<"/app/admin/settings">) {
  // Site admins only, bounced like the other admin pages; the action
  // re-checks server-side.
  const session = await getSiteAdminSession();
  if (!session) redirect("/app");

  const [
    params,
    settings,
    aiSettings,
    notificationSettings,
    webSearch,
    familySettings,
    signupSettings,
    options,
  ] = await Promise.all([
    searchParams,
    getBillUploadSettings(),
    getAiSettings(),
    getNotificationSettings(),
    getWebSearchSettings(),
    getFamilySiteSettings(),
    getSignupSettings(),
    db
      .select({
        id: connectors.id,
        name: connectors.name,
        type: connectors.type,
        status: connectors.status,
      })
      .from(connectors)
      .where(
        and(
          eq(connectors.scope, "global"),
          inArray(connectors.type, [...BILL_CONNECTOR_TYPES]),
        ),
      )
      .orderBy(connectors.name),
  ]);

  const aiView = toAiSettingsView(aiSettings);
  const searchStatus = webSearchStatus(webSearch, process.env);
  const optionIds = new Set(options.map((option) => option.id));
  const activeBillTargets = settings.connectorIds.filter((id) =>
    optionIds.has(id),
  ).length;
  const googleConfigured = googleSignInConfigured(process.env);
  const configuredProviders = providerIds(aiView.providers).filter(
    (provider) => aiView.providers[provider].hasApiKey,
  ).length;

  return (
    <div className="space-y-4 lg:space-y-6">
      <PageHeader
        icon={Settings}
        tone="slate"
        title="Settings"
        badge={
          <StatusPill tone="violet" icon={ShieldCheck}>
            Site admin
          </StatusPill>
        }
        description="Install-wide settings that apply to every account."
        actions={
          <PendingLink
            href="/app/admin/connectors"
            className={cn(
              buttonVariants({ variant: "outline", size: "sm" }),
              "gap-1.5 text-xs",
            )}
          >
            <Cloud className="size-3.5" />
            Connectors
          </PendingLink>
        }
      />

      <AdminSettingsWorkspace
        initialTab={parseSettingsTab(
          typeof params.tab === "string" ? params.tab : undefined,
        )}
        summary={{
          ai: {
            configuredProviders,
            textModel: aiView.models.text.model,
          },
          webSearch: {
            enabled: searchStatus.enabled,
            configured: searchStatus.problem === null,
            host: formatHost(searchStatus.baseUrl),
          },
          billUploads: {
            activeCount: activeBillTargets,
            maxFiles: settings.maxFiles,
            maxFileSizeMb: settings.maxFileSizeMb,
          },
          notifications: {
            emailEnabled: notificationSettings.emailEnabled,
          },
          families: {
            enabled: familySettings.enabled,
          },
          signup: {
            enabled: signupSettings.enabled,
            googleConfigured,
          },
        }}
        ai={<AiSettingsForm settings={aiView} />}
        webSearch={<WebSearchSettingsForm status={searchStatus} />}
        billUploads={
          <BillUploadSettingsForm settings={settings} options={options} />
        }
        notifications={
          <NotificationSettingsForm settings={notificationSettings} />
        }
        families={<FamilySettingsForm enabled={familySettings.enabled} />}
        signup={
          <SignupSettingsForm
            enabled={signupSettings.enabled}
            googleConfigured={googleConfigured}
          />
        }
      />
    </div>
  );
}
