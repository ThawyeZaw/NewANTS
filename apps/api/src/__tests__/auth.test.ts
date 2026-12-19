import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { D1Database } from '@cloudflare/workers-types';
import { describe, expect, it, vi } from 'vitest';
import {
  ApiErrorResponseSchema,
  AuthProvidersStatusDtoSchema,
  AuthSessionBundleSchema,
} from '@ants/shared-types';
import {
  ANTS_SSO_COOKIE_NAME,
  BETTER_AUTH_SESSION_COOKIE_NAME,
  OAUTH_STATE_COOKIE_NAME,
} from '../auth/cookies';
import { createApiApp, type ApiBindings } from '../index';

function normalizeSqliteParam(value: unknown): SQLInputValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'bigint') {
    return value;
  }
  if (value instanceof Date) return Math.floor(value.getTime() / 1000);
  if (ArrayBuffer.isView(value)) return value as NodeJS.ArrayBufferView;
  return JSON.stringify(value);
}

interface BoundStatement {
  runSync: () => Record<string, unknown>[];
  allSync: () => Record<string, unknown>[];
  returnsRows: () => boolean;
}

/**
 * In-memory SQLite shim implementing the Cloudflare `D1Database` contract
 * against the real `@ants/db` Drizzle SQL migration for deterministic API tests.
 */
