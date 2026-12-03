import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createHash, createPublicKey } from 'node:crypto';

const workerSource = await readFile(new URL('./edge/service-worker.js', import.meta.url), 'utf8');
const contentSource = await readFile(new URL('./edge/content.js', import.meta.url), 'utf8');
const popupSource = await readFile(new URL('./edge/popup.js', import.meta.url), 'utf8');
const KEY = 'dshGeminiPair';
const MEMORY = 'dshGeminiLastPair';
const TOKEN = 'a'.repeat(64);
const listener = () => ({ addListener() {} });

const FIXED_ORIGIN = 'chrome-extension://laeifjceckiaddmbicgacfgfdjbkeoob';
async function worker({ receive = async () => ({ ready: true }), host = () => ({ enabled: false, busy: false }), fixed = false, initial = {}, tabs = [], getTab = async id => ({ id, url: 'https://gemini.google.com/app', active: false }), beforeFetch } = {}) {
  const store = { ...initial };
  const calls = [];
  const timers = new Set();
  let handler;
  let jsonHook;
  const chrome = {
    storage: { local: {
      async get(key) { return { [key]: store[key] }; },
      async set(values) { Object.assign(store, values); },
      async remove(key) { delete store[key]; },
    } },
    tabs: {
      get: getTab,
      async query() { return [...tabs]; },
      sendMessage: receive,
      onRemoved: listener(),
    },
    alarms: { async create() {}, async clear() {}, onAlarm: listener() },
    runtime: {
      getURL: () => fixed ? `${FIXED_ORIGIN}/` : `chrome-extension://${'a'.repeat(32)}/`,
      async sendMessage() {},
      onMessage: { addListener(fn) { handler = fn; } },
      onStartup: listener(), onInstalled: listener(),
    },
  };
  const context = vm.createContext({
    chrome, AbortController,
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    async fetch(url, options) {
      const path = url.split('/').at(-1);
      const body = JSON.parse(options.body);
      calls.push({ path, body, token: options.headers.Authorization });
      await beforeFetch?.(path);
      const data = path === 'state' ? host() : path === 'next' ? { job: { id: 'job-1', prompt: 'Test question' } }
        : path === 'check' ? { active: true } : path === 'status' || path === 'bind' ? { ok: true, token: TOKEN } : { ok: true };
      return { ok: true, status: 200, async json() { jsonHook?.(); return data; } };
    },
  });
  vm.runInContext(workerSource, context);
  await context.__dshGeminiStarted;
  for (let count = 0; count < 200 && vm.runInContext('polling', context); count++) await Promise.resolve();
  return {
    store, calls, timers, context,
    setJsonHook(fn) { jsonHook = fn; },
    message(msg, sender = {}) { return new Promise(resolve => handler(msg, sender, resolve)); },
  };
}

test('manifest public key matches the exact pinned Host and worker identity', async () => {
  const manifest = JSON.parse(await readFile(new URL('./edge/manifest.json', import.meta.url), 'utf8'));
  const bytes = Buffer.from(manifest.key, 'base64');
  assert.equal(createPublicKey({ key: bytes, type: 'spki', format: 'der' }).asymmetricKeyType, 'rsa');
  const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, n => String.fromCharCode(97 + parseInt(n, 16)));
  const host = await import('./fixed-binding.js');
  assert.equal(`chrome-extension://${id}`, host.FIXED_ORIGIN);
  assert.equal(FIXED_ORIGIN, host.FIXED_ORIGIN);
  assert.ok(workerSource.includes(host.FIXED_ORIGIN));
});

test('a background paired tab receives the task without a visibility gate', async () => {
  const messages = [];
  const w = await worker({ host: () => ({ enabled: true }), receive: async (id, msg) => { messages.push(msg.type); return { ok: true }; } });
  w.store[KEY] = { token: TOKEN, tabId: 7 };
  await w.message({ type: 'POLL' });
  assert.ok(w.calls.some(c => c.path === 'next'));
  assert.deepEqual(messages, ['RUN_JOB']);
});

