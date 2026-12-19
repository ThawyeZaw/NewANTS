import type { D1Database } from '@cloudflare/workers-types';
import {
  account,
  and,
  createDb,
  eq,
  notificationPreferences,
  profiles,
  session,
  studentProfiles,
  user,
  userStreaks,
  verification,
} from '@ants/db';
import {
  ECOSYSTEM_APPS,
  isAllowedCorsOrigin,
  serializeRolesJson,
  type AuthSessionDto,
  type AuthUserDto,
} from '@ants/shared-types';
import type { ApiBindings } from '../types';
import { SESSION_TTL_REMEMBER_SECONDS } from './cookies';
import {
  generateEntityId,
  generatePkcePair,
  generateSessionToken,
  sha256Hex,
} from './crypto';
import {
  AuthServiceError,
  TRACK_PRESETS,
  loadOrProvisionProfileSummary,
  mapUserDto,
  resolveUniqueUsername,
  type AuthMutationResult,
  type RequestClientMeta,
} from './service';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const OAUTH_STATE_TTL_SECONDS = 600;
const OAUTH_STATE_IDENTIFIER = 'oauth_google_state';
const AUTH_LOOP_PATHS = new Set(['/login', '/signup', '/reset-password', '/verify-email']);

export type OAuthClientApp = 'flow' | 'study';

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface StoredGoogleOAuthState {
  codeVerifier: string;
  app: OAuthClientApp;
  redirectTo: string;
  loginReturnUrl: string;
  redirectUri: string;
}

export interface GoogleUserProfile {
  sub: string;
  email: string;
  emailVerified: true;
  name: string;
  picture: string | null;
  accessToken: string;
  refreshToken: string | null;
  idToken: string | null;
  expiresIn: number | null;
  scope: string | null;
}

export function normalizeOAuthApp(rawApp: string | null | undefined): OAuthClientApp {
  return rawApp?.trim().toLowerCase() === 'flow' ? 'flow' : 'study';
}

export function resolveGoogleOAuthConfig(
  env: ApiBindings | undefined,
  requestUrl: string
): GoogleOAuthConfig | null {
  const clientId = env?.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env?.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return null;
  }
  return {
    clientId,
    clientSecret,
    redirectUri: resolveGoogleRedirectUri(env, requestUrl),
  };
}

/**
 * Resolves the canonical Google OAuth callback URI:
 * - Explicit `GOOGLE_OAUTH_REDIRECT_URI` if provided
 * - Request origin for localhost/127.0.0.1 dev (`http://localhost:8787/api/auth/callback/google`)
 * - `BETTER_AUTH_URL` (`https://api.the-ants.org/api/auth/callback/google`) in production
 */
export function resolveGoogleRedirectUri(
  env: ApiBindings | undefined,
  requestUrl: string
): string {
  const explicit = env?.GOOGLE_OAUTH_REDIRECT_URI?.trim();
  if (explicit) {
    return explicit.replace(/\/+$/, '');
  }

  let parsedReq: URL | null = null;
  try {
    parsedReq = new URL(requestUrl);
  } catch {
    parsedReq = null;
  }

  if (parsedReq) {
    const host = parsedReq.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1') {
      return `${parsedReq.origin}/api/auth/callback/google`;
    }
  }

  const betterAuthUrl = env?.BETTER_AUTH_URL?.trim();
  if (betterAuthUrl) {
    return `${betterAuthUrl.replace(/\/+$/, '')}/api/auth/callback/google`;
  }

  if (parsedReq) {
    return `${parsedReq.origin}/api/auth/callback/google`;
  }

  return 'https://api.the-ants.org/api/auth/callback/google';
}

export function resolveAppOriginForAuth(app: OAuthClientApp, requestUrl: string): string {
  let host = '';
  try {
    host = new URL(requestUrl).hostname.toLowerCase();
  } catch {
    host = '';
  }

  if (host === 'localhost' || host === '127.0.0.1') {
    return ECOSYSTEM_APPS[app].localUrl;
  }
  if (host.endsWith('.thawyezaw.workers.dev')) {
    return app === 'flow'
      ? 'https://ants-flow.thawyezaw.workers.dev'
      : 'https://ants-study.thawyezaw.workers.dev';
  }
  return ECOSYSTEM_APPS[app].prodUrl;
}

