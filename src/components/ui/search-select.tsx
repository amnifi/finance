"use client";

import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import { cn } from "cn";
import { CheckIcon, ChevronDownIcon, SearchIcon } from "lucide-react";
import * as React from "react";

/**
 * A select whose popup opens with a search box. A drop-in for `<select>`:
 * it takes the same `<option>` and `<optgroup>` children, so a long list of
 * accounts or categories can be narrowed by typing instead of scrolled.
 *
 * Leading spaces in an option's text (how a tree is indented in a native
 * select) become its indent level, and are not part of what is searched.
 *
 * For options that say more than a name, pass `options` instead: each can
 * carry a second line, a detail on the right, and extra words to search by.
 */

export type SearchSelectOption = {
  value: string;
  label: string;
  /** A second, quieter line under the label. */
  description?: string;
  /** Shown at the right of the option, such as an amount. */
  trailing?: React.ReactNode;
  /** More text the search matches, beyond the label and description. */
  keywords?: string;
  depth?: number;
  disabled?: boolean;
};

export type SearchSelectGroup = {
  label: string;
  options: SearchSelectOption[];
};

type Option = SearchSelectOption;

type Group = { key: string; label: string; items: Option[] };

/** The look of a standalone field, unless `unstyled`. */
const FIELD_LOOK =
  "h-10 w-full rounded-xl border border-input pointer-coarse:min-h-11 bg-card pr-2.5 pl-3 text-sm shadow-xs transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-1 aria-invalid:ring-destructive/20 sm:h-10 dark:bg-input/20 dark:hover:bg-input/40";

type SearchSelectProps = Omit<
  React.ComponentProps<"button">,
  "value" | "defaultValue" | "onChange" | "children" | "type"
> & {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** `<option>` and `<optgroup>` elements, as for a native select. */
  children?: React.ReactNode;
  /** Options with more to show than a name, in place of `children`. */
  options?: (SearchSelectOption | SearchSelectGroup)[];
  /** Submits the value with a form under this name. */
  name?: string;
  required?: boolean;
  /** Shown when the value matches no option. */
  placeholder?: string;
  /** Shown in place of the choice, for text that names no option (pasted). */
  text?: string;
  searchPlaceholder?: string;
  /** Drops the field look, for a trigger whose `className` brings its own. */
  unstyled?: boolean;
};

