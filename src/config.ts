// @ts-nocheck
/**
 * HunterBOSbrowser — Daytona MCP edition configuration.
 *
 * v2 runs inside a private Daytona sandbox and exposes only a loopback
 * control socket used by the `hb` CLI. There is no public MCP server,
 * no API key for inbound HTTP, and no listening port outside localhost.
 */
import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';

const boolEnv = (v: string | undefined, def: boolean): boolean => {
  if (v === undefined) return def;
  const s = v.trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'on';
};

const intEnv = (v: string | undefined, def: number, min: number, max: number): number => {
  const n = v ? parseInt(v, 10) : NaN;
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(n, min), max);
};

const csvEnv = (v: string | undefined): string[] => {
  if (!v) return [];
  return v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
};

export const APP_NAME = 'HunterBOSbrowser';
export const APP_VERSION = '2.0.0';
export const APP_EDITION = 'daytona-mcp';

export const SUPPORTED_CAPTCHA_TYPES = [
  'RecaptchaV3TaskProxyless',
  'RecaptchaV3TaskProxylessM1',
  'RecaptchaV3TaskProxylessM1S7',
  'RecaptchaV3TaskProxylessM1S9',
  'RecaptchaV3EnterpriseTask',
  'RecaptchaV3EnterpriseTaskM1',
  'NoCaptchaTaskProxyless',
  'RecaptchaV2TaskProxyless',
  'RecaptchaV2EnterpriseTaskProxyless',
  'HCaptchaTaskProxyless',
  'TurnstileTaskProxyless',
  'TurnstileTaskProxylessM1',
] as const;

const robotsPolicyEnv = (v: string | undefined): 'off' | 'warn' | 'enforce' => {
  const s = (v ?? '').trim().toLowerCase();
  return s === 'off' || s === 'enforce' ? s : 'warn';
};

export interface Config {
  nodeEnv: string;
  prewarmBrowser: boolean;

  // Local control plane (loopback only; used by the `hb` CLI in the sandbox)
  controlHost: string;
  controlPort: number;
  controlToken: string | null;
  controlTokenFile: string;

  // Browser settings
  browserHeadless: boolean;
  browserTimeout: number;
  browserExecutablePath: string | null;

  // CAPTCHA solving
  captchaRetries: number;
  captchaTimeout: number;

  // Safety
  allowPrivateNetworks: boolean;
  allowedHosts: string[];
  robotsPolicy: 'off' | 'warn' | 'enforce';

  // Limits
  maxConcurrentTasks: number;
  sessionTtlSec: number;
  maxSessions: number;
  taskTtlSec: number;

  // Logging
  logLevel: string;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return {
    nodeEnv: env.NODE_ENV ?? 'production',
    prewarmBrowser: boolEnv(env.PREWARM_BROWSER, true),

    controlHost: env.CONTROL_HOST ?? env.HB_CONTROL_HOST ?? '127.0.0.1',
    controlPort: intEnv(env.CONTROL_PORT ?? env.HB_CONTROL_PORT, 37421, 1, 65535),
    controlToken: env.CONTROL_TOKEN ?? env.HB_CONTROL_TOKEN ?? null,
    controlTokenFile:
      env.CONTROL_TOKEN_FILE ??
      env.HB_CONTROL_TOKEN_FILE ??
      path.join(process.cwd(), '.hunterbos', 'control-token'),

    browserHeadless: boolEnv(env.BROWSER_HEADLESS, true),
    browserTimeout: intEnv(env.BROWSER_TIMEOUT, 30, 5, 120),
    browserExecutablePath: env.BROWSER_EXECUTABLE_PATH || null,

    captchaRetries: intEnv(env.CAPTCHA_RETRIES, 3, 1, 10),
    captchaTimeout: intEnv(env.CAPTCHA_TIMEOUT, 30, 5, 120),

    allowPrivateNetworks: boolEnv(env.ALLOW_PRIVATE_NETWORKS, false),
    allowedHosts: csvEnv(env.ALLOWED_HOSTS),
    robotsPolicy: robotsPolicyEnv(env.ROBOTS_POLICY),

    maxConcurrentTasks: intEnv(env.MAX_CONCURRENT_TASKS, 2, 1, 5),
    sessionTtlSec: intEnv(env.SESSION_TTL_SEC, 900, 60, 86400),
    maxSessions: intEnv(env.MAX_SESSIONS, 32, 1, 256),
    taskTtlSec: intEnv(env.TASK_TTL_SEC, 600, 60, 3600),

    logLevel: env.LOG_LEVEL ?? 'info',
  };
}

/**
 * Resolve the local control token. The daemon creates a random token file on
 * first start; the CLI only reads it. Never commit or bake this file into an
 * image/snapshot.
 */
export function resolveControlToken(cfg: Config, createIfMissing = false): string {
  if (cfg.controlToken) return cfg.controlToken;

  const readExisting = (): string | null => {
    try {
      const token = fs.readFileSync(cfg.controlTokenFile, 'utf8').trim();
      return token || null;
    } catch {
      return null;
    }
  };

  let token = readExisting();
  if (token) return token;

  if (!createIfMissing) {
    throw new Error(
      `Control token not found at ${cfg.controlTokenFile}. Is the HunterBOSbrowser daemon running?`
    );
  }

  fs.mkdirSync(path.dirname(cfg.controlTokenFile), { recursive: true, mode: 0o700 });
  token = randomBytes(32).toString('hex');
  fs.writeFileSync(cfg.controlTokenFile, token + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(cfg.controlTokenFile, 0o600);
  } catch {
    // Best effort on filesystems without POSIX modes.
  }
  return token;
}

export function publicConfig(cfg: Config) {
  const loopbackHosts = new Set(['127.0.0.1', 'localhost', '::1']);
  return {
    app: APP_NAME,
    version: APP_VERSION,
    edition: APP_EDITION,
    runtime: 'daytona-private-sandbox',
    control: {
      transport: 'loopback-http',
      host: cfg.controlHost,
      port: cfg.controlPort,
      loopbackOnly: loopbackHosts.has(cfg.controlHost),
      authConfigured: !!(cfg.controlToken || fs.existsSync(cfg.controlTokenFile)),
    },
    browserProvider: 'playwright',
    browserMode: 'local',
    challengePolicy: 'auto_solve',
    robotsPolicy: cfg.robotsPolicy,
    sessionTtlSec: cfg.sessionTtlSec,
    maxSessions: cfg.maxSessions,
    autoSolve: {
      recaptchaV2: true,
      recaptchaV3: true,
      hcaptcha: true,
      turnstile: true,
    },
    supportedCaptchaTypes: [...SUPPORTED_CAPTCHA_TYPES],
  };
}
