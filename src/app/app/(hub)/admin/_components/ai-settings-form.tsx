"use client";

import {
  Binary,
  Bot,
  Cpu,
  KeyRound,
  MessageSquareText,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  ScanEye,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { IconTile, StatusPill } from "@/components/brand/primitives";
import type { Tone } from "@/components/brand/tone";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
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
  type AiModelChoice,
  type AiModelKind,
  type AiModelOption,
  type AiProvider,
  type AiSettingsView,
  isCustomProvider,
  OPENROUTER_BASE_URL,
  providerIds,
  providerLabel,
  providerServes,
} from "@/lib/settings/ai";
import { cn } from "@/lib/utils";
import {
  addAiProvider,
  editAiProvider,
  listAiModels,
  removeAiKey,
  removeAiProvider,
  saveAiKey,
  saveAiSettings,
  testAiConnection,
} from "../settings-actions";
import { SettingsCardHeader, SettingsFormFooter } from "./settings-card";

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
    hint: "Turning text into vectors for search and matching. Choose a provider that supports embeddings.",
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

type Draft = {
  baseUrl: string;
  apiKey: string;
  saving?: boolean;
  test?: { request: symbol; result?: { ok: boolean; message: string } };
  error?: string;
};

function ProviderEditor({
  provider,
  saved,
  onClose,
}: {
  provider?: AiProvider;
  saved?: AiSettingsView["providers"][AiProvider];
  onClose: (changed?: boolean) => void;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  return (
    <form
      className="grid gap-3 rounded-xl border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        setError(null);
        start(async () => {
          if (provider) data.set("provider", provider);
          const result = provider
            ? await editAiProvider(data)
            : await addAiProvider(data);
          if (!result.ok) return setError(result.error);
          onClose(true);
          toast.add({
            type: "success",
            title: provider ? "Provider updated" : "Provider added",
          });
        });
      }}
    >
      <div>
        <h4 className="text-sm font-semibold">
          {provider ? "Edit provider" : "Add an OpenAI-compatible provider"}
        </h4>
        <p className="text-xs text-muted-foreground">
          {saved?.hasApiKey
            ? "Leave the key blank to keep it when renaming. Changing the base URL requires a key for the new endpoint."
            : "Use a trusted API base URL including the version path. Your key and requests will go to this endpoint."}
        </p>
      </div>
      <div className={cn("grid gap-3", !provider && "md:grid-cols-3")}>
        <Field>
          <FieldLabel htmlFor={`${id}-name`}>Provider name</FieldLabel>
          <Input
            className="h-11"
            id={`${id}-name`}
            name="name"
            defaultValue={saved?.name}
            required
            maxLength={60}
            placeholder="My provider"
            disabled={pending}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-url`}>Base URL</FieldLabel>
          <Input
            className="h-11"
            id={`${id}-url`}
            name="baseUrl"
            defaultValue={saved?.baseUrl}
            required
            type="url"
            placeholder="https://api.example.com/v1"
            disabled={pending}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-key`}>
            {saved?.hasApiKey ? "Replacement API key" : "API key (optional)"}
          </FieldLabel>
          <Input
            className="h-11"
            id={`${id}-key`}
            name="apiKey"
            type="password"
            autoComplete="new-password"
            placeholder={
              saved?.hasApiKey
                ? "Leave blank to keep key"
                : "Add now or save later"
            }
            disabled={pending}
          />
        </Field>
      </div>
      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
      <div className="flex gap-2">
        <Button className="min-h-11" size="sm" type="submit" loading={pending}>
          {provider ? "Save changes" : "Add provider"}
        </Button>
        <Button
          className="min-h-11"
          size="sm"
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => {
            onClose();
            setError(null);
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function AiSettingsForm({ settings }: { settings: AiSettingsView }) {
  const id = useId();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<AiProvider | null>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const ids = useMemo(
    () => providerIds(settings.providers),
    [settings.providers],
  );
  const [drafts, setDrafts] = useState<Partial<Record<AiProvider, Draft>>>({});
  const [models, setModels] = useState<
    Partial<Record<AiProvider, AiModelOption[]>>
  >({});
  const [loading, setLoading] = useState<Partial<Record<AiProvider, boolean>>>(
    {},
  );
  const [modelsErrors, setModelsErrors] = useState<
    Partial<Record<AiProvider, string | null>>
  >({});
  const [chosen, setChosen] = useState<Record<AiModelKind, AiModelChoice>>(
    settings.models,
  );

  function updateDraft(provider: AiProvider, patch: Partial<Draft>) {
    setDrafts((current) => ({
      ...current,
      [provider]: {
        baseUrl: settings.providers[provider].baseUrl,
        apiKey: "",
        ...current[provider],
        test: undefined,
        ...patch,
      },
    }));
  }

  async function testConnection(provider: AiProvider, draft: Draft) {
    const request = Symbol();
    updateDraft(provider, { test: { request } });
    const response = await testAiConnection({
      provider,
      baseUrl: draft.baseUrl,
      apiKey: draft.apiKey,
    }).catch(() => ({
      ok: false as const,
      error: "Couldn’t run the test. Try again.",
    }));
    const result = {
      ok: response.ok,
      message: response.ok ? response.data.message : response.error,
    };
    setDrafts((current) => {
      const active = current[provider];
      if (active?.test?.request !== request) return current;
      return {
        ...current,
        [provider]: { ...active, test: { request, result } },
      };
    });
  }

  // A slow list request must not restore models after a key change.
  const listRequests = useRef<Partial<Record<AiProvider, symbol>>>({});

  async function loadModels(
    provider: AiProvider,
    baseUrl: string,
    apiKey: string,
  ) {
    const request = Symbol();
    listRequests.current[provider] = request;
    setModelsErrors((current) => ({ ...current, [provider]: null }));
    setLoading((current) => ({ ...current, [provider]: true }));
    const result = await listAiModels({ provider, baseUrl, apiKey });
    if (request !== listRequests.current[provider]) return;
    setLoading((current) => ({ ...current, [provider]: false }));
    if (!result.ok) {
      setModelsErrors((current) => ({ ...current, [provider]: result.error }));
      return;
    }
    setModels((current) => ({ ...current, [provider]: result.data.models }));
  }

  // Load each saved provider once, including cards added without a page reload.
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadModels receives the saved values explicitly.
  useEffect(() => {
    for (const provider of ids) {
      const saved = settings.providers[provider];
      if (
        editing !== provider &&
        !listRequests.current[provider] &&
        (provider === "openrouter" || saved.hasApiKey)
      ) {
        void loadModels(provider, saved.baseUrl, "");
      }
    }
  }, [ids, settings.providers, editing]);

  const byKind = useMemo(() => {
    const lists = {} as Record<
      AiProvider,
      Record<AiModelKind, AiModelOption[]>
    >;
    for (const provider of ids) {
      lists[provider] = { text: [], vision: [], embedding: [] };
      for (const model of models[provider] ?? []) {
        for (const kind of model.kinds) lists[provider][kind].push(model);
      }
    }
    return lists;
  }, [models, ids]);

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
      toast.add({ type: "success", title: "Model choices saved" });
    });
  }

  async function saveKey(
    event: React.FormEvent<HTMLFormElement>,
    provider: AiProvider,
  ) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    updateDraft(provider, { saving: true, error: undefined });
    try {
      const result = await saveAiKey(data);
      if (!result.ok) {
        updateDraft(provider, { error: result.error });
        return;
      }
      updateDraft(provider, { apiKey: "" });
      setModels((current) => ({ ...current, [provider]: [] }));
      setError(null);
      toast.add({
        type: "success",
        title: `${providerLabel(provider, settings.providers[provider])} key saved`,
      });
      void loadModels(
        provider,
        drafts[provider]?.baseUrl ?? settings.providers[provider].baseUrl,
        "",
      );
    } finally {
      updateDraft(provider, { saving: false });
    }
  }

  async function removeKey(provider: AiProvider) {
    const data = new FormData();
    data.set("provider", provider);
    const result = await removeAiKey(data);
    if (result.ok) {
      listRequests.current[provider] = Symbol();
      setLoading((current) => ({ ...current, [provider]: false }));
      updateDraft(provider, { apiKey: "", error: undefined });
      setModels((current) => ({ ...current, [provider]: [] }));
      setModelsErrors((current) => ({ ...current, [provider]: null }));
    }
    return result;
  }

  const configuredProviders = ids.filter(
    (p) => settings.providers[p].hasApiKey,
  ).length;

  return (
    <Card>
      <SettingsCardHeader
        icon={Sparkles}
        tone="violet"
        title="AI"
        description="Choose providers and models for text, vision and embeddings."
        status={
          <StatusPill tone={configuredProviders > 0 ? "emerald" : "amber"} dot>
            {configuredProviders > 0
              ? `${configuredProviders} ${configuredProviders === 1 ? "provider" : "providers"} ready`
              : "Needs API key"}
          </StatusPill>
        }
      />

      <CardContent>
        <div className="grid gap-6">
          <section className="grid gap-3">
            <div className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between">
              <h3 className="text-xs font-semibold text-foreground text-balance">
                Providers
              </h3>
              <p className="text-xs text-muted-foreground">
                Save each provider’s key separately.
              </p>
            </div>
            {adding ? (
              <ProviderEditor onClose={() => setAdding(false)} />
            ) : (
              <Button
                type="button"
                className="min-h-11 justify-self-start"
                variant="outline"
                size="sm"
                onClick={() => setAdding(true)}
              >
                <Plus />
                Add provider
              </Button>
            )}
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {ids.map((provider) => {
                const saved = settings.providers[provider];
                const draft: Draft = drafts[provider] ?? {
                  baseUrl: saved.baseUrl,
                  apiKey: "",
                };
                const testing = !!draft.test && !draft.test.result;
                const custom = isCustomProvider(provider);
                if (custom && editing === provider)
                  return (
                    <ProviderEditor
                      key={provider}
                      provider={provider}
                      saved={saved}
                      onClose={(changed) => {
                        if (changed) {
                          delete listRequests.current[provider];
                          setDrafts((current) => {
                            const next = { ...current };
                            delete next[provider];
                            return next;
                          });
                          setModels((current) => ({
                            ...current,
                            [provider]: [],
                          }));
                          setModelsErrors((current) => ({
                            ...current,
                            [provider]: null,
                          }));
                          setLoading((current) => ({
                            ...current,
                            [provider]: false,
                          }));
                        }
                        setEditing(null);
                      }}
                    />
                  );
                const claude = provider === "anthropic";
                const urlChanged =
                  draft.baseUrl.trim().replace(/\/+$/, "") !== saved.baseUrl;
                const keyStatus = saved.hasApiKey
                  ? urlChanged
                    ? "Enter the key again for the new base URL."
                    : "Enter a new key to replace the saved one."
                  : "Keys are encrypted before storage.";
                const label = providerLabel(provider, saved);
                const fieldId = `${id}-${provider}`;
                return (
                  <form
                    key={provider}
                    aria-label={`${label} API key`}
                    onSubmit={(event) => void saveKey(event, provider)}
                    className={cn(
                      "flex min-w-0 flex-col gap-4 rounded-xl border border-border/80 bg-muted/25 p-4 dark:bg-muted/15",
                      saved.hasApiKey && "border-border bg-card shadow-2xs",
                    )}
                  >
                    <input type="hidden" name="provider" value={provider} />
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <IconTile
                          icon={claude ? Bot : Cpu}
                          tone={claude ? "amber" : "indigo"}
                          size="xs"
                        />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-foreground">
                            {label}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">
                            {claude
                              ? "Anthropic’s own API"
                              : provider === "openai"
                                ? "OpenAI’s own API"
                                : custom
                                  ? "OpenAI-compatible API"
                                  : "Or any OpenAI-compatible API"}
                          </p>
                        </div>
                      </div>
                      <StatusPill
                        tone={saved.hasApiKey ? "emerald" : "slate"}
                        dot
                      >
                        {saved.hasApiKey
                          ? `Key ····${saved.apiKeyHint ?? ""}`
                          : "No key"}
                      </StatusPill>
                    </div>

                    {provider !== "openrouter" && !custom ? null : (
                      <Field>
                        <div className="flex items-center justify-between gap-2">
                          <FieldLabel
                            htmlFor={`${fieldId}-url`}
                            className="text-xs font-semibold"
                          >
                            Base URL
                          </FieldLabel>
                          {custom ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="min-h-11"
                              disabled={draft.saving || !!editing}
                              onClick={() => setEditing(provider)}
                            >
                              <Pencil />
                              Edit provider
                            </Button>
                          ) : draft.baseUrl !== OPENROUTER_BASE_URL ? (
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
                            name="baseUrl"
                            readOnly={custom}
                            disabled={draft.saving}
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
                          name="apiKey"
                          required
                          type="password"
                          value={draft.apiKey}
                          onChange={(event) =>
                            updateDraft(provider, {
                              apiKey: event.target.value,
                            })
                          }
                          disabled={draft.saving}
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
                          <span>{keyStatus}</span>
                        </p>
                      </FieldContent>
                    </Field>
                    {draft.error ? (
                      <InlineAlert tone="error">{draft.error}</InlineAlert>
                    ) : null}
                    <div className="mt-auto flex flex-wrap gap-2">
                      <Button
                        type="submit"
                        size="sm"
                        className="min-h-11"
                        loading={draft.saving}
                        disabled={!draft.apiKey.trim()}
                      >
                        {draft.saving ? "Saving…" : "Save key"}
                      </Button>
                      {saved.hasApiKey ? (
                        <ConfirmDialog
                          trigger={
                            <Button
                              type="button"
                              variant="destructive"
                              size="sm"
                              className="min-h-11"
                              disabled={draft.saving}
                            >
                              <Trash2 />
                              Remove key
                            </Button>
                          }
                          title={`Remove the ${label} key?`}
                          description={`Jobs using ${label} will stop until you save another key. Your model choices and other providers will stay unchanged.`}
                          tone="destructive"
                          confirmLabel="Remove key"
                          successMessage={`${label} key removed`}
                          action={() => removeKey(provider)}
                        />
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        loading={loading[provider]}
                        disabled={
                          draft.saving ||
                          (provider !== "openrouter" &&
                            !saved.hasApiKey &&
                            !draft.apiKey.trim())
                        }
                        onClick={() =>
                          void loadModels(provider, draft.baseUrl, draft.apiKey)
                        }
                        className="min-h-11 gap-1.5 text-xs"
                      >
                        {!loading[provider] ? (
                          <RefreshCw className="size-3.5" />
                        ) : null}
                        {loading[provider] ? "Loading models…" : "Load models"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="min-h-11 gap-1.5 text-xs"
                        loading={testing}
                        disabled={draft.saving}
                        onClick={() => void testConnection(provider, draft)}
                      >
                        {!testing && <PlugZap className="size-3.5" />}
                        {testing ? "Testing…" : "Test connection"}
                      </Button>
                      {models[provider]?.length ? (
                        <StatusPill tone="slate" className="tabular-nums">
                          {models[provider]?.length} models
                        </StatusPill>
                      ) : null}
                    </div>

                    {draft.test?.result && (
                      <InlineAlert
                        tone={draft.test.result.ok ? "success" : "error"}
                      >
                        {draft.test.result.message}
                      </InlineAlert>
                    )}
                    {custom ? (
                      <ConfirmDialog
                        trigger={
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="min-h-11 text-destructive"
                            disabled={draft.saving}
                          >
                            Remove provider
                          </Button>
                        }
                        title={`Remove ${label}?`}
                        description="This deletes the endpoint and its saved key. Other providers are unaffected."
                        tone="destructive"
                        confirmLabel="Remove provider"
                        successMessage="Provider removed"
                        action={async () => {
                          const data = new FormData();
                          data.set("provider", provider);
                          const result = await removeAiProvider(data);
                          if (result.ok) {
                            setChosen((current) => {
                              const next = { ...current };
                              for (const kind of AI_MODEL_KINDS)
                                if (next[kind].provider === provider)
                                  next[kind] = {
                                    provider: "openrouter",
                                    model: null,
                                  };
                              return next;
                            });
                            setDrafts((current) => {
                              const next = { ...current };
                              delete next[provider];
                              return next;
                            });
                          }
                          return result;
                        }}
                      />
                    ) : null}
                    {modelsErrors[provider] ? (
                      <InlineAlert tone="warning">
                        {modelsErrors[provider]} You can still type a model id.
                      </InlineAlert>
                    ) : null}
                  </form>
                );
              })}
            </div>
          </section>

          <form onSubmit={onSubmit} className="grid gap-6">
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
                  const providers = ids.filter((p) => providerServes(p, kind));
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
                            chooseProvider(
                              kind,
                              event.target.value as AiProvider,
                            )
                          }
                          disabled={providers.length < 2}
                          aria-label={`${job.label} provider`}
                          className="h-11 w-full sm:h-10 sm:w-40 sm:shrink-0"
                        >
                          {providers.map((provider) => (
                            <NativeSelectOption key={provider} value={provider}>
                              {providerLabel(
                                provider,
                                settings.providers[provider],
                              )}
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
                          models={byKind[choice.provider]?.[kind] ?? []}
                          value={choice.model}
                          onChange={(model) =>
                            setChosen((current) => ({
                              ...current,
                              [kind]: { ...current[kind], model },
                            }))
                          }
                          loading={!!loading[choice.provider]}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <SettingsFormFooter
              error={error}
              hint="Only model choices are saved here."
            >
              <Button
                type="submit"
                size="sm"
                loading={pending}
                className="w-full text-xs sm:w-auto"
              >
                {pending ? "Saving…" : "Save models"}
              </Button>
            </SettingsFormFooter>
          </form>
        </div>
      </CardContent>
    </Card>
  );
}