test('a resolved busy rejection is reported instead of leaving a delivered job stuck', async () => {
  const w = await worker({ host: () => ({ enabled: true }), receive: async () => ({ error: 'Another Gemini task is already running.' }) });
  w.store[KEY] = { token: TOKEN, tabId: 7 };
  await w.message({ type: 'POLL' });
  const result = w.calls.find(c => c.path === 'result');
  assert.equal(result.body.id, 'job-1');
  assert.match(result.body.error, /already running/);
});

test('a missing content receiver is reported to DSH', async () => {
  const w = await worker({ host: () => ({ enabled: true }), receive: async () => { throw new Error('Receiving end does not exist.'); } });
  w.store[KEY] = { token: TOKEN, tabId: 7 };
  await w.message({ type: 'POLL' });
  assert.match(w.calls.find(c => c.path === 'result').body.error, /Receiving end/);
});

test('reconnect uses a saved session token, not the consumed pairing code', async () => {
  const w = await worker();
  w.store[MEMORY] = { token: TOKEN, tabId: 1, pairedAt: 123 };
  const result = await w.message({ type: 'RECONNECT', tabId: 7 });
  assert.equal(result.ok, true);
  assert.equal(w.store[KEY].tabId, 7);
  assert.equal(w.store[KEY].token, TOKEN);
  assert.equal(w.calls.some(c => c.path === 'status'), false);
  assert.ok(w.calls.some(c => c.path === 'state' && c.token === `Bearer ${TOKEN}`));
});

test('reconnect cannot retarget another tab while a task is running', async () => {
  const w = await worker({ host: () => ({ enabled: true, busy: true }) });
  w.store[KEY] = { token: TOKEN, tabId: 1 };
  const result = await w.message({ type: 'RECONNECT', tabId: 7 });
  assert.match(result.error, /task is running/);
  assert.equal(w.store[KEY].tabId, 1);
});

test('pairing checks page readiness before consuming a new code', async () => {
  const w = await worker({ receive: async () => { throw new Error('No receiver'); } });
  const result = await w.message({ type: 'PAIR', tabId: 7, token: TOKEN });
  assert.match(result.error, /Refresh the Gemini tab/);
  assert.equal(w.calls.some(c => c.path === 'status'), false);
});

test('explicit disconnect erases both the active and remembered pairing', async () => {
  const w = await worker();
  w.store[KEY] = { token: TOKEN, tabId: 7 };
  w.store[MEMORY] = { token: TOKEN, tabId: 7 };
  assert.equal((await w.message({ type: 'DISCONNECT' })).ok, true);
  assert.equal(w.store[KEY], undefined);
  assert.equal(w.store[MEMORY], undefined);
  assert.equal(w.calls.filter(call => call.path === 'disconnect').length, 1);
  assert.match((await w.message({ type: 'RECONNECT', tabId: 7 })).error, /new pairing code/);
});

test('fixed extension automatically recovers a changed tab ID without codes and avoids drafts', async () => {
  const w = await worker({
    fixed: true,
    initial: { [KEY]: { token: TOKEN, tabId: 99 } },
    getTab: async id => { if (id === 99) throw new Error('No tab with id'); return { id, url: 'https://gemini.google.com/app' }; },
    tabs: [{ id: 1, url: 'https://gemini.google.com/app', active: true }, { id: 7, url: 'https://gemini.google.com/app', active: false }],
    receive: async (id, msg) => ({ ready: true, busy: false, composerEmpty: id === 7 }),
  });
  assert.equal(w.store[KEY].tabId, 7);
  assert.equal(w.store[KEY].token, TOKEN);
  assert.ok(w.calls.some(call => call.path === 'bind' && call.token === undefined));
  assert.equal(w.calls.some(call => call.path === 'status'), false);
});

