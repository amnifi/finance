import type { Metadata } from "next";
import { SecretsList } from "../../_components/secrets-list";
import { loadSecrets, requireMailOwner } from "../data";

export const metadata: Metadata = { title: "Statement secrets" };

export const dynamic = "force-dynamic";

export default async function FinanceMailSecretsPage() {
  const ownerId = await requireMailOwner();
  const secrets = await loadSecrets(ownerId);
  return <SecretsList secrets={secrets} />;
}
