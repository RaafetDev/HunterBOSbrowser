// @ts-nocheck
/**
 * HunterBOSbrowser — entry point.
 *
 * Usage:
 *   npm run build   # compile TypeScript
 *   npm start       # run dist/index.js
 *
 * Environment variables are loaded from .env (if present) via dotenv,
 * then from process.env (container / platform runtime).
 */
import { config as dotenvConfig } from 'dotenv';
import { createServer } from 'http';
import { APP_NAME, APP_VERSION, loadConfig } from './config.js';
import { createExpressApp } from './mcp.js';
import { BrowserManager } from './browser.js';

dotenvConfig();

const cfg = loadConfig();
const browserManager = new BrowserManager(cfg);

const app = createExpressApp(cfg, browserManager);
const port = cfg.port;
const host = cfg.host;

const httpServer = createServer(app);
// Browser tool calls can be long-running; keep generous HTTP timeouts.
httpServer.requestTimeout = 300_000;
httpServer.headersTimeout = 65_000;
httpServer.keepAliveTimeout = 65_000;

httpServer.listen(port, host, async () => {
  console.log(`${APP_NAME} v${APP_VERSION} listening on http://${host}:${port}`);
  console.log(`MCP endpoint: http://${host}:${port}/mcp`);
  console.log(`Health: http://${host}:${port}/health`);
  console.log(`Auth configured: ${!!cfg.mcpApiKey}`);
  console.log('Auto-solve: recaptchaV2=true, recaptchaV3=true, hcaptcha=true, turnstile=true');

  if (cfg.prewarmBrowser) {
    try {
      await browserManager.getBrowser();
      console.log('Browser pre-warmed successfully');
    } catch (err) {
      console.warn('Browser pre-warm failed (will launch on first request):', err);
    }
  }
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down...`);

  const forceExit = setTimeout(() => {
    console.error('Shutdown timed out, forcing exit');
    process.exit(1);
  }, 10_000);
  forceExit.unref();

  try {
    await browserManager.close();
  } catch (err) {
    console.error('Error closing browser:', err);
  }

  httpServer.closeIdleConnections?.();
  httpServer.close(() => {
    clearTimeout(forceExit);
    process.exit(0);
  });
  // Safety: drop keep-alive sockets so close() can complete promptly.
  setTimeout(() => httpServer.closeAllConnections?.(), 1_000).unref();
}

process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('SIGINT', () => { void shutdown('SIGINT'); });

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

export { cfg, app };
