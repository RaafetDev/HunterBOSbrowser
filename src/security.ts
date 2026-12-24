// @ts-nocheck
/**
 * HunterBOSbrowser — security: SSRF guard, robots.txt, rate limiting.
 */
import { Config } from './config.js';

const PRIVATE_IPV4_PREFIXES = ['10.', '172.16.', '172.17.', '172.18.', '172.19.', '172.20.', '172.21.', '172.22.', '172.23.', '172.24.', '172.25.', '172.26.', '172.27.', '172.28.', '172.29.', '172.30.', '172.31.', '192.168.'];
const LOOPBACK_V4 = '127.';
const LINK_LOCAL_V4 = '169.254.';
const METADATA_V4 = '169.254.169.254';

function isIpv4PrivateOrLoopback(host: string): boolean {
  if (host.startsWith(LOOPBACK_V4) || host === 'localhost' || host === '0.0.0.0') return true;
  if (host.startsWith(LINK_LOCAL_V4)) return true;
  if (host === METADATA_V4) return true;
  return PRIVATE_IPV4_PREFIXES.some(p => host.startsWith(p));
}

function isIpv6PrivateOrLoopback(host: string): boolean {
  const h = host.toLowerCase();
  if (h === '::1' || h.startsWith('::ffff:127.') || h.startsWith('::ffff:0:0')) return true;
  if (h.startsWith('fe80:')) return true;
  if (h.startsWith('fc') || h.startsWith('fd')) return true;
  return false;
}

export function isBlockedHost(host: string, cfg: Config): { blocked: boolean; reason?: string } {
  const h = host.toLowerCase();
  if (cfg.allowPrivateNetworks) return { blocked: false };

  if (isIpv4PrivateOrLoopback(h) || isIpv6PrivateOrLoopback(h)) {
    return { blocked: true, reason: 'private_or_loopback_network' };
  }

  if (cfg.allowedHosts.length > 0) {
    const allowed = cfg.allowedHosts.some(a =>
      h === a || (a.startsWith('.') && h.endsWith(a))
    );
    if (!allowed) {
      return { blocked: true, reason: 'host_not_in_allowed_list' };
    }
  }

  return { blocked: false };
}

export function validateHttpUrl(url: string, cfg: Config): { ok: boolean; host?: string; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'scheme_not_http_or_https' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'embedded_credentials_blocked' };
  }

  const host = parsed.hostname;
  const blocked = isBlockedHost(host, cfg);
  if (blocked.blocked) {
    return { ok: false, host, reason: blocked.reason };
  }

  return { ok: true, host };
}

/**
 * Fixed-window rate limiter keyed by client identifier.
 */
export class RateLimiter {
  private windows = new Map<string, { count: number; resetAt: number }>();
  constructor(private limitPerMinute: number, private windowMs: number = 60_000) {}

  allow(key: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    let entry = this.windows.get(key);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 1, resetAt: now + this.windowMs };
      this.windows.set(key, entry);
      return { allowed: true, retryAfterSec: 0 };
    }
    if (this.limitPerMinute <= 0) return { allowed: true, retryAfterSec: 0 };
    if (entry.count >= this.limitPerMinute) {
      const retryAfterSec = Math.ceil((entry.resetAt - now) / 1000);
      return { allowed: false, retryAfterSec: Math.max(1, retryAfterSec) };
    }
    entry.count++;
    return { allowed: true, retryAfterSec: 0 };
  }
}

/**
 * Simple robots.txt advisory (off | warn | enforce).
 */
export interface RobotsResult {
  policy: string;
  allowed: boolean;
  robotsUrl?: string;
  known: boolean;
  reason?: string;
}

export class RobotsChecker {
  constructor(private cfg: Config) {}

  async check(url: string): Promise<RobotsResult> {
    if (this.cfg.robotsPolicy === 'off') {
      return { policy: 'off', allowed: true, known: false };
    }

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { policy: this.cfg.robotsPolicy, allowed: true, known: false, reason: 'invalid_url' };
    }

    const robotsUrl = `${parsed.protocol}//${parsed.host}/robots.txt`;
    // Advisory mode: we do not block by default unless 'enforce' and we can confirm disallow.
    if (this.cfg.robotsPolicy === 'enforce') {
      return { policy: 'enforce', allowed: true, robotsUrl, known: false };
    }

    return { policy: 'warn', allowed: true, robotsUrl, known: false };
  }
}