test('fixed automatic recovery does not switch a live tab or an in-flight delivered job', async () => {
  const w = await worker({ fixed: true, initial: { [KEY]: { token: TOKEN, tabId: 7 } }, tabs: [{ id: 8, url: 'https://gemini.google.com/app' }] });
  assert.equal(w.store[KEY].tabId, 7);
  const busy = await worker({ fixed: true, initial: { [KEY]: { token: TOKEN, tabId: 99 } }, host: () => ({ enabled: true, busy: true, delivered: true }), getTab: async () => { throw new Error('No tab with id'); }, tabs: [{ id: 8, url: 'https://gemini.google.com/app' }] });
  assert.equal(busy.calls.some(call => call.path === 'next'), false);
  assert.notEqual(busy.store[KEY]?.tabId, 8);
});

test('disconnect wins over a slow reconnect and paused checks discard old results', async () => {
  let release;
  let slow = false;
  const gate = new Promise(resolve => { release = resolve; });
  const w = await worker({
    fixed: true, initial: { [KEY]: { token: TOKEN, tabId: 7 } },
    receive: async () => ({ ready: true, composerEmpty: true }),
    beforeFetch: async path => { if (slow && path === 'bind') await gate; },
  });
  slow = true;
  const reconnect = w.message({ type: 'RECONNECT', tabId: 7 });
  for (let n = 0; n < 30; n++) await Promise.resolve();
  assert.equal((await w.message({ type: 'DISCONNECT' })).ok, true);
  release();
  assert.match((await reconnect).error, /cancelled/);
  assert.equal(w.store[KEY], undefined);
  assert.equal(w.store[MEMORY], undefined);
  assert.equal(w.store.dshGeminiAutoPaused, true);
  assert.equal((await w.message({ type: 'CHECK_JOB', id: 'job-1' }, { tab: { id: 7 } })).active, false);
  assert.match((await w.message({ type: 'CONTENT_JOB', payload: { id: 'job-1', answer: 'old' } }, { tab: { id: 7 } })).error, /stopped/);
});

test('local stop discloses unconfirmed Host revocation when it is offline', async () => {
  const w = await worker({ beforeFetch: async path => { if (path === 'disconnect') throw new Error('Offline'); } });
  w.store[KEY] = { token: TOKEN, tabId: 7 };
  const response = await w.message({ type: 'DISCONNECT' });
  assert.equal(response.ok, true);
  assert.equal(response.hostRevoked, false);
  assert.equal(w.store.dshGeminiAutoPaused, true);
});

test('popup disconnect directs the user to a fresh code and opens manual pairing', async () => {
  const handlers = new Map();
  const elements = new Map(['status', 'reconnect', 'disconnect', 'manual', 'token', 'pair'].map(id => [id, {
    open: false, value: '', textContent: '',
    addEventListener(event, handler) { handlers.set(`${id}:${event}`, handler); },
  }]));
  const messages = [];
  await vm.runInNewContext(popupSource, {
    document: { getElementById: id => elements.get(id) },
    chrome: {
      tabs: { async query() { return [{ id: 7, url: 'https://gemini.google.com/app' }]; } },
      runtime: {
        onMessage: listener(),
        async sendMessage(message) {
          messages.push(message.type);
          return message.type === 'STATE' ? { paired: true, hostOnline: true, contentOnline: true, tabId: 7 } : { ok: true };
        },
      },
    },
  });
  await handlers.get('disconnect:click')();
  assert.ok(messages.includes('DISCONNECT'));
  assert.match(elements.get('status').textContent, /new pairing code in DSH/);
  assert.match(elements.get('status').textContent, /Pair with code/);
  assert.equal(elements.get('manual').open, true);
});

