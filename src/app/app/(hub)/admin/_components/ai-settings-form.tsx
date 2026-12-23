"use client";

import {
  Binary,
  Bot,
  Cpu,
  KeyRound,
  MessageSquareText,
  RefreshCw,
  ScanEye,
  Sparkles,
} from "lucide-react";
import { useEffect, useId, useMemo, useState, useTransition } from "react";
import { IconTile, StatusPill } from "@/components/brand/primitives";
import type { Tone } from "@/components/brand/tone";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { Field, FieldContent, FieldLabel } from "@/components/ui/field";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast";
import {
  AI_MODEL_KINDS,
  AI_PROVIDERS,
  type AiModelChoice,
  type AiModelKind,
  type AiModelOption,
  type AiProvider,
  type AiSettingsView,
  OPENROUTER_BASE_URL,
  providerServes,
} from "@/lib/settings/ai";
import { cn } from "@/lib/utils";
import { listAiModels, saveAiSettings } from "../settings-actions";
import { SettingsCardHeader, SettingsFormFooter } from "./settings-card";

const PROVIDER_LABELS: Record<AiProvider, string> = {
  openrouter: "OpenRouter",
  anthropic: "Claude",
};

const JOBS: Record<
  AiModelKind,
  {
    label: string;
    hint: string;
    icon: typeof MessageSquareText;
    tone: Tone;
  }
> = {
  text: {
    label: "Text model",
    hint: "Chat, summaries and anything that reads and writes text.",
    icon: MessageSquareText,
    tone: "indigo",
  },
  vision: {
    label: "Vision model",
    hint: "Reading images, such as scanned bills and receipts.",
    icon: ScanEye,
    tone: "amber",
  },
  embedding: {
    label: "Embeddings model",
    hint: "Turning text into vectors for search and matching. Claude has none, so this is always OpenRouter.",
    icon: Binary,
    tone: "teal",
  },
};

/** Rendering hundreds of rows at once makes the popup sluggish on a phone. */
const LIST_LIMIT = 100;

function ModelPicker({
  id,
  name,
  models,
  value,
  onChange,
  loading,
}: {
  id: string;
  name: string;
  models: AiModelOption[];
  value: string | null;
  onChange: (value: string | null) => void;
  loading: boolean;
}) {
  const [query, setQuery] = useState(value ?? "");
  const names = useMemo(
    () => new Map(models.map((m) => [m.id, m.name ?? ""])),
    [models],
  );

  // The provider's ids, plus the saved one if the provider no longer lists
  // it, plus whatever is typed, so a model missing from the list can still
  // be chosen by its exact id.
  const typed = query.trim();
  const items = useMemo(() => {
    const ids = models.map((m) => m.id);
    const known = new Set(ids);
    for (const extra of [value, typed]) {
      if (extra && !known.has(extra)) {
        ids.unshift(extra);
        known.add(extra);
      }
    }
    return ids;
  }, [models, value, typed]);

  return (
    <div className="min-w-0 flex-1">
      <Combobox
        items={items}
        value={value}
        onValueChange={(next) => onChange((next as string | null) ?? null)}
        onInputValueChange={setQuery}
        filter={(item: string, q: string) => {
          const needle = q.trim().toLowerCase();
          if (!needle) return true;
          return (
            item.toLowerCase().includes(needle) ||
            (names.get(item) ?? "").toLowerCase().includes(needle)
          );
        }}
        limit={LIST_LIMIT}
        autoHighlight
      >
        <ComboboxInput
          id={id}
          placeholder={
            loading ? "Loading models…" : "Search or type a model id…"
          }
          showClear={value !== null}
          className="h-11 w-full sm:h-10"
          autoComplete="off"
          spellCheck={false}
        />
        <ComboboxContent>
          <ComboboxEmpty>No models match.</ComboboxEmpty>
          <ComboboxList>
            {(item: string) => {
              const modelName = names.get(item);
              return (
                <ComboboxItem key={item} value={item} className="min-h-11">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono">{item}</span>
                    {modelName ? (
                      <span className="block truncate text-muted-foreground">
                        {modelName}
                      </span>
                    ) : names.has(item) ? null : (
                      <span className="block truncate text-muted-foreground">
                        Not in the provider’s list
                      </span>
                    )}
                  </span>
                </ComboboxItem>
              );
            }}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      <input type="hidden" name={name} value={value ?? ""} />
    </div>
  );
}

