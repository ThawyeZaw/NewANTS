'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Loader2, RefreshCw, X } from 'lucide-react';
import {
  Button,
  Card,
  CardContent,
  ThemeToggle,
  WorkspaceAuthGateView,
  type MockUserProfile,
  type UserRole,
} from '@ants/ui';
import { buildCrossSubdomainAppUrl, useSession } from '@ants/auth-client';
import {
  buildTimetableStateFromBootstrap,
  deleteFlowTimetableBlock,
  fetchFlowTasks,
  fetchFlowTimetableBootstrap,
  mapFlowTaskDtoToPlanner,
  mapSyncedExams,
  saveFlowTimetableBlock,
} from '../../../lib/flow-api';
import {
  toIsoDate,
  type ReminderLeadMinutes,
  type SyncedExamCountdown,
  type TimetableBlock,
  type TimetablePersistedState,
} from '../../../lib/timetable/engine';
import { FlowShellView } from '../../layout/views/FlowShellView';
import { SmartTimetableView } from '../views/SmartTimetableView';

export function TimetableContainer() {
  const router = useRouter();
  const { status, user, profile, signOut } = useSession();
  const [hydrationKey, setHydrationKey] = useState(0);
  const [d1State, setD1State] = useState<TimetablePersistedState | undefined>(undefined);
  const [d1Exams, setD1Exams] = useState<SyncedExamCountdown[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const latestBlocksRef = useRef<TimetableBlock[]>([]);
  const retrySyncRef = useRef<(() => Promise<void>) | null>(null);

  const isAuthenticated = status === 'authenticated' && Boolean(user);

  const activeUser: MockUserProfile | null = useMemo(() => {
    if (!isAuthenticated || !user) return null;
    return {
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
    };
  }, [isAuthenticated, user, profile]);

  const loadTimetable = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [bootstrap, tasksRes] = await Promise.all([
        fetchFlowTimetableBootstrap(),
        fetchFlowTasks(),
      ]);
      const todayIso = toIsoDate(new Date());
      const nextState = buildTimetableStateFromBootstrap(
        bootstrap,
        todayIso,
        tasksRes.tasks.map(mapFlowTaskDtoToPlanner)
      );
      latestBlocksRef.current = nextState.blocks;
      setD1State(nextState);
      setD1Exams(mapSyncedExams(bootstrap));
      setHydrationKey((k) => k + 1);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Unable to load your timetable from D1.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated) {
      setD1State(undefined);
      setD1Exams([]);
      setLoadError(null);
      setSyncError(null);
      return;
    }

    void loadTimetable();
  }, [isAuthenticated, user?.id, loadTimetable]);

  const handleNavigate = (path: string) => {
    if (path.startsWith('http://') || path.startsWith('https://')) {
      window.location.href = path;
      return;
    }
    router.push(path);
  };

  const handleStateChange = (nextState: TimetablePersistedState) => {
    latestBlocksRef.current = nextState.blocks;
  };

  const handleBlockSaved = (block: TimetableBlock, isNew: boolean) => {
    if (!isAuthenticated) return;
    const runSave = async () => {
      try {
        await saveFlowTimetableBlock(block, isNew);
        setSyncError(null);
        retrySyncRef.current = null;
      } catch (err) {
        retrySyncRef.current = runSave;
        setSyncError(
          err instanceof Error ? err.message : 'Failed to save timetable block to D1.'
        );
      }
    };
    void runSave();
  };

  const handleBlockDeleted = (blockId: string) => {
    if (!isAuthenticated) return;
    const runDelete = async () => {
      try {
        await deleteFlowTimetableBlock(blockId);
        setSyncError(null);
        retrySyncRef.current = null;
      } catch (err) {
        retrySyncRef.current = runDelete;
        setSyncError(
          err instanceof Error ? err.message : 'Failed to delete timetable block from D1.'
        );
      }
    };
    void runDelete();
  };

  const handleReminderSaved = (
    blockId: string,
    config: { enabled: boolean; leadMinutes: ReminderLeadMinutes; note?: string }
  ) => {
    if (!isAuthenticated) return;
    const target = latestBlocksRef.current.find((b) => b.id === blockId);
    if (!target) return;
    const updatedBlock: TimetableBlock = {
      ...target,
      telegramReminder: config,
    };
    const runReminderSave = async () => {
      try {
        await saveFlowTimetableBlock(updatedBlock, false);
        setSyncError(null);
        retrySyncRef.current = null;
      } catch (err) {
        retrySyncRef.current = runReminderSave;
        setSyncError(
          err instanceof Error ? err.message : 'Failed to update Telegram block reminder in D1.'
        );
      }
    };
    void runReminderSave();
  };

  if (status === 'loading' || (isAuthenticated && loading && !d1State)) {
    return (
      <FlowShellView
        activeSection="timetable"
        tabs={[]}
        contentWidth="wide"
        hideGuestBanner
        user={activeUser}
        onSignOut={() => void signOut()}
        onUserMenuNavigate={handleNavigate}
        headerActions={<ThemeToggle />}
      >
        <Card>
          <CardContent className="flex items-center gap-3 py-10">
            <Loader2 className="h-5 w-5 animate-spin text-primary" aria-hidden="true" />
            <p className="text-sm text-foreground-muted">
              Loading your Smart Timetable &amp; synced exam countdowns from D1...
            </p>
          </CardContent>
        </Card>
      </FlowShellView>
    );
  }

  if (!isAuthenticated) {
    return (
      <FlowShellView
        activeSection="timetable"
        tabs={[]}
        contentWidth="wide"
        hideGuestBanner
        user={null}
        onUserMenuNavigate={handleNavigate}
        headerActions={<ThemeToggle />}
      >
        <WorkspaceAuthGateView
          variant="gate"
          app="flow"
          routePath="/timetable"
          featureTitle="Flow Smart Timetable"
          featureDescription="Sign in to sync your 24h time-blocking calendar, Study exam countdowns, and 5-minute Telegram reminders."
          onSignIn={() => router.push('/login?redirect=%2Ftimetable')}
          onSignUp={() => router.push('/signup?redirect=%2Ftimetable')}
          onNavigate={handleNavigate}
          flowUrl={buildCrossSubdomainAppUrl('flow', '')}
          studyUrl={buildCrossSubdomainAppUrl('study', '')}
        />
      </FlowShellView>
    );
  }

  if (loadError && !d1State) {
    return (
      <FlowShellView
        activeSection="timetable"
        tabs={[]}
        contentWidth="wide"
        hideGuestBanner
        user={activeUser}
        onSignOut={() => void signOut()}
        onUserMenuNavigate={handleNavigate}
        headerActions={<ThemeToggle />}
      >
        <Card>
          <CardContent className="flex flex-col items-start gap-4 py-8 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <AlertTriangle className="h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
              <div>
                <p className="text-sm font-semibold text-foreground">
                  Unable to load timetable
                </p>
                <p className="text-xs text-foreground-muted">{loadError}</p>
              </div>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void loadTimetable()}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Retry
            </Button>
          </CardContent>
        </Card>
      </FlowShellView>
    );
  }

  return (
    <>
      <SmartTimetableView
        key={`d1-${hydrationKey}`}
        initialState={d1State}
        exams={d1Exams}
        persistToLocalStorage={false}
        user={activeUser}
        onStateChange={handleStateChange}
        onBlockSaved={handleBlockSaved}
        onBlockDeleted={handleBlockDeleted}
        onReminderSaved={handleReminderSaved}
      />

      {syncError && (
        <div
          role="alert"
          className="fixed bottom-20 left-1/2 z-40 flex w-[min(92vw,32rem)] -translate-x-1/2 items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-surface-elevated px-4 py-3 text-xs shadow-[var(--shadow-tier-3)] md:bottom-5"
        >
          <div className="flex min-w-0 items-center gap-2 text-destructive">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="truncate font-medium">{syncError}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {retrySyncRef.current && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void retrySyncRef.current?.()}
              >
                Retry
              </Button>
            )}
            <button
              type="button"
              aria-label="Dismiss sync error"
              onClick={() => setSyncError(null)}
              className="rounded p-1 text-foreground-muted hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
