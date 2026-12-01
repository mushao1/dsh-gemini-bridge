import { createHash, randomBytes } from 'node:crypto';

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
  const ready = store ? store.readRecord(KEY).then(record => { grant = unpack(record); }) : Promise.resolve();
  const update = change => {
    const operation = queue.then(async () => {
      await ready;
      if (disposed) throw new Error('Gemini 插件已卸载。');
      if (!store) throw new Error('凭据存储不可用，无法保存本机固定绑定。');
      let result;
      await store.modifyRecord(KEY, current => {
        result = change(unpack(current));
        return { kind: 'grant', payload: result };
      });
      if (disposed) throw new Error('Gemini 插件已卸载。');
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
    pairing: () => grant && !grant.revoked ? { digest: createHash('sha256').update(grant.token).digest('hex'), origin: FIXED_ORIGIN, fixed: true } : undefined,
    // The current user explicitly requested local automatic binding. A saved off/revoked
    // preference always takes priority; browser retries never restore authority.
    bind: () => update(current => {
      if (current?.revoked) throw new Error('本机自动绑定已撤销，请在 DSH 运行 /gemini-on 重新授权。');
      return current ?? fresh(true);
    }),
    enable: () => update(current => current && !current.revoked ? { ...current, enabled: true } : fresh(true)),
    pause: () => update(current => current ? { ...current, enabled: false } : fresh(false)),
    revoke: () => update(() => ({ origin: FIXED_ORIGIN, enabled: false, revoked: true })),
    dispose() { disposed = true; },
  };
}
