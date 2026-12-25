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
  if (h === '::' || h === '::1') return true;
  // IPv4-mapped IPv6 addresses (::ffff:127.0.0.1 or ::ffff:7f00:1).
  if (h.startsWith('::ffff:')) {
    const mapped = h.slice(7);
    const dotted = mapped.match(/^(\d+\.\d+\.\d+\.\d+)$/);
    if (dotted) return isIpv4PrivateOrLoopback(dotted[1]) || isBlockedIpv4Literal(dotted[1]);
    const hex = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hex) {
      const hi = parseInt(hex[1], 16);
      const lo = parseInt(hex[2], 16);
      const octets = [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join('.');
      return isIpv4PrivateOrLoopback(octets) || isBlockedIpv4Literal(octets);
    }
    return true;
  }
  if (h.startsWith('fe80:')) return true; // link-local
  if (h.startsWith('fc') || h.startsWith('fd')) return true; // unique local
  return false;
}

function isBlockedIpv4Literal(host: string): boolean {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  return false;
}

export function isBlockedHost(host: string, cfg: Config): { blocked: boolean; reason?: string } {
  const h = host.toLowerCase();
  if (cfg.allowPrivateNetworks) return { blocked: false };

  if (isIpv4PrivateOrLoopback(h) || isBlockedIpv4Literal(h) || isIpv6PrivateOrLoopback(h)) {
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
    if (this.limitPerMinute <= 0) return { allowed: true, retryAfterSec: 0 };

    const now = Date.now();
    let entry = this.windows.get(key);
    if (!entry || now >= entry.resetAt) {
      // Opportunistically drop expired windows so the map stays bounded.
      if (this.windows.size > 10_000) {
        for (const [k, v] of this.windows) {
          if (now >= v.resetAt) this.windows.delete(k);
        }
      }
      entry = { count: 1, resetAt: now + this.windowMs };
      this.windows.set(key, entry);
      return { allowed: true, retryAfterSec: 0 };
    }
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
