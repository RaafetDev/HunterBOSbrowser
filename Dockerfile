# syntax=docker/dockerfile:1
# =============================================================================
# HunterBOSbrowser — Daytona MCP edition
# Single-file, multi-stage private container image.
#
# There is NO exposed MCP server and NO published port. The container runs a
# loopback-only control daemon (127.0.0.1:37421) that the `hb` CLI calls from
# inside the sandbox. Agents drive it with Daytona MCP's `execute_command` tool.
#
# Build locally:
#   docker build -t hunterbosbrowser:2.0.0 .
# Run locally (private, loopback control only):
#   docker run -d --name hunterbosbrowser hunterbosbrowser:2.0.0
#   docker exec hunterbosbrowser hb health
# =============================================================================

ARG PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v1.66.1-noble

# -----------------------------------------------------------------------------
# Stage 1 — build
# -----------------------------------------------------------------------------
FROM ${PLAYWRIGHT_IMAGE} AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# -----------------------------------------------------------------------------
# Stage 2 — private runtime (Node 22 + Chromium already in the Playwright image)
# -----------------------------------------------------------------------------
FROM ${PLAYWRIGHT_IMAGE} AS runtime

ENV NODE_ENV=production \
    CONTROL_HOST=127.0.0.1 \
    CONTROL_PORT=37421 \
    CONTROL_TOKEN_FILE=/opt/hunterbosbrowser/.hunterbos/control-token \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    BROWSER_HEADLESS=true \
    PREWARM_BROWSER=true \
    NODE_OPTIONS=--max-old-space-size=1024

WORKDIR /opt/hunterbosbrowser

# Production dependencies and compiled application.
COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist

# `hb` wrapper used by Daytona MCP `execute_command`; creates an unprivileged user
# and a private directory for the runtime-generated local control token.
RUN printf '%s\n' '#!/usr/bin/env bash' 'exec node /opt/hunterbosbrowser/dist/cli.js "$@"' > /usr/local/bin/hb \
    && chmod 755 /usr/local/bin/hb \
    && useradd --create-home --uid 10001 --shell /usr/sbin/nologin hb \
    && mkdir -p /opt/hunterbosbrowser/.hunterbos /home/hb/.cache \
    && chown -R hb:hb /opt/hunterbosbrowser /home/hb \
    && chmod 700 /opt/hunterbosbrowser/.hunterbos

USER hb
ENV HOME=/home/hb

# Loopback-only health check. No EXPOSE: this container is private by design.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:' + (process.env.CONTROL_PORT || 37421) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/index.js"]
