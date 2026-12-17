import type { D1Database } from '@cloudflare/workers-types';
import { Hono, type Context } from 'hono';
import {
  ApiErrorResponseSchema,
  AuthForgotPasswordInputSchema,
  AuthProvidersStatusDtoSchema,
  AuthResetPasswordInputSchema,
  AuthSendVerificationEmailInputSchema,
  AuthSignInEmailInputSchema,
  AuthSignUpInputSchema,
  AuthVerifyEmailInputSchema,
} from '@ants/shared-types';
import { isEmailSenderConfigured, sendTransactionalEmail } from '../email/sender';
import { buildPasswordResetEmail, buildVerificationEmail } from '../email/templates';
import type { ApiBindings } from '../types';
import {
  buildAuthSetCookieHeaders,
  buildClearAuthSetCookieHeaders,
  buildClearOAuthStateSetCookieHeader,
  buildOAuthStateSetCookieHeader,
  extractOAuthStateFromRequest,
  extractSessionTokenFromRequest,
  resolveCookiePolicy,
} from './cookies';
import {
  AuthMisconfiguredError,
  constantTimeEqualStrings,
  resolveAuthSecretForEnv,
} from './crypto';
import {
  buildLoginErrorReturnUrl,
  completeGoogleOAuthSignIn,
  consumeGoogleOAuthState,
  createGoogleOAuthAuthorization,
  exchangeGoogleCodeForProfile,
  normalizeOAuthApp,
  resolveAppOriginForAuth,
  resolveGoogleOAuthConfig,
} from './oauth-google';
import {
  checkAndIncrementAuthRateLimit,
  clearAuthRateLimit,
} from './rate-limit';
import {
  AuthServiceError,
  findUserBasicByEmail,
  getSessionByToken,
  markUserEmailVerified,
  resetUserPassword,
  signInWithEmail,
  signOutByToken,
  signUpWithEmail,
  type RequestClientMeta,
} from './service';
import { consumeVerificationToken, issueVerificationToken } from './tokens';

type AuthContext = Context<{ Bindings: ApiBindings }>;

function jsonError(
  c: AuthContext,
  status: 400 | 401 | 403 | 409 | 429 | 500 | 503,
  code: string,
  message: string,
  details?: unknown
) {
  const payload = ApiErrorResponseSchema.parse({
    ok: false,
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  });
  return c.json(payload, status);
}

function getD1OrRespond(c: AuthContext): D1Database | Response {
  const db = c.env?.DB;
  if (!db) {
    return jsonError(
      c,
      503,
      'SERVICE_UNAVAILABLE',
      'Database binding DB is not configured for @ants/api.'
    );
  }
  return db;
}

async function parseJsonPayload(c: AuthContext): Promise<unknown | Response> {
  try {
    return await c.req.json();
  } catch {
    return jsonError(c, 400, 'INVALID_JSON', 'Request body must be valid JSON.');
  }
}

function readClientMeta(c: AuthContext): RequestClientMeta {
  const ipAddress =
    c.req.header('cf-connecting-ip') ??
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
    null;
  const userAgent = c.req.header('user-agent') ?? null;
  return { ipAddress, userAgent };
}

function handleAuthError(c: AuthContext, err: unknown): Response {
  if (err instanceof AuthMisconfiguredError) {
    return jsonError(c, 503, 'AUTH_MISCONFIGURED', err.message);
  }
  if (err instanceof AuthServiceError) {
    return jsonError(c, err.status, err.code, err.message);
  }
  const message =
    err instanceof Error && err.message ? err.message : 'Unexpected authentication failure.';
  return jsonError(c, 500, 'INTERNAL_SERVER_ERROR', message);
}

function wantsJsonResponse(c: AuthContext): boolean {
  const accept = (c.req.header('accept') ?? '').toLowerCase();
  return accept.includes('application/json') && !accept.includes('text/html');
}

function buildLoginErrorUrlFromBase(loginReturnUrl: string, oauthError: string): string {
  const url = new URL(loginReturnUrl);
  url.searchParams.set('oauth_error', oauthError);
  return url.toString();
}

/**
 * Hono router implementing `/api/auth/*` endpoints with Better Auth compatible
 * `.the-ants.org` / `localhost` dual-cookie SSO and D1 profile provisioning.
 */
