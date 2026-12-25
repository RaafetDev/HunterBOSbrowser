# syntax=docker/dockerfile:1
# =============================================================================
# HunterBOSbrowser — single-file, multi-stage production Dockerfile
#
# Stage 1 (builder): install all dependencies and compile TypeScript.
# Stage 2 (runtime): minimal Node image + Playwright Chromium + production deps.
#
# Build:  docker build -t hunterbosbrowser .
# Run:    docker run -d -p 10000:10000 -e MCP_API_KEY=change-me hunterbosbrowser
# =============================================================================

ARG NODE_VERSION=22
ARG PLAYWRIGHT_VERSION=1.66.1

# -----------------------------------------------------------------------------
# Stage 1 — build
# -----------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS builder

WORKDIR /app

# Install exact locked dependencies (including dev deps needed for tsc).
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# Compile TypeScript.
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Drop dev dependencies from the production node_modules tree.
RUN npm prune --omit=dev

# -----------------------------------------------------------------------------
# Stage 2 — runtime
# -----------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS runtime

ARG PLAYWRIGHT_VERSION

ENV NODE_ENV=production \
    PORT=10000 \
    HOST=0.0.0.0 \
    BROWSER_HEADLESS=true \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    HOME=/home/node \
    NODE_OPTIONS=--max-old-space-size=768 \
    PREWARM_BROWSER=true

# Install Chromium and every system library Playwright needs, plus tini for
# clean PID 1 signal handling.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tini \
    && npx --yes playwright@${PLAYWRIGHT_VERSION} install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/* /root/.npm /tmp/*

WORKDIR /app

# Production dependencies only.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm cache clean --force

# Compiled application.
COPY --from=builder /app/dist ./dist

# Writable directories for the non-root runtime user.
RUN mkdir -p /ms-playwright /home/node/.cache \
    && chown -R node:node /app /ms-playwright /home/node

USER node

EXPOSE 10000

HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 10000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["tini", "--"]
CMD ["node", "dist/index.js"]
