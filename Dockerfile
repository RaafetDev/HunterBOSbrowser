# Dockerfile for HunterBOSbrowser on Render.com
#
# Single-stage optimized build for Render free tier (512MB RAM)
# Includes: Node.js 20 + Playwright + Chromium + all CAPTCHA solvers

FROM node:20-slim

ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PORT=10000 \
    BROWSER_HEADLESS=true

# Install system dependencies for Chromium
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    fonts-liberation \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libc6 \
    libcairo2 \
    libcups2 \
    libdbus-1-3 \
    libexpat1 \
    libfontconfig1 \
    libgbm1 \
    libgcc1 \
    libglib2.0-0 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    libstdc++6 \
    libx11-6 \
    libx11-xcb1 \
    libxcb1 \
    libxcomposite1 \
    libxcursor1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxi6 \
    libxrandr2 \
    libxrender1 \
    libxss1 \
    libxtst6 \
    lsb-release \
    wget \
    xdg-utils \
    libu2f-udev \
    libvulkan1 \
    git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install Node dependencies (includes playwright, typescript)
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

# Install Playwright Chromium browser
RUN npx playwright install chromium

# Copy application code
COPY tsconfig.json ./
COPY src ./src

# Compile TypeScript
RUN npx tsc

# Remove dev dependencies to reduce image size
RUN npm prune --omit=dev

EXPOSE ${PORT}

CMD ["sh", "-c", "node dist/index.js --port ${PORT:-10000}"]
