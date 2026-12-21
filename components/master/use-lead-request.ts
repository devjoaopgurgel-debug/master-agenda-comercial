'use client';

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { bindLeadRefresh, createLeadRefresh } from '@/lib/lead-refresh';
import { api } from './api';

export function useLeadRequest<T>(url: string, revision: number) {
  const { request } = useMemo(
    () => ({
      revision,
      request: createLeadRefresh<T>(async (signal) => {
        try {
          return await api<T>(url, {
            signal,
            cache: 'no-store',
            credentials: 'same-origin',
          });
        } catch (error) {
          if (error instanceof TypeError || error instanceof SyntaxError)
            throw new Error(
              'Não foi possível confirmar os dados. Tente novamente.',
            );
          throw error;
        }
      }),
    }),
    [url, revision],
  );
  const snapshot = useSyncExternalStore(
    request.subscribe,
    request.getSnapshot,
    request.getServerSnapshot,
  );

  useEffect(
    () => bindLeadRefresh(request, window, document, () => navigator.onLine),
    [request],
  );

  return {
    snapshot,
    isCurrent: request.isCurrent,
    result:
      snapshot.status === 'ready'
        ? { data: snapshot.data, error: undefined }
        : snapshot.status === 'error'
          ? { data: undefined, error: snapshot.error }
          : undefined,
  };
}
