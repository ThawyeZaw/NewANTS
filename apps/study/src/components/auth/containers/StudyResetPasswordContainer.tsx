'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, CheckCircle2, Eye, EyeOff, KeyRound } from 'lucide-react';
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
  Input,
  ThemeToggle,
} from '@ants/ui';
import { buildCrossSubdomainAppUrl, useSession } from '@ants/auth-client';

export function StudyResetPasswordContainer() {
  const { resetPassword } = useSession();
  const [token, setToken] = useState<string>('');
  const [tokenChecked, setTokenChecked] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [useLocalUrls, setUseLocalUrls] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    document.title = 'Reset Password · Study — The ANTs IGCSE & IAL Academic Tracker';
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const host = window.location.hostname.toLowerCase();
    setUseLocalUrls(host === 'localhost' || host === '127.0.0.1');
    const params = new URLSearchParams(window.location.search);
    setToken(params.get('token')?.trim() ?? '');
    setTokenChecked(true);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!token || token.length < 16) {
      setError('This password reset link is missing or malformed. Please request a new one.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await resetPassword({ token, password });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setSuccess(true);
    } finally {
      setSubmitting(false);
    }
  };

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
              <AntMascot variant="avatar" size={36} mood={success ? 'celebrating' : 'curious'} app="study" ariaLabel="" />
              <CardTitle className="text-xl font-extrabold tracking-tight">
                {success ? 'Password updated' : 'Choose a new password'}
              </CardTitle>
            </div>
            <CardDescription>
              {success
                ? 'Your ANTs password has been reset across both Study and Flow.'
                : 'Enter a new password of at least 8 characters for your ANTs account.'}
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-4">
            {error && (
              <div
                role="alert"
                className="rounded-lg bg-destructive-tint px-3.5 py-2.5 text-xs font-medium text-on-destructive-tint"
              >
                {error}
              </div>
            )}

            {success ? (
              <div
                role="status"
                className="flex items-center gap-2 rounded-lg bg-success-tint px-3.5 py-2.5 text-xs font-medium text-on-success-tint"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                <span>All previous sessions were signed out for your security. Sign in with your new password.</span>
              </div>
            ) : tokenChecked && !token ? (
              <div
                role="alert"
                className="rounded-lg bg-destructive-tint px-3.5 py-2.5 text-xs font-medium text-on-destructive-tint"
              >
                No reset token was found in this URL. Please request a fresh password reset link from the Sign In page.
              </div>
            ) : (
              <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5" noValidate>
                <Input
                  label="New password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  leftIcon={<KeyRound className="h-4 w-4" />}
                  rightIcon={
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="text-foreground-muted hover:text-foreground"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  }
                />

                <Input
                  label="Confirm new password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder="Re-enter your new password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  leftIcon={<KeyRound className="h-4 w-4" />}
                />

                <Button type="submit" variant="primary" fullWidth isLoading={submitting}>
                  Reset Password
                </Button>
              </form>
            )}
          </CardContent>

          <CardFooter className="justify-center">
            <Link
              href="/login"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-on-primary-tint hover:underline"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{success ? 'Continue to Sign In' : 'Back to Sign In'}</span>
            </Link>
          </CardFooter>
        </Card>
      </main>
    </div>
  );
}
