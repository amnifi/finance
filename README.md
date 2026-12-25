# Finance

Self-hosted personal finance for one owner and their family: bank accounts,
cards, deposits, loans, transactions, categories, budgets, monthly settlements
and recurring bills, in rupees and the Asia/Kolkata time zone. Bank and card
alert emails are read from Gmail and turned into transactions, so the records
stay current without hand entry. Password-protected bank and card statement PDFs
from mail are read with saved passwords and compared with the records line by line.
Everything a person can do in the app, the in-app assistant and MCP clients can
do too.

## Architecture

| Piece | Runs | What it does |
| --- | --- | --- |
| `web` | Next.js 16, React 19 | The app at `/app/finance`, site administration at `/app/admin`, the MCP endpoint at `/api/mcp` |
| `worker` | `worker/index.ts` | Mail syncs, Gmail watches, notifications and the daily summary, embeddings, settlement re-matching and retention — each on a BullMQ schedule behind a Postgres advisory lock |
| Postgres | `pgvector/pgvector:pg18` | Schema via Drizzle; also the rate limiter and the embeddings the assistant searches |
| Dragonfly | Redis protocol | BullMQ queues and cached Google access tokens |

Auth is better-auth with the `admin` and `organization` plugins. Sign-up is
disabled: the first account comes from the seed script, and a site admin
creates the rest at `/app/admin` and grants each one the Finance app. Families
(the `organization` plugin) let members share chosen accounts with each other.

Storage connectors — Google Drive or S3 — belong to the install rather than to
an account. Bills attached to transactions are written to every connector a
site admin picks in Settings, and only a site admin (`user.role` carrying
`admin`, checked by [`src/lib/admin/guard.ts`](src/lib/admin/guard.ts)) can add
or remove one, at `/app/admin/connectors`.

## Local development

Requires Node 24, pnpm 11 and Docker. `pnpm` only — never `npm`, `yarn` or
`bun`.

```bash
pnpm install
cp .env.production.example .env   # then edit for local values, see below
pnpm db:up                        # Postgres + Dragonfly + worker
pnpm exec drizzle-kit migrate     # reads DATABASE_URL from .env
pnpm db:seed                      # first admin, from ADMIN_* in .env
pnpm dev                          # http://localhost:3000
```

`pnpm dev:all` does `db:up` and `dev` in one step. The compose file mounts the
repo read-only into the `worker` container and runs it with `tsx watch`, so it
picks up source edits with no rebuild; `pnpm install` on the host is the only
setup it needs. To run it on the host instead, use `pnpm worker`.

Where Docker is not available, such as a Coder workspace, use `pnpm dev:coder`.
It runs the app and worker in one terminal with the same restart on source
edits, against a Postgres and Dragonfly that are already running.

Local values that differ from the production example:

```bash
DATABASE_URL=postgres://postgres:postgres@localhost:5432/finance
REDIS_URL=redis://localhost:6379
BETTER_AUTH_URL=http://localhost:3000
```

Secrets are generated the same way in both (`openssl rand`); the comments in
[.env.production.example](.env.production.example) say which command each one
wants and what breaks when it changes. `BACKUP_ENCRYPTION_KEY` (the name is
historical) encrypts saved S3 connector credentials, and
`GOOGLE_TOKEN_ENCRYPTION_KEY` the Google refresh tokens and the saved
passwords for bank and card statement PDFs: changing either means reconnecting
what it protected, and losing the second also means entering those passwords
again.

Email is required: verification, email changes and alerts send mail through
SMTP.

### Commands

```bash
pnpm lint            # biome check
pnpm format          # biome format --write
pnpm test            # vitest; creates and migrates finance_test, so `pnpm db:up` first
pnpm db:studio       # drizzle-kit studio
pnpm worker:logs     # or worker:restart
```

After changing a schema file under [src/lib/db/schema/](src/lib/db/schema/),
generate SQL with `pnpm exec drizzle-kit generate`, read the generated file in
[drizzle/](drizzle/), then apply it with `pnpm exec drizzle-kit migrate`.

## Layout

