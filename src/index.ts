// @ts-nocheck
/**
 * HunterBOSbrowser — entry point.
 *
 * Usage:
 *   npm run build   # compile TypeScript
 *   npm start       # run dist/index.js
 *
 * Environment variables are loaded from .env (if present) via dotenv,
 * then from process.env (Render Dashboard).
 */
import { config as dotenvConfig } from 'dotenv';
import { createServer } from 'http';
import { loadConfig } from './config.js';
import { createExpressApp } from './mcp.js';
import { BrowserManager } from './browser.js';

dotenvConfig();

const cfg = loadConfig();
const browserManager = new BrowserManager(cfg);

const app = createExpressApp(cfg, browserManager);
const port = cfg.port;
const host = cfg.host;

const httpServer = createServer(app);

httpServer.listen(port, host, async () => {
  console.log(`HunterBOSbrowser listening on http://${host}:${port}`);
  console.log(`MCP endpoint: http://${host}:${port}/mcp`);
  console.log(`Health: http://${host}:${port}/health`);
  console.log(`Auth configured: ${!!cfg.mcpApiKey}`);
  console.log(`Auto-solve: recaptchaV2=true, recaptchaV3=true, hcaptcha=true, turnstile=true`);
  
  // Pre-warm browser for faster first request
  try {
    await browserManager.getBrowser();
    console.log('Browser pre-warmed successfully');
  } catch (err) {
    console.warn('Browser pre-warm failed (will launch on first request):', err);
  }
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('SIGTERM received, shutting down...');
  await browserManager.close();
  httpServer.close(() => process.exit(0));
});

process.on('SIGINT', async () => {
  console.log('SIGINT received, shutting down...');
  await browserManager.close();
  httpServer.close(() => process.exit(0));
});

export { cfg, app };
