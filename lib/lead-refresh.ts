export type LeadRequestSnapshot<T> =
  | { status: 'loading' }
  | { status: 'ready'; data: T; lease: symbol }
  | { status: 'error'; error: string };

// One request owns the visible snapshot. Even a transport that ignores abort
// cannot publish data after cancellation, timeout, or replacement.
export function createLeadRefresh<T>(
  fetchData: (signal: AbortSignal) => Promise<T>,
  timeoutMs = 10_000,
) {
  const initial: LeadRequestSnapshot<T> = { status: 'loading' };
  let snapshot: LeadRequestSnapshot<T> = initial;
  let pending:
    | { controller: AbortController; timer: ReturnType<typeof setTimeout> }
    | undefined;
  const listeners = new Set<() => void>();

  function publish(value: LeadRequestSnapshot<T>) {
    snapshot = value;
    for (const listener of listeners) listener();
  }

  function cancel() {
    if (!pending) return;
    const request = pending;
    pending = undefined;
    clearTimeout(request.timer);
    request.controller.abort();
  }

  function clear(message?: string) {
    cancel();
    publish(
      message ? { status: 'error', error: message } : { status: 'loading' },
    );
  }

  async function refresh() {
    clear();
    const controller = new AbortController();
    const request = {
      controller,
      timer: setTimeout(() => {
        if (pending !== request) return;
        clear('A consulta demorou mais de 10 segundos. Tente novamente.');
      }, timeoutMs),
    };
    pending = request;
    try {
      const data = await fetchData(controller.signal);
      if (pending === request && !controller.signal.aborted)
        publish({ status: 'ready', data, lease: Symbol() });
    } catch (error) {
      if (pending === request)
        publish({
          status: 'error',
          error:
            error instanceof Error
              ? error.message
              : 'Não foi possível confirmar os leads.',
        });
    } finally {
      clearTimeout(request.timer);
      if (pending === request) pending = undefined;
    }
  }

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    getServerSnapshot: () => initial,
    refresh,
    clear,
    isCurrent: (lease: symbol | undefined) =>
      snapshot.status === 'ready' && snapshot.lease === lease,
  };
}

type RefreshLifecycle = Pick<
  Window,
  'addEventListener' | 'removeEventListener'
>;
type RefreshDocument = Pick<
  Document,
  'addEventListener' | 'removeEventListener' | 'visibilityState'
>;

export function bindLeadRefresh(
  request: { clear: (message?: string) => void; refresh: () => Promise<void> },
  browser: RefreshLifecycle,
  page: RefreshDocument,
  isOnline: () => boolean,
  intervalMs = 30_000,
) {
  let pageActive = true;
  function revalidate() {
    if (!isOnline()) request.clear('Sem conexão. Os dados foram ocultados.');
    else if (!pageActive || page.visibilityState !== 'visible') request.clear();
    else void request.refresh();
  }
  function onHide() {
    pageActive = false;
    request.clear();
  }
  function onShow() {
    pageActive = true;
    revalidate();
  }
  revalidate();
  const timer = setInterval(revalidate, intervalMs);
  page.addEventListener('visibilitychange', revalidate);
  browser.addEventListener('offline', revalidate);
  browser.addEventListener('online', revalidate);
  browser.addEventListener('pagehide', onHide);
  browser.addEventListener('pageshow', onShow);
  return () => {
    clearInterval(timer);
    page.removeEventListener('visibilitychange', revalidate);
    browser.removeEventListener('offline', revalidate);
    browser.removeEventListener('online', revalidate);
    browser.removeEventListener('pagehide', onHide);
    browser.removeEventListener('pageshow', onShow);
    request.clear();
  };
}
