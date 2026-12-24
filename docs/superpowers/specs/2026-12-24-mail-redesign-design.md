# Mail page redesign

**Why:** the owner could not understand the Mail page or the screens behind it.
"Search mail" and "New rule" opened the same screen; a rule was split between a
sheet and an editor; one failure showed in three places; "rule", "query" and
"search" meant the same thing.

**Goal:** at a glance, see whether bank emails are becoming transactions, and
fix it when they are not. Approved in chat on 2026-12-24.

**Not changing:** import behaviour, stored rules, permissions, the tools' inputs.

## Approaches

- **Three tabs and one page per rule (chosen):** one job per screen, real URLs.
- Relabel the existing page: cheaper, but the split rule and crowding remain.
- One long page: nothing hidden, but keeps the crowding.

## Screens

| URL under `/app/finance/mail` | Job |
| --- | --- |
| `/` Overview | Working or not, each problem once with its fix, Gmail accounts |
| `/rules` | Rules in plain words with their mode, one "New rule" button |
| `/rules/[ruleId]` (`new` for a new one) | Name, 1 which emails, 2 check matches, 3 what happens to new ones, one Save |
| `/history` | Runs that imported something or had a problem; the rest behind "Show all checks" |

Rule modes: Off, Adds for review, Adds automatically (asks first, needs a From
condition). A new rule starts at "Adds for review"; nothing runs until saved.
Lowering a mode is saved before changed conditions, raising it after, so wider
conditions never run under auto-confirm by accident.

Old `?view=search&rule=` links redirect to the rule. The raw Gmail query is
under "Advanced". The assistant and MCP instructions learn the new names.

## Work

1. `src/lib/finance/mail-rule-mode.ts`: modes, save order, health, notable runs (tested).
2. Tabs, overview, rules list, rule page, history; remove the old views.
3. Rule wording in server errors, instructions and tool descriptions.
