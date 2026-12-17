'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Loader2, RefreshCw, X } from 'lucide-react';
import {
  Button,
  Card,
  CardContent,
  ThemeToggle,
  emitMiloCheer,
  type MockUserProfile,
  type UserRole,
} from '@ants/ui';
import { useSession } from '@ants/auth-client';
import {
  fetchFlowPomodoroState,
  fetchFlowTasks,
  logFlowPomodoroSession,
  mapFlowTaskDtoToPlanner,
  mapPomodoroDtoToPersisted,
  saveFlowPomodoroSettings,
  syncFlowTasks,
} from '../../../lib/flow-api';
import type {
  PomodoroPersistedState,
  PomodoroSessionRecord,
  PomodoroSettings,
  PomodoroTask,
} from '../../../lib/pomodoro/engine';
import type { PlannerTask } from '../../../lib/tasks/engine';
import { FlowShellView } from '../../layout/views/FlowShellView';
import { PomodoroView } from '../views/PomodoroView';

export function PomodoroContainer() {
  const router = useRouter();
  const { status, user, profile, refresh, signOut } = useSession();
  const [hydrationKey, setHydrationKey] = useState(0);
  const [d1State, setD1State] = useState<PomodoroPersistedState | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const d1TasksMapRef = useRef<Map<string, PlannerTask>>(new Map());
  const settingsTimerRef = useRef<number | null>(null);
  const tasksTimerRef = useRef<number | null>(null);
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

  const loadPomodoro = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [pomodoroDto, tasksDto] = await Promise.all([
        fetchFlowPomodoroState(),
        fetchFlowTasks(),
      ]);
      const map = new Map<string, PlannerTask>();
      for (const t of tasksDto.tasks) {
        map.set(t.id, mapFlowTaskDtoToPlanner(t));
      }
      d1TasksMapRef.current = map;
      setD1State(mapPomodoroDtoToPersisted(pomodoroDto, tasksDto.tasks));
      setHydrationKey((k) => k + 1);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Unable to load Pomodoro state from D1.'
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
      d1TasksMapRef.current = new Map();
      return;
    }

    void loadPomodoro();
  }, [isAuthenticated, user?.id, loadPomodoro]);

  useEffect(() => {
    return () => {
      if (settingsTimerRef.current) window.clearTimeout(settingsTimerRef.current);
      if (tasksTimerRef.current) window.clearTimeout(tasksTimerRef.current);
    };
  }, []);

  const handleNavigate = (path: string) => {
    if (path.startsWith('http://') || path.startsWith('https://')) {
      window.location.href = path;
      return;
    }
    router.push(path);
  };

  const handleSessionLogged = (record: PomodoroSessionRecord) => {
    if (!isAuthenticated) return;
    const runLog = async () => {
      try {
        const logged = await logFlowPomodoroSession(record);
        setSyncError(null);
        retrySyncRef.current = null;
        if (logged.xpAwarded > 0) {
          emitMiloCheer({
            message: `Celebrate focus! Logged ${Math.max(1, Math.round(logged.durationSeconds / 60))}m Pomodoro to your D1 ledger.`,
            mood: 'celebrating',
            badge: '+15 XP synced',
          });
          void refresh();
        }
      } catch (err) {
        retrySyncRef.current = runLog;
        setSyncError(
          err instanceof Error ? err.message : 'Failed to log Pomodoro session to D1.'
        );
      }
    };
    void runLog();
  };

  const handleSettingsChange = (settings: PomodoroSettings) => {
    if (!isAuthenticated) return;
    if (settingsTimerRef.current) window.clearTimeout(settingsTimerRef.current);
    const runSave = async () => {
      try {
        await saveFlowPomodoroSettings(settings);
        setSyncError(null);
        retrySyncRef.current = null;
      } catch (err) {
        retrySyncRef.current = runSave;
        setSyncError(
          err instanceof Error ? err.message : 'Failed to save Pomodoro settings to D1.'
        );
      }
    };
    settingsTimerRef.current = window.setTimeout(() => {
      void runSave();
    }, 350);
  };

  const handleTasksChange = (pomodoroTasks: PomodoroTask[]) => {
    if (!isAuthenticated) return;
    if (tasksTimerRef.current) window.clearTimeout(tasksTimerRef.current);
    const runTaskSync = async () => {
      try {
        const nextMap = new Map<string, PlannerTask>();
        const merged: PlannerTask[] = pomodoroTasks.map((pt) => {
          const existing = d1TasksMapRef.current.get(pt.id);
          const nextTask: PlannerTask = {
            id: pt.id,
            title: pt.title,
            notes: existing?.notes,
            priority: existing?.priority ?? 'P2',
            dueDate: existing?.dueDate,
            tags: existing?.tags ?? [],
            estimatedMinutes: existing?.estimatedMinutes ?? pt.estimatedPomodoros * 25,
            pomodorosPlanned: pt.estimatedPomodoros,
            pomodorosDone: pt.completedPomodoros,
            inTodayFocus: existing?.inTodayFocus ?? true,
            done: pt.done,
            subtasks: existing?.subtasks ?? [],
            linkedBlockId: existing?.linkedBlockId,
            createdAt: existing?.createdAt ?? pt.createdAt,
          };
          nextMap.set(nextTask.id, nextTask);
          return nextTask;
        });
        d1TasksMapRef.current = nextMap;
        await syncFlowTasks(merged);
        setSyncError(null);
        retrySyncRef.current = null;
      } catch (err) {
        retrySyncRef.current = runTaskSync;
        setSyncError(
          err instanceof Error ? err.message : 'Failed to sync Pomodoro tasks to D1.'
        );
      }
    };
    tasksTimerRef.current = window.setTimeout(() => {
      void runTaskSync();
    }, 400);
  };

  if (isAuthenticated && loading && !d1State) {
    return (
      <FlowShellView
        activeSection="pomodoro"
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
              Loading your synced Pomodoro timer &amp; focus history from D1...
            </p>
          </CardContent>
        </Card>
      </FlowShellView>
    );
  }

  if (isAuthenticated && loadError && !d1State) {
    return (
      <FlowShellView
        activeSection="pomodoro"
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
                  Unable to load synced Pomodoro state
                </p>
                <p className="text-xs text-foreground-muted">{loadError}</p>
              </div>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void loadPomodoro()}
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
      <PomodoroView
        key={isAuthenticated ? `d1-${hydrationKey}` : 'guest'}
        initialState={isAuthenticated ? d1State : undefined}
        persistToLocalStorage={!isAuthenticated}
        user={activeUser}
        onSessionLogged={handleSessionLogged}
        onSettingsChange={handleSettingsChange}
        onTasksChange={handleTasksChange}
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