function createInMemoryD1Database(): { d1: D1Database; sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');

  const candidatePaths = [
    path.resolve(process.cwd(), '../../packages/db/migrations/0000_romantic_marvex.sql'),
    path.resolve(process.cwd(), 'packages/db/migrations/0000_romantic_marvex.sql'),
  ];
  const migrationPath = candidatePaths.find((p) => fs.existsSync(p));
  if (!migrationPath) {
    throw new Error('Could not locate packages/db initial SQL migration.');
  }

  const migrationSql = fs.readFileSync(migrationPath, 'utf8');
  for (const chunk of migrationSql.split('--> statement-breakpoint')) {
    const stmtSql = chunk.trim();
    if (stmtSql) {
      sqlite.exec(stmtSql);
    }
  }

  const createStatement = (sqlText: string, boundParams: SQLInputValue[] = []) => {
    const returnsRows = () => /^\s*(SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(sqlText) || /\bRETURNING\b/i.test(sqlText);

    const runSync = (): Record<string, unknown>[] => {
      const prepared = sqlite.prepare(sqlText);
      if (returnsRows()) {
        return prepared.all(...boundParams) as Record<string, unknown>[];
      }
      prepared.run(...boundParams);
      return [];
    };

    const allSync = (): Record<string, unknown>[] => {
      const prepared = sqlite.prepare(sqlText);
      if (returnsRows()) {
        return prepared.all(...boundParams) as Record<string, unknown>[];
      }
      prepared.run(...boundParams);
      return [];
    };

    const rawSync = (): unknown[][] => {
      const prepared = sqlite.prepare(sqlText);
      if (returnsRows()) {
        prepared.setReturnArrays(true);
        return prepared.all(...boundParams) as unknown as unknown[][];
      }
      prepared.run(...boundParams);
      return [];
    };

    const statement = {
      _internal: { runSync, allSync, returnsRows } satisfies BoundStatement,
      bind(...params: unknown[]) {
        return createStatement(sqlText, params.map(normalizeSqliteParam));
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const rows = allSync();
        const firstRow = rows[0];
        if (!firstRow) return null;
        if (colName) {
          return (firstRow[colName] as T | undefined) ?? null;
        }
        return firstRow as T;
      },
      async run() {
        const results = runSync();
        return {
          success: true as const,
          results,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: results.length,
            rows_written: returnsRows() ? 0 : 1,
            last_row_id: 0,
            changed_db: !returnsRows(),
            changes: returnsRows() ? 0 : 1,
          },
        };
      },
      async all<T = Record<string, unknown>>() {
        const results = allSync() as T[];
        return {
          success: true as const,
          results,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: results.length,
            rows_written: 0,
            last_row_id: 0,
            changed_db: false,
            changes: 0,
          },
        };
      },
      async raw() {
        return rawSync();
      },
    };

    return statement;
  };

  const d1 = {
    prepare(query: string) {
      return createStatement(query);
    },
    async batch(statements: Array<{ _internal?: BoundStatement }>) {
      sqlite.exec('BEGIN IMMEDIATE;');
      try {
        const out = statements.map((stmt) => {
          const internal = stmt._internal;
          const results = internal ? internal.allSync() : [];
          return {
            success: true as const,
            results,
            meta: {
              duration: 0,
              size_after: 0,
              rows_read: results.length,
              rows_written: 1,
              last_row_id: 0,
              changed_db: true,
              changes: 1,
            },
          };
        });
        sqlite.exec('COMMIT;');
        return out;
      } catch (err) {
        sqlite.exec('ROLLBACK;');
        throw err;
      }
    },
    async exec(query: string) {
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;

  return { d1, sqlite };
}

function getSetCookies(headers: Headers): string[] {
  const headerWithGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headerWithGetSetCookie.getSetCookie === 'function') {
    return headerWithGetSetCookie.getSetCookie();
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

function buildCookieHeaderFromSetCookies(setCookies: string[]): string {
  return setCookies
    .map((line) => line.split(';')[0]?.trim() ?? '')
    .filter(Boolean)
    .join('; ');
}

function extractCookieValue(setCookies: string[], cookieName: string): string | null {
  const prefix = `${cookieName}=`;
  for (const header of setCookies) {
    const firstPart = header.split(';')[0]?.trim() ?? '';
    if (firstPart.startsWith(prefix)) {
      return firstPart.slice(prefix.length);
    }
  }
  return null;
}

describe('@ants/api — Better Auth Drizzle D1 & Cross-Subdomain SSO [THAW-1.5]', () => {
  it('signs up an IAL student, creates core auth rows, and auto-provisions all 4 baseline D1 rows', async () => {
    const { d1, sqlite } = createInMemoryD1Database();
    const api = createApiApp();
    const env: ApiBindings = {
      DB: d1,
      COOKIE_DOMAIN: 'localhost',
      BETTER_AUTH_SECRET: 'test-secret-for-ants-ecosystem-001',
    };

    const res = await api.request(
      'http://localhost:8787/api/auth/sign-up/email',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Vitest/1.0',
        },
        body: JSON.stringify({
          name: 'Aye Chan',
          email: 'ayechan@the-ants.org',
          password: 'StrongPassword123!',
          academicTrack: 'ial',
          rememberMe: true,
        }),
      },
      env
    );

    expect(res.status).toBe(201);
    const json = (await res.json()) as {
      ok: boolean;
      data: unknown;
    };
    expect(json.ok).toBe(true);
    const bundle = AuthSessionBundleSchema.parse(json.data);
    expect(bundle.user.email).toBe('ayechan@the-ants.org');
    expect(bundle.user.role).toBe('student');
    expect(bundle.user.roles).toEqual(['student']);
    expect(bundle.profile.preferredApp).toBe('study');
    expect(bundle.profile.isTutor).toBe(false);

    // Verify all D1 records were provisioned cleanly
    const userCount = sqlite
      .prepare('SELECT count(*) as c FROM user WHERE email = ?')
      .get('ayechan@the-ants.org') as { c: number };
    const profileRow = sqlite
      .prepare('SELECT username, preferred_app FROM profiles WHERE user_id = ?')
      .get(bundle.user.id) as { username: string; preferred_app: string };
    const studentProfile = sqlite
      .prepare('SELECT active_board_id, weekly_goal_minutes FROM student_profiles WHERE user_id = ?')
      .get(bundle.user.id) as { active_board_id: string; weekly_goal_minutes: number };
    const notifPrefs = sqlite
      .prepare('SELECT block_reminders, default_lead_minutes FROM notification_preferences WHERE user_id = ?')
      .get(bundle.user.id) as { block_reminders: number; default_lead_minutes: number };
    const streakRow = sqlite
      .prepare('SELECT current_streak_days, longest_streak_days FROM user_streaks WHERE user_id = ?')
      .get(bundle.user.id) as { current_streak_days: number; longest_streak_days: number };
    const tutorRows = sqlite
      .prepare('SELECT id FROM tutor_profiles WHERE user_id = ?')
      .all(bundle.user.id);

    expect(userCount.c).toBe(1);
    expect(profileRow.username).toBe('ayechan');
    expect(profileRow.preferred_app).toBe('study');
    expect(studentProfile.active_board_id).toBe('edexcel-ial');
    expect(studentProfile.weekly_goal_minutes).toBe(600);
    expect(notifPrefs.block_reminders).toBe(1);
    expect(notifPrefs.default_lead_minutes).toBe(10);
    expect(streakRow.current_streak_days).toBe(0);
    expect(streakRow.longest_streak_days).toBe(0);
    expect(tutorRows).toHaveLength(0);

    // Verify dual cookies in localhost mode (host-only, no Domain=.the-ants.org, no Secure)
    const setCookies = getSetCookies(res.headers);
    expect(setCookies).toHaveLength(2);
    const betterAuthCookie = setCookies.find((c) => c.startsWith(`${BETTER_AUTH_SESSION_COOKIE_NAME}=`));
    const bridgeCookie = setCookies.find((c) => c.startsWith(`${ANTS_SSO_COOKIE_NAME}=`));
    expect(betterAuthCookie).toContain('HttpOnly');
    expect(betterAuthCookie).toContain('SameSite=Lax');
    expect(betterAuthCookie).not.toContain('Domain=.the-ants.org');
    expect(betterAuthCookie).not.toContain('Secure');
    expect(bridgeCookie).toContain('SameSite=Lax');
    expect(bridgeCookie).not.toContain('HttpOnly');
  });

  it('auto-provisions tutor_profiles and assigns ["tutor", "student"] roles when academicTrack is tutor', async () => {
    const { d1, sqlite } = createInMemoryD1Database();
    const api = createApiApp();
    const env: ApiBindings = {
      DB: d1,
      COOKIE_DOMAIN: 'localhost',
      BETTER_AUTH_SECRET: 'test-secret-for-ants-ecosystem-002',
    };

    const res = await api.request(
      'http://localhost:8787/api/auth/sign-up/email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Ko Min Tutor',
          email: 'tutor@the-ants.org',
          password: 'TutorPassword99!',
          username: 'komintutor',
          academicTrack: 'tutor',
        }),
      },
      env
    );

    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: unknown };
    const bundle = AuthSessionBundleSchema.parse(body.data);
    expect(bundle.user.role).toBe('tutor');
    expect(bundle.user.roles).toEqual(['tutor', 'student']);
    expect(bundle.profile.isTutor).toBe(true);
    expect(bundle.profile.preferredApp).toBe('flow');

    const tutorProfile = sqlite
      .prepare('SELECT is_active, hourly_rate_label FROM tutor_profiles WHERE user_id = ?')
      .get(bundle.user.id) as { is_active: number; hourly_rate_label: string } | undefined;
    expect(tutorProfile).toBeDefined();
    expect(tutorProfile?.is_active).toBe(1);
    expect(tutorProfile?.hourly_rate_label).toBe('25,000 MMK / hr');
  });

  it('rejects duplicate email and duplicate username on sign-up', async () => {
    const { d1 } = createInMemoryD1Database();
    const api = createApiApp();
    const env: ApiBindings = {
      DB: d1,
      BETTER_AUTH_SECRET: 'test-secret-for-ants-ecosystem-003',
    };

    const firstRes = await api.request(
      'http://localhost:8787/api/auth/sign-up/email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Thaw Ye Zaw',
          email: 'thaw@the-ants.org',
          password: 'Password123!',
          username: 'thawyezaw',
        }),
      },
      env
    );
    expect(firstRes.status).toBe(201);

    const dupEmailRes = await api.request(
      'http://localhost:8787/api/auth/sign-up/email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Other User',
          email: 'thaw@the-ants.org',
          password: 'Password123!',
          username: 'other_user',
        }),
      },
      env
    );
    expect(dupEmailRes.status).toBe(409);
    const dupEmailErr = ApiErrorResponseSchema.parse(await dupEmailRes.json());
    expect(dupEmailErr.error.code).toBe('EMAIL_ALREADY_EXISTS');

    const dupUserRes = await api.request(
      'http://localhost:8787/api/auth/sign-up/email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Other User',
          email: 'other@the-ants.org',
          password: 'Password123!',
          username: 'thawyezaw',
        }),
      },
      env
    );
    expect(dupUserRes.status).toBe(409);
    const dupUserErr = ApiErrorResponseSchema.parse(await dupUserRes.json());
    expect(dupUserErr.error.code).toBe('USERNAME_TAKEN');
  });

  it('enforces strict email-only sign-in, rejects bad passwords & @username, and excludes /api/auth/demo', async () => {
    const { d1 } = createInMemoryD1Database();
    const api = createApiApp();
    const env: ApiBindings = {
      DB: d1,
      COOKIE_DOMAIN: 'localhost',
      BETTER_AUTH_SECRET: 'test-secret-for-ants-ecosystem-004',
    };

    await api.request(
      'http://localhost:8787/api/auth/sign-up/email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Zay Lynn',
          email: 'zay@the-ants.org',
          password: 'CorrectPassword1!',
          username: 'zaylynnhtet',
        }),
      },
      env
    );

    // Reject @username on strict email-only sign-in
    const handleRes = await api.request(
      'http://localhost:8787/api/auth/sign-in/email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: '@zaylynnhtet',
          password: 'CorrectPassword1!',
        }),
      },
      env
    );
    expect(handleRes.status).toBe(400);
    const handleErr = ApiErrorResponseSchema.parse(await handleRes.json());
    expect(handleErr.error.code).toBe('VALIDATION_ERROR');

    // Reject wrong password
    const wrongPassRes = await api.request(
      'http://localhost:8787/api/auth/sign-in/email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'zay@the-ants.org',
          password: 'WrongPassword!',
        }),
      },
      env
    );
    expect(wrongPassRes.status).toBe(401);
    const wrongPassErr = ApiErrorResponseSchema.parse(await wrongPassRes.json());
    expect(wrongPassErr.error.code).toBe('INVALID_CREDENTIALS');

    // Verify no /api/auth/demo route exists
    const demoRes = await api.request(
      'http://localhost:8787/api/auth/demo',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      env
    );
    expect(demoRes.status).toBe(404);

    // Succeed with valid email + password
    const signInRes = await api.request(
      'http://localhost:8787/api/auth/sign-in/email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'ZAY@the-ants.org',
          password: 'CorrectPassword1!',
          rememberMe: false,
        }),
      },
      env
    );
    expect(signInRes.status).toBe(200);
    const signInJson = (await signInRes.json()) as { data: unknown };
    const bundle = AuthSessionBundleSchema.parse(signInJson.data);
    expect(bundle.user.email).toBe('zay@the-ants.org');

    const cookies = getSetCookies(signInRes.headers);
    const betterAuthCookie = cookies.find((c) => c.startsWith(`${BETTER_AUTH_SESSION_COOKIE_NAME}=`));
    expect(betterAuthCookie).toContain('Max-Age=43200');
  });

  it('emits Domain=.the-ants.org Secure SSO cookies in production and resolves/clears sessions across subdomains', async () => {
    const { d1 } = createInMemoryD1Database();
    const api = createApiApp();
    const env: ApiBindings = {
      DB: d1,
      ENVIRONMENT: 'production',
      COOKIE_DOMAIN: '.the-ants.org',
      BETTER_AUTH_URL: 'https://api.the-ants.org',
      BETTER_AUTH_SECRET: 'prod-secret-key-min-32-characters-long',
    };

    const signUpRes = await api.request(
      'https://api.the-ants.org/api/auth/sign-up/email',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://study.the-ants.org',
        },
        body: JSON.stringify({
          name: 'Su Myat',
          email: 'sumyat@the-ants.org',
          password: 'ProductionPassword99!',
          academicTrack: 'igcse',
        }),
      },
      env
    );

    expect(signUpRes.status).toBe(201);
    expect(signUpRes.headers.get('access-control-allow-origin')).toBe('https://study.the-ants.org');
    expect(signUpRes.headers.get('access-control-allow-credentials')).toBe('true');

    const setCookies = getSetCookies(signUpRes.headers);
    expect(setCookies).toHaveLength(2);
    for (const header of setCookies) {
      expect(header).toContain('Domain=.the-ants.org');
      expect(header).toContain('Secure');
      expect(header).toContain('SameSite=Lax');
      expect(header).toContain('Max-Age=2592000');
    }

    // Verify ants_sso_session bridge cookie matches @ants/ui AntsSsoSessionState shape
    const rawBridge = extractCookieValue(setCookies, ANTS_SSO_COOKIE_NAME);
    expect(rawBridge).not.toBeNull();
    const parsedBridge = JSON.parse(decodeURIComponent(rawBridge ?? '')) as {
      version: number;
      status: string;
      username: string;
      user: { roles: string[]; curriculumLabel: string };
      customProfile: { preferredApp: string };
    };
    expect(parsedBridge.version).toBe(1);
    expect(parsedBridge.status).toBe('authenticated');
    expect(parsedBridge.username).toBe('sumyat');
    expect(parsedBridge.user.curriculumLabel).toBe('Cambridge IGCSE');
    expect(parsedBridge.customProfile.preferredApp).toBe('study');

    // Simulate flow.the-ants.org reading the active session via the .the-ants.org cookie
    const cookieHeader = buildCookieHeaderFromSetCookies(setCookies);
    const getSessionRes = await api.request(
      'https://api.the-ants.org/api/auth/get-session',
      {
        method: 'GET',
        headers: {
          Origin: 'https://flow.the-ants.org',
          Cookie: cookieHeader,
        },
      },
      env
    );
    expect(getSessionRes.status).toBe(200);
    expect(getSessionRes.headers.get('access-control-allow-origin')).toBe('https://flow.the-ants.org');
    const sessionBody = (await getSessionRes.json()) as { data: unknown };
    const verifiedBundle = AuthSessionBundleSchema.parse(sessionBody.data);
    expect(verifiedBundle.user.email).toBe('sumyat@the-ants.org');
    expect(verifiedBundle.profile.username).toBe('sumyat');

    // Sign out from org admin / any subdomain
    const signOutRes = await api.request(
      'https://api.the-ants.org/api/auth/sign-out',
      {
        method: 'POST',
        headers: {
          Origin: 'https://the-ants.org',
          Cookie: cookieHeader,
        },
      },
      env
    );
    expect(signOutRes.status).toBe(200);
    expect(signOutRes.headers.get('access-control-allow-origin')).toBe('https://the-ants.org');

    const clearedCookies = getSetCookies(signOutRes.headers);
    expect(clearedCookies).toHaveLength(2);
    for (const clearHeader of clearedCookies) {
      expect(clearHeader).toContain('Max-Age=0');
      expect(clearHeader).toContain('Domain=.the-ants.org');
    }

    // Confirm deleted session token no longer authenticates
    const afterSignOutRes = await api.request(
      'https://api.the-ants.org/api/auth/get-session',
      {
        method: 'GET',
        headers: {
          Cookie: cookieHeader,
        },
      },
      env
    );
    expect(afterSignOutRes.status).toBe(200);
    const afterBody = (await afterSignOutRes.json()) as {
      ok: boolean;
      data: unknown;
      user: unknown;
      session: unknown;
    };
    expect(afterBody.ok).toBe(true);
    expect(afterBody.data).toBeNull();
    expect(afterBody.user).toBeNull();
    expect(afterBody.session).toBeNull();
  });

  it('emits host-only Secure SameSite=None cookies on *.thawyezaw.workers.dev beta origins', async () => {
    const { d1 } = createInMemoryD1Database();
    const api = createApiApp();
    const env: ApiBindings = {
      DB: d1,
      ENVIRONMENT: 'beta',
      COOKIE_DOMAIN: '.the-ants.org',
      BETTER_AUTH_URL: 'https://ants-api.thawyezaw.workers.dev',
      BETTER_AUTH_SECRET: 'beta-secret-key-min-32-characters-long',
    };

    const res = await api.request(
      'https://ants-api.thawyezaw.workers.dev/api/auth/sign-up/email',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://ants-study.thawyezaw.workers.dev',
        },
        body: JSON.stringify({
          name: 'Beta Tester',
          email: 'beta@the-ants.org',
          password: 'BetaPassword123!',
          academicTrack: 'ial',
        }),
      },
      env
    );

    expect(res.status).toBe(201);
    expect(res.headers.get('access-control-allow-origin')).toBe(
      'https://ants-study.thawyezaw.workers.dev'
    );

    const setCookies = getSetCookies(res.headers);
    expect(setCookies).toHaveLength(2);
    for (const header of setCookies) {
      expect(header).toContain('Secure');
      expect(header).toContain('SameSite=None');
      expect(header).not.toContain('Domain=');
    }
  });

  it('returns 503 SERVICE_UNAVAILABLE cleanly if D1 DB binding is missing', async () => {
    const api = createApiApp();
    const res = await api.request('http://localhost:8787/api/auth/get-session', {}, {});
    expect(res.status).toBe(503);
    const err = ApiErrorResponseSchema.parse(await res.json());
    expect(err.error.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('fails closed with 503 AUTH_MISCONFIGURED when ENVIRONMENT is production and BETTER_AUTH_SECRET is missing', async () => {
    const { d1 } = createInMemoryD1Database();
    const api = createApiApp();
    const misconfiguredEnv: ApiBindings = {
      DB: d1,
      ENVIRONMENT: 'production',
      COOKIE_DOMAIN: '.the-ants.org',
    };

    const signUpRes = await api.request(
      'https://api.the-ants.org/api/auth/sign-up/email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Blocked Prod User',
          email: 'blocked@the-ants.org',
          password: 'StrongPassword123!',
          academicTrack: 'ial',
        }),
      },
      misconfiguredEnv
    );
    expect(signUpRes.status).toBe(503);
    expect(ApiErrorResponseSchema.parse(await signUpRes.json()).error.code).toBe(
      'AUTH_MISCONFIGURED'
    );

    const sessionRes = await api.request(
      'https://api.the-ants.org/api/auth/get-session',
      {},
      misconfiguredEnv
    );
    expect(sessionRes.status).toBe(503);
    expect(ApiErrorResponseSchema.parse(await sessionRes.json()).error.code).toBe(
      'AUTH_MISCONFIGURED'
    );
  });

  it('rate-limits brute-force sign-in and sign-up attempts with 429 + Retry-After and resets on sign-in success', async () => {
    const { d1 } = createInMemoryD1Database();
    const api = createApiApp();
    const env: ApiBindings = {
      DB: d1,
      ENVIRONMENT: 'production',
      COOKIE_DOMAIN: '.the-ants.org',
      BETTER_AUTH_SECRET: 'rate-limit-test-secret-32-chars-min',
    };

    // Create a user on IP 1.2.3.4
    const signupRes = await api.request(
      'https://api.the-ants.org/api/auth/sign-up/email',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'cf-connecting-ip': '1.2.3.4',
        },
        body: JSON.stringify({
          name: 'Rate Limited User',
          email: 'ratelimit@the-ants.org',
          password: 'ValidPassword123!',
          academicTrack: 'productivity',
        }),
      },
      env
    );
    expect(signupRes.status).toBe(201);

    // 10 failed sign-in attempts succeed in incrementing, 11th returns 429
    for (let i = 0; i < 10; i += 1) {
      const badRes = await api.request(
        'https://api.the-ants.org/api/auth/sign-in/email',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'cf-connecting-ip': '9.8.7.6',
          },
          body: JSON.stringify({
            email: 'ratelimit@the-ants.org',
            password: 'WrongPassword!',
          }),
        },
        env
      );
      expect(badRes.status).toBe(401);
    }

    const blockedSignIn = await api.request(
      'https://api.the-ants.org/api/auth/sign-in/email',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'cf-connecting-ip': '9.8.7.6',
        },
        body: JSON.stringify({
          email: 'ratelimit@the-ants.org',
          password: 'ValidPassword123!',
        }),
      },
      env
    );
    expect(blockedSignIn.status).toBe(429);
    expect(Number(blockedSignIn.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(ApiErrorResponseSchema.parse(await blockedSignIn.json()).error.code).toBe(
      'TOO_MANY_REQUESTS'
    );

    // Different IP can sign in cleanly (and clears its counter)
    const okSignIn = await api.request(
      'https://api.the-ants.org/api/auth/sign-in/email',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'cf-connecting-ip': '5.5.5.5',
        },
        body: JSON.stringify({
          email: 'ratelimit@the-ants.org',
          password: 'ValidPassword123!',
        }),
      },
      env
    );
    expect(okSignIn.status).toBe(200);

    // Sign-up limit: 5 per IP (1 already used above on 1.2.3.4) -> 4 more succeed, 6th returns 429
    for (let i = 0; i < 4; i += 1) {
      const extraSignup = await api.request(
        'https://api.the-ants.org/api/auth/sign-up/email',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'cf-connecting-ip': '1.2.3.4',
          },
          body: JSON.stringify({
            name: `Extra ${i}`,
            email: `extra_${i}@the-ants.org`,
            password: 'ValidPassword123!',
            academicTrack: 'productivity',
          }),
        },
        env
      );
      expect(extraSignup.status).toBe(201);
    }

    const blockedSignup = await api.request(
      'https://api.the-ants.org/api/auth/sign-up/email',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'cf-connecting-ip': '1.2.3.4',
        },
        body: JSON.stringify({
          name: 'Blocked 6th',
          email: 'extra_6@the-ants.org',
          password: 'ValidPassword123!',
          academicTrack: 'productivity',
        }),
      },
      env
    );
    expect(blockedSignup.status).toBe(429);
    expect(ApiErrorResponseSchema.parse(await blockedSignup.json()).error.code).toBe(
      'TOO_MANY_REQUESTS'
    );
  });
});