test('fixed popup never requests a pairing code on first use, offline status or connection errors', async () => {
  for (const state of [
    { fixed: true, paired: false, hostOnline: false, error: 'DSH is offline; retry automatically.' },
    { paired: true, tabId: 7, hostOnline: false, error: 'Temporary network failure.' },
    { error: 'Bridge unavailable.' },
  ]) {
    const handlers = new Map();
    const elements = new Map(['status', 'reconnect', 'disconnect', 'manual', 'token', 'pair'].map(id => [id, {
      open: false, hidden: true, value: '', textContent: '',
      addEventListener(event, handler) { handlers.set(`${id}:${event}`, handler); },
    }]));
    await vm.runInNewContext(popupSource, {
      document: { getElementById: id => elements.get(id) },
      chrome: {
        tabs: { async query() { return [{ id: 7, url: 'https://gemini.google.com/app' }]; } },
        runtime: { getURL: () => `${FIXED_ORIGIN}/`, onMessage: listener(), async sendMessage(message) {
          return message.type === 'STATE' ? state : { error: 'DSH is offline.' };
        } },
      },
    });
    assert.equal(elements.get('manual').hidden, true);
    assert.equal(elements.get('manual').open, false);
    assert.doesNotMatch(elements.get('status').textContent, /Generate a new pairing code|paste that code|Pair with code/);
    await handlers.get('reconnect:click')({ target: {} });
    assert.equal(elements.get('manual').hidden, true);
    assert.equal(elements.get('manual').open, false, 'connection failure must not ask for manual pairing');
    await handlers.get('disconnect:click')();
    assert.equal(elements.get('manual').hidden, true);
    assert.doesNotMatch(elements.get('status').textContent, /Generate a new pairing code|paste that code|Pair with code/);
  }
});

test('fixed worker preserves its identity when DSH goes offline after binding', async () => {
  let offline = false;
  let stateChecks = 0;
  const w = await worker({ fixed: true, initial: { [KEY]: { token: TOKEN, tabId: 7 } }, beforeFetch: async path => {
    // automaticState's check succeeds; only status's subsequent check fails.
    if (offline && path === 'state' && ++stateChecks === 2) throw new Error('Temporary network failure');
  } });
  offline = true;
  const response = await w.message({ type: 'STATE' });
  assert.equal(response.fixed, true);
  assert.equal(response.hostOnline, false);
  assert.equal(w.store[KEY].token, TOKEN, 'offline status does not discard the machine binding');
  assert.equal(w.calls.some(call => call.path === 'status'), false, 'fixed recovery never exchanges pairing codes');
});

test('HTTP timeout remains active while reading the JSON response', async () => {
  const w = await worker();
  w.setJsonHook(() => assert.equal(w.timers.size, 1));
  await vm.runInContext(`post('state', '${TOKEN}')`, w.context);
  assert.equal(w.timers.size, 0);
});

function content(send) {
  let handler;
  const context = vm.createContext({
    document: { visibilityState: 'hidden', addEventListener() {}, querySelectorAll() { return []; } },
    chrome: { runtime: {
      sendMessage: send,
      onMessage: { addListener(fn) { handler = fn; } },
    } },
    // Auto-run short UI/retry waits only, not the IPC watchdogs (tested with a
    // manually advanced fake clock in edge-timeout.test.js).
    setInterval() {}, setTimeout(fn, ms) { if (ms < 5000) queueMicrotask(fn); return fn; }, clearTimeout() {},
  });
  vm.runInContext(contentSource, context);
  return { context, ping() { let result; handler({ type: 'PING' }, {}, value => { result = value; }); return result; } };
}

test('hidden content pages poll and answer readiness without requiring visibility', async () => {
  const sent = [];
  const c = content(async msg => { sent.push(msg.type); return { ok: true }; });
  vm.runInContext('pollTab()', c.context);
  await Promise.resolve();
  assert.ok(sent.includes('POLL'));
  assert.equal(c.ping().ready, true);
  assert.equal(c.ping().version, '0.1.9');
  assert.equal(c.ping().composerEmpty, false, 'page readiness alone cannot authorize selecting a new tab');
});

