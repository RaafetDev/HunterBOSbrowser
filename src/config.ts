// @ts-nocheck
/**
 * HunterBOSbrowser — configuration from environment variables.
 * All settings are configurable via environment variables for Render deployment.
 */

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
  return v.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
};

export const APP_NAME = 'HunterBOSbrowser';
export const APP_VERSION = '1.1.0';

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
  port: number;
  host: string;
  nodeEnv: string;
  prewarmBrowser: boolean;
  
  // Authentication
  mcpApiKey: string | null;
  allowedOrigins: string[];
  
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
  maxMcpBodyBytes: number;
  rateLimitPerMinute: number;
  
  // Logging
  logLevel: string;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return {
    port: intEnv(env.PORT, 10000, 1, 65535),
    host: env.HOST ?? '0.0.0.0',
    nodeEnv: env.NODE_ENV ?? 'production',
    prewarmBrowser: boolEnv(env.PREWARM_BROWSER, true),
    
    // Authentication
    mcpApiKey: env.MCP_API_KEY ?? null,
    allowedOrigins: csvEnv(env.MCP_ALLOWED_ORIGINS),
    
    // Browser settings
    browserHeadless: boolEnv(env.BROWSER_HEADLESS, true),
    browserTimeout: intEnv(env.BROWSER_TIMEOUT, 30, 5, 120),
    browserExecutablePath: env.BROWSER_EXECUTABLE_PATH ?? null,
    
    // CAPTCHA solving
    captchaRetries: intEnv(env.CAPTCHA_RETRIES, 3, 1, 10),
    captchaTimeout: intEnv(env.CAPTCHA_TIMEOUT, 30, 5, 120),
    
    // Safety
    allowPrivateNetworks: boolEnv(env.ALLOW_PRIVATE_NETWORKS, false),
    allowedHosts: csvEnv(env.ALLOWED_HOSTS),
    robotsPolicy: robotsPolicyEnv(env.ROBOTS_POLICY),

    // Limits
    maxConcurrentTasks: intEnv(env.MAX_CONCURRENT_TASKS, 2, 1, 5),
    sessionTtlSec: intEnv(env.SESSION_TTL_SEC, 900, 60, 86400),
    maxSessions: intEnv(env.MAX_SESSIONS, 32, 1, 256),
    taskTtlSec: intEnv(env.TASK_TTL_SEC, 600, 60, 3600),
    maxMcpBodyBytes: intEnv(env.MAX_MCP_BODY_BYTES, 4_000_000, 100_000, 4_500_000),
    rateLimitPerMinute: intEnv(env.RATE_LIMIT_PER_MINUTE, 120, 0, 100_000),
    
    // Logging
    logLevel: env.LOG_LEVEL ?? 'info',
  };
}

export function publicConfig(cfg: Config) {
  return {
    app: APP_NAME,
    version: APP_VERSION,
    serverless: false,
    browserMode: 'local',
    browserProvider: 'playwright',
    challengePolicy: 'auto_solve',
    robotsPolicy: cfg.robotsPolicy,
    authConfigured: !!cfg.mcpApiKey,
    rateLimitPerMinute: cfg.rateLimitPerMinute,
    sessionTtlSec: cfg.sessionTtlSec,
    maxSessions: cfg.maxSessions,
    autoSolve: {
      recaptchaV2: true,
      recaptchaV3: true,
      hcaptcha: true,
      turnstile: true,
    },
    supportedCaptchaTypes: [...SUPPORTED_CAPTCHA_TYPES],
    warnings: [] as string[],
  };
}
