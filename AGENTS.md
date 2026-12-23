<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Project rules

## Package manager

- `pnpm` only. Never `npm`, `yarn`, or `bun`.
- One-off executables: `pnpm dlx` (never `npx`).
- Examples: `pnpm install`, `pnpm add -D <pkg>`, `pnpm dev`, `pnpm build`, `pnpm lint`, `pnpm dlx shadcn@latest add button`.
- Only `pnpm-lock.yaml` is committed. Delete any `package-lock.json` / `yarn.lock` that appears.

## Use MCP servers first

Prefer the connected MCP servers over guessing, over shell equivalents, and over plain web search. Fall back to other options only when the relevant server is unavailable or returns nothing useful — and say which server failed.

| Need | Use |
| --- | --- |
| Library / framework / SDK / CLI docs | `context7` (`resolve-library-id`, then `query-docs`) |
| Database inspection, schema checks, query verification | `postgres` (`query`) |
| Repos, issues, PRs, code search on GitHub | `github` |

### Browser testing: ask first

Do not open the app in a browser — headed or headless, through any tool — unless the user asks
for it or agrees when asked. Verify with type checks, lint and tests, and say what was not
checked in a browser.

### Not connected by default

These servers were removed from `.mcp.json` to cut per-session memory (each one spawned a
separate `pnpm dlx` process tree in every concurrent session). Use the fallback instead, or
re-enable the server in `.mcp.json` if you need it for sustained work.

| Need | Server | Fallback while disabled |
| --- | --- | --- |
| Next.js APIs, routing, build errors, runtime introspection | `next-devtools` | Read `node_modules/next/dist/docs/` directly, or `context7` for `next` |
| Better Auth config, plugins, sessions | `better-auth` | `context7` for `better-auth` |
| UI components, registries, blocks | `shadcn` | `pnpm dlx shadcn@latest add <component>` |
| Workflow automation | `n8n` | Not configured in this project |

Always verify against live docs before writing code against an API — training data may be stale.

## Mobile-first

The application is mobile-first. Design and build for the smallest viewport first, then widen.

- Author base styles for mobile; layer larger screens with `sm:`, `md:`, `lg:` Tailwind prefixes. No desktop-first `max-*` styling.
- Target 375px minimum width. No horizontal page scroll at any width; tables, charts, and code blocks get their own `overflow-x-auto` wrapper.
- Touch targets at least 44x44px. Adequate spacing between tappable elements.
- Single column by default; split into columns only at `md:` and up.
- Navigation, dialogs, and sheets must work by touch — bottom nav or sheet on mobile, sidebar or dialog on desktop.
- Fluid units and `max-w-*`; never fixed pixel widths wider than the viewport, never a `min-w` that overflows a phone.

## Every feature ships to the AI assistant and MCP

Anything a person can see or do in the app must also be something the AI
assistant and MCP clients can see or do. When you add a feature, or change
what an existing one reads, writes or validates, update its tools in the same
change. A feature that works in the UI but not through the tools is
unfinished.

One tool list serves both. Finance's lives in
[src/lib/finance/assistant-tools.ts](src/lib/finance/assistant-tools.ts): the
in-app assistant takes it through `toolSpecs()` and `runTool()`, and
[src/app/api/mcp/route.ts](src/app/api/mcp/route.ts) registers every entry of
`FINANCE_TOOLS` for MCP clients. Adding a tool to that array is enough for
both; never add a tool to only one of them.

- **Writes go through the server action the form uses.** Build its
  `FormData` and call the action rather than writing to the database, so
  permissions (`authorize`), validation, the audit log and balance posting
  stay in one place. The MCP route runs calls inside `actAs`, so
  `requireUser()` resolves to the token's user without a cookie.
- **Edits change only the fields passed.** Load the current record and fill
  unspecified fields from it (`pick`), the way `save_account` does.
- **Mark every tool honestly.** `write: true` for anything that changes data
  (the assistant waits for approval; MCP sees `readOnlyHint: false`), and
  `destructive: true` for deletes and anything one click can't undo.
- **Speak the tools' units.** Amounts cross the boundary in rupees, not minor
  units; dates and times are `YYYY-MM-DD` / wall-clock in `FINANCE_TIME_ZONE`.
  Reads return ids alongside names so a later call never has to guess one.
- **Describe for a model, not a person.** The description says when to use the
  tool, what it changes, and which tool to call first for the ids it needs.
  If the feature changes what the assistant should know, update
  `systemPrompt()` in `src/app/app/finance/assistant-actions.ts` and
  `instructions()` in the MCP route together.
- **A feature in a new area** (outside Finance) gets its own tools module in
  the same shape, its own OAuth scopes in
  [src/lib/oauth-scopes.ts](src/lib/oauth-scopes.ts) (read and write, labelled
  for `/consent`), and registration in the MCP route behind `requireScopes`.
- **Removing or renaming** a feature removes or renames its tool too; a stale
  tool fails at the worst moment, inside someone's chat.

Check it the way a client would: `tools/list` shows the tool with the right
annotations, a read returns real data, and a write lands with the audit entry
attributed to the caller. Add a test beside `assistant-tools.test.ts` for any
non-trivial input mapping.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
