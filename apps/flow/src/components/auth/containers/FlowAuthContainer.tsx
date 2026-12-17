'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AuthStudioView,
  type AuthFieldErrors,
  type AuthFormMode,
  type AuthFormSubmitPayload,
  type MockUserProfile,
  type UserRole,
} from '@ants/ui';
import {
  buildCrossSubdomainAppUrl,
  buildGoogleOAuthStartUrl,
  formatOAuthErrorCode,
  resolvePostAuthRedirect,
  useSession,
} from '@ants/auth-client';

export interface FlowAuthContainerProps {
  initialMode?: AuthFormMode;
  initialRedirectTo?: string;
}

export function FlowAuthContainer({
  initialMode = 'login',
  initialRedirectTo,
}: FlowAuthContainerProps) {
  const router = useRouter();
  const { status, user, profile, signInWithEmail, signUpWithEmail, signOut, requestPasswordReset } =
    useSession();

  const [mode, setMode] = useState<AuthFormMode>(initialMode);
  const [rawRedirect, setRawRedirect] = useState<string | null>(initialRedirectTo ?? null);
  const [useLocalUrls, setUseLocalUrls] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<AuthFieldErrors>({});

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    document.title =
      mode === 'login'
        ? 'Sign In · Flow — The ANTs Productivity Studio'
        : 'Create Account · Flow — The ANTs Productivity Studio';
  }, [mode]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const host = window.location.hostname.toLowerCase();
    setUseLocalUrls(host === 'localhost' || host === '127.0.0.1');
    const params = new URLSearchParams(window.location.search);
    const paramRedirect = params.get('redirect');
    if (paramRedirect) {
      setRawRedirect(paramRedirect);
    }
    const oauthErrorMessage = formatOAuthErrorCode(params.get('oauth_error'));
    if (oauthErrorMessage) {
      setError(oauthErrorMessage);
      params.delete('oauth_error');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`;
      window.history.replaceState(null, '', nextUrl);
    }
  }, []);

  const redirectTo = resolvePostAuthRedirect({
    rawRedirect,
    currentApp: 'flow',
  });

  const navigateTarget = (target: string) => {
    if (target.startsWith('http://') || target.startsWith('https://')) {
      window.location.href = target;
      return;
    }
    router.push(target);
  };

  const handleModeChange = (nextMode: AuthFormMode) => {
    setMode(nextMode);
    setError(null);
    setFieldErrors({});
    const baseRoute = nextMode === 'login' ? '/login' : '/signup';
    const nextUrl =
      rawRedirect && rawRedirect.trim().length > 0
        ? `${baseRoute}?redirect=${encodeURIComponent(rawRedirect)}`
        : baseRoute;
    router.replace(nextUrl);
  };

  const handleSubmit = async (payload: AuthFormSubmitPayload) => {
    setError(null);
    setFieldErrors({});
    setIsLoading(true);
    try {
      if (payload.mode === 'login') {
        const res = await signInWithEmail({
          email: payload.email,
          password: payload.password,
          rememberMe: payload.rememberMe,
        });
        if (!res.ok) {
          setError(res.error.message);
          return;
        }
        navigateTarget(redirectTo);
        return;
      }

      const res = await signUpWithEmail({
        name: payload.name?.trim() || 'ANTs Scholar',
        email: payload.email,
        password: payload.password,
        username: payload.username?.trim().toLowerCase() || undefined,
        academicTrack: payload.academicTrack ?? 'ial',
        rememberMe: payload.rememberMe,
      });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      navigateTarget(
        resolvePostAuthRedirect({
          rawRedirect,
          currentApp: 'flow',
          preferredApp: payload.academicTrack === 'ial' || payload.academicTrack === 'igcse' ? 'study' : 'flow',
        })
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleSocialAuth = (provider: 'google' | 'github') => {
    if (provider !== 'google') return;
    setError(null);
    setFieldErrors({});
    setIsLoading(true);
    const startUrl = buildGoogleOAuthStartUrl({
      app: 'flow',
      redirectTo,
    });
    window.location.assign(startUrl);
  };

  const handleRequestPasswordReset = async (emailAddress: string) => {
    setError(null);
    setFieldErrors({});
    const res = await requestPasswordReset({
      email: emailAddress,
      app: 'flow',
    });
    if (!res.ok) {
      setError(res.error.message);
      throw new Error(res.error.message);
    }
  };

  const activeMockUser: MockUserProfile | null =
    status === 'authenticated' && user
      ? {
          id: user.id,
          name: user.name,
          username: user.username,
          email: user.email,
          role: user.role as UserRole,
          roles: user.roles as UserRole[],
          xp: profile?.xp ?? 0,
          streakDays: profile?.streakDays ?? 0,
          telegramConnected:
            profile?.telegramStatus === 'linked' || profile?.telegramStatus === 'connected',
          curriculumLabel: profile?.curriculumLabel,
        }
      : null;

  return (
    <AuthStudioView
      app="flow"
      mode={mode}
      onModeChange={handleModeChange}
      activeUser={activeMockUser}
      redirectTo={redirectTo}
      existingUsernames={[]}
      showDemoPersonas={false}
      showSocialAuth={true}
      showPasswordReset={true}
      useLocalUrls={useLocalUrls}
      onSubmit={(payload) => void handleSubmit(payload)}
      onSocialAuth={handleSocialAuth}
      onRequestPasswordReset={handleRequestPasswordReset}
      onContinueAuthenticated={() => navigateTarget(redirectTo)}
      onSignOut={() => void signOut()}
      onNavigate={navigateTarget}
      isLoading={isLoading}
      error={error}
      fieldErrors={fieldErrors}
      orgUrl={buildCrossSubdomainAppUrl('org', '/')}
      flowUrl={buildCrossSubdomainAppUrl('flow', '/')}
      studyUrl={buildCrossSubdomainAppUrl('study', '/')}
    />
  );
}
