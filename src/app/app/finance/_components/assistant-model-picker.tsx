"use client";

import { useEffect, useState } from "react";
import {
  SearchSelect,
  type SearchSelectOption,
} from "@/components/ui/search-select";
import type {
  AssistantModelChoice,
  AssistantProviderModels,
} from "@/lib/finance/assistant-models";
import { listAssistantModelOptions } from "../assistant-actions";

const DEFAULT = "default";

const TRIGGER =
  "inline-flex h-11 max-w-full min-w-0 items-center gap-1.5 rounded-xl border border-border bg-card px-2.5 text-xs transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 md:h-8";

/**
 * Which provider and model a chat runs on: pick the provider, then one of
 * its models. "Default" follows the model a site admin chose for text. The
 * lists are read once per page (the server caches them), and only models
 * that can use tools are offered.
 */
export function AssistantModelPicker({
  value,
  onChange,
  disabled,
}: {
  value: AssistantModelChoice | null;
  onChange: (choice: AssistantModelChoice | null) => void;
  disabled?: boolean;
}) {
  const [providers, setProviders] = useState<AssistantProviderModels[] | null>(
    null,
  );
  const [fallback, setFallback] = useState<AssistantModelChoice | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listAssistantModelOptions().then((result) => {
      if (cancelled) return;
      if (result.ok) {
        setProviders(result.data.providers);
        setFallback(result.data.fallback);
      } else {
        setError(result.error);
        setProviders([]);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const loading = providers === null;
  const current = providers?.find((p) => p.provider === value?.provider);
  const shown = value ?? fallback;
  const nameOf = (choice: AssistantModelChoice | null) => {
    if (!choice) return null;
    const listed = providers
      ?.find((p) => p.provider === choice.provider)
      ?.models.find((m) => m.id === choice.model);
    return listed?.name ?? choice.model;
  };

  const providerOptions: SearchSelectOption[] = [
    {
      value: DEFAULT,
      label: "Default",
      description: "The model a site admin chose for text",
    },
    ...(providers ?? []).map((p) => ({
      value: p.provider,
      label: p.label,
      description: p.error ?? `${p.models.length} models that can use tools`,
      disabled: Boolean(p.error) || p.models.length === 0,
    })),
  ];

  const modelOptions: SearchSelectOption[] = (current?.models ?? []).map(
    (m) => ({
      value: m.id,
      label: m.name ?? m.id,
      description: m.name ? m.id : undefined,
    }),
  );

  /** A new provider starts on the admin's model, or its first one. */
  function pickProvider(next: string) {
    if (next === DEFAULT) return onChange(null);
    const p = providers?.find((x) => x.provider === next);
    if (!p || p.models.length === 0) return;
    const model =
      fallback?.provider === p.provider &&
      p.models.some((m) => m.id === fallback.model)
        ? fallback.model
        : p.models[0].id;
    onChange({ provider: p.provider, model });
  }

  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 sm:flex-nowrap">
      <SearchSelect
        unstyled
        aria-label="Provider"
        title={error ?? undefined}
        value={value?.provider ?? DEFAULT}
        onValueChange={pickProvider}
        options={providerOptions}
        disabled={disabled || loading}
        placeholder={loading ? "Loading…" : "Default"}
        searchPlaceholder="Search providers…"
        className={`${TRIGGER} w-auto shrink-0`}
      />
      <SearchSelect
        unstyled
        aria-label="Model"
        value={value?.model ?? ""}
        // Names the model in use, also the admin's one under Default and a
        // chat's model that its provider no longer lists.
        text={nameOf(shown) ?? undefined}
        onValueChange={(model) => {
          if (current) onChange({ provider: current.provider, model });
        }}
        options={modelOptions}
        disabled={disabled || loading || !current}
        placeholder={loading ? "Loading models…" : "No model set"}
        searchPlaceholder={`Search ${current?.label ?? ""} models…`}
        className={`${TRIGGER} min-w-0 flex-1 sm:max-w-72`}
      />
    </div>
  );
}