```
src/app/app/finance/    the Finance app: accounts, transactions, settlement, insights, assistant, mail
src/app/app/(hub)/      profile, family, and site administration (users, connectors, settings)
src/app/app/(launcher)/ /app: redirects to Finance, or says the account has no access
src/app/api/mcp/        the MCP endpoint, serving the same tools as the in-app assistant
src/lib/finance/        finance domain logic, mail import, and the assistant's tool list
src/lib/family/         families, shared accounts and their tools
src/lib/connectors/     Google Drive and S3, where bills are stored
src/lib/google/         Google OAuth, Gmail and Drive clients
worker/                 schedules, notifications, mail sync
drizzle/                migrations
```

## Deployment

[docker-compose.prod.yml](docker-compose.prod.yml) runs the whole stack from one
published image, `ghcr.io/amnifi/finance`. The image holds no settings; your
address and everything else come from `.env`:

```bash
cp .env.production.example .env   # then fill it in; the comments explain each value
docker compose -f docker-compose.prod.yml up -d
```

Set `IMAGE_TAG` in `.env` to pin a version, or to `beta` for the next one. Add
`--build` to build the image from this repository instead, which other
processors than amd64 need.

The app listens on `127.0.0.1:3000`; put a reverse proxy with HTTPS in front of
it. Sign-in limits are counted per caller address, taken from the proxy's
`X-Forwarded-For`; behind Cloudflare, or more than one proxy, set
`CLIENT_IP_HEADER` or `TRUSTED_PROXIES` as [.env.production.example](.env.production.example)
describes. The app connects to Postgres as `finance_app`, a role that can only
read and write rows. A Drizzle Gateway database console listens on `127.0.0.1:4983`. It has full
access to the database, so don't expose it to the internet.

First deploy: run `./node_modules/.bin/tsx src/lib/db/seed.ts` in the web
container to create the admin account, then drop `ADMIN_PASSWORD` from the
environment.

## Conventions

[AGENTS.md](AGENTS.md) is the short version and applies to humans too: pnpm
only, mobile-first UI (375px base, 44px touch targets, no horizontal scroll),
every feature exposed to the assistant and MCP, and read
`node_modules/next/dist/docs/` before writing Next.js code — this version has
breaking changes against what you probably remember.

## Releases

Every pull request runs [CI](.github/workflows/ci.yml). Merging one runs the
[Release](.github/workflows/release.yml) workflow, unless only documentation
changed:

| Branch | Release | Image tags |
| --- | --- | --- |
| `main` | `vX.Y.Z`, production | `X.Y.Z`, `latest` |
| `development` | `vX.Y.Z-beta.N`, a pre-release | `X.Y.Z-beta.N`, `beta` |

It runs the checks, pushes `ghcr.io/<owner>/finance`, tags the commit and, when
deploying is on, calls the host's deploy webhook. A `feat:` commit raises the
minor version, anything else the patch. Once a version has betas, the next
release from `main` finishes that version. For a major version, run the
workflow by hand and choose it.

Images are signed with the workflow and branch that built them. To check that
one is a production release before running it:

```sh
gh attestation verify oci://ghcr.io/amnifi/finance:latest --repo amnifi/finance \
  --signer-workflow amnifi/finance/.github/workflows/release.yml --source-ref refs/heads/main
```

The image is for linux/amd64 and holds no settings. Deploying is off unless you
set these in the repository settings:

| Name | Kind | Value |
| --- | --- | --- |
| `DEPLOY`, `DEPLOY_BETA` | variables | `true` to deploy after a release, or after a beta |
| `DEPLOY_WEBHOOK_URL` | secret of the `production` and `beta` environments | the webhook to call |

## Security

See [SECURITY.md](SECURITY.md) to report a vulnerability. Third-party source in
this repository is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

Copyright (C) 2026 Venkadachalam Kaliyappan. Licensed under the
[GNU Affero General Public License v3.0 only](LICENSE). If you run a modified
version for other people over a network, you must offer them its source.
Third-party source keeps its own licence.

The licence does not cover the Amnifi name and logos: use your own for a
modified version you distribute or host.