test('draft markers alone are not evidence that user text can be cleared', () => {
  const c = content(async () => ({ ok: true }));
  c.context.box = { innerText: 'my dsh-bridge-check [dsh-task:aaaaaaaaaaaaaaaa]' };
  assert.equal(vm.runInContext('ownDraftText(box)', c.context), undefined);
  vm.runInContext('rememberedDraft = box.innerText', c.context);
  assert.equal(vm.runInContext('ownDraftText(box)', c.context), c.context.box.innerText);
  c.context.box.innerText += ' user edit';
  assert.equal(vm.runInContext('ownDraftText(box)', c.context), undefined);
});

test('a reply first rendered after two minutes is collected without a second submission', async () => {
  let clock = 0;
  let sentAt;
  let clicks = 0;
  class Textarea {
    get value() { return this.text || ''; }
    set value(value) { this.text = value; }
  }
  const root = { querySelectorAll: () => [button], closest: () => null };
  const box = Object.assign(new Textarea(), {
    tagName: 'TEXTAREA', isConnected: true, getClientRects: () => [1],
    closest: selector => selector.includes('aria-hidden') ? null : root,
    focus() {}, dispatchEvent() {},
  });
  const button = {
    isConnected: true, disabled: false, innerText: 'Send',
    getClientRects: () => [1], getAttribute: name => name === 'aria-label' ? 'Send' : null,
    click() { clicks++; sentAt = clock; box.value = ''; },
  };
  const response = { innerText: 'Gemini 调用成功；17 × 23 = 391', isConnected: true, getClientRects: () => [1], closest: () => null };
  const context = vm.createContext({
    Date: { now: () => clock }, HTMLTextAreaElement: Textarea, InputEvent: class {},
    location: { href: 'https://gemini.google.com/app' },
    document: {
      visibilityState: 'visible', addEventListener() {}, querySelector: () => null,
      querySelectorAll(selector) {
        if (selector === 'model-response') return sentAt !== undefined && clock - sentAt >= 120000 ? [response] : [];
        return selector.includes('textarea') || selector.includes('contenteditable') ? [box] : [];
      },
    },
    chrome: { runtime: { onMessage: { addListener() {} }, async sendMessage(msg) { return msg.type === 'CHECK_JOB' ? { active: true } : { ok: true }; } } },
    setInterval() {}, setTimeout(fn, ms) { if (ms < 5000) queueMicrotask(() => { clock += ms; fn(); }); return fn; }, clearTimeout() {},
  });
  vm.runInContext(contentSource, context);
  const result = await vm.runInContext(`run({ id: 'slow-job', prompt: '17 x 23?' })`, context);
  assert.equal(result.answer, response.innerText);
  assert.ok(clock - sentAt >= 120000);
  assert.equal(clicks, 1, 'a delayed reply never resubmits the question');
});

test('Host and tool deadlines leave headroom beyond the page generation limit', async () => {
  const host = await readFile(new URL('./index.js', import.meta.url), 'utf8');
  const taskMs = Number(host.match(/const TASK_TIMEOUT = (\d+)/)[1]);
  const pageMs = Number(contentSource.match(/const deadline = Date\.now\(\) \+ (\d+)/)[1]);
  assert.equal(pageMs, 300000);
  assert.ok(taskMs >= pageMs + 60000);
  assert.equal((host.match(/timeoutMs: TASK_TIMEOUT \+ 5000/g) || []).length, 3);
});

test('result upload retries the same answer rather than resubmitting the prompt', async () => {
  const uploads = [];
  const c = content(async msg => {
    if (msg.type !== 'CONTENT_JOB') return { ok: true };
    uploads.push(msg.payload);
    return uploads.length < 3 ? { error: 'Transient network failure' } : { ok: true };
  });
  const result = await vm.runInContext(`reportResult({id: 'job-1', answer: '391'})`, c.context);
  assert.equal(result.ok, true);
  assert.equal(uploads.length, 3);
  assert.ok(uploads.every(payload => payload === uploads[0] && payload.answer === '391' && payload.error === undefined));
});
