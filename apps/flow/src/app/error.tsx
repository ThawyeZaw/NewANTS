'use client';

import React, { useEffect } from 'react';
import { ArrowLeft, RotateCcw } from 'lucide-react';
import { AntMascot, Badge, Button, Card, CardContent } from '@ants/ui';

export default function FlowAppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[ants-flow:error]', error);
  }, [error]);

  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center px-4 py-12">
      <Card className="w-full max-w-md">
        <CardContent className="flex flex-col items-center text-center gap-5 py-8">
          <AntMascot
            mood="curious"
            app="flow"
            size="md"
            interactive
            ariaLabel=""
            speech="Milo hit an unexpected snag. Let’s try reloading this view!"
          />
          <div className="space-y-2">
            <Badge variant="editorial" mono className="mx-auto">
              Runtime Recovery
            </Badge>
            <h1 className="text-xl font-extrabold tracking-tight text-foreground">
              Something went wrong in Flow
            </h1>
            <p className="text-xs leading-relaxed text-foreground-muted">
              {error?.message || 'An unexpected error interrupted this workspace view.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => reset()}
              leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Try Again
            </Button>
            <a
              href="/pomodoro"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface-card px-3 text-xs font-semibold text-foreground transition-colors hover:bg-surface-inset"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Flow Pomodoro</span>
            </a>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