describe('@ants/api — Google OAuth 2.0 + PKCE + Cross-Subdomain SSO', () => {
  it('reports Google OAuth & Email Delivery status via GET /api/auth/providers and fails closed when secrets are unset', async () => {
    const { d1 } = createInMemoryD1Database();
    const api = createApiApp();

    const unconfiguredEnv: ApiBindings = {
      DB: d1,
      ENVIRONMENT: 'production',
      COOKIE_DOMAIN: '.the-ants.org',
      BETTER_AUTH_SECRET: 'prod-secret-key-at-least-32-chars!',
    };

    const providersOffRes = await api.request(
      'https://api.the-ants.org/api/auth/providers',
      {},
      unconfiguredEnv
    );
    expect(providersOffRes.status).toBe(200);
    const providersOffBody = (await providersOffRes.json()) as { ok: boolean; data: unknown };
    expect(providersOffBody.ok).toBe(true);
    expect(AuthProvidersStatusDtoSchema.parse(providersOffBody.data)).toEqual({
      emailPassword: true,
      google: { configured: false },
      emailDelivery: { configured: false },
    });

    // Browser navigation fails closed with a clean redirect back to Flow /login
    const browserStartRes = await api.request(
      'https://api.the-ants.org/api/auth/oauth/google/start?app=flow&redirect=%2Ftimetable',
      { headers: { Accept: 'text/html' } },
      unconfiguredEnv
    );
    expect(browserStartRes.status).toBe(302);
    expect(browserStartRes.headers.get('location')).toBe(
      'https://flow.the-ants.org/login?oauth_error=oauth_not_configured&redirect=https%3A%2F%2Fflow.the-ants.org%2Ftimetable'
    );

    // JSON client receives structured 503
    const jsonStartRes = await api.request(
      'https://api.the-ants.org/api/auth/oauth/google/start?app=study',
      { headers: { Accept: 'application/json' } },
      unconfiguredEnv
    );
    expect(jsonStartRes.status).toBe(503);
    expect(ApiErrorResponseSchema.parse(await jsonStartRes.json()).error.code).toBe(
      'OAUTH_NOT_CONFIGURED'
    );
  });

  it('completes Google OAuth PKCE flow for a new user, provisions D1 profile, sets .the-ants.org cookies, and blocks state replay', async () => {
    const { d1, sqlite } = createInMemoryD1Database();
    const api = createApiApp();
    const env: ApiBindings = {
      DB: d1,
      ENVIRONMENT: 'production',
      COOKIE_DOMAIN: '.the-ants.org',
      BETTER_AUTH_URL: 'https://api.the-ants.org',
      BETTER_AUTH_SECRET: 'prod-secret-key-at-least-32-chars!',
      GOOGLE_CLIENT_ID: 'google-client-id-123',
      GOOGLE_CLIENT_SECRET: 'google-client-secret-xyz',
    };

    const providersOnRes = await api.request('https://api.the-ants.org/api/auth/providers', {}, env);
    expect(providersOnRes.status).toBe(200);
    const providersOn = AuthProvidersStatusDtoSchema.parse(
      ((await providersOnRes.json()) as { data: unknown }).data
    );
    expect(providersOn.google.configured).toBe(true);

    // 1. Start OAuth flow (with untrusted redirect sanitized safely back to study origin)
    const startRes = await api.request(
      'https://api.the-ants.org/api/auth/oauth/google/start?app=study&redirect=%2Fcurriculum',
      { headers: { 'cf-connecting-ip': '10.0.0.1' } },
      env
    );
    expect(startRes.status).toBe(302);
    const authLocation = startRes.headers.get('location') ?? '';
    const authUrl = new URL(authLocation);
    expect(authUrl.origin).toBe('https://accounts.google.com');
    expect(authUrl.searchParams.get('client_id')).toBe('google-client-id-123');
    expect(authUrl.searchParams.get('redirect_uri')).toBe(
      'https://api.the-ants.org/api/auth/callback/google'
    );
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    const state = authUrl.searchParams.get('state') ?? '';
    expect(state.length).toBeGreaterThan(16);

    const startCookies = getSetCookies(startRes.headers);
    const stateCookieVal = extractCookieValue(startCookies, OAUTH_STATE_COOKIE_NAME);
    expect(stateCookieVal).toBeTruthy();

    // 2. Callback with mocked Google token + userinfo endpoints
    let capturedCodeVerifier: string | null = null;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://oauth2.googleapis.com/token') {
        const params = new URLSearchParams(String(init?.body ?? ''));
        capturedCodeVerifier = params.get('code_verifier');
        expect(params.get('code')).toBe('google-auth-code-001');
        expect(params.get('redirect_uri')).toBe(
          'https://api.the-ants.org/api/auth/callback/google'
        );
        return new Response(
          JSON.stringify({
            access_token: 'ya29.mock-access-token',
            refresh_token: '1//mock-refresh-token',
            id_token: 'mock-id-token',
            expires_in: 3600,
            scope: 'openid email profile',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return new Response(
          JSON.stringify({
            sub: 'google-sub-999',
            email: 'MiloScholar@gmail.com',
            email_verified: true,
            name: 'Milo Scholar',
            picture: 'https://lh3.googleusercontent.com/a/mock-avatar',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    try {
      const callbackRes = await api.request(
        `https://api.the-ants.org/api/auth/callback/google?code=google-auth-code-001&state=${encodeURIComponent(state)}`,
        {
          headers: {
            Cookie: `${OAUTH_STATE_COOKIE_NAME}=${stateCookieVal}`,
            'cf-connecting-ip': '10.0.0.1',
            'User-Agent': 'Vitest-OAuth/1.0',
          },
        },
        env
      );

      expect(callbackRes.status).toBe(302);
      expect(callbackRes.headers.get('location')).toBe('https://study.the-ants.org/curriculum');
      expect(capturedCodeVerifier).toBeTruthy();

      const callbackCookies = getSetCookies(callbackRes.headers);
      const clearedStateCookie = callbackCookies.find((line) =>
        line.startsWith(`${OAUTH_STATE_COOKIE_NAME}=`)
      );
      expect(clearedStateCookie).toContain('Max-Age=0');

      const sessionCookie = callbackCookies.find((line) =>
        line.startsWith(`${BETTER_AUTH_SESSION_COOKIE_NAME}=`)
      );
      const bridgeCookie = callbackCookies.find((line) =>
        line.startsWith(`${ANTS_SSO_COOKIE_NAME}=`)
      );
      expect(sessionCookie).toContain('Domain=.the-ants.org');
      expect(sessionCookie).toContain('HttpOnly');
      expect(sessionCookie).toContain('Secure');
      expect(bridgeCookie).toContain('Domain=.the-ants.org');

      // Verify D1 user, Google account, and profile rows
      const userRow = sqlite
        .prepare('SELECT id, email, email_verified, username FROM user WHERE email = ?')
        .get('miloscholar@gmail.com') as
        | { id: string; email: string; email_verified: number; username: string }
        | undefined;
      expect(userRow?.email_verified).toBe(1);
      expect(userRow?.username).toBe('miloscholar');

      const accountRow = sqlite
        .prepare('SELECT provider_id, account_id FROM account WHERE user_id = ?')
        .get(userRow!.id) as { provider_id: string; account_id: string } | undefined;
      expect(accountRow).toEqual({
        provider_id: 'google',
        account_id: 'google-sub-999',
      });

      // Verify session works across subdomains
      const cookieHeader = buildCookieHeaderFromSetCookies(
        callbackCookies.filter((line) => !line.startsWith(`${OAUTH_STATE_COOKIE_NAME}=`))
      );
      const sessionRes = await api.request(
        'https://api.the-ants.org/api/auth/get-session',
        { headers: { Cookie: cookieHeader } },
        env
      );
      expect(sessionRes.status).toBe(200);
      const bundle = AuthSessionBundleSchema.parse(
        ((await sessionRes.json()) as { data: unknown }).data
      );
      expect(bundle.user.emailVerified).toBe(true);
      expect(bundle.profile.preferredApp).toBe('study');

      // 3. Replaying the same state must fail with invalid_state
      const replayRes = await api.request(
        `https://api.the-ants.org/api/auth/callback/google?code=google-auth-code-001&state=${encodeURIComponent(state)}`,
        {
          headers: {
            Cookie: `${OAUTH_STATE_COOKIE_NAME}=${stateCookieVal}`,
            'cf-connecting-ip': '10.0.0.1',
          },
        },
        env
      );
      expect(replayRes.status).toBe(302);
      expect(replayRes.headers.get('location')).toContain('oauth_error=invalid_state');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('links verified-email Google login to an existing password user without clobbering credential password, and rejects unverified emails / evil redirects / CSRF mismatches', async () => {
    const { d1, sqlite } = createInMemoryD1Database();
    const api = createApiApp();
    const env: ApiBindings = {
      DB: d1,
      COOKIE_DOMAIN: 'localhost',
      BETTER_AUTH_SECRET: 'test-secret-for-ants-ecosystem-001',
      GOOGLE_CLIENT_ID: 'google-client-id-local',
      GOOGLE_CLIENT_SECRET: 'google-client-secret-local',
    };

    // Create existing email/password user first
    const signUpRes = await api.request(
      'http://localhost:8787/api/auth/sign-up/email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Thorin',
          email: 'thorin@the-ants.org',
          password: 'OriginalPassword123!',
          academicTrack: 'ial',
          rememberMe: true,
        }),
      },
      env
    );
    expect(signUpRes.status).toBe(201);
    const existingBundle = AuthSessionBundleSchema.parse(
      ((await signUpRes.json()) as { data: unknown }).data
    );
    expect(existingBundle.user.emailVerified).toBe(false);

    // Start Google OAuth with an untrusted external redirect (must sanitize back to localhost:3002/)
    const startRes = await api.request(
      'http://localhost:8787/api/auth/oauth/google/start?app=flow&redirect=https%3A%2F%2Fevil.example.com%2Fphish',
      {},
      env
    );
    expect(startRes.status).toBe(302);
    const authUrl = new URL(startRes.headers.get('location') ?? '');
    const state = authUrl.searchParams.get('state') ?? '';
    const stateCookieVal = extractCookieValue(getSetCookies(startRes.headers), OAUTH_STATE_COOKIE_NAME);

    // CSRF mismatch check (wrong cookie)
    const csrfMismatchRes = await api.request(
      `http://localhost:8787/api/auth/callback/google?code=abc&state=${encodeURIComponent(state)}&app=flow`,
      { headers: { Cookie: `${OAUTH_STATE_COOKIE_NAME}=forged.cookie` } },
      env
    );
    expect(csrfMismatchRes.status).toBe(302);
    expect(csrfMismatchRes.headers.get('location')).toBe(
      'http://localhost:3002/login?oauth_error=invalid_state'
    );

    // Start a fresh valid state for linking test
    const start2 = await api.request(
      'http://localhost:8787/api/auth/oauth/google/start?app=flow&redirect=https%3A%2F%2Fevil.example.com%2Fphish',
      {},
      env
    );
    const state2 = new URL(start2.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const stateCookie2 = extractCookieValue(getSetCookies(start2.headers), OAUTH_STATE_COOKIE_NAME);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok-link-1', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          sub: 'google-sub-thorin',
          email: 'thorin@the-ants.org',
          email_verified: true,
          name: 'Thorin',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    try {
      const linkCallback = await api.request(
        `http://localhost:8787/api/auth/callback/google?code=code-link&state=${encodeURIComponent(state2)}`,
        { headers: { Cookie: `${OAUTH_STATE_COOKIE_NAME}=${stateCookie2}` } },
        env
      );
      expect(linkCallback.status).toBe(302);
      // Untrusted redirect sanitized to Flow origin root
      expect(linkCallback.headers.get('location')).toBe('http://localhost:3002/');

      const accounts = sqlite
        .prepare('SELECT provider_id FROM account WHERE user_id = ? ORDER BY provider_id ASC')
        .all(existingBundle.user.id) as Array<{ provider_id: string }>;
      expect(accounts.map((a) => a.provider_id)).toEqual(['credential', 'google']);

      // Original email/password sign-in still works!
      const passwordSignIn = await api.request(
        'http://localhost:8787/api/auth/sign-in/email',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'thorin@the-ants.org',
            password: 'OriginalPassword123!',
          }),
        },
        env
      );
      expect(passwordSignIn.status).toBe(200);
      const signedInBundle = AuthSessionBundleSchema.parse(
        ((await passwordSignIn.json()) as { data: unknown }).data
      );
      expect(signedInBundle.user.id).toBe(existingBundle.user.id);
      expect(signedInBundle.user.emailVerified).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
    expect(stateCookieVal).toBeTruthy();

    // Unverified Google email must be rejected
    const start3 = await api.request(
      'http://localhost:8787/api/auth/oauth/google/start?app=study',
      {},
      env
    );
    const state3 = new URL(start3.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const stateCookie3 = extractCookieValue(getSetCookies(start3.headers), OAUTH_STATE_COOKIE_NAME);

    const fetchUnverified = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok-unverified' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          sub: 'google-sub-unverified',
          email: 'unverified@gmail.com',
          email_verified: false,
          name: 'Unverified',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    try {
      const unverifiedRes = await api.request(
        `http://localhost:8787/api/auth/callback/google?code=code-u&state=${encodeURIComponent(state3)}`,
        { headers: { Cookie: `${OAUTH_STATE_COOKIE_NAME}=${stateCookie3}` } },
        env
      );
      expect(unverifiedRes.status).toBe(302);
      expect(unverifiedRes.headers.get('location')).toBe(
        'http://localhost:3001/login?oauth_error=email_unverified'
      );
    } finally {
      fetchUnverified.mockRestore();
    }
  });
});

describe('@ants/api — Email Verification & Password Reset (Cloudflare Email Binding)', () => {
  it('issues hashed verification tokens, dispatches Cloudflare Email binding, verifies email once, and enforces prod fail-closed check', async () => {
    const { d1, sqlite } = createInMemoryD1Database();
    const api = createApiApp();
    const sentMessages: Array<{
      to: unknown;
      subject: string;
      text?: string;
      html?: string;
    }> = [];

    const envWithEmail: ApiBindings = {
      DB: d1,
      ENVIRONMENT: 'production',
      COOKIE_DOMAIN: '.the-ants.org',
      BETTER_AUTH_SECRET: 'prod-secret-key-at-least-32-chars!',
      EMAIL_FROM: 'no-reply@the-ants.org',
      EMAIL: {
        async send(message) {
          sentMessages.push({
            to: message.to,
            subject: message.subject,
            text: message.text,
            html: message.html,
          });
          return { messageId: 'cf-msg-001' };
        },
      },
    };

    // Guest cannot send verification email
    const guestSend = await api.request(
      'https://api.the-ants.org/api/auth/send-verification-email',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      envWithEmail
    );
    expect(guestSend.status).toBe(401);

    // Sign up auto-sends verification email when env.EMAIL is configured
    const signUpRes = await api.request(
      'https://api.the-ants.org/api/auth/sign-up/email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Verify Scholar',
          email: 'verify@the-ants.org',
          password: 'InitialPassword123!',
          academicTrack: 'ial',
          rememberMe: true,
        }),
      },
      envWithEmail
    );
    expect(signUpRes.status).toBe(201);
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]?.to).toBe('verify@the-ants.org');
    expect(sentMessages[0]?.html).toContain('Verify Email Address');

    const cookieHeader = buildCookieHeaderFromSetCookies(getSetCookies(signUpRes.headers));

    // Explicit resend sends a fresh token and supersedes the old one
    const resendRes = await api.request(
      'https://api.the-ants.org/api/auth/send-verification-email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
        body: JSON.stringify({ app: 'flow' }),
      },
      envWithEmail
    );
    expect(resendRes.status).toBe(200);
    expect(sentMessages).toHaveLength(2);

    const emailText = sentMessages[1]?.text ?? '';
    const match = /https:\/\/flow\.the-ants\.org\/verify-email\?token=([^\s]+)/.exec(emailText);
    const rawToken = decodeURIComponent(match?.[1] ?? '');
    expect(rawToken.length).toBeGreaterThan(16);

    // Ensure raw token is NEVER stored in D1 verification table
    const verificationRows = sqlite
      .prepare("SELECT id, identifier, value FROM verification WHERE identifier LIKE 'email_verify:%'")
      .all() as Array<{ id: string; identifier: string; value: string }>;
    expect(verificationRows).toHaveLength(1);
    expect(verificationRows[0]?.id).toMatch(/^vtok:email_verify:[0-9a-f]{64}$/);
    expect(verificationRows[0]?.id).not.toContain(rawToken);
    expect(verificationRows[0]?.value).not.toContain(rawToken);

    // Verify email marks emailVerified=true
    const verifyRes = await api.request(
      'https://api.the-ants.org/api/auth/verify-email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: rawToken }),
      },
      envWithEmail
    );
    expect(verifyRes.status).toBe(200);
    const verifyBody = (await verifyRes.json()) as {
      ok: boolean;
      data: { verified: boolean; email: string };
    };
    expect(verifyBody.data).toEqual({ verified: true, email: 'verify@the-ants.org' });

    // Session now reflects emailVerified=true
    const sessionAfter = await api.request(
      'https://api.the-ants.org/api/auth/get-session',
      { headers: { Cookie: cookieHeader } },
      envWithEmail
    );
    const bundleAfter = AuthSessionBundleSchema.parse(
      ((await sessionAfter.json()) as { data: unknown }).data
    );
    expect(bundleAfter.user.emailVerified).toBe(true);

    // Reusing the token must fail (single-use)
    const reuseRes = await api.request(
      'https://api.the-ants.org/api/auth/verify-email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: rawToken }),
      },
      envWithEmail
    );
    expect(reuseRes.status).toBe(400);
    expect(ApiErrorResponseSchema.parse(await reuseRes.json()).error.code).toBe(
      'INVALID_OR_EXPIRED_TOKEN'
    );

    // Already verified returns alreadyVerified: true without sending
    const alreadyRes = await api.request(
      'https://api.the-ants.org/api/auth/send-verification-email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
        body: JSON.stringify({ app: 'study' }),
      },
      envWithEmail
    );
    expect(alreadyRes.status).toBe(200);
    expect(((await alreadyRes.json()) as { data: { alreadyVerified: boolean } }).data.alreadyVerified).toBe(
      true
    );

    // Production without env.EMAIL fails closed for forgot-password with 503
    const prodNoEmailRes = await api.request(
      'https://api.the-ants.org/api/auth/forgot-password',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'verify@the-ants.org', app: 'study' }),
      },
      {
        DB: d1,
        ENVIRONMENT: 'production',
        BETTER_AUTH_SECRET: 'prod-secret-key-at-least-32-chars!',
      }
    );
    expect(prodNoEmailRes.status).toBe(503);
    expect(ApiErrorResponseSchema.parse(await prodNoEmailRes.json()).error.code).toBe(
      'EMAIL_NOT_CONFIGURED'
    );
  });

  it('handles forgot-password anti-enumeration, rate limiting, password reset, session revocation, and OAuth-only credential creation', async () => {
    const { d1 } = createInMemoryD1Database();
    const api = createApiApp();
    const sentEmails: Array<{ to: unknown; subject: string; text?: string; html?: string }> = [];

    const env: ApiBindings = {
      DB: d1,
      COOKIE_DOMAIN: 'localhost',
      BETTER_AUTH_SECRET: 'test-secret-for-ants-ecosystem-001',
      EMAIL: {
        async send(message) {
          sentEmails.push({
            to: message.to,
            subject: message.subject,
            text: message.text,
            html: message.html,
          });
          return { messageId: 'cf-msg-reset' };
        },
      },
    };

    // 1. Register user & obtain active session
    const signUpRes = await api.request(
      'http://localhost:8787/api/auth/sign-up/email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Reset User',
          email: 'resetme@the-ants.org',
          password: 'OldPassword123!',
          academicTrack: 'productivity',
          rememberMe: true,
        }),
      },
      env
    );
    expect(signUpRes.status).toBe(201);
    const oldSessionCookie = buildCookieHeaderFromSetCookies(getSetCookies(signUpRes.headers));
    sentEmails.length = 0; // clear signup verification email

    // 2. Anti-enumeration: unknown email returns 200 without sending email
    const unknownForgot = await api.request(
      'http://localhost:8787/api/auth/forgot-password',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '7.7.7.7' },
        body: JSON.stringify({ email: 'nobody@the-ants.org', app: 'flow' }),
      },
      env
    );
    expect(unknownForgot.status).toBe(200);
    expect(sentEmails).toHaveLength(0);

    // 3. Known email sends reset link
    const knownForgot = await api.request(
      'http://localhost:8787/api/auth/forgot-password',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '8.8.8.8' },
        body: JSON.stringify({ email: 'resetme@the-ants.org', app: 'flow' }),
      },
      env
    );
    expect(knownForgot.status).toBe(200);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]?.html).toContain('Reset Password');

    const resetMatch = /http:\/\/localhost:3002\/reset-password\?token=([^\s]+)/.exec(
      sentEmails[0]?.text ?? ''
    );
    const resetToken = decodeURIComponent(resetMatch?.[1] ?? '');
    expect(resetToken.length).toBeGreaterThan(16);

    // 4. Reset password succeeds, revokes old session, updates password & rejects token reuse
    const resetRes = await api.request(
      'http://localhost:8787/api/auth/reset-password',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '8.8.8.8' },
        body: JSON.stringify({ token: resetToken, password: 'BrandNewPassword456!' }),
      },
      env
    );
    expect(resetRes.status).toBe(200);

    const oldSessionCheck = await api.request(
      'http://localhost:8787/api/auth/get-session',
      { headers: { Cookie: oldSessionCookie } },
      env
    );
    const oldSessionJson = (await oldSessionCheck.json()) as { data: unknown };
    expect(oldSessionJson.data).toBeNull();

    // Old password rejected, new password accepted
    const oldPassLogin = await api.request(
      'http://localhost:8787/api/auth/sign-in/email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'resetme@the-ants.org', password: 'OldPassword123!' }),
      },
      env
    );
    expect(oldPassLogin.status).toBe(401);

    const newPassLogin = await api.request(
      'http://localhost:8787/api/auth/sign-in/email',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'resetme@the-ants.org', password: 'BrandNewPassword456!' }),
      },
      env
    );
    expect(newPassLogin.status).toBe(200);

    // Token reuse rejected
    const reuseReset = await api.request(
      'http://localhost:8787/api/auth/reset-password',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: resetToken, password: 'AnotherPassword789!' }),
      },
      env
    );
    expect(reuseReset.status).toBe(400);

    // 5. Rate limit after 5 forgot-password attempts on same IP + email
    for (let i = 0; i < 4; i += 1) {
      const r = await api.request(
        'http://localhost:8787/api/auth/forgot-password',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '8.8.8.8' },
          body: JSON.stringify({ email: 'resetme@the-ants.org', app: 'study' }),
        },
        env
      );
      expect(r.status).toBe(200);
    }
    const rateLimitedForgot = await api.request(
      'http://localhost:8787/api/auth/forgot-password',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '8.8.8.8' },
        body: JSON.stringify({ email: 'resetme@the-ants.org', app: 'study' }),
      },
      env
    );
    expect(rateLimitedForgot.status).toBe(429);
    expect(ApiErrorResponseSchema.parse(await rateLimitedForgot.json()).error.code).toBe(
      'TOO_MANY_REQUESTS'
    );
  });
});
