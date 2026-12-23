# syntax=docker/dockerfile:1
#
# One image for every production service in docker-compose.prod.yml: the
# Next.js app, the background worker, and the one-shot migration job.
#
# Dev dependencies stay installed: the worker runs through tsx and migrations
# through drizzle-kit, both devDependencies.

FROM node:24-slim AS base
ENV NEXT_TELEMETRY_DISABLED=1 \
    COREPACK_HOME=/corepack
WORKDIR /app
# Version comes from "packageManager" in package.json.
RUN corepack enable

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack install \
 && pnpm install --frozen-lockfile

FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# NEXT_PUBLIC_* values are inlined into the bundle by `next build`, so they are
# build arguments, not only runtime variables. Changing one needs a rebuild.
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_BETTER_AUTH_URL
ARG NEXT_PUBLIC_APP_VERSION
ARG NEXT_PUBLIC_TERMS_URL
ARG NEXT_PUBLIC_PRIVACY_URL
ARG NEXT_PUBLIC_ANALYTICS_SRC
ARG NEXT_PUBLIC_ANALYTICS_SITE
ENV NEXT_PUBLIC_APP_URL=${NEXT_PUBLIC_APP_URL} \
    NEXT_PUBLIC_BETTER_AUTH_URL=${NEXT_PUBLIC_BETTER_AUTH_URL} \
    NEXT_PUBLIC_APP_VERSION=${NEXT_PUBLIC_APP_VERSION} \
    NEXT_PUBLIC_TERMS_URL=${NEXT_PUBLIC_TERMS_URL} \
    NEXT_PUBLIC_PRIVACY_URL=${NEXT_PUBLIC_PRIVACY_URL} \
    NEXT_PUBLIC_ANALYTICS_SRC=${NEXT_PUBLIC_ANALYTICS_SRC} \
    NEXT_PUBLIC_ANALYTICS_SITE=${NEXT_PUBLIC_ANALYTICS_SITE}

# .next/cache is the compiler cache, half a gigabyte of it, and node_modules
# comes from the deps stage instead. Dropping both here keeps what the runner
# copies below down to one small layer.
RUN pnpm build \
 && rm -rf .next/cache node_modules

FROM base AS runner
ENV NODE_ENV=production \
    PORT=3000

# Some registry proxies (Cloudflare among them) reject request bodies over
# 100MB, and a push sends one request per layer. node_modules is ~200MB
# compressed, so it arrives in chunks: each RUN below is a layer of its own,
# partitioned by the first character of the pnpm directory name. Largest chunk
# is currently ~53MB. If one outgrows the limit, split its range further --
# `docker history` prints the sizes.
RUN mkdir -p node_modules/.pnpm
RUN --mount=from=deps,source=/app/node_modules,target=/deps \
    cp -a /deps/.pnpm/@[a-m]* node_modules/.pnpm/
RUN --mount=from=deps,source=/app/node_modules,target=/deps \
    cp -a /deps/.pnpm/@[n-z]* node_modules/.pnpm/
RUN --mount=from=deps,source=/app/node_modules,target=/deps \
    cp -a /deps/.pnpm/[0-9a-c]* node_modules/.pnpm/
RUN --mount=from=deps,source=/app/node_modules,target=/deps \
    cp -a /deps/.pnpm/[d-h]* node_modules/.pnpm/
RUN --mount=from=deps,source=/app/node_modules,target=/deps \
    cp -a /deps/.pnpm/[i-m]* node_modules/.pnpm/
RUN --mount=from=deps,source=/app/node_modules,target=/deps \
    cp -a /deps/.pnpm/n* node_modules/.pnpm/
RUN --mount=from=deps,source=/app/node_modules,target=/deps \
    cp -a /deps/.pnpm/[o-z]* node_modules/.pnpm/
# Everything outside .pnpm: the symlink farm plus .bin and the pnpm metadata.
RUN --mount=from=deps,source=/app/node_modules,target=/deps \
    find /deps -mindepth 1 -maxdepth 1 ! -name .pnpm \
      -exec cp -a {} node_modules/ ';'

# App code stays root-owned, so a compromised runtime process cannot rewrite
# the code it runs. Only the directories written at runtime are node-owned:
# .next/cache (Next.js image optimization and ISR cache).
COPY --from=build /app ./
RUN mkdir -p .next/cache \
 && chown -R node:node .next/cache
USER node
EXPOSE 3000
CMD ["./node_modules/.bin/next", "start"]
