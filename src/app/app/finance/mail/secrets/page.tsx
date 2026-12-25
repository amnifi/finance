import type { Metadata } from "next";
import { PageHeader } from "@/components/brand/primitives";
import { MailTabs } from "../../_components/mail-tabs";
import { SecretsList } from "../../_components/secrets-list";
import { loadSecrets, requireMailOwner } from "../data";

export const metadata: Metadata = { title: "Statement secrets" };

export const dynamic = "force-dynamic";

export default async function FinanceMailSecretsPage() {
  const ownerId = await requireMailOwner();
  const secrets = await loadSecrets(ownerId);
  return (
    <div className="space-y-6">
      <PageHeader title="Secrets" />
      <MailTabs />
      <SecretsList secrets={secrets} />
    </div>
  );
}
