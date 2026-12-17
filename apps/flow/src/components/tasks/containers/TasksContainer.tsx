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
  buildTasksStateFromDtos,
  fetchFlowTasks,
  saveFlowTimetableBlock,
  syncFlowTasks,
} from '../../../lib/flow-api';
import type { PlannerTask, TasksPersistedState } from '../../../lib/tasks/engine';
import { toIsoDate, type TimetableBlock } from '../../../lib/timetable/engine';
import { FlowShellView } from '../../layout/views/FlowShellView';
import { TaskPlannerView } from '../views/TaskPlannerView';

export function TasksContainer() {
  const router = useRouter();
  const { status, user, profile, signOut } = useSession();
  const [hydrationKey, setHydrationKey] = useState(0);
  const [d1State, setD1State] = useState<TasksPersistedState | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const syncTimerRef = useRef<number | null>(null);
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

  const loadTasks = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchFlowTasks();
      const todayIso = toIsoDate(new Date());
      setD1State(buildTasksStateFromDtos(res.tasks, todayIso));
      setHydrationKey((k) => k + 1);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Unable to load your tasks from D1.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated) {
      setD1State(undefined);
      setLoadError(null);
      setSyncError(null);
      return;
    }

    void loadTasks();
  }, [isAuthenticated, user?.id, loadTasks]);

  useEffect(() => {
    return () => {
      if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    };
  }, []);

  const handleNavigate = (path: string) => {
    if (path.startsWith('http://') || path.startsWith('https://')) {
      window.location.href = path;
      return;
    }
    router.push(path);
  };

  const handleStateChange = (nextState: TasksPersistedState) => {
    if (!isAuthenticated) return;
    if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    const runSync = async () => {
      try {
        await syncFlowTasks(nextState.tasks);
        setSyncError(null);
        retrySyncRef.current = null;
      } catch (err) {
        retrySyncRef.current = runSync;
        setSyncError(
          err instanceof Error ? err.message : 'Failed to sync tasks to D1.'
        );
      }
    };
    syncTimerRef.current = window.setTimeout(() => {
      void runSync();
    }, 350);
  };

  const handleTaskScheduled = (_task: PlannerTask, block: TimetableBlock) => {
    if (!isAuthenticated) return;
    const runScheduleSave = async () => {
      try {
        await saveFlowTimetableBlock(block, true);
        setSyncError(null);
        retrySyncRef.current = null;
      } catch (err) {
        retrySyncRef.current = runScheduleSave;
        setSyncError(
          err instanceof Error
            ? err.message
            : 'Task saved, but failed to schedule timetable block in D1.'
        );
      }
    };
    void runScheduleSave();
  };

  if (status === 'loading' || (isAuthenticated && loading && !d1State)) {
    return (
      <FlowShellView
        activeSection="tasks"
        tabs={[]}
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
              Loading your synced Flow tasks from D1...
            </p>
          </CardContent>
        </Card>
      </FlowShellView>
    );
  }

  if (!isAuthenticated) {
    return (
      <FlowShellView
        activeSection="tasks"
        tabs={[]}
        hideGuestBanner
        user={null}
        onUserMenuNavigate={handleNavigate}
        headerActions={<ThemeToggle />}
      >
        <WorkspaceAuthGateView
          variant="gate"
          app="flow"
          routePath="/tasks"
          featureTitle="Flow Task Planner"
          featureDescription="Sign in to sync P1–P4 tasks, subtasks, and timetable blocks across your devices."
          onSignIn={() => router.push('/login?redirect=%2Ftasks')}
          onSignUp={() => router.push('/signup?redirect=%2Ftasks')}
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
        activeSection="tasks"
        tabs={[]}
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
                  Unable to load tasks
                </p>
                <p className="text-xs text-foreground-muted">{loadError}</p>
              </div>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void loadTasks()}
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
      <TaskPlannerView
        key={`d1-${hydrationKey}`}
        initialState={d1State}
        persistToLocalStorage={false}
        user={activeUser}
        onStateChange={handleStateChange}
        onTaskScheduled={handleTaskScheduled}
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
