// @ts-nocheck
/**
 * HunterBOSbrowser — Daytona MCP edition entrypoint.
 *
 * Runs a loopback control daemon inside the private Daytona sandbox. There is
 * no public MCP endpoint and no externally reachable HTTP port. Agents use the
 * Daytona MCP `execute_command` tool to run `hb ...` commands inside the sandbox.
 */
import { config as dotenvConfig } from 'dotenv';
import {
  APP_NAME,
  APP_VERSION,
  APP_EDITION,
  loadConfig,
} from './config.js';
import { BrowserManager } from './browser.js';
import { createControlServer } from './control.js';
import { getToolsList } from './tools.js';

dotenvConfig();

const cfg = loadConfig();
const browserManager = new BrowserManager(cfg);
const controlServer = createControlServer(cfg, browserManager);
const port = cfg.controlPort;
const host = cfg.controlHost;

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '::1']);
if (!loopbackHosts.has(host) && process.env.ALLOW_REMOTE_CONTROL !== 'true') {
  console.warn(`Refusing non-loopback CONTROL_HOST=${host}; binding to 127.0.0.1 instead.`);
  cfg.controlHost = '127.0.0.1';
}

controlServer.listen(port, cfg.controlHost, async () => {
  console.log(`${APP_NAME} v${APP_VERSION} (${APP_EDITION}) starting`);
  console.log(`Control daemon: http://${cfg.controlHost}:${port} (loopback only)`);
  console.log(`Control token file: ${cfg.controlTokenFile}`);
  console.log('No MCP HTTP server is started. Drive this sandbox via Daytona MCP execute_command -> hb ...');
  console.log(`Tools loaded: ${getToolsList().length}`);
  console.log('Auto-solve: recaptchaV2=true, recaptchaV3=true, hcaptcha=true, turnstile=true');

  if (cfg.prewarmBrowser) {
    try {
      await browserManager.getBrowser();
      console.log('Browser pre-warmed successfully');
    } catch (err) {
      console.warn('Browser pre-warm failed (will launch on first request):', err?.message ?? err);
    }
  }
});

controlServer.on('error', (err: any) => {
  console.error('Control daemon failed:', err?.message ?? err);
  process.exit(1);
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

  controlServer.closeIdleConnections?.();
  controlServer.close(() => {
    clearTimeout(forceExit);
    process.exit(0);
  });
  setTimeout(() => controlServer.closeAllConnections?.(), 1_000).unref();
}

process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('SIGINT', () => { void shutdown('SIGINT'); });

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

export { cfg, controlServer, browserManager };
