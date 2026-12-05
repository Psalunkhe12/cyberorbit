import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  RealtimeControllerConfig,
  RealtimeSnapshot,
  RealtimeTableController,
} from '../lib/realtimeStream';
import { useOptionalAuth } from '../context/AuthContext';

function buildDisabledSnapshot<T>(page: number, pageSize: number): RealtimeSnapshot<T> {
  return {
    items: [],
    loading: false,
    connected: false,
    reconnecting: false,
    offline: false,
    stale: false,
    error: null,
    connectionState: 'connected',
    lastSyncedAt: null,
    pendingNewCount: 0,
    totalCount: null,
    page,
    pageSize,
    hasMore: false,
  };
}

export interface UseRealtimeControllerOptions<T, F>
  extends Omit<RealtimeControllerConfig<T, F>, 'page' | 'pageSize' | 'filters'> {
  enabled?: boolean;
  page?: number;
  pageSize?: number;
  filters?: F;
  filterKey?: string;
}

export function useRealtimeController<T, F = undefined>(
  options: UseRealtimeControllerOptions<T, F>
) {
  const {
    enabled = true,
    client,
    table,
    page = 1,
    pageSize = 50,
    filters,
    filterKey,
  } = options;

  const auth = useOptionalAuth();
  const scopeKey = auth?.user?.id ?? 'anon';

  const latestConfigRef = useRef(options);
  latestConfigRef.current = options;

  const controllerRef = useRef<RealtimeTableController<T, F> | null>(null);
  const [snapshot, setSnapshot] = useState<RealtimeSnapshot<T>>(() =>
    enabled
      ? new RealtimeTableController<T, F>({
          ...options,
          page,
          pageSize,
          filters,
        }).getSnapshot()
      : buildDisabledSnapshot<T>(page, pageSize)
  );

  useEffect(() => {
    if (!enabled) {
      controllerRef.current?.dispose();
      controllerRef.current = null;
      setSnapshot(buildDisabledSnapshot<T>(page, pageSize));
      return;
    }

    const cfg = latestConfigRef.current;
    const controller = new RealtimeTableController<T, F>({
      ...cfg,
      page: cfg.page ?? 1,
      pageSize: cfg.pageSize ?? 50,
      filters: cfg.filters,
    });
    controllerRef.current = controller;
    setSnapshot(controller.getSnapshot());

    const unsubscribe = controller.subscribeListener((next) => {
      setSnapshot(next);
    });
    controller.start();

    return () => {
      unsubscribe();
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [enabled, client, table, scopeKey]);

  const serializedFilterKey = useMemo(
    () => (filterKey !== undefined ? filterKey : JSON.stringify(filters ?? null)),
    [filterKey, filters]
  );

  useEffect(() => {
    if (!enabled || !controllerRef.current) return;
    controllerRef.current.updateOptions({
      page,
      pageSize,
      filters,
    });
  }, [enabled, page, pageSize, serializedFilterKey]);

  const reload = useCallback(async () => {
    if (controllerRef.current) {
      await controllerRef.current.reload();
    }
  }, []);

  const applyLocalMutation = useCallback((updater: (prev: T[]) => T[]) => {
    if (controllerRef.current) {
      controllerRef.current.applyLocalMutation(updater);
    } else {
      setSnapshot((prev) => ({ ...prev, items: updater(prev.items) }));
    }
  }, []);

  return {
    ...snapshot,
    isLive: snapshot.connected,
    reload,
    applyLocalMutation,
  };
}
