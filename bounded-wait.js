// Bound a wait without claiming to cancel a provider that has no cancellation API.
// The caller must invalidate any late continuation that could change authority.
export function boundedWait(value, { signal, timeoutMs, message = '等待超时。', onTimeout } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const finish = (handler, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      handler(result);
    };
    const abort = () => finish(reject, new Error('请求已取消。'));
    // Attach both observers even on pre-abort so late rejection is always consumed.
    Promise.resolve(value).then(result => finish(resolve, result), error => finish(reject, error));
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (timeoutMs !== undefined) timer = setTimeout(() => {
      if (settled) return;
      onTimeout?.();
      finish(reject, new Error(message));
    }, timeoutMs);
  });
}

export const RESTORE_TIMEOUT_MS = 10000;
// The installed credential provider allows 30 seconds for its writer lock.
export const STORE_TIMEOUT_MS = 35000;
