import { Sparkles } from "lucide-react";
import { PageHeader } from "@/components/brand/primitives";

export function AssistantHeader() {
  return (
    <PageHeader
      icon={Sparkles}
      tone="brand"
      title="Assistant"
      description="Ask about your spending, or say what to record, edit or remove. Nothing changes until you approve it. Every chat is kept, to read again or carry on."
    />
  );
}