export function buildLoginErrorReturnUrl(options: {
  app: OAuthClientApp;
  requestUrl: string;
  oauthError: string;
  rawRedirect?: string | null;
}): string {
  const appOrigin = resolveAppOriginForAuth(options.app, options.requestUrl);
  const url = new URL('/login', appOrigin);
  url.searchParams.set('oauth_error', options.oauthError);

  const sanitizedRedirect = sanitizeOAuthRedirectTarget(
    options.rawRedirect,
    options.app,
    options.requestUrl
  );
  const defaultTarget = `${appOrigin}/`;
  if (sanitizedRedirect && sanitizedRedirect !== defaultTarget) {
    url.searchParams.set('redirect', sanitizedRedirect);
  }
  return url.toString();
}

function isAuthLoopPath(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '').toLowerCase() || '/';
  return AUTH_LOOP_PATHS.has(normalized);
}

/**
 * Validates and resolves `?redirect=` into a full safe ecosystem URL for OAuth return redirects.
 */
export function sanitizeOAuthRedirectTarget(
  rawRedirect: string | null | undefined,
  app: OAuthClientApp,
  requestUrl: string
): string {
  const appOrigin = resolveAppOriginForAuth(app, requestUrl);
  const fallback = `${appOrigin}/`;

  if (!rawRedirect) {
    return fallback;
  }

  const trimmed = rawRedirect.trim();
  // eslint-disable-next-line no-control-regex
  if (!trimmed || /[\x00-\x1f]/.test(trimmed)) {
    return fallback;
  }

  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
      return fallback;
    }
    try {
      const parsed = new URL(trimmed, appOrigin);
      if (isAuthLoopPath(parsed.pathname)) {
        return fallback;
      }
      return parsed.toString();
    } catch {
      return fallback;
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return fallback;
    }
    if (!isAllowedCorsOrigin(parsed.origin)) {
      return fallback;
    }
    if (isAuthLoopPath(parsed.pathname)) {
      return fallback;
    }
    return parsed.toString();
  } catch {
    return fallback;
  }
}

/**
 * Creates a single-use CSRF state & PKCE verifier stored in D1 `verification`
 * and returns the Google OAuth 2.0 authorization URL.
 */
