import type { D1Database } from '@cloudflare/workers-types';
import { createDb, eq, verification } from '@ants/db';
import { generateSessionToken, sha256Hex } from './crypto';

export type AuthTokenPurpose = 'email_verify' | 'pwd_reset';

export interface IssuedVerificationToken {
  rawToken: string;
  expiresAtIso: string;
}

export interface ConsumedVerificationToken {
  userId: string;
  email: string;
}

interface StoredTokenPayload {
  userId: string;
  email: string;
  purpose: AuthTokenPurpose;
}

/**
 * Issues a single-use SHA-256 hashed verification or password-reset token
 * stored in D1 `verification` (never persisting the raw token in D1).
 */
export async function issueVerificationToken(
  d1: D1Database,
  options: {
    purpose: AuthTokenPurpose;
    userId: string;
    email: string;
    ttlSeconds: number;
  }
): Promise<IssuedVerificationToken> {
  const db = createDb(d1);
  const rawToken = generateSessionToken();
  const tokenHash = await sha256Hex(rawToken);
  const identifier = `${options.purpose}:${options.userId}`;
  const id = `vtok:${options.purpose}:${tokenHash}`;
  const nowDate = new Date();
  const expiresAt = new Date(nowDate.getTime() + options.ttlSeconds * 1000);

  const payload: StoredTokenPayload = {
    userId: options.userId,
    email: options.email.trim().toLowerCase(),
    purpose: options.purpose,
  };

  await db.batch([
    db.delete(verification).where(eq(verification.identifier, identifier)),
    db.insert(verification).values({
      id,
      identifier,
      value: JSON.stringify(payload),
      expiresAt,
      createdAt: nowDate,
      updatedAt: nowDate,
    }),
  ]);

  return {
    rawToken,
    expiresAtIso: expiresAt.toISOString(),
  };
}

/**
 * Looks up, immediately deletes (single-use), and validates a hashed token from D1 `verification`.
 */
export async function consumeVerificationToken(
  d1: D1Database,
  options: {
    purpose: AuthTokenPurpose;
    rawToken: string;
  }
): Promise<ConsumedVerificationToken | null> {
  const trimmed = options.rawToken.trim();
  if (!trimmed || trimmed.length < 16) {
    return null;
  }

  const db = createDb(d1);
  const tokenHash = await sha256Hex(trimmed);
  const id = `vtok:${options.purpose}:${tokenHash}`;

  const rows = await db
    .select()
    .from(verification)
    .where(eq(verification.id, id))
    .limit(1);

  const row = rows[0];
  if (!row) {
    return null;
  }

  await db.delete(verification).where(eq(verification.id, id));

  if (
    !row.identifier.startsWith(`${options.purpose}:`) ||
    row.expiresAt.getTime() <= Date.now()
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(row.value) as Partial<StoredTokenPayload>;
    if (
      parsed.purpose !== options.purpose ||
      typeof parsed.userId !== 'string' ||
      !parsed.userId ||
      typeof parsed.email !== 'string' ||
      !parsed.email
    ) {
      return null;
    }
    return {
      userId: parsed.userId,
      email: parsed.email,
    };
  } catch {
    return null;
  }
}