export function SearchSelect({
  value: valueProp,
  defaultValue,
  onValueChange,
  children,
  options,
  name,
  required,
  disabled,
  placeholder = "Choose…",
  text,
  searchPlaceholder = "Search…",
  className,
  unstyled,
  onKeyDown,
  ...props
}: SearchSelectProps) {
  const { groups, flat } = React.useMemo(
    () => (options ? fromOptions(options) : readOptions(children)),
    [options, children],
  );
  const byValue = React.useMemo(
    () => new Map(flat.map((o) => [o.value, o])),
    [flat],
  );
  const items = React.useMemo(
    () =>
      ComboboxPrimitive.createItems<Option, string>(groups ?? flat, {
        getValue: (o) => o.value,
        getLabel: (o) => o.label,
      }),
    [groups, flat],
  );

  const [own, setOwn] = React.useState(defaultValue ?? flat[0]?.value ?? "");
  const value = valueProp ?? own;
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const selected = byValue.get(value);

  function choose(next: string) {
    if (valueProp === undefined) setOwn(next);
    onValueChange?.(next);
  }

  const trigger = (
    <ComboboxPrimitive.Trigger
      data-slot="search-select-trigger"
      className={cn(
        "flex cursor-default items-center gap-1.5 text-left select-none",
        !unstyled && FIELD_LOOK,
        className,
        !selected && !text && "text-muted-foreground",
      )}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented) return;
        // Typing on the closed field starts a search, as typing on a
        // native select jumps to a match.
        if (
          event.key.length === 1 &&
          event.key !== " " &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          event.preventDefault();
          setQuery(event.key);
          setOpen(true);
        }
      }}
      {...props}
    >
      <span className="min-w-0 flex-1 truncate">
        {text || selected?.label || placeholder}
      </span>
      <ChevronDownIcon
        aria-hidden="true"
        className="pointer-events-none size-4 shrink-0 text-muted-foreground"
      />
    </ComboboxPrimitive.Trigger>
  );

  return (
    <ComboboxPrimitive.Root
      items={items}
      value={selected ? value : null}
      onValueChange={(next) => {
        if (next !== null) choose(next as string);
      }}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      inputValue={query}
      onInputValueChange={setQuery}
      filter={(item: Option, q: string) => {
        const needle = q.trim().toLowerCase();
        if (!needle) return true;
        const haystack =
          `${item.label} ${item.description ?? ""} ${item.keywords ?? ""}`.toLowerCase();
        return needle.split(/\s+/).every((word) => haystack.includes(word));
      }}
      disabled={disabled}
      autoHighlight
    >
      {name ? (
        <span data-slot="search-select" className="relative block min-w-0">
          {trigger}
          {/* A real input rather than a hidden one, so `required` is
              checked (an empty value fails, as on a native select) and the
              browser's message points at the field. */}
          <input
            tabIndex={-1}
            aria-hidden="true"
            autoComplete="off"
            name={name}
            value={value}
            required={required}
            disabled={disabled}
            onChange={() => {}}
            onFocus={(event) =>
              event.currentTarget.parentElement
                ?.querySelector<HTMLElement>(
                  "[data-slot=search-select-trigger]",
                )
                ?.focus()
            }
            className="pointer-events-none absolute inset-x-0 bottom-0 h-px w-full opacity-0"
          />
        </span>
      ) : (
        trigger
      )}

      <ComboboxPrimitive.Portal>
        <ComboboxPrimitive.Positioner
          align="start"
          sideOffset={4}
          className="isolate z-50"
        >
          <ComboboxPrimitive.Popup
            data-slot="search-select-content"
            className="flex max-h-[min(24rem,var(--available-height))] w-[max(var(--anchor-width),15rem)] max-w-(--available-width) origin-(--transform-origin) flex-col overflow-hidden rounded-xl bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95"
          >
            <div className="flex items-center gap-2 border-b border-border px-3 focus-within:border-ring">
              <SearchIcon
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
              <ComboboxPrimitive.Input
                placeholder={searchPlaceholder}
                aria-label="Search options"
                autoComplete="off"
                spellCheck={false}
                className="h-11 w-full min-w-0 bg-transparent text-base outline-none placeholder:text-muted-foreground sm:h-10 sm:text-sm"
              />
            </div>
            <ComboboxPrimitive.Empty className="px-3 py-4 text-center text-xs text-muted-foreground empty:hidden">
              No matches.
            </ComboboxPrimitive.Empty>
            <ComboboxPrimitive.List className="min-h-0 flex-1 scroll-py-1 overflow-y-auto overscroll-contain p-1 empty:hidden">
              {groups
                ? (group: Group) => (
                    <ComboboxPrimitive.Group
                      key={group.key}
                      items={group.items}
                      className="not-first:mt-1"
                    >
                      {group.label ? (
                        <ComboboxPrimitive.GroupLabel className="px-2 pt-2 pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                          {group.label}
                        </ComboboxPrimitive.GroupLabel>
                      ) : null}
                      <ComboboxPrimitive.Collection>
                        {(option: Option) => (
                          <Item key={option.value} option={option} />
                        )}
                      </ComboboxPrimitive.Collection>
                    </ComboboxPrimitive.Group>
                  )
                : (option: Option) => (
                    <Item key={option.value} option={option} />
                  )}
            </ComboboxPrimitive.List>
          </ComboboxPrimitive.Popup>
        </ComboboxPrimitive.Positioner>
      </ComboboxPrimitive.Portal>
    </ComboboxPrimitive.Root>
  );
}