export async function createGoogleOAuthAuthorization(
  d1: D1Database,
  options: {
    app: OAuthClientApp;
    rawRedirect?: string | null;
    clientId: string;
    redirectUri: string;
    requestUrl: string;
  }
): Promise<{ state: string; authorizationUrl: string; loginReturnUrl: string }> {
  const db = createDb(d1);
  const state = generateSessionToken();
  const stateHash = await sha256Hex(state);
  const { codeVerifier, codeChallenge } = await generatePkcePair();

  const redirectTo = sanitizeOAuthRedirectTarget(
    options.rawRedirect,
    options.app,
    options.requestUrl
  );
  const appOrigin = resolveAppOriginForAuth(options.app, options.requestUrl);
  const loginReturnUrl = new URL('/login', appOrigin).toString();

  const payload: StoredGoogleOAuthState = {
    codeVerifier,
    app: options.app,
    redirectTo,
    loginReturnUrl,
    redirectUri: options.redirectUri,
  };

  const nowDate = new Date();
  const expiresAt = new Date(nowDate.getTime() + OAUTH_STATE_TTL_SECONDS * 1000);

  await db.insert(verification).values({
    id: `oauth_state:${stateHash}`,
    identifier: OAUTH_STATE_IDENTIFIER,
    value: JSON.stringify(payload),
    expiresAt,
    createdAt: nowDate,
    updatedAt: nowDate,
  });

  const authUrl = new URL(GOOGLE_AUTH_URL);
  authUrl.searchParams.set('client_id', options.clientId);
  authUrl.searchParams.set('redirect_uri', options.redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', 'openid email profile');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('prompt', 'select_account');

  return {
    state,
    authorizationUrl: authUrl.toString(),
    loginReturnUrl,
  };
}

/**
 * Atomically looks up and deletes a Google OAuth CSRF state row from D1.
 */
export async function consumeGoogleOAuthState(
  d1: D1Database,
  state: string
): Promise<StoredGoogleOAuthState | null> {
  if (!state) return null;
  const db = createDb(d1);
  const stateHash = await sha256Hex(state);
  const id = `oauth_state:${stateHash}`;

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

  if (row.identifier !== OAUTH_STATE_IDENTIFIER || row.expiresAt.getTime() <= Date.now()) {
    return null;
  }

  try {
    const parsed = JSON.parse(row.value) as Partial<StoredGoogleOAuthState>;
    if (
      typeof parsed.codeVerifier !== 'string' ||
      !parsed.codeVerifier ||
      (parsed.app !== 'flow' && parsed.app !== 'study') ||
      typeof parsed.redirectTo !== 'string' ||
      typeof parsed.loginReturnUrl !== 'string' ||
      typeof parsed.redirectUri !== 'string'
    ) {
      return null;
    }
    return parsed as StoredGoogleOAuthState;
  } catch {
    return null;
  }
}

/**
 * Exchanges the authorization code + PKCE verifier with Google and retrieves verified userinfo.
 */
export async function exchangeGoogleCodeForProfile(options: {
  code: string;
  codeVerifier: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetchImpl?: typeof fetch;
}): Promise<GoogleUserProfile> {
  const fetcher = options.fetchImpl ?? fetch;

  const tokenBody = new URLSearchParams({
    code: options.code,
    client_id: options.clientId,
    client_secret: options.clientSecret,
    redirect_uri: options.redirectUri,
    grant_type: 'authorization_code',
    code_verifier: options.codeVerifier,
  });

  const tokenResponse = await fetcher(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: tokenBody.toString(),
  });

  if (!tokenResponse.ok) {
    throw new AuthServiceError(
      401,
      'OAUTH_TOKEN_EXCHANGE_FAILED',
      'Unable to exchange Google authorization code.'
    );
  }

  const tokenJson = (await tokenResponse.json()) as {
    access_token?: unknown;
    refresh_token?: unknown;
    id_token?: unknown;
    expires_in?: unknown;
    scope?: unknown;
  };

  const accessToken =
    typeof tokenJson.access_token === 'string' && tokenJson.access_token.trim().length > 0
      ? tokenJson.access_token.trim()
      : null;

  if (!accessToken) {
    throw new AuthServiceError(
      401,
      'OAUTH_TOKEN_EXCHANGE_FAILED',
      'Google did not return a valid access token.'
    );
  }

  const userinfoResponse = await fetcher(GOOGLE_USERINFO_URL, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });

  if (!userinfoResponse.ok) {
    throw new AuthServiceError(
      401,
      'OAUTH_USERINFO_FAILED',
      'Unable to fetch Google account profile.'
    );
  }

  const profileJson = (await userinfoResponse.json()) as {
    sub?: unknown;
    email?: unknown;
    email_verified?: unknown;
    name?: unknown;
    picture?: unknown;
  };

  const sub = typeof profileJson.sub === 'string' ? profileJson.sub.trim() : '';
  const email =
    typeof profileJson.email === 'string' ? profileJson.email.trim().toLowerCase() : '';
  const emailVerified = profileJson.email_verified === true;

  if (!sub || !email) {
    throw new AuthServiceError(
      401,
      'OAUTH_PROFILE_INCOMPLETE',
      'Google account did not provide a valid identifier and email address.'
    );
  }

  if (!emailVerified) {
    throw new AuthServiceError(
      403,
      'OAUTH_EMAIL_UNVERIFIED',
      'Your Google account email must be verified before signing in.'
    );
  }

  const fallbackName = email.split('@')[0] || 'ANTs Scholar';
  const name =
    typeof profileJson.name === 'string' && profileJson.name.trim().length >= 2
      ? profileJson.name.trim().slice(0, 120)
      : fallbackName;
  const picture =
    typeof profileJson.picture === 'string' && profileJson.picture.trim().startsWith('http')
      ? profileJson.picture.trim()
      : null;

  return {
    sub,
    email,
    emailVerified: true,
    name,
    picture,
    accessToken,
    refreshToken:
      typeof tokenJson.refresh_token === 'string' && tokenJson.refresh_token.trim().length > 0
        ? tokenJson.refresh_token.trim()
        : null,
    idToken:
      typeof tokenJson.id_token === 'string' && tokenJson.id_token.trim().length > 0
        ? tokenJson.id_token.trim()
        : null,
    expiresIn:
      typeof tokenJson.expires_in === 'number' && Number.isFinite(tokenJson.expires_in)
        ? tokenJson.expires_in
        : null,
    scope: typeof tokenJson.scope === 'string' ? tokenJson.scope : 'openid email profile',
  };
}

/**
 * Signs in or registers a user via Google OAuth 2.0:
 * - Existing linked Google `account`: updates tokens, ensures verified email, creates session.
 * - Existing email user (verified email): links Google `account` without overwriting credential password.
 * - New user: provisions `user`, `account`, `profiles`, `student_profiles`, `notification_preferences`,
 *   `user_streaks`, and `session` atomically.
 */
