# syntax=mirror.gcr.io/docker/dockerfile:1.7
#
# Production image for the dashboard on the Contabo VPS (see deploy/vps/).
#
# Three stages so the runtime image carries neither devDependencies nor the
# build cache: deps → builder → runner. The image is BUILT in GitHub Actions
# (.github/workflows/deploy-vps.yml), never on the VPS — `next build` needs
# ~2GB and the VPS shares its 8GB with WAHA's per-number Chromium processes.
#
# Vercel is untouched by this file: `output: 'standalone'` in next.config.ts
# is gated on DOCKER_BUILD=1, which only this Dockerfile sets.

ARG NODE_VERSION=22
# Base images come from Google's Docker Hub mirror (same official images, same digests): Docker Hub
# auth timed out from GitHub's runners for hours on Oct-9/10 and blocked every deploy. Override with
# --build-arg NODE_IMAGE=node to pull straight from Docker Hub.
ARG NODE_IMAGE=mirror.gcr.io/library/node

# ---------------------------------------------------------------- deps
FROM ${NODE_IMAGE}:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
# `puppeteer` (devDependency) would download its own ~200MB Chromium on
# install; the runtime uses the distro Chromium instead (see runner stage).
ENV PUPPETEER_SKIP_DOWNLOAD=1
RUN --mount=type=cache,target=/root/.npm npm ci

# ---------------------------------------------------------------- builder
FROM ${NODE_IMAGE}:${NODE_VERSION}-bookworm-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# NEXT_PUBLIC_* values are inlined into the bundles at BUILD time (client and
# server alike), so they arrive as build args, not runtime env. Server-only
# secrets are NOT here — they come from /opt/cveeez-dash/.env at runtime.
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_FIREBASE_API_KEY
ARG NEXT_PUBLIC_FIREBASE_APP_ID
ARG NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN
ARG NEXT_PUBLIC_FIREBASE_CONFIG
ARG NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID
ARG NEXT_PUBLIC_FIREBASE_PROJECT_ID
ARG NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET
ARG NEXT_PUBLIC_FIREBASE_VAPID_KEY
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_FACEBOOK_AD_ACCOUNT_ID
ARG NEXT_PUBLIC_R2_PUBLIC_URL

ENV DOCKER_BUILD=1 \
    NEXT_TELEMETRY_DISABLED=1 \
    NODE_OPTIONS=--max-old-space-size=4096
RUN npm run build

# ---------------------------------------------------------------- runner
FROM ${NODE_IMAGE}:${NODE_VERSION}-bookworm-slim AS runner
WORKDIR /app

# Distro Chromium for the CV PDF/cover-letter renders. launch-browser.ts takes
# the non-serverless branch here (no AWS_LAMBDA_FUNCTION_NAME, no VERCEL) and
# resolves CHROME_EXECUTABLE_PATH, already launching with --no-sandbox.
# The CV fonts are inlined from public/fonts/cv-v2 by the renderer itself;
# the Noto packages only cover glyphs outside those files (emoji, CJK).
# Sanad #43: Poppler is a GPL tool run as a separate process; nothing is linked.
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends \
      chromium fonts-noto-core fonts-noto-color-emoji fonts-liberation \
      ca-certificates poppler-utils \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    CHROME_EXECUTABLE_PATH=/usr/bin/chromium

# standalone = server.js + the traced subset of node_modules. public/ and
# .next/static are not part of it and must sit next to server.js.
COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static

USER node
EXPOSE 3000
CMD ["node", "server.js"]
