'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import {
  AntMascot,
  AppSwitcher,
  BrandHeaderBadge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  ThemeToggle,
} from '@ants/ui';
import { buildCrossSubdomainAppUrl, useSession } from '@ants/auth-client';

export function StudyVerifyEmailContainer() {
  const { verifyEmail, isAuthenticated } = useSession();
  const [useLocalUrls, setUseLocalUrls] = useState(false);
  const [status, setStatus] = useState<'verifying' | 'verified' | 'error'>('verifying');
  const [verifiedEmail, setVerifiedEmail] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const submittedTokenRef = useRef<string | null>(null);

  useEffect(() => {
    document.title = 'Verify Email · Study — The ANTs IGCSE & IAL Academic Tracker';
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const host = window.location.hostname.toLowerCase();
    setUseLocalUrls(host === 'localhost' || host === '127.0.0.1');

    const params = new URLSearchParams(window.location.search);
    const token = params.get('token')?.trim() ?? '';
    if (!token || token.length < 16) {
      setStatus('error');
      setErrorMessage('Verification token is missing or invalid.');
      return;
    }

    if (submittedTokenRef.current === token) {
      return;
    }
    submittedTokenRef.current = token;

    let cancelled = false;
    void (async () => {
      const res = await verifyEmail({ token });
      if (cancelled) return;
      if (!res.ok) {
        setStatus('error');
        setErrorMessage(res.error.message);
        return;
      }
      setVerifiedEmail(res.data.email);
      setStatus('verified');
    })();

    return () => {
      cancelled = true;
    };
  }, [verifyEmail]);

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      <header className="sticky top-0 z-20 h-14 border-b border-border bg-background/95 backdrop-blur-xs">
        <div className="mx-auto flex h-full max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <BrandHeaderBadge
            app="study"
            productHref="/"
            orgHref={buildCrossSubdomainAppUrl('org', '/')}
            showEndorsement
          />
          <div className="flex items-center gap-2">
            <ThemeToggle />
            <AppSwitcher currentApp="study" useLocalUrls={useLocalUrls} />
          </div>
        </div>
      </header>

      <main className="flex-1 mx-auto flex w-full max-w-md items-center px-4 py-10">
        <Card variant="elevated" className="w-full border-border-hover">
          <CardHeader className="pb-4">
            <div className="mb-2 flex items-center gap-2.5">
              <AntMascot
                variant="avatar"
                size={36}
                mood={status === 'verified' ? 'celebrating' : status === 'error' ? 'curious' : 'happy'}
                app="study"
                ariaLabel=""
              />
              <CardTitle className="text-xl font-extrabold tracking-tight">
                {status === 'verifying'
                  ? 'Verifying your email…'
                  : status === 'verified'
                    ? 'Email verified'
                    : 'Verification failed'}
              </CardTitle>
            </div>
            <CardDescription>
              {status === 'verifying'
                ? 'Confirming your verification link with @ants/api.'
                : status === 'verified'
                  ? 'Your ANTs account email is confirmed across Study and Flow.'
                  : 'We could not verify this email link.'}
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-4">
            {status === 'verifying' && (
              <div className="flex items-center gap-2.5 rounded-lg bg-surface-inset px-3.5 py-3 text-xs font-medium text-foreground-muted">
                <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden="true" />
                <span>Checking verification token…</span>
              </div>
            )}

            {status === 'verified' && (
              <div
                role="status"
                className="flex items-center gap-2 rounded-lg bg-success-tint px-3.5 py-3 text-xs font-medium text-on-success-tint"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                <span>
                  Verified{' '}
                  {verifiedEmail ? (
                    <span className="font-mono font-semibold">{verifiedEmail}</span>
                  ) : (
                    'your email address'
                  )}
                  .
                </span>
              </div>
            )}

            {status === 'error' && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-lg bg-destructive-tint px-3.5 py-3 text-xs font-medium text-on-destructive-tint"
              >
                <XCircle className="h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
                <span>{errorMessage ?? 'This verification link is invalid or expired.'}</span>
              </div>
            )}

            <div className="pt-1">
              <Link href={isAuthenticated ? '/' : '/login'}>
                <Button variant="primary" fullWidth>
                  {isAuthenticated ? 'Go to Study Dashboard' : 'Sign in to Study'}
                </Button>
              </Link>
            </div>
          </CardContent>

          <CardFooter className="justify-center">
            <Link
              href="/settings"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground-muted hover:text-foreground"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Account Settings</span>
            </Link>
          </CardFooter>
        </Card>
      </main>
    </div>
  );
}
