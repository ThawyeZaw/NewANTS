'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import {
  Button,
  Card,
  CardContent,
  ThemeToggle,
  UserProfileView,
  normalizeProfileHandle,
  type MockUserProfile,
  type PublicProfileSwitchItem,
  type SharedUserProfileData,
  type UserRole,
} from '@ants/ui';
import { useSession } from '@ants/auth-client';
import {
  FlowApiError,
  fetchPublicAccountProfile,
  mapAccountDtoToSharedProfile,
} from '../../../lib/flow-api';
import { FlowShellView } from '../../layout/views/FlowShellView';

export interface FlowProfileContainerProps {
  handle: string;
}

function resolveClientHandle(fallbackHandle: string): string {
  if (typeof window === 'undefined') return fallbackHandle;
  const segments = window.location.pathname.split('/').filter(Boolean);
  const rawSegment = segments[0];
  if (rawSegment && rawSegment.startsWith('@')) {
    try {
      return decodeURIComponent(rawSegment);
    } catch {
      return rawSegment;
    }
  }
  return fallbackHandle;
}

export function FlowProfileContainer({ handle }: FlowProfileContainerProps) {
  const router = useRouter();
  const { status, user, profile: sessionProfile, signOut } = useSession();
  const [effectiveHandle, setEffectiveHandle] = useState(handle);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [profile, setProfile] = useState<SharedUserProfileData | null>(null);
  const [isOwnProfile, setIsOwnProfile] = useState(false);
  const [availableProfiles, setAvailableProfiles] = useState<PublicProfileSwitchItem[]>([]);

  useEffect(() => {
    setEffectiveHandle(resolveClientHandle(handle));
  }, [handle]);

  const normalizedHandle = useMemo(
    () => normalizeProfileHandle(effectiveHandle),
    [effectiveHandle]
  );

  const loadProfile = useCallback(async () => {
    if (!normalizedHandle) {
      setProfile(null);
      setLoadError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchPublicAccountProfile(normalizedHandle);
      const mapped = mapAccountDtoToSharedProfile(res.profile);
      setProfile(mapped);
      setIsOwnProfile(res.isOwnProfile);
      setAvailableProfiles(res.availableProfiles);
    } catch (err) {
      if (err instanceof FlowApiError && err.status === 404) {
        setProfile(null);
        setLoadError(null);
      } else {
        setProfile(null);
        setLoadError(
          err instanceof Error
            ? err.message
            : 'Unable to load this ANTs profile right now.'
        );
      }
    } finally {
      setLoading(false);
    }
  }, [normalizedHandle]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile, user?.id]);

  useEffect(() => {
    document.title = profile
      ? `${profile.name} (@${profile.username}) · The ANTs Profile`
      : `@${normalizedHandle || 'profile'} · The ANTs`;
  }, [profile, normalizedHandle]);

  const activeMenuUser: MockUserProfile | null = useMemo(() => {
    if (status !== 'authenticated' || !user) return null;
    return {
      id: user.id,
      name: user.name,
      username: user.username,
      email: user.email,
      role: user.role as UserRole,
      roles: user.roles as UserRole[],
      xp: sessionProfile?.xp ?? 0,
      streakDays: sessionProfile?.streakDays ?? 0,
      telegramConnected:
        sessionProfile?.telegramStatus === 'linked' ||
        sessionProfile?.telegramStatus === 'connected',
      curriculumLabel: sessionProfile?.curriculumLabel,
    };
  }, [status, user, sessionProfile]);

  const handleNavigate = (path: string) => {
    if (path.startsWith('http://') || path.startsWith('https://')) {
      window.location.href = path;
      return;
    }
    router.push(path);
  };

  return (
    <FlowShellView
      activeSection="profile"
      tabs={[]}
      contentWidth="wide"
      hideGuestBanner
      user={activeMenuUser}
      onSignOut={() => void signOut()}
      onUserMenuNavigate={handleNavigate}
      headerActions={<ThemeToggle />}
    >
      {loading ? (
        <Card>
          <CardContent className="flex items-center gap-3 py-10">
            <Loader2 className="h-5 w-5 animate-spin text-primary" aria-hidden="true" />
            <p className="text-sm text-foreground-muted">
              Loading public ANTs profile <span className="font-mono">@{normalizedHandle}</span>...
            </p>
          </CardContent>
        </Card>
      ) : loadError ? (
        <Card>
          <CardContent className="flex flex-col items-start gap-4 py-8 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <AlertTriangle className="h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
              <div>
                <p className="text-sm font-semibold text-foreground">
                  Unable to load @{normalizedHandle}
                </p>
                <p className="text-xs text-foreground-muted">{loadError}</p>
              </div>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void loadProfile()}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : (
        <UserProfileView
          profile={profile}
          requestedHandle={normalizedHandle}
          isOwnProfile={isOwnProfile}
          availableProfiles={availableProfiles}
          onNavigate={handleNavigate}
        />
      )}
    </FlowShellView>
  );
}
