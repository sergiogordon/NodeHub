// Visibility changes can share a read. A completed turn or settings change
// needs fresh data, even when an earlier request hasn't returned yet.
export function createStatusReader<T>(read: (signal: AbortSignal) => Promise<T>, publish: (value: T | null) => void) {
  let active = false;
  let pending: AbortController | undefined;

  async function refresh() {
    if (!active) return;
    pending?.abort();
    const request = new AbortController();
    pending = request;
    try {
      const status = await read(request.signal);
      if (!request.signal.aborted) publish(status);
    } catch {
      // Keep the current owner's status through a transient failure.
    } finally {
      if (pending === request) pending = undefined;
    }
  }

  function reset() {
    active = false;
    pending?.abort();
    pending = undefined;
  }

  return {
    refresh,
    reset,
    changeScope(scope: string | null) {
      reset();
      publish(null);
      active = scope !== null;
      if (active) void refresh();
    },
    onVisible() {
      if (!pending) void refresh();
    },
  };
}
