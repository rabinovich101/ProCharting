'use client';

import { useEffect, useRef, useState } from 'react';

import type { HealthLogLevel, HealthSnapshot } from '../types/health';

const REFRESH_INTERVAL_MS = 10_000;
const SEARCH_DELAY_MS = 250;

interface HealthFilters {
  service?: string;
  level: HealthLogLevel | 'all';
  since: string;
  query: string;
}

export function useHealthSnapshot(filters: HealthFilters, isPaused: boolean) {
  const [snapshot, setSnapshot] = useState<HealthSnapshot | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [hasExpiredSession, setHasExpiredSession] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [searchQuery, setSearchQuery] = useState(filters.query);
  const isPausedReference = useRef(isPaused);
  const snapshotQueryReference = useRef('');

  useEffect(() => {
    isPausedReference.current = isPaused;
  }, [isPaused]);

  useEffect(() => {
    const timeout = window.setTimeout(() => setSearchQuery(filters.query), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timeout);
  }, [filters.query]);

  useEffect(() => {
    const controller = new AbortController();
    let isRequestPending = false;
    let isSessionExpired = false;

    const loadSnapshot = async () => {
      if (isRequestPending || isSessionExpired) return;
      isRequestPending = true;
      setIsRefreshing(true);
      const searchParams = new URLSearchParams({
        level: filters.level,
        since: filters.since,
        query: searchQuery,
      });
      if (filters.service) searchParams.set('service', filters.service);
      const snapshotQuery = searchParams.toString();
      const canRetainLogs = snapshotQueryReference.current === snapshotQuery;
      if (!canRetainLogs) {
        setSnapshot((previous) =>
          previous
            ? {
                ...previous,
                logs: { ...previous.logs, entries: [], truncated: false },
              }
            : null,
        );
      }

      try {
        const response = await fetch(`/admin/health/data?${searchParams}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (response.status === 401 || response.status === 403 || response.redirected) {
          isSessionExpired = true;
          setSnapshot(null);
          setHasExpiredSession(true);
          return;
        }
        if (!response.ok) throw new Error('Health snapshot request failed.');
        const nextSnapshot: HealthSnapshot = await response.json();
        if (controller.signal.aborted) return;
        setSnapshot((previous) => {
          if (
            nextSnapshot.collection?.status !== 'stale' ||
            nextSnapshot.logs.archive ||
            !canRetainLogs ||
            !previous
          ) {
            return nextSnapshot;
          }
          return {
            ...nextSnapshot,
            collection: {
              ...nextSnapshot.collection,
              lastSuccessAt: previous.collection?.lastSuccessAt ?? previous.checkedAt,
            },
            logs: { ...previous.logs, sources: nextSnapshot.logs.sources },
          };
        });
        snapshotQueryReference.current = snapshotQuery;
        setHasError(nextSnapshot.collection?.status === 'stale');
      } catch {
        if (!controller.signal.aborted) setHasError(true);
      } finally {
        isRequestPending = false;
        if (!controller.signal.aborted) setIsRefreshing(false);
      }
    };

    void loadSnapshot();
    const interval = window.setInterval(() => {
      if (!isPausedReference.current && document.visibilityState === 'visible') void loadSnapshot();
    }, REFRESH_INTERVAL_MS);
    const handleVisibilityChange = () => {
      if (!isPausedReference.current && document.visibilityState === 'visible') void loadSnapshot();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [filters.level, filters.service, filters.since, refreshVersion, searchQuery]);

  return {
    snapshot,
    isRefreshing,
    hasError,
    hasExpiredSession,
    refresh: () => setRefreshVersion((version) => version + 1),
  };
}
