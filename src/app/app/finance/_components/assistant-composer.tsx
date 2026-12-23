"use client";

import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import {
  EditorContent,
  Extension,
  useEditor,
  useEditorState,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  Bold,
  Code,
  Globe,
  Italic,
  List,
  ListOrdered,
  LoaderCircle,
  type LucideIcon,
  SendHorizontal,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const MESSAGE_MAX = 2000;

/**
 * The assistant's message box: a small Markdown editor. Enter sends;
 * Shift+Enter starts a new line (a new list item inside a list). Typing
 * Markdown (`**bold**`, `- `, `1. `, `` ` ``) formats as you go, and the
 * message goes out as Markdown. It grows with what is typed, up to about
 * half the screen, then scrolls inside itself.
 */
export function AssistantComposer({
  placeholder,
  busy,
  disabled,
  onSend,
  restore,
  picker,
  webSearch,
}: {
  placeholder: string;
  busy: boolean;
  disabled: boolean;
  /** Called with the message as Markdown. */
  onSend: (markdown: string) => void;
  /** A message to put back after a failed send; replaced on each change. */
  restore: { text: string } | null;
  /** The model picker, shown in the toolbar. */
  picker?: React.ReactNode;
  /** The web search switch; left out when web search isn't set up. */
  webSearch?: {
    on: boolean;
    onChange: (on: boolean) => void;
    disabled: boolean;
  };
}) {
  // The keymap is built once with the editor; it reads the latest props
  // through these refs.
  const send = useRef<() => void>(() => {});
  const blocked = useRef(busy || disabled);
  blocked.current = busy || disabled;

  const editor = useEditor({
    immediatelyRender: false,
    editable: !disabled,
    extensions: [
      StarterKit.configure({
        heading: false,
        horizontalRule: false,
        blockquote: false,
        link: { openOnClick: false, autolink: true },
      }),
      Markdown,
      Placeholder.configure({ placeholder }),
      Extension.create({
        name: "assistantKeys",
        addKeyboardShortcuts() {
          return {
            Enter: ({ editor }) => {
              // A code block takes Enter as a new line, like an editor.
              if (editor.isActive("codeBlock")) return false;
              send.current();
              return true;
            },
            "Mod-Enter": () => {
              send.current();
              return true;
            },
            "Shift-Enter": ({ editor }) =>
              editor.commands.first(({ commands }) => [
                () => commands.newlineInCode(),
                () => commands.splitListItem("listItem"),
                () => commands.splitBlock(),
              ]),
          };
        },
      }),
    ],
    editorProps: {
      attributes: {
        "aria-label": "Message the finance assistant",
        "aria-multiline": "true",
        role: "textbox",
        class:
          "assistant-prose max-h-[45dvh] min-h-11 overflow-y-auto px-3.5 py-3 text-base outline-none md:max-h-[40dvh] md:text-sm",
      },
    },
  });

  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      empty: e?.isEmpty ?? true,
      length: e?.getText().length ?? 0,
      bold: e?.isActive("bold") ?? false,
      italic: e?.isActive("italic") ?? false,
      code: e?.isActive("code") ?? false,
      bullets: e?.isActive("bulletList") ?? false,
      numbers: e?.isActive("orderedList") ?? false,
    }),
  });
  const tooLong = (state?.length ?? 0) > MESSAGE_MAX;
  const canSend = !busy && !disabled && !state?.empty && !tooLong;

  send.current = () => {
    if (!editor || blocked.current || editor.isEmpty) return;
    const markdown = editor.getMarkdown().trim();
    if (!markdown || editor.getText().length > MESSAGE_MAX) return;
    onSend(markdown);
    editor.commands.clearContent(true);
  };

  useEffect(() => {
    editor?.setEditable(!disabled);
  }, [editor, disabled]);

  useEffect(() => {
    if (!editor || !restore) return;
    editor.commands.setContent(restore.text, { contentType: "markdown" });
    editor.commands.focus("end");
  }, [editor, restore]);

  const tools: {
    label: string;
    icon: LucideIcon;
    active: boolean;
    run: () => void;
  }[] = [
    {
      label: "Bold",
      icon: Bold,
      active: state?.bold ?? false,
      run: () => editor?.chain().focus().toggleBold().run(),
    },
    {
      label: "Italic",
      icon: Italic,
      active: state?.italic ?? false,
      run: () => editor?.chain().focus().toggleItalic().run(),
    },
    {
      label: "Code",
      icon: Code,
      active: state?.code ?? false,
      run: () => editor?.chain().focus().toggleCode().run(),
    },
    {
      label: "Bulleted list",
      icon: List,
      active: state?.bullets ?? false,
      run: () => editor?.chain().focus().toggleBulletList().run(),
    },
    {
      label: "Numbered list",
      icon: ListOrdered,
      active: state?.numbers ?? false,
      run: () => editor?.chain().focus().toggleOrderedList().run(),
    },
  ];

  return (
    <div
      className={cn(
        "rounded-2xl border border-input bg-card shadow-soft transition-colors focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/50",
        disabled && "opacity-60",
      )}
    >
      {editor ? (
        <EditorContent editor={editor} />
      ) : (
        // Before the editor mounts on the client: same size, no jump.
        <div className="min-h-11 px-3.5 py-3 text-base text-muted-foreground md:text-sm">
          {placeholder}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1 px-2 pb-2">
        <fieldset
          aria-label="Formatting"
          className="flex min-w-0 items-center gap-0.5"
        >
          {tools.map((tool) => (
            <Button
              key={tool.label}
              type="button"
              variant="ghost"
              size="icon"
              aria-label={tool.label}
              aria-pressed={tool.active}
              title={tool.label}
              disabled={!editor || disabled}
              onMouseDown={(event) => event.preventDefault()}
              onClick={tool.run}
              className={cn(
                "size-11 text-muted-foreground md:size-8",
                tool.active && "bg-muted text-foreground",
              )}
            >
              <tool.icon className="size-4" />
            </Button>
          ))}
        </fieldset>
        {webSearch ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={webSearch.on}
            title={
              webSearch.on
                ? "Web search on: the assistant may search the web"
                : "Web search off"
            }
            disabled={webSearch.disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => webSearch.onChange(!webSearch.on)}
            className={cn(
              "h-11 shrink-0 gap-1.5 px-2.5 text-xs text-muted-foreground md:h-8",
              webSearch.on && "bg-info/10 text-info hover:bg-info/15",
            )}
          >
            <Globe className="size-4" />
            Web
          </Button>
        ) : null}
        {picker ? (
          <div className="flex min-w-0 flex-1 basis-60">{picker}</div>
        ) : null}
        <span
          aria-live="polite"
          className={cn(
            "ml-auto hidden text-xs text-muted-foreground lg:inline",
            tooLong && "inline text-destructive",
          )}
        >
          {tooLong
            ? `${state?.length ?? 0} / ${MESSAGE_MAX}`
            : "Enter to send · Shift+Enter for a new line"}
        </span>
        <Button
          type="button"
          size="icon"
          className="ml-auto size-11 shrink-0 rounded-xl sm:ml-2 md:size-9"
          aria-label="Send"
          disabled={!canSend}
          onClick={() => send.current()}
        >
          {busy ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <SendHorizontal className="size-4" />
          )}
        </Button>
      </div>
    </div>
  );
}