function Item({ option }: { option: Option }) {
  return (
    <ComboboxPrimitive.Item
      value={option.value}
      disabled={option.disabled}
      className="relative flex min-h-11 cursor-default items-center gap-3 rounded-xl py-1.5 pr-8 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:text-accent-foreground sm:min-h-9"
      style={{ paddingLeft: `${0.5 + (option.depth ?? 0) * 0.875}rem` }}
    >
      {option.description ? (
        <span className="min-w-0 flex-1">
          <span className="block truncate">{option.label}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {option.description}
          </span>
        </span>
      ) : (
        <span className="min-w-0 flex-1 truncate">{option.label}</span>
      )}
      {option.trailing !== undefined ? (
        <span className="shrink-0 text-xs tabular-nums">{option.trailing}</span>
      ) : null}
      <ComboboxPrimitive.ItemIndicator className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
        <CheckIcon className="size-4" />
      </ComboboxPrimitive.ItemIndicator>
    </ComboboxPrimitive.Item>
  );
}

/** Reads `options` the way `readOptions` reads children. */
function fromOptions(options: (SearchSelectOption | SearchSelectGroup)[]): {
  groups: Group[] | null;
  flat: Option[];
} {
  const groups: Group[] = [];
  const flat: Option[] = [];
  let loose: Group | null = null;
  for (const entry of options) {
    if ("options" in entry) {
      if (entry.options.length === 0) continue;
      groups.push({
        key: `g${groups.length}`,
        label: entry.label,
        items: entry.options,
      });
      flat.push(...entry.options);
      loose = null;
    } else {
      if (!loose) {
        loose = { key: `g${groups.length}`, label: "", items: [] };
        groups.push(loose);
      }
      loose.items.push(entry);
      flat.push(entry);
    }
  }
  return { groups: groups.some((g) => g.label) ? groups : null, flat };
}

/**
 * Reads `<option>` and `<optgroup>` children into options. Options outside
 * any group are gathered into unlabelled groups, since a list is either all
 * groups or none.
 */
function readOptions(children: React.ReactNode): {
  groups: Group[] | null;
  flat: Option[];
} {
  const groups: Group[] = [];
  const flat: Option[] = [];
  let loose: Group | null = null;

  function option(element: React.ReactElement<React.ComponentProps<"option">>) {
    const text = textOf(element.props.children);
    const indent = text.match(/^[\s ]*/)?.[0].length ?? 0;
    const read: Option = {
      value: String(element.props.value ?? text),
      label: text.trim(),
      depth: Math.floor(indent / 3),
      disabled: Boolean(element.props.disabled),
    };
    flat.push(read);
    return read;
  }

  function walk(nodes: React.ReactNode) {
    React.Children.forEach(nodes, (node) => {
      if (!React.isValidElement(node)) return;
      if (node.type === React.Fragment) {
        walk((node.props as { children?: React.ReactNode }).children);
      } else if (node.type === "optgroup") {
        const props = node.props as React.ComponentProps<"optgroup">;
        const group: Group = {
          key: `g${groups.length}`,
          label: String(props.label ?? ""),
          items: [],
        };
        React.Children.forEach(props.children, (child) => {
          if (React.isValidElement(child) && child.type === "option") {
            group.items.push(
              option(
                child as React.ReactElement<React.ComponentProps<"option">>,
              ),
            );
          }
        });
        if (group.items.length > 0) groups.push(group);
        loose = null;
      } else {
        const read = option(
          node as React.ReactElement<React.ComponentProps<"option">>,
        );
        if (!loose) {
          loose = { key: `g${groups.length}`, label: "", items: [] };
          groups.push(loose);
        }
        loose.items.push(read);
      }
    });
  }

  walk(children);
  const grouped = groups.some((g) => g.label);
  return { groups: grouped ? groups : null, flat };
}

function textOf(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") {
    return "";
  }
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (React.isValidElement(node)) {
    return textOf((node.props as { children?: React.ReactNode }).children);
  }
  return "";
}