type Draft = { baseUrl: string; apiKey: string; clearKey: boolean };

export function AiSettingsForm({ settings }: { settings: AiSettingsView }) {
  const id = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<AiProvider, Draft>>(() => ({
    openrouter: {
      baseUrl: settings.providers.openrouter.baseUrl,
      apiKey: "",
      clearKey: false,
    },
    anthropic: {
      baseUrl: settings.providers.anthropic.baseUrl,
      apiKey: "",
      clearKey: false,
    },
  }));
  const [models, setModels] = useState<Record<AiProvider, AiModelOption[]>>({
    openrouter: [],
    anthropic: [],
  });
  const [loading, setLoading] = useState<Record<AiProvider, boolean>>({
    openrouter: false,
    anthropic: false,
  });
  const [modelsErrors, setModelsErrors] = useState<
    Record<AiProvider, string | null>
  >({ openrouter: null, anthropic: null });
  const [chosen, setChosen] = useState<Record<AiModelKind, AiModelChoice>>(
    settings.models,
  );

  function updateDraft(provider: AiProvider, patch: Partial<Draft>) {
    setDrafts((current) => ({
      ...current,
      [provider]: { ...current[provider], ...patch },
    }));
  }

  async function loadModels(
    provider: AiProvider,
    baseUrl = drafts[provider].baseUrl,
    apiKey = drafts[provider].apiKey,
  ) {
    setModelsErrors((current) => ({ ...current, [provider]: null }));
    setLoading((current) => ({ ...current, [provider]: true }));
    const result = await listAiModels({ provider, baseUrl, apiKey });
    setLoading((current) => ({ ...current, [provider]: false }));
    if (!result.ok) {
      setModelsErrors((current) => ({ ...current, [provider]: result.error }));
      return;
    }
    setModels((current) => ({ ...current, [provider]: result.data.models }));
  }

  // Fill the pickers from the saved endpoints once, so an admin who only
  // wants to switch a model doesn't have to ask for the lists first. Claude
  // lists nothing without a key, so it waits for one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on mount only.
  useEffect(() => {
    for (const provider of AI_PROVIDERS) {
      const saved = settings.providers[provider];
      if (provider === "openrouter" || saved.hasApiKey) {
        void loadModels(provider, saved.baseUrl, "");
      }
    }
  }, []);

  const byKind = useMemo(() => {
    const lists = {} as Record<
      AiProvider,
      Record<AiModelKind, AiModelOption[]>
    >;
    for (const provider of AI_PROVIDERS) {
      lists[provider] = { text: [], vision: [], embedding: [] };
      for (const model of models[provider]) {
        for (const kind of model.kinds) lists[provider][kind].push(model);
      }
    }
    return lists;
  }, [models]);

  function chooseProvider(kind: AiModelKind, provider: AiProvider) {
    // A model id means nothing to the other provider: go back to the saved
    // one if this is the saved provider, else start empty.
    const saved = settings.models[kind];
    setChosen((current) => ({
      ...current,
      [kind]: {
        provider,
        model: saved.provider === provider ? saved.model : null,
      },
    }));
  }

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      const result = await saveAiSettings(formData);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      for (const provider of AI_PROVIDERS) {
        updateDraft(provider, { apiKey: "", clearKey: false });
      }
      toast.add({ type: "success", title: "AI settings saved" });
    });
  }

  const configuredProviders = AI_PROVIDERS.filter(
    (p) => settings.providers[p].hasApiKey,
  ).length;

  return (
    <Card>
      <SettingsCardHeader
        icon={Sparkles}
        tone="violet"
        title="AI"
        description="The OpenAI-compatible provider and models the app uses."
        status={
          <StatusPill tone={configuredProviders > 0 ? "emerald" : "amber"} dot>
            {configuredProviders > 0
              ? `${configuredProviders} ${configuredProviders === 1 ? "provider" : "providers"} ready`
              : "Needs API key"}
          </StatusPill>
        }
      />

      <CardContent>
        <form onSubmit={onSubmit} className="grid gap-6">
          <section className="grid gap-3">
            <div className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between">
              <h3 className="text-xs font-semibold text-foreground text-balance">
                Providers
              </h3>
              <p className="text-xs text-muted-foreground">
                Endpoints and encrypted API keys.
              </p>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              {AI_PROVIDERS.map((provider) => {
                const saved = settings.providers[provider];
                const draft = drafts[provider];
                const claude = provider === "anthropic";
                const urlChanged =
                  draft.baseUrl.trim().replace(/\/+$/, "") !== saved.baseUrl;
                const keyStatus = draft.clearKey
                  ? "The saved key will be removed."
                  : saved.hasApiKey
                    ? `A key ending in ${saved.apiKeyHint ?? "····"} is saved. ${
                        urlChanged
                          ? "Enter it again for the new base URL."
                          : "Leave blank to keep it."
                      }`
                    : "No key saved yet.";
                const fieldId = `${id}-${provider}`;
                return (
                  <div
                    key={provider}
                    className={cn(
                      "grid content-start gap-4 rounded-xl border border-border/80 bg-muted/25 p-4 dark:bg-muted/15",
                      saved.hasApiKey &&
                        !draft.clearKey &&
                        "border-border bg-card shadow-2xs",
                    )}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <IconTile
                          icon={claude ? Bot : Cpu}
                          tone={claude ? "amber" : "indigo"}
                          size="xs"
                        />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-foreground">
                            {PROVIDER_LABELS[provider]}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">
                            {claude
                              ? "Anthropic’s own API"
                              : "Or any OpenAI-compatible API"}
                          </p>
                        </div>
                      </div>
                      <StatusPill
                        tone={
                          draft.clearKey
                            ? "rose"
                            : saved.hasApiKey
                              ? "emerald"
                              : "slate"
                        }
                        dot
                      >
                        {draft.clearKey
                          ? "Removing key"
                          : saved.hasApiKey
                            ? `Key ····${saved.apiKeyHint ?? ""}`
                            : "No key"}
                      </StatusPill>
                    </div>

                    {claude ? null : (
                      <Field>
                        <div className="flex items-center justify-between gap-2">
                          <FieldLabel
                            htmlFor={`${fieldId}-url`}
                            className="text-xs font-semibold"
                          >
                            Base URL
                          </FieldLabel>
                          {draft.baseUrl !== OPENROUTER_BASE_URL ? (
                            <button
                              type="button"
                              onClick={() =>
                                updateDraft(provider, {
                                  baseUrl: OPENROUTER_BASE_URL,
                                })
                              }
                              className="text-xs font-semibold text-primary underline-offset-2 hover:underline"
                            >
                              Use OpenRouter
                            </button>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">
                              Default
                            </span>
                          )}
                        </div>
                        <FieldContent>
                          <Input
                            id={`${fieldId}-url`}
                            name={`${provider}.baseUrl`}
                            type="url"
                            inputMode="url"
                            value={draft.baseUrl}
                            onChange={(event) =>
                              updateDraft(provider, {
                                baseUrl: event.target.value,
                              })
                            }
                            required
                            autoComplete="off"
                            spellCheck={false}
                            className="h-11 font-mono text-xs sm:h-10"
                          />
                        </FieldContent>
                      </Field>
                    )}

                    <Field>
                      <FieldLabel
                        htmlFor={`${fieldId}-key`}
                        className="text-xs font-semibold"
                      >
                        API key
                      </FieldLabel>
                      <FieldContent className="space-y-2">
                        <Input
                          id={`${fieldId}-key`}
                          name={`${provider}.apiKey`}
                          type="password"
                          value={draft.apiKey}
                          onChange={(event) =>
                            updateDraft(provider, {
                              apiKey: event.target.value,
                            })
                          }
                          disabled={draft.clearKey}
                          placeholder={
                            saved.hasApiKey
                              ? `•••• ${saved.apiKeyHint ?? ""}`
                              : claude
                                ? "sk-ant-…"
                                : "sk-…"
                          }
                          autoComplete="new-password"
                          spellCheck={false}
                          className="h-11 font-mono text-xs sm:h-10"
                        />
                        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                          <KeyRound className="mt-0.5 size-3 shrink-0" />
                          <span>
                            {keyStatus} Stored encrypted, never shown again.
                          </span>
                        </p>
                        {saved.hasApiKey ? (
                          // biome-ignore lint/a11y/noLabelWithoutControl: the Checkbox renders the control.
                          <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-1 text-xs font-medium text-foreground sm:min-h-8">
                            <Checkbox
                              checked={draft.clearKey}
                              onCheckedChange={(next) =>
                                updateDraft(provider, {
                                  clearKey: next === true,
                                })
                              }
                            />
                            {draft.clearKey ? (
                              <input
                                type="hidden"
                                name={`${provider}.clearApiKey`}
                                value="1"
                              />
                            ) : null}
                            <span>Remove the saved key</span>
                          </label>
                        ) : null}
                      </FieldContent>
                    </Field>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        loading={loading[provider]}
                        onClick={() => void loadModels(provider)}
                        className="gap-1.5 text-xs"
                      >
                        {!loading[provider] ? (
                          <RefreshCw className="size-3.5" />
                        ) : null}
                        {loading[provider] ? "Loading models…" : "Load models"}
                      </Button>
                      {models[provider].length ? (
                        <StatusPill tone="slate" className="tabular-nums">
                          {models[provider].length} models
                        </StatusPill>
                      ) : null}
                    </div>

                    {modelsErrors[provider] ? (
                      <InlineAlert tone="warning">
                        {modelsErrors[provider]} You can still type a model id.
                      </InlineAlert>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>

          <section className="grid gap-3">
            <div className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between">
              <h3 className="text-xs font-semibold text-foreground text-balance">
                Models
              </h3>
              <p className="text-xs text-muted-foreground">
                Pick a provider and model for each workload.
              </p>
            </div>
            <div className="grid gap-3">
              {AI_MODEL_KINDS.map((kind) => {
                const choice = chosen[kind];
                const providers = AI_PROVIDERS.filter((p) =>
                  providerServes(p, kind),
                );
                const job = JOBS[kind];
                const fieldId = `${id}-${kind}`;
                return (
                  <div
                    key={kind}
                    className="grid gap-3 rounded-xl border border-border/80 bg-muted/25 p-3.5 dark:bg-muted/15"
                  >
                    <div className="flex items-start gap-2.5">
                      <IconTile
                        icon={job.icon}
                        tone={job.tone}
                        size="xs"
                        className="mt-0.5"
                      />
                      <div className="min-w-0 space-y-0.5">
                        <Label
                          htmlFor={fieldId}
                          className="text-xs font-semibold text-foreground"
                        >
                          {job.label}
                        </Label>
                        <p className="text-xs text-pretty text-muted-foreground">
                          {job.hint}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-col gap-2 sm:flex-row">
                      <NativeSelect
                        name={`${kind}.provider`}
                        value={choice.provider}
                        onChange={(event) =>
                          chooseProvider(kind, event.target.value as AiProvider)
                        }
                        disabled={providers.length < 2}
                        aria-label={`${job.label} provider`}
                        className="h-11 w-full sm:h-10 sm:w-40 sm:shrink-0"
                      >
                        {providers.map((provider) => (
                          <NativeSelectOption key={provider} value={provider}>
                            {PROVIDER_LABELS[provider]}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                      {/* A disabled select isn't submitted. */}
                      {providers.length < 2 ? (
                        <input
                          type="hidden"
                          name={`${kind}.provider`}
                          value={choice.provider}
                        />
                      ) : null}
                      {/* Keyed so the typed query resets with the provider. */}
                      <ModelPicker
                        key={choice.provider}
                        id={fieldId}
                        name={`${kind}.model`}
                        models={byKind[choice.provider][kind]}
                        value={choice.model}
                        onChange={(model) =>
                          setChosen((current) => ({
                            ...current,
                            [kind]: { ...current[kind], model },
                          }))
                        }
                        loading={loading[choice.provider]}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <SettingsFormFooter
            error={error}
            hint="API keys are encrypted before storage and never leave the server."
          >
            <Button
              type="submit"
              size="sm"
              loading={pending}
              className="w-full text-xs sm:w-auto"
            >
              {pending ? "Saving…" : "Save AI settings"}
            </Button>
          </SettingsFormFooter>
        </form>
      </CardContent>
    </Card>
  );
}
