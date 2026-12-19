import type { D1Database } from '@cloudflare/workers-types';
import { createDb, eq, verification } from '@ants/db';

export interface AuthRateLimitOptions {
  action:
    | 'sign_in'
    | 'sign_in_ip'
    | 'sign_up'
    | 'oauth_google_start'
    | 'oauth_google_callback'
    | 'email_verify_send'
    | 'email_verify_confirm'
    | 'password_reset'
    | 'password_reset_ip'
    | 'password_reset_confirm';
  key: string;
  maxAttempts: number;
  windowSeconds: number;
  nowMs?: number;
}

export interface AuthRateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

const textEncoder = new TextEncoder();

async function hashRateLimitKey(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(raw));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 16; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

async function buildRateLimitRecordId(action: string, key: string): Promise<string> {
  const digest = await hashRateLimitKey(`${action}:${key}`);
  return `rl:${action}:${digest}`;
}

/**
 * Persistent D1 fixed-window rate limiter backed by the `verification` table.
 * Hashes keys with SHA-256 so raw client IPs and emails are never stored in plaintext.
 */
export async function checkAndIncrementAuthRateLimit(
  d1: D1Database,
  options: AuthRateLimitOptions
): Promise<AuthRateLimitResult> {
  if (typeof d1.prepare !== 'function') {
    return { allowed: true, remaining: options.maxAttempts, retryAfterSeconds: 0 };
  }

  const nowMs = options.nowMs ?? Date.now();
  const nowDate = new Date(nowMs);
  const windowEndMs = nowMs + options.windowSeconds * 1000;
  const db = createDb(d1);
  const id = await buildRateLimitRecordId(options.action, options.key);
  const identifier = `rate_limit:${options.action}`;

  const existingRows = await db
    .select()
    .from(verification)
    .where(eq(verification.id, id))
    .limit(1);

  const existing = existingRows[0];
  if (!existing || existing.expiresAt.getTime() <= nowMs) {
    if (existing) {
      await db
        .update(verification)
        .set({
          identifier,
          value: '1',
          expiresAt: new Date(windowEndMs),
          updatedAt: nowDate,
        })
        .where(eq(verification.id, id));
    } else {
      await db.insert(verification).values({
        id,
        identifier,
        value: '1',
        expiresAt: new Date(windowEndMs),
        createdAt: nowDate,
        updatedAt: nowDate,
      });
    }

    return {
      allowed: true,
      remaining: Math.max(0, options.maxAttempts - 1),
      retryAfterSeconds: 0,
    };
  }

  const currentCount = Number.parseInt(existing.value, 10) || 0;
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((existing.expiresAt.getTime() - nowMs) / 1000)
  );

  if (currentCount >= options.maxAttempts) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds,
    };
  }

  const nextCount = currentCount + 1;
  await db
    .update(verification)
    .set({
      value: String(nextCount),
      updatedAt: nowDate,
    })
    .where(eq(verification.id, id));

  return {
    allowed: true,
    remaining: Math.max(0, options.maxAttempts - nextCount),
    retryAfterSeconds: 0,
  };
}

/**
 * Clears a rate-limit counter (e.g., on successful sign-in).
 */
export async function clearAuthRateLimit(
  d1: D1Database,
  options: Pick<AuthRateLimitOptions, 'action' | 'key'>
): Promise<void> {
  if (typeof d1.prepare !== 'function') return;
  const db = createDb(d1);
  const id = await buildRateLimitRecordId(options.action, options.key);
  await db.delete(verification).where(eq(verification.id, id));
}
