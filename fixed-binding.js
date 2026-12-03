import { createHash, randomBytes } from 'node:crypto';
import { boundedWait, RESTORE_TIMEOUT_MS, STORE_TIMEOUT_MS } from './bounded-wait.js';

// Public identity only. The matching manifest key is NOT an authentication secret.
export const FIXED_ORIGIN = 'chrome-extension://laeifjceckiaddmbicgacfgfdjbkeoob';
const KEY = 'dsh-gemini-bridge/fixed-local';
const validToken = token => typeof token === 'string' && /^[0-9a-f]{64}$/.test(token);

/** Machine-local secret + durable on/off/revocation; writes use DSH's credential seam. */
export function fixedBinding(ctx) {
  const store = ctx.get?.('credentials') ?? ctx.credentials;
  let grant;
  let disposed = false;
  let queue = Promise.resolve();
  const unpack = record => {
    if (record === undefined) return undefined;
    const value = record.kind === 'grant' && record.payload;
    if (!value || value.origin !== FIXED_ORIGIN || typeof value.enabled !== 'boolean' || typeof value.revoked !== 'boolean' || (!value.revoked && !validToken(value.token))) {
      throw new Error('本机固定绑定记录无效，请使用 /gemini-on 重新授权。');
    }
    return value;
  };
  let failure;
  let restoreActive = true;
  const failClosed = message => { failure = new Error(message); grant = undefined; };
  const ready = store ? boundedWait(Promise.resolve().then(() => store.readRecord(KEY)), {
    timeoutMs: RESTORE_TIMEOUT_MS,
    message: '10 秒内未能恢复 Gemini 凭据；本轮继续独立完成，请检查凭据存储后重载插件。',
    onTimeout() { restoreActive = false; failClosed('Gemini 凭据恢复超时，请重载插件。'); },
  }).then(record => { if (restoreActive && !disposed) grant = unpack(record); }) : Promise.resolve();
  const update = change => {
    const operation = queue.then(async () => {
      await ready;
      if (disposed) throw new Error('Gemini 插件已卸载。');
      if (failure) throw failure;
      if (!store) throw new Error('凭据存储不可用，无法保存本机固定绑定。');
      let result;
      let currentOperation = true;
      await boundedWait(Promise.resolve().then(() => store.modifyRecord(KEY, current => {
        // A queued store callback may arrive after our deadline or after unload.
        if (!currentOperation || disposed || failure) throw new Error('Gemini 凭据操作已失效。');
        result = change(unpack(current));
        return { kind: 'grant', payload: result };
      })), {
        timeoutMs: STORE_TIMEOUT_MS,
        message: 'Gemini 凭据保存超过 35 秒，已停止本次等待并关闭进程内授权；持久保存状态未确认，请检查存储后重载插件。',
        onTimeout() { currentOperation = false; failClosed('Gemini 凭据保存超时，持久状态未确认，请重载插件。'); },
      });
      if (disposed) throw new Error('Gemini 插件已卸载。');
      if (failure) throw failure;
      grant = result;
      return grant;
    });
    queue = operation.catch(() => {});
    return operation;
  };
  const fresh = enabled => ({ origin: FIXED_ORIGIN, token: randomBytes(32).toString('hex'), enabled, revoked: false });
  return {
    ready,
    get: () => grant,
    error: () => failure,
    pairing: () => !failure && grant && !grant.revoked ? { digest: createHash('sha256').update(grant.token).digest('hex'), origin: FIXED_ORIGIN, fixed: true } : undefined,
    // The current user explicitly requested local automatic binding. A saved off/revoked
    // preference always takes priority; browser retries never restore authority.
    bind: () => update(current => {
      if (current?.revoked) throw new Error('本机自动绑定已撤销，请在 DSH 运行 /gemini-on 重新授权。');
      return current ?? fresh(true);
    }),
    enable: () => update(current => current && !current.revoked ? { ...current, enabled: true } : fresh(true)),
    pause: () => update(current => current ? { ...current, enabled: false } : fresh(false)),
    revoke: () => update(() => ({ origin: FIXED_ORIGIN, enabled: false, revoked: true })),
    dispose() { disposed = true; restoreActive = false; grant = undefined; },
  };
}