export async function completeGoogleOAuthSignIn(
  d1: D1Database,
  options: {
    googleProfile: GoogleUserProfile;
    app: OAuthClientApp;
    meta: RequestClientMeta;
  }
): Promise<AuthMutationResult> {
  const db = createDb(d1);
  const { googleProfile, app, meta } = options;

  const nowDate = new Date();
  const nowTimestampIso = nowDate.toISOString();
  const maxAgeSeconds = SESSION_TTL_REMEMBER_SECONDS;
  const expiresAtDate = new Date(nowDate.getTime() + maxAgeSeconds * 1000);
  const accessTokenExpiresAt = googleProfile.expiresIn
    ? new Date(nowDate.getTime() + googleProfile.expiresIn * 1000)
    : null;

  const existingOAuthRows = await db
    .select()
    .from(account)
    .where(and(eq(account.providerId, 'google'), eq(account.accountId, googleProfile.sub)))
    .limit(1);

  const existingOAuthAccount = existingOAuthRows[0];

  if (existingOAuthAccount) {
    const userRows = await db
      .select()
      .from(user)
      .where(eq(user.id, existingOAuthAccount.userId))
      .limit(1);
    const existingUser = userRows[0];

    if (existingUser) {
      const sessionId = generateEntityId('ses');
      const rawToken = generateSessionToken();

      const nextImage = existingUser.image ?? googleProfile.picture;
      await db.batch([
        db
          .update(account)
          .set({
            accessToken: googleProfile.accessToken,
            refreshToken: googleProfile.refreshToken ?? existingOAuthAccount.refreshToken,
            idToken: googleProfile.idToken ?? existingOAuthAccount.idToken,
            accessTokenExpiresAt,
            scope: googleProfile.scope ?? existingOAuthAccount.scope,
            updatedAt: nowDate,
          })
          .where(eq(account.id, existingOAuthAccount.id)),
        db
          .update(user)
          .set({
            emailVerified: true,
            image: nextImage,
            updatedAt: nowDate,
          })
          .where(eq(user.id, existingUser.id)),
        db.insert(session).values({
          id: sessionId,
          userId: existingUser.id,
          token: rawToken,
          expiresAt: expiresAtDate,
          createdAt: nowDate,
          updatedAt: nowDate,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        }),
      ]);

      const updatedUserRow = {
        ...existingUser,
        emailVerified: true,
        image: nextImage,
        updatedAt: nowDate,
      };
      const profileDto = await loadOrProvisionProfileSummary(db, updatedUserRow);

      const mappedSession: AuthSessionDto = {
        id: sessionId,
        userId: existingUser.id,
        expiresAt: expiresAtDate.toISOString(),
        createdAt: nowTimestampIso,
        updatedAt: nowTimestampIso,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      };

      return {
        user: mapUserDto(updatedUserRow),
        session: mappedSession,
        profile: profileDto,
        rawToken,
        maxAgeSeconds,
        rememberMe: true,
      };
    }
  }

  const emailUserRows = await db
    .select()
    .from(user)
    .where(eq(user.email, googleProfile.email))
    .limit(1);
  const existingEmailUser = emailUserRows[0];

  if (existingEmailUser) {
    const accountId = generateEntityId('acc');
    const sessionId = generateEntityId('ses');
    const rawToken = generateSessionToken();
    const nextImage = existingEmailUser.image ?? googleProfile.picture;

    await db.batch([
      db.insert(account).values({
        id: accountId,
        accountId: googleProfile.sub,
        providerId: 'google',
        userId: existingEmailUser.id,
        accessToken: googleProfile.accessToken,
        refreshToken: googleProfile.refreshToken,
        idToken: googleProfile.idToken,
        accessTokenExpiresAt,
        scope: googleProfile.scope,
        createdAt: nowDate,
        updatedAt: nowDate,
      }),
      db
        .update(user)
        .set({
          emailVerified: true,
          image: nextImage,
          updatedAt: nowDate,
        })
        .where(eq(user.id, existingEmailUser.id)),
      db.insert(session).values({
        id: sessionId,
        userId: existingEmailUser.id,
        token: rawToken,
        expiresAt: expiresAtDate,
        createdAt: nowDate,
        updatedAt: nowDate,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      }),
    ]);

    const updatedUserRow = {
      ...existingEmailUser,
      emailVerified: true,
      image: nextImage,
      updatedAt: nowDate,
    };
    const profileDto = await loadOrProvisionProfileSummary(db, updatedUserRow);

    const mappedSession: AuthSessionDto = {
      id: sessionId,
      userId: existingEmailUser.id,
      expiresAt: expiresAtDate.toISOString(),
      createdAt: nowTimestampIso,
      updatedAt: nowTimestampIso,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    };

    return {
      user: mapUserDto(updatedUserRow),
      session: mappedSession,
      profile: profileDto,
      rawToken,
      maxAgeSeconds,
      rememberMe: true,
    };
  }

  // Brand-new Google user: provision user + Google account + baseline profile tables atomically.
  const username = await resolveUniqueUsername(db, googleProfile.email);
  const preset = app === 'flow' ? TRACK_PRESETS.productivity : TRACK_PRESETS.ial;
  const serializedRoles = serializeRolesJson(preset.roles);

  const userId = generateEntityId('usr');
  const accountId = generateEntityId('acc');
  const profileId = generateEntityId('prof');
  const studentProfileId = generateEntityId('stu');
  const notificationPrefsId = generateEntityId('npref');
  const streakId = generateEntityId('strk');
  const sessionId = generateEntityId('ses');
  const rawToken = generateSessionToken();

  await db.batch([
    db.insert(user).values({
      id: userId,
      name: googleProfile.name,
      email: googleProfile.email,
      emailVerified: true,
      image: googleProfile.picture,
      username,
      role: preset.role,
      roles: serializedRoles,
      createdAt: nowDate,
      updatedAt: nowDate,
    }),
    db.insert(account).values({
      id: accountId,
      accountId: googleProfile.sub,
      providerId: 'google',
      userId,
      accessToken: googleProfile.accessToken,
      refreshToken: googleProfile.refreshToken,
      idToken: googleProfile.idToken,
      accessTokenExpiresAt,
      scope: googleProfile.scope,
      createdAt: nowDate,
      updatedAt: nowDate,
    }),
    db.insert(profiles).values({
      id: profileId,
      userId,
      username,
      displayName: googleProfile.name,
      headline: preset.headline,
      bio: '',
      avatarUrl: googleProfile.picture,
      institution: 'The ANTs Academic Community',
      curriculumLabel: preset.curriculumLabel,
      timezone: 'Asia/Yangon',
      preferredApp: app,
      role: preset.role,
      roles: serializedRoles,
      xp: 0,
      streakDays: 0,
      focusHoursThisMonth: 0,
      completedSessions: 0,
      telegramStatus: 'unlinked',
      visibilityJson: {
        showStatsStreak: true,
        showPortfolioProjects: true,
        showCertifications: true,
        showTutorSchedule: false,
        showTelegramInquiry: false,
      },
      portfolioJson: [],
      createdAt: nowTimestampIso,
      updatedAt: nowTimestampIso,
    }),
    db.insert(studentProfiles).values({
      id: studentProfileId,
      userId,
      activeBoardId: preset.activeBoardId,
      privateStudyMode: false,
      weeklyGoalMinutes: 600,
      createdAt: nowTimestampIso,
      updatedAt: nowTimestampIso,
    }),
    db.insert(notificationPreferences).values({
      id: notificationPrefsId,
      userId,
      blockReminders: true,
      defaultLeadMinutes: 10,
      dailyMorningDigest: false,
      digestTime: '07:00',
      examCountdownAlerts: true,
      tutorInquiryAlerts: false,
      createdAt: nowTimestampIso,
      updatedAt: nowTimestampIso,
    }),
    db.insert(userStreaks).values({
      id: streakId,
      userId,
      currentStreakDays: 0,
      longestStreakDays: 0,
      lastActiveDateIso: null,
      createdAt: nowTimestampIso,
      updatedAt: nowTimestampIso,
    }),
    db.insert(session).values({
      id: sessionId,
      userId,
      token: rawToken,
      expiresAt: expiresAtDate,
      createdAt: nowDate,
      updatedAt: nowDate,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    }),
  ]);

  const userDto: AuthUserDto = {
    id: userId,
    name: googleProfile.name,
    email: googleProfile.email,
    emailVerified: true,
    image: googleProfile.picture,
    username,
    role: preset.role,
    roles: [...preset.roles],
    createdAt: nowTimestampIso,
    updatedAt: nowTimestampIso,
  };

  return {
    user: userDto,
    session: {
      id: sessionId,
      userId,
      expiresAt: expiresAtDate.toISOString(),
      createdAt: nowTimestampIso,
      updatedAt: nowTimestampIso,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    },
    profile: {
      id: profileId,
      userId,
      username,
      displayName: googleProfile.name,
      headline: preset.headline,
      bio: '',
      institution: 'The ANTs Academic Community',
      curriculumLabel: preset.curriculumLabel,
      timezone: 'Asia/Yangon',
      preferredApp: app,
      role: preset.role,
      roles: [...preset.roles],
      xp: 0,
      streakDays: 0,
      telegramStatus: 'unlinked',
      isTutor: false,
    },
    rawToken,
    maxAgeSeconds,
    rememberMe: true,
  };
}