export function createAuthRouter(): Hono<{ Bindings: ApiBindings }> {
  const auth = new Hono<{ Bindings: ApiBindings }>();

  auth.get('/providers', (c) => {
    const payload = AuthProvidersStatusDtoSchema.parse({
      emailPassword: true,
      google: {
        configured: Boolean(
          c.env?.GOOGLE_CLIENT_ID?.trim() && c.env?.GOOGLE_CLIENT_SECRET?.trim()
        ),
      },
      emailDelivery: {
        configured: Boolean(c.env?.EMAIL && typeof c.env.EMAIL.send === 'function'),
      },
    });
    return c.json({ ok: true as const, data: payload }, 200);
  });

  auth.get('/oauth/google/start', async (c) => {
    const db = getD1OrRespond(c);
    if (db instanceof Response) return db;

    const app = normalizeOAuthApp(c.req.query('app'));
    const rawRedirect = c.req.query('redirect');
    const jsonPreferred = wantsJsonResponse(c);

    try {
      const clientMeta = readClientMeta(c);
      const clientIp = clientMeta.ipAddress ?? 'anonymous';
      const limitCheck = await checkAndIncrementAuthRateLimit(db, {
        action: 'oauth_google_start',
        key: clientIp,
        maxAttempts: 20,
        windowSeconds: 900,
      });
      if (!limitCheck.allowed) {
        c.header('Retry-After', String(limitCheck.retryAfterSeconds));
        if (jsonPreferred) {
          return jsonError(
            c,
            429,
            'TOO_MANY_REQUESTS',
            `Too many OAuth attempts. Please retry in ${limitCheck.retryAfterSeconds}s.`
          );
        }
        return c.redirect(
          buildLoginErrorReturnUrl({
            app,
            requestUrl: c.req.url,
            oauthError: 'oauth_failed',
            rawRedirect,
          }),
          302
        );
      }

      const googleConfig = resolveGoogleOAuthConfig(c.env, c.req.url);
      if (!googleConfig) {
        if (jsonPreferred) {
          return jsonError(
            c,
            503,
            'OAUTH_NOT_CONFIGURED',
            'Google OAuth is not configured on this API server.'
          );
        }
        return c.redirect(
          buildLoginErrorReturnUrl({
            app,
            requestUrl: c.req.url,
            oauthError: 'oauth_not_configured',
            rawRedirect,
          }),
          302
        );
      }

      const secret = resolveAuthSecretForEnv(c.env?.BETTER_AUTH_SECRET, c.env?.ENVIRONMENT);
      const { state, authorizationUrl } = await createGoogleOAuthAuthorization(db, {
        app,
        rawRedirect,
        clientId: googleConfig.clientId,
        redirectUri: googleConfig.redirectUri,
        requestUrl: c.req.url,
      });

      const policy = resolveCookiePolicy(c.env?.COOKIE_DOMAIN, c.req.url);
      const stateCookie = await buildOAuthStateSetCookieHeader(state, secret, policy);
      c.header('Set-Cookie', stateCookie, { append: true });

      return c.redirect(authorizationUrl, 302);
    } catch (err) {
      return handleAuthError(c, err);
    }
  });

  auth.get('/callback/google', async (c) => {
    const db = getD1OrRespond(c);
    if (db instanceof Response) return db;

    const policy = resolveCookiePolicy(c.env?.COOKIE_DOMAIN, c.req.url);
    const clearStateCookie = buildClearOAuthStateSetCookieHeader(policy);
    c.header('Set-Cookie', clearStateCookie, { append: true });

    const fallbackApp = normalizeOAuthApp(c.req.query('app'));
    const fallbackLoginUrl = new URL('/login', resolveAppOriginForAuth(fallbackApp, c.req.url)).toString();
    const jsonPreferred = wantsJsonResponse(c);

    try {
      const clientMeta = readClientMeta(c);
      const clientIp = clientMeta.ipAddress ?? 'anonymous';
      const limitCheck = await checkAndIncrementAuthRateLimit(db, {
        action: 'oauth_google_callback',
        key: clientIp,
        maxAttempts: 20,
        windowSeconds: 900,
      });
      if (!limitCheck.allowed) {
        c.header('Retry-After', String(limitCheck.retryAfterSeconds));
        if (jsonPreferred) {
          return jsonError(
            c,
            429,
            'TOO_MANY_REQUESTS',
            `Too many OAuth callback attempts. Please retry in ${limitCheck.retryAfterSeconds}s.`
          );
        }
        return c.redirect(buildLoginErrorUrlFromBase(fallbackLoginUrl, 'oauth_failed'), 302);
      }

      const secret = resolveAuthSecretForEnv(c.env?.BETTER_AUTH_SECRET, c.env?.ENVIRONMENT);
      const rawState = c.req.query('state')?.trim() ?? '';
      const rawCode = c.req.query('code')?.trim() ?? '';
      const googleError = c.req.query('error')?.trim() ?? '';

      const cookieState = await extractOAuthStateFromRequest(c.req.raw, secret);
      const stateData = rawState ? await consumeGoogleOAuthState(db, rawState) : null;
      const loginReturnBase = stateData?.loginReturnUrl ?? fallbackLoginUrl;

      if (googleError) {
        const mappedError = googleError === 'access_denied' ? 'access_denied' : 'oauth_failed';
        return c.redirect(buildLoginErrorUrlFromBase(loginReturnBase, mappedError), 302);
      }

      if (
        !rawCode ||
        !rawState ||
        !cookieState ||
        !constantTimeEqualStrings(cookieState, rawState) ||
        !stateData
      ) {
        if (jsonPreferred) {
          return jsonError(
            c,
            400,
            'INVALID_OAUTH_STATE',
            'OAuth state verification failed or expired.'
          );
        }
        return c.redirect(buildLoginErrorUrlFromBase(loginReturnBase, 'invalid_state'), 302);
      }

      const googleConfig = resolveGoogleOAuthConfig(c.env, c.req.url);
      if (!googleConfig) {
        if (jsonPreferred) {
          return jsonError(
            c,
            503,
            'OAUTH_NOT_CONFIGURED',
            'Google OAuth is not configured on this API server.'
          );
        }
        return c.redirect(buildLoginErrorUrlFromBase(loginReturnBase, 'oauth_not_configured'), 302);
      }

      try {
        const googleProfile = await exchangeGoogleCodeForProfile({
          code: rawCode,
          codeVerifier: stateData.codeVerifier,
          clientId: googleConfig.clientId,
          clientSecret: googleConfig.clientSecret,
          redirectUri: stateData.redirectUri,
        });

        const result = await completeGoogleOAuthSignIn(db, {
          googleProfile,
          app: stateData.app,
          meta: clientMeta,
        });

        const cookies = await buildAuthSetCookieHeaders({
          rawToken: result.rawToken,
          secret,
          maxAgeSeconds: result.maxAgeSeconds,
          rememberMe: result.rememberMe,
          authMethod: 'google',
          user: result.user,
          session: result.session,
          profile: result.profile,
          policy,
        });

        for (const cookieHeader of cookies) {
          c.header('Set-Cookie', cookieHeader, { append: true });
        }

        return c.redirect(stateData.redirectTo, 302);
      } catch (oauthErr) {
        if (oauthErr instanceof AuthServiceError) {
          if (oauthErr.code === 'OAUTH_EMAIL_UNVERIFIED') {
            return c.redirect(buildLoginErrorUrlFromBase(loginReturnBase, 'email_unverified'), 302);
          }
          if (
            oauthErr.code === 'OAUTH_TOKEN_EXCHANGE_FAILED' ||
            oauthErr.code === 'OAUTH_USERINFO_FAILED'
          ) {
            return c.redirect(
              buildLoginErrorUrlFromBase(loginReturnBase, 'token_exchange_failed'),
              302
            );
          }
        }
        return c.redirect(buildLoginErrorUrlFromBase(loginReturnBase, 'oauth_failed'), 302);
      }
    } catch (err) {
      return handleAuthError(c, err);
    }
  });

  auth.post('/sign-up/email', async (c) => {
    const db = getD1OrRespond(c);
    if (db instanceof Response) return db;

    const rawBody = await parseJsonPayload(c);
    if (rawBody instanceof Response) return rawBody;

    const parsed = AuthSignUpInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstMessage = parsed.error.issues[0]?.message ?? 'Invalid sign-up fields.';
      return jsonError(c, 400, 'VALIDATION_ERROR', firstMessage, parsed.error.flatten());
    }

    try {
      const secret = resolveAuthSecretForEnv(c.env?.BETTER_AUTH_SECRET, c.env?.ENVIRONMENT);
      const clientMeta = readClientMeta(c);
      const rateKey = clientMeta.ipAddress ?? 'anonymous';
      const limitCheck = await checkAndIncrementAuthRateLimit(db, {
        action: 'sign_up',
        key: rateKey,
        maxAttempts: 5,
        windowSeconds: 900,
      });
      if (!limitCheck.allowed) {
        c.header('Retry-After', String(limitCheck.retryAfterSeconds));
        return jsonError(
          c,
          429,
          'TOO_MANY_REQUESTS',
          `Too many sign-up attempts. Please retry in ${limitCheck.retryAfterSeconds}s.`
        );
      }

      const result = await signUpWithEmail(db, parsed.data, clientMeta);
      const policy = resolveCookiePolicy(c.env?.COOKIE_DOMAIN, c.req.url);
      const cookies = await buildAuthSetCookieHeaders({
        rawToken: result.rawToken,
        secret,
        maxAgeSeconds: result.maxAgeSeconds,
        rememberMe: result.rememberMe,
        user: result.user,
        session: result.session,
        profile: result.profile,
        policy,
      });

      for (const cookieHeader of cookies) {
        c.header('Set-Cookie', cookieHeader, { append: true });
      }

      if (isEmailSenderConfigured(c.env)) {
        try {
          const { rawToken: verifyToken } = await issueVerificationToken(db, {
            purpose: 'email_verify',
            userId: result.user.id,
            email: result.user.email,
            ttlSeconds: 60 * 60 * 24,
          });
          const appOrigin = resolveAppOriginForAuth(result.profile.preferredApp, c.req.url);
          const verifyUrl = `${appOrigin}/verify-email?token=${encodeURIComponent(verifyToken)}`;
          const template = buildVerificationEmail({
            name: result.user.name,
            verifyUrl,
          });
          await sendTransactionalEmail(c.env, {
            to: result.user.email,
            ...template,
          });
        } catch (emailErr) {
          console.error('[ants-auth:signup-verify-email]', emailErr);
        }
      }

      return c.json(
        {
          ok: true as const,
          data: {
            user: result.user,
            session: result.session,
            profile: result.profile,
          },
          user: result.user,
          session: result.session,
        },
        201
      );
    } catch (err) {
      return handleAuthError(c, err);
    }
  });

  auth.post('/sign-in/email', async (c) => {
    const db = getD1OrRespond(c);
    if (db instanceof Response) return db;

    const rawBody = await parseJsonPayload(c);
    if (rawBody instanceof Response) return rawBody;

    const parsed = AuthSignInEmailInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstMessage = parsed.error.issues[0]?.message ?? 'Enter a valid email and password.';
      return jsonError(c, 400, 'VALIDATION_ERROR', firstMessage, parsed.error.flatten());
    }

    try {
      const secret = resolveAuthSecretForEnv(c.env?.BETTER_AUTH_SECRET, c.env?.ENVIRONMENT);
      const clientMeta = readClientMeta(c);
      const clientIp = clientMeta.ipAddress ?? 'anonymous';
      const normalizedEmail = parsed.data.email.trim().toLowerCase();
      const emailIpKey = `${clientIp}:${normalizedEmail}`;

      const [ipLimit, accountLimit] = await Promise.all([
        checkAndIncrementAuthRateLimit(db, {
          action: 'sign_in_ip',
          key: clientIp,
          maxAttempts: 30,
          windowSeconds: 900,
        }),
        checkAndIncrementAuthRateLimit(db, {
          action: 'sign_in',
          key: emailIpKey,
          maxAttempts: 10,
          windowSeconds: 900,
        }),
      ]);

      if (!ipLimit.allowed || !accountLimit.allowed) {
        const retryAfter = Math.max(ipLimit.retryAfterSeconds, accountLimit.retryAfterSeconds, 1);
        c.header('Retry-After', String(retryAfter));
        return jsonError(
          c,
          429,
          'TOO_MANY_REQUESTS',
          `Too many sign-in attempts. Please retry in ${retryAfter}s.`
        );
      }

      const result = await signInWithEmail(db, parsed.data, clientMeta);
      await clearAuthRateLimit(db, { action: 'sign_in', key: emailIpKey });
      const policy = resolveCookiePolicy(c.env?.COOKIE_DOMAIN, c.req.url);
      const cookies = await buildAuthSetCookieHeaders({
        rawToken: result.rawToken,
        secret,
        maxAgeSeconds: result.maxAgeSeconds,
        rememberMe: result.rememberMe,
        user: result.user,
        session: result.session,
        profile: result.profile,
        policy,
      });

      for (const cookieHeader of cookies) {
        c.header('Set-Cookie', cookieHeader, { append: true });
      }

      if (isEmailSenderConfigured(c.env)) {
        try {
          const { rawToken: verifyToken } = await issueVerificationToken(db, {
            purpose: 'email_verify',
            userId: result.user.id,
            email: result.user.email,
            ttlSeconds: 60 * 60 * 24,
          });
          const appOrigin = resolveAppOriginForAuth(result.profile.preferredApp, c.req.url);
          const verifyUrl = `${appOrigin}/verify-email?token=${encodeURIComponent(verifyToken)}`;
          const template = buildVerificationEmail({
            name: result.user.name,
            verifyUrl,
          });
          await sendTransactionalEmail(c.env, {
            to: result.user.email,
            ...template,
          });
        } catch (emailErr) {
          console.error('[ants-auth:signup-verify-email]', emailErr);
        }
      }

      return c.json(
        {
          ok: true as const,
          data: {
            user: result.user,
            session: result.session,
            profile: result.profile,
          },
          user: result.user,
          session: result.session,
        },
        200
      );
    } catch (err) {
      return handleAuthError(c, err);
    }
  });

  const handleGetSession = async (c: AuthContext) => {
    const db = getD1OrRespond(c);
    if (db instanceof Response) return db;

    try {
      const secret = resolveAuthSecretForEnv(c.env?.BETTER_AUTH_SECRET, c.env?.ENVIRONMENT);
      const rawToken = await extractSessionTokenFromRequest(c.req.raw, secret);
      const bundle = rawToken ? await getSessionByToken(db, rawToken) : null;

      return c.json(
        {
          ok: true as const,
          data: bundle,
          user: bundle?.user ?? null,
          session: bundle?.session ?? null,
        },
        200
      );
    } catch (err) {
      return handleAuthError(c, err);
    }
  };

  auth.get('/get-session', handleGetSession);
  auth.get('/session', handleGetSession);

  auth.post('/sign-out', async (c) => {
    const db = getD1OrRespond(c);
    if (db instanceof Response) return db;

    try {
      const secret = resolveAuthSecretForEnv(c.env?.BETTER_AUTH_SECRET, c.env?.ENVIRONMENT);
      const rawToken = await extractSessionTokenFromRequest(c.req.raw, secret);
      await signOutByToken(db, rawToken);

      const policy = resolveCookiePolicy(c.env?.COOKIE_DOMAIN, c.req.url);
      const clearCookies = buildClearAuthSetCookieHeaders(policy);
      for (const cookieHeader of clearCookies) {
        c.header('Set-Cookie', cookieHeader, { append: true });
      }

      return c.json(
        {
          ok: true as const,
          data: { signedOut: true as const },
        },
        200
      );
    } catch (err) {
      return handleAuthError(c, err);
    }
  });

  auth.post('/send-verification-email', async (c) => {
    const db = getD1OrRespond(c);
    if (db instanceof Response) return db;

    const rawBody = await c.req.text();
    let parsedBody: unknown = {};
    if (rawBody.trim().length > 0) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        return jsonError(c, 400, 'INVALID_JSON', 'Request body must be valid JSON.');
      }
    }

    const parsed = AuthSendVerificationEmailInputSchema.safeParse(parsedBody);
    if (!parsed.success) {
      const firstMessage = parsed.error.issues[0]?.message ?? 'Invalid verification request.';
      return jsonError(c, 400, 'VALIDATION_ERROR', firstMessage, parsed.error.flatten());
    }

    try {
      const secret = resolveAuthSecretForEnv(c.env?.BETTER_AUTH_SECRET, c.env?.ENVIRONMENT);
      const rawToken = await extractSessionTokenFromRequest(c.req.raw, secret);
      const bundle = rawToken ? await getSessionByToken(db, rawToken) : null;
      if (!bundle) {
        return jsonError(c, 401, 'UNAUTHORIZED', 'Sign in to send a verification email.');
      }

      const limitCheck = await checkAndIncrementAuthRateLimit(db, {
        action: 'email_verify_send',
        key: bundle.user.id,
        maxAttempts: 5,
        windowSeconds: 900,
      });
      if (!limitCheck.allowed) {
        c.header('Retry-After', String(limitCheck.retryAfterSeconds));
        return jsonError(
          c,
          429,
          'TOO_MANY_REQUESTS',
          `Too many verification emails requested. Please retry in ${limitCheck.retryAfterSeconds}s.`
        );
      }

      if (bundle.user.emailVerified) {
        return c.json(
          {
            ok: true as const,
            data: {
              alreadyVerified: true,
              sent: false,
            },
          },
          200
        );
      }

      const isProd = c.env?.ENVIRONMENT?.trim().toLowerCase() === 'production';
      if (isProd && !isEmailSenderConfigured(c.env)) {
        return jsonError(
          c,
          503,
          'EMAIL_NOT_CONFIGURED',
          'Transactional email delivery is not configured on this server yet.'
        );
      }

      const { rawToken: verifyToken } = await issueVerificationToken(db, {
        purpose: 'email_verify',
        userId: bundle.user.id,
        email: bundle.user.email,
        ttlSeconds: 60 * 60 * 24,
      });
      const appOrigin = resolveAppOriginForAuth(parsed.data.app, c.req.url);
      const verifyUrl = `${appOrigin}/verify-email?token=${encodeURIComponent(verifyToken)}`;
      const template = buildVerificationEmail({
        name: bundle.user.name,
        verifyUrl,
      });
      const delivery = await sendTransactionalEmail(c.env, {
        to: bundle.user.email,
        ...template,
      });

      if (!delivery.delivered) {
        return jsonError(
          c,
          503,
          'EMAIL_NOT_CONFIGURED',
          'Transactional email delivery is not configured on this server yet.'
        );
      }

      return c.json(
        {
          ok: true as const,
          data: {
            alreadyVerified: false,
            sent: true,
            deliveryMode: delivery.mode,
          },
        },
        200
      );
    } catch (err) {
      return handleAuthError(c, err);
    }
  });

  auth.post('/verify-email', async (c) => {
    const db = getD1OrRespond(c);
    if (db instanceof Response) return db;

    const rawBody = await parseJsonPayload(c);
    if (rawBody instanceof Response) return rawBody;

    const parsed = AuthVerifyEmailInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstMessage = parsed.error.issues[0]?.message ?? 'Invalid verification token.';
      return jsonError(c, 400, 'VALIDATION_ERROR', firstMessage, parsed.error.flatten());
    }

    try {
      const clientMeta = readClientMeta(c);
      const limitCheck = await checkAndIncrementAuthRateLimit(db, {
        action: 'email_verify_confirm',
        key: clientMeta.ipAddress ?? 'anonymous',
        maxAttempts: 15,
        windowSeconds: 900,
      });
      if (!limitCheck.allowed) {
        c.header('Retry-After', String(limitCheck.retryAfterSeconds));
        return jsonError(
          c,
          429,
          'TOO_MANY_REQUESTS',
          `Too many verification attempts. Please retry in ${limitCheck.retryAfterSeconds}s.`
        );
      }

      const consumed = await consumeVerificationToken(db, {
        purpose: 'email_verify',
        rawToken: parsed.data.token,
      });
      if (!consumed) {
        return jsonError(
          c,
          400,
          'INVALID_OR_EXPIRED_TOKEN',
          'This verification link is invalid or has expired.'
        );
      }

      await markUserEmailVerified(db, consumed.userId);
      return c.json(
        {
          ok: true as const,
          data: {
            verified: true as const,
            email: consumed.email,
          },
        },
        200
      );
    } catch (err) {
      return handleAuthError(c, err);
    }
  });

  const handleForgotPassword = async (c: AuthContext) => {
    const db = getD1OrRespond(c);
    if (db instanceof Response) return db;

    const rawBody = await parseJsonPayload(c);
    if (rawBody instanceof Response) return rawBody;

    const parsed = AuthForgotPasswordInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstMessage = parsed.error.issues[0]?.message ?? 'Enter a valid email address.';
      return jsonError(c, 400, 'VALIDATION_ERROR', firstMessage, parsed.error.flatten());
    }

    try {
      const clientMeta = readClientMeta(c);
      const clientIp = clientMeta.ipAddress ?? 'anonymous';
      const normalizedEmail = parsed.data.email;
      const emailIpKey = `${clientIp}:${normalizedEmail}`;

      const [ipLimit, accountLimit] = await Promise.all([
        checkAndIncrementAuthRateLimit(db, {
          action: 'password_reset_ip',
          key: clientIp,
          maxAttempts: 15,
          windowSeconds: 900,
        }),
        checkAndIncrementAuthRateLimit(db, {
          action: 'password_reset',
          key: emailIpKey,
          maxAttempts: 5,
          windowSeconds: 900,
        }),
      ]);

      if (!ipLimit.allowed || !accountLimit.allowed) {
        const retryAfter = Math.max(ipLimit.retryAfterSeconds, accountLimit.retryAfterSeconds, 1);
        c.header('Retry-After', String(retryAfter));
        return jsonError(
          c,
          429,
          'TOO_MANY_REQUESTS',
          `Too many password reset requests. Please retry in ${retryAfter}s.`
        );
      }

      const isProd = c.env?.ENVIRONMENT?.trim().toLowerCase() === 'production';
      if (isProd && !isEmailSenderConfigured(c.env)) {
        return jsonError(
          c,
          503,
          'EMAIL_NOT_CONFIGURED',
          'Password reset email delivery is not configured on this server yet.'
        );
      }

      const foundUser = await findUserBasicByEmail(db, normalizedEmail);
      if (foundUser) {
        const { rawToken } = await issueVerificationToken(db, {
          purpose: 'pwd_reset',
          userId: foundUser.id,
          email: foundUser.email,
          ttlSeconds: 60 * 60,
        });
        const appOrigin = resolveAppOriginForAuth(parsed.data.app, c.req.url);
        const resetUrl = `${appOrigin}/reset-password?token=${encodeURIComponent(rawToken)}`;
        const template = buildPasswordResetEmail({
          name: foundUser.name,
          resetUrl,
        });
        await sendTransactionalEmail(c.env, {
          to: foundUser.email,
          ...template,
        });
      }

      return c.json(
        {
          ok: true as const,
          data: {
            sent: true as const,
            message: 'If an account matches that email, a password reset link has been sent.',
          },
        },
        200
      );
    } catch (err) {
      return handleAuthError(c, err);
    }
  };

  auth.post('/forgot-password', handleForgotPassword);
  auth.post('/request-password-reset', handleForgotPassword);

  auth.post('/reset-password', async (c) => {
    const db = getD1OrRespond(c);
    if (db instanceof Response) return db;

    const rawBody = await parseJsonPayload(c);
    if (rawBody instanceof Response) return rawBody;

    const parsed = AuthResetPasswordInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstMessage = parsed.error.issues[0]?.message ?? 'Invalid password reset request.';
      return jsonError(c, 400, 'VALIDATION_ERROR', firstMessage, parsed.error.flatten());
    }

    try {
      const clientMeta = readClientMeta(c);
      const clientIp = clientMeta.ipAddress ?? 'anonymous';
      const limitCheck = await checkAndIncrementAuthRateLimit(db, {
        action: 'password_reset_confirm',
        key: clientIp,
        maxAttempts: 10,
        windowSeconds: 900,
      });
      if (!limitCheck.allowed) {
        c.header('Retry-After', String(limitCheck.retryAfterSeconds));
        return jsonError(
          c,
          429,
          'TOO_MANY_REQUESTS',
          `Too many password reset attempts. Please retry in ${limitCheck.retryAfterSeconds}s.`
        );
      }

      const consumed = await consumeVerificationToken(db, {
        purpose: 'pwd_reset',
        rawToken: parsed.data.token,
      });
      if (!consumed) {
        return jsonError(
          c,
          400,
          'INVALID_OR_EXPIRED_TOKEN',
          'This password reset link is invalid or has expired.'
        );
      }

      await resetUserPassword(db, {
        userId: consumed.userId,
        newPassword: parsed.data.password,
      });
      await clearAuthRateLimit(db, {
        action: 'sign_in',
        key: `${clientIp}:${consumed.email}`,
      });

      return c.json(
        {
          ok: true as const,
          data: {
            reset: true as const,
          },
        },
        200
      );
    } catch (err) {
      return handleAuthError(c, err);
    }
  });

  return auth;
}
