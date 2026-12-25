/**
 * Centralized security utilities: IP extraction, IP blocking,
 * sliding/fixed-window rate limiting, input sanitization, and HTML escaping.
 */

interface RateLimitEntry {
  count: number;
  resetAt: number;
  violations: number;
}

interface BlockEntry {
  until: number;
  reason: string;
}

const MAX_MAP_SIZE = 5000;

const globalForSecurity = globalThis as unknown as {
  __aerosparkRateLimits?: Map<string, RateLimitEntry>;
  __aerosparkBlockedIps?: Map<string, BlockEntry>;
};

const rateLimitStore =
  globalForSecurity.__aerosparkRateLimits ??
  (globalForSecurity.__aerosparkRateLimits = new Map<string, RateLimitEntry>());

const blockedIpStore =
  globalForSecurity.__aerosparkBlockedIps ??
  (globalForSecurity.__aerosparkBlockedIps = new Map<string, BlockEntry>());

function pruneStore<T>(store: Map<string, T>, isExpired: (v: T) => boolean) {
  if (store.size <= MAX_MAP_SIZE) return;
  for (const [k, v] of store.entries()) {
    if (isExpired(v)) {
      store.delete(k);
    }
  }
  // If still oversized, evict oldest entries
  if (store.size > MAX_MAP_SIZE) {
    const excess = store.size - MAX_MAP_SIZE;
    let removed = 0;
    for (const k of store.keys()) {
      store.delete(k);
      removed++;
      if (removed >= excess) break;
    }
  }
}

function isLoopback(ip: string): boolean {
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

/**
 * Extracts the client's IP address from standard proxy headers.
 */
export function getClientIpFromHeaders(headers: Headers): string {
  const cfIp = headers.get("cf-connecting-ip");
  if (cfIp) return cfIp.trim();

  const realIp = headers.get("x-real-ip");
  if (realIp) return realIp.trim();

  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }

  return "unknown";
}

/**
 * Checks whether an IP is in the static BLOCKED_IPS env var or dynamic blocklist.
 */
export function isIpBlocked(ip: string): {
  blocked: boolean;
  retryAfterSec?: number;
  reason?: string;
} {
  if (!ip || ip === "unknown") return { blocked: false };

  const staticList = (process.env.BLOCKED_IPS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (staticList.includes(ip)) {
    return { blocked: true, retryAfterSec: 86400, reason: "Blocked IP" };
  }

  const entry = blockedIpStore.get(ip);
  if (!entry) return { blocked: false };

  const now = Date.now();
  if (entry.until <= now) {
    blockedIpStore.delete(ip);
    return { blocked: false };
  }

  return {
    blocked: true,
    retryAfterSec: Math.max(1, Math.ceil((entry.until - now) / 1000)),
    reason: entry.reason,
  };
}

/**
 * Temporarily blocks an IP address (e.g., after repeated abuse or honeypot trigger).
 */
export function blockIp(
  ip: string,
  durationMs: number = 60 * 60 * 1000,
  reason: string = "Automated abuse protection"
): void {
  if (!ip || ip === "unknown") return;
  if (process.env.NODE_ENV !== "production" && isLoopback(ip)) return;

  const now = Date.now();
  pruneStore(blockedIpStore, (v) => v.until <= now);
  blockedIpStore.set(ip, { until: now + durationMs, reason });
}

export interface RateLimitOptions {
  maxRequests: number;
  windowMs: number;
  /** Pass client IP to auto-block after repeated violations */
  ipToBlockOnAbuse?: string;
  /** Number of blocked requests in a window before IP is banned (default: 3) */
  abuseThreshold?: number;
  /** Ban duration in ms (default: 1 hour) */
  blockDurationMs?: number;
}

export function checkRateLimit(
  key: string,
  options: RateLimitOptions
): {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
  blocked: boolean;
} {
  const {
    maxRequests,
    windowMs,
    ipToBlockOnAbuse,
    abuseThreshold = 3,
    blockDurationMs = 60 * 60 * 1000,
  } = options;

  if (ipToBlockOnAbuse) {
    const ipStatus = isIpBlocked(ipToBlockOnAbuse);
    if (ipStatus.blocked) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: ipStatus.retryAfterSec ?? 3600,
        blocked: true,
      };
    }
  }

  const now = Date.now();
  pruneStore(rateLimitStore, (v) => v.resetAt <= now);

  let entry = rateLimitStore.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 1, resetAt: now + windowMs, violations: 0 };
    rateLimitStore.set(key, entry);
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - 1),
      retryAfterSec: 0,
      blocked: false,
    };
  }

  if (entry.count >= maxRequests) {
    entry.violations += 1;
    if (ipToBlockOnAbuse && entry.violations >= abuseThreshold) {
      blockIp(ipToBlockOnAbuse, blockDurationMs, "Repeated rate limit violations");
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.ceil(blockDurationMs / 1000),
        blocked: true,
      };
    }
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
      blocked: false,
    };
  }

  entry.count += 1;
  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - entry.count),
    retryAfterSec: 0,
    blocked: false,
  };
}

/**
 * Validates email format and prevents header injection or malformed addresses
 * that cause Gmail Mail Delivery Subsystem bounce-backs.
 */
export function isValidEmail(email: string): boolean {
  if (typeof email !== "string") return false;
  const trimmed = email.trim();
  if (trimmed.length < 5 || trimmed.length > 254) return false;
  if (/[\r\n\0\s]/.test(trimmed)) return false;

  const parts = trimmed.split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;

  if (!local || !domain || local.length > 64 || domain.length > 253) return false;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  if (domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) return false;

  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

/**
 * Strips CR/LF/NULL bytes to prevent email header injection and truncates.
 */
export function sanitizeHeaderValue(value: unknown, maxLen: number = 120): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\r\n\0]+/g, " ").trim().slice(0, maxLen);
}

/**
 * Escapes HTML special characters to prevent XSS / HTML injection in emails.
 */
export function escapeHtml(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
