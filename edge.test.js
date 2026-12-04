import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createHash, createPublicKey } from 'node:crypto';

const workerSource = await readFile(new URL('./edge/service-worker.js', import.meta.url), 'utf8');
const contentRawSource = await readFile(new URL('./edge/content.js', import.meta.url), 'utf8');
// Unwrap only the lexical isolation; production duplicate-injection behavior is tested separately.
const contentSource = contentRawSource.replace("if (globalThis.__dshGeminiPageAdapter?.runtime === chrome.runtime) return;\n", '').replace(/^\(\(\) => \{\n/, '').replace(/\n\}\)\(\);\s*$/, '');
const popupSource = await readFile(new URL('./edge/popup.js', import.meta.url), 'utf8');
const KEY = 'dshGeminiPair';
const MEMORY = 'dshGeminiLastPair';
const TOKEN = 'a'.repeat(64);
const listener = () => ({ addListener() {} });

const FIXED_ORIGIN = 'chrome-extension://laeifjceckiaddmbicgacfgfdjbkeoob';
async function worker({ receive = async () => ({ ready: true }), host = () => ({ enabled: false, busy: false }), fixed = false, initial = {}, tabs = [], executeScript, getTab = async id => ({ id, url: 'https://gemini.google.com/app', active: false }), getWindow = async id => ({ id, state: 'normal', focused: false }), updateWindow = async () => ({}), beforeFetch } = {}) {
  const store = { ...initial };
  const calls = [];
  const alarmCalls = [];
  const timers = new Set();
  let handler;
  let jsonHook;
  const events = {};
  const event = name => ({ addListener(fn) { events[name] = fn; } });
  const chrome = {
    ...(executeScript ? { scripting: { executeScript } } : {}),
    windows: { get: getWindow, update: updateWindow },
    storage: { local: {
      async get(key) { return { [key]: store[key] }; },
      async set(values) { Object.assign(store, values); },
      async remove(key) { delete store[key]; },
    } },
    tabs: {
      get: getTab,
      async query() { return [...tabs]; },
      sendMessage: receive,
      onRemoved: listener(), onCreated: event('created'), onUpdated: event('updated'),
    },
    alarms: { async create(name, options) { alarmCalls.push({ name, options }); }, async clear() {}, onAlarm: listener() },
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
    store, calls, alarmCalls, timers, context, events,
    setJsonHook(fn) { jsonHook = fn; },
    message(msg, sender = {}) { return new Promise(resolve => handler(msg, sender, resolve)); },
  };
}

test('shared Chrome/Edge manifest public key matches Host, worker and popup identity', async () => {
  const manifest = JSON.parse(await readFile(new URL('./edge/manifest.json', import.meta.url), 'utf8'));
  const bytes = Buffer.from(manifest.key, 'base64');
  assert.equal(createPublicKey({ key: bytes, type: 'spki', format: 'der' }).asymmetricKeyType, 'rsa');
  const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, n => String.fromCharCode(97 + parseInt(n, 16)));
  const host = await import('./fixed-binding.js');
  assert.equal(`chrome-extension://${id}`, host.FIXED_ORIGIN);
  assert.equal(FIXED_ORIGIN, host.FIXED_ORIGIN);
  assert.ok(workerSource.includes(host.FIXED_ORIGIN));
  assert.ok(popupSource.includes(host.FIXED_ORIGIN));
});

test('shared extension declares the Chrome 120 MV3 contract without widening site permissions', async () => {
  const manifest = JSON.parse(await readFile(new URL('./edge/manifest.json', import.meta.url), 'utf8'));
  const bundle = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.minimum_chrome_version, '120');
  assert.equal(manifest.version, bundle.version);
  assert.ok(bundle.files.includes('edge'), 'the same extension is distributed with the DSH bundle');
  assert.deepEqual(manifest.permissions, ['activeTab', 'storage', 'tabs', 'alarms', 'scripting', 'windows']);
  assert.deepEqual(manifest.host_permissions, ['http://127.0.0.1:43180/*', 'https://gemini.google.com/*']);
  assert.deepEqual(manifest.background, { service_worker: 'service-worker.js', type: 'module' });
  assert.deepEqual(manifest.content_scripts, [{ matches: ['https://gemini.google.com/*'], js: ['content.js'], run_at: 'document_idle' }]);
  const w = await worker({ fixed: true });
  assert.equal(w.alarmCalls.length, 1);
  assert.equal(w.alarmCalls[0].name, 'dsh-gemini-poll');
  assert.equal(w.alarmCalls[0].options.periodInMinutes, 0.5);
  assert.equal(contentRawSource.includes(`version: '${manifest.version}'`), true);
});

test('a background paired tab receives the task without a visibility gate', async () => {
  const messages = [];
  const w = await worker({ host: () => ({ enabled: true }), receive: async (id, msg) => { messages.push(msg.type); return { ok: true }; } });
  w.store[KEY] = { token: TOKEN, tabId: 7 };
  await w.message({ type: 'POLL' });
  assert.ok(w.calls.some(c => c.path === 'next'));
  assert.deepEqual(messages, ['RUN_JOB']);
});

test('a minimized Edge window is restored without focus for the job and minimized again afterward', async () => {
  let state = 'minimized';
  const windowCalls = [];
  const w = await worker({
    host: () => ({ enabled: true }),
    getTab: async id => ({ id, url: 'https://gemini.google.com/app', windowId: 42 }),
    getWindow: async id => ({ id, state, focused: false }),
    updateWindow: async (id, update) => {
      windowCalls.push({ id, update });
      state = update.state;
      return { id, state, focused: false };
    },
    receive: async (_id, message) => message.type === 'RUN_JOB' ? { ok: true } : { ready: true, composerEmpty: true },
  });
  w.store[KEY] = { token: TOKEN, tabId: 7 };
  await w.message({ type: 'POLL' });
  assert.deepEqual(JSON.parse(JSON.stringify(windowCalls)), [
    { id: 42, update: { state: 'normal', focused: false } },
    { id: 42, update: { state: 'minimized', focused: false } },
  ]);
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

test('legacy disconnect wins over a slow reconnect and paused checks discard old results', async () => {
  let release;
  let slow = false;
  const gate = new Promise(resolve => { release = resolve; });
  const w = await worker({
    initial: { [KEY]: { token: TOKEN, tabId: 7 } },
    receive: async () => ({ ready: true, composerEmpty: true }),
    beforeFetch: async path => { if (slow && path === 'state') await gate; },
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
    assert.equal(elements.get('reconnect').hidden, true);
    assert.equal(elements.get('disconnect').hidden, true);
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
  assert.equal(c.ping().version, '0.1.18');
  assert.equal(c.ping().composerAvailable, false);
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

test('long context and a long delayed reply are preserved without a second submission', async () => {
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
  const response = { innerText: 'BEGIN\n' + '详细分析\n'.repeat(12000) + 'END', isConnected: true, getClientRects: () => [1], closest: () => null };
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
  const result = await vm.runInContext(`run({ id: 'slow-job', prompt: '完整问题与材料'.repeat(5000) })`, context);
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

test('an existing Gemini page without a receiver is repaired and selected after extension update', async () => {
  let installed = false;
  const installs = [], messages = [];
  const w = await worker({
    fixed: true, host: () => ({ enabled: true, busy: false }),
    tabs: [{ id: 7, url: 'https://gemini.google.com/app' }],
    executeScript: async options => { installs.push(options); installed = true; },
    receive: async (id, message) => {
      messages.push(message.type);
      if (message.type === 'PING') {
        if (!installed) throw new Error('Receiving end does not exist.');
        return { ready: true, composerEmpty: true, version: '0.1.12' };
      }
      return { ok: true };
    },
  });
  assert.equal(installs.length, 1);
  assert.equal(installs[0].target.tabId, 7);
  assert.deepEqual([...installs[0].files], ['content.js']);
  assert.equal(installs[0].injectImmediately, true, 'repair must not wait for a loading Gemini page to reach document_idle');
  assert.equal(w.store[KEY].tabId, 7);
  assert.ok(w.calls.some(call => call.path === 'next'));
  assert.equal(messages.filter(type => type === 'RUN_JOB').length, 1);
});

test('a rejected installation acknowledgement still accepts a ready receiver without a second install', async () => {
  let ready = false, installs = 0;
  const messages = [];
  const w = await worker({
    executeScript: async () => { installs++; ready = true; throw new Error('Installation message port closed'); },
    receive: async (_id, message) => {
      messages.push(message.type);
      if (!ready) throw new Error('No receiver');
      return { ready: true, composerEmpty: true };
    },
  });
  const page = await vm.runInContext('checkTab(7)', w.context);
  assert.equal(page.ready, true);
  assert.equal(installs, 1);
  assert.deepEqual(messages, ['PING', 'PING']);
  assert.equal(vm.runInContext('adapterRepairs.size', w.context), 0);
  assert.equal(w.calls.some(call => call.path === 'next'), false);
});

test('a saved tab is repaired after claiming its job and RUN_JOB is submitted only once', async () => {
  let installed = false, installs = 0, runs = 0;
  const w = await worker({
    fixed: true, initial: { [KEY]: { token: TOKEN, tabId: 7 } },
    host: () => ({ enabled: true, busy: false }),
    executeScript: async () => { installs++; installed = true; },
    receive: async (id, message) => {
      if (message.type === 'PING') { if (!installed) throw new Error('No receiver'); return { ready: true }; }
      if (message.type === 'RUN_JOB') { runs++; return { error: 'Uncertain page failure after receiving' }; }
    },
  });
  assert.equal(installs, 1);
  assert.equal(runs, 1);
  assert.match(w.calls.find(call => call.path === 'result').body.error, /Uncertain page failure/);
});

test('concurrent page probes share one repair and failed installation is visible in status', async () => {
  let installed = false, installs = 0;
  const w = await worker({
    executeScript: async () => { installs++; installed = true; },
    receive: async () => { if (!installed) throw new Error('No receiver'); return { ready: true }; },
  });
  await vm.runInContext('Promise.all([checkTab(7), checkTab(7)])', w.context);
  assert.equal(installs, 1);
  const failed = await worker({ fixed: true,
    tabs: [{ id: 7, url: 'https://gemini.google.com/app' }],
    executeScript: async () => { throw new Error('Cannot access contents: site access withheld'); },
    receive: async () => { throw new Error('No receiver'); },
  });
  const status = await failed.message({ type: 'STATE' });
  assert.equal(status.hostOnline, true);
  assert.match(status.error, /site access withheld/);
  assert.equal(failed.calls.some(call => call.path === 'next'), false);
});

test('adapter recovery does not select drafts or inject into a navigated tab', async () => {
  const options = {
    fixed: true, tabs: [{ id: 7, url: 'https://gemini.google.com/app' }],
    executeScript: async () => {}, receive: async () => ({ ready: true, composerEmpty: false }),
  };
  const draft = await worker(options);
  assert.equal(draft.store[KEY], undefined);
  assert.equal(draft.calls.some(call => call.path === 'next'), false);
  let installs = 0;
  const paused = await worker({ ...options, initial: { dshGeminiAutoPaused: true }, executeScript: async () => { installs++; } });
  assert.ok(paused.calls.some(call => call.path === 'bind'));
  assert.equal(paused.store.dshGeminiAutoPaused, undefined);
  assert.equal(paused.calls.some(call => call.path === 'next'), false);
  assert.equal(installs, 0);
  const navigated = await worker({ ...options,
    receive: async () => { throw new Error('No receiver'); },
    getTab: async id => ({ id, url: 'https://example.com/' }), executeScript: async () => { installs++; },
  });
  assert.equal(installs, 0);
  assert.equal(navigated.calls.some(call => call.path === 'next'), false);
});

test('disconnect during a claimed-job adapter repair prevents late RUN_JOB delivery', async () => {
  let release, started = false, ready = false, runs = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const w = await worker({ host: () => ({ enabled: true }),
    executeScript: async () => { started = true; await gate; ready = true; },
    receive: async (id, message) => {
      if (message.type === 'PING') { if (!ready) throw new Error('No receiver'); return { ready: true }; }
      if (message.type === 'RUN_JOB') { runs++; return { ok: true }; }
    },
  });
  w.store[KEY] = { token: TOKEN, tabId: 7 };
  const poll = w.message({ type: 'POLL' });
  for (let n = 0; n < 100 && !started; n++) await Promise.resolve();
  assert.equal(started, true);
  await w.message({ type: 'DISCONNECT' });
  release();
  await poll;
  assert.equal(runs, 0);
  assert.equal(w.store[KEY], undefined);
});

test('production adapter injection is idempotent and installs only one timer and receiver', () => {
  let receivers = 0, intervals = 0, visibilityListeners = 0;
  const context = vm.createContext({
    document: { addEventListener() { visibilityListeners++; } },
    chrome: { runtime: { onMessage: { addListener() { receivers++; } } } },
    setTimeout() {}, setInterval() { intervals++; },
  });
  vm.runInContext(contentRawSource, context);
  vm.runInContext(contentRawSource, context);
  assert.equal(receivers, 1);
  assert.equal(intervals, 1);
  assert.equal(visibilityListeners, 1);
  assert.equal(context.__dshGeminiPageAdapter.version, '0.1.18');
});

test('popup distinguishes a missing composer from a user draft', async () => {
  for (const [composerAvailable, expected] of [[false, '未找到输入框'], [true, '输入框有草稿'], [undefined, '输入框状态待确认']]) {
    const elements = new Map(['status', 'reconnect', 'disconnect', 'manual', 'token', 'pair'].map(id => [id, {
      open: false, value: '', textContent: '', addEventListener() {},
    }]));
    await vm.runInNewContext(popupSource, {
      document: { getElementById: id => elements.get(id) },
      chrome: {
        tabs: { async query() { return [{ id: 7, url: 'https://gemini.google.com/app' }]; } },
        runtime: { getURL: () => `${FIXED_ORIGIN}/`, onMessage: listener(), async sendMessage() {
          return { paired: true, fixed: true, hostOnline: true, contentOnline: true, tabId: 7, composerAvailable, composerEmpty: false, adapterVersion: '0.1.12' };
        } },
      },
    });
    assert.ok(elements.get('status').textContent.includes(expected));
    if (composerAvailable !== true) assert.doesNotMatch(elements.get('status').textContent, /输入框有草稿/);
  }
});

test('fixed install migrates the old local pause and automatically receives without a popup or RECONNECT', async () => {
  const messages = [];
  const w = await worker({ fixed: true,
    initial: { dshGeminiAutoPaused: true },
    host: () => ({ enabled: true, busy: false }),
    tabs: [{ id: 7, url: 'https://gemini.google.com/app', active: false }],
    receive: async (id, message) => { messages.push(message.type); return message.type === 'PING' ? { ready: true, composerEmpty: true } : { ok: true }; },
  });
  assert.equal(w.store.dshGeminiAutoPaused, undefined);
  assert.equal(w.store[KEY].tabId, 7);
  assert.equal(messages.filter(type => type === 'RUN_JOB').length, 1);
  assert.ok(w.calls.some(call => call.path === 'next'));
  assert.equal((await w.message({ type: 'CHECK_JOB', id: 'job-1' }, { tab: { id: 7 } })).active, true);
  assert.equal((await w.message({ type: 'CONTENT_JOB', payload: { id: 'job-1', answer: 'fixture' } }, { tab: { id: 7 } })).ok, true);
  assert.match((await w.message({ type: 'DISCONNECT' })).error, /DSH 统一控制/);
  assert.equal(w.calls.some(call => call.path === 'disconnect'), false);
});

test('fixed receiver resumes from Host off without a second browser-side connection switch', async () => {
  let enabled = false;
  const w = await worker({ fixed: true, initial: { dshGeminiAutoPaused: true },
    host: () => ({ enabled, busy: false }), tabs: [{ id: 7, url: 'https://gemini.google.com/app' }],
    receive: async () => ({ ready: true, composerEmpty: true, ok: true }),
  });
  assert.equal(w.store[KEY].tabId, 7);
  assert.equal(w.calls.some(call => call.path === 'next'), false);
  assert.equal(w.calls.some(call => /enable|on/.test(call.path)), false);
  enabled = true;
  await w.message({ type: 'POLL' });
  assert.ok(w.calls.some(call => call.path === 'next'));
});

test('new Gemini page events connect and receive without opening the extension popup', async () => {
  const tabs = [];
  const w = await worker({ fixed: true, tabs,
    host: () => ({ enabled: true, busy: false }), receive: async () => ({ ready: true, composerEmpty: true, ok: true }),
  });
  assert.equal(w.store[KEY], undefined);
  tabs.push({ id: 7, url: 'https://gemini.google.com/app' });
  w.events.updated(7, { status: 'complete' }, tabs[0]);
  for (let n = 0; n < 300 && !w.calls.some(call => call.path === 'next'); n++) await Promise.resolve();
  assert.equal(w.store[KEY].tabId, 7);
  assert.ok(w.calls.some(call => call.path === 'next'));
  await w.message({ type: 'POLL' });
});

test('a navigated old binding automatically uses a new idle Gemini page only before delivery', async () => {
  for (const delivered of [false, true]) {
    const w = await worker({ fixed: true, initial: { [KEY]: { token: TOKEN, tabId: 1 } },
      getTab: async id => ({ id, url: id === 1 ? 'https://example.com/' : 'https://gemini.google.com/app' }),
      tabs: [{ id: 7, url: 'https://gemini.google.com/app' }],
      host: () => ({ enabled: true, busy: true, delivered }),
      receive: async () => ({ ready: true, composerEmpty: true, ok: true }),
    });
    assert.equal(w.store[KEY].tabId, delivered ? 1 : 7);
    assert.equal(w.calls.some(call => call.path === 'next'), !delivered);
  }
});

test('revoked Host binding is never re-enabled by automatic fixed recovery', async () => {
  const w = await worker({ fixed: true, initial: { dshGeminiAutoPaused: true },
    tabs: [{ id: 7, url: 'https://gemini.google.com/app' }],
    beforeFetch: async path => { if (path === 'bind') throw new Error('本机自动绑定已撤销，请在 DSH 运行 /gemini-on 重新授权。'); },
  });
  assert.equal(w.calls.some(call => call.path === 'next'), false);
  assert.equal(w.calls.some(call => call.path !== 'bind'), false);
  const status = await w.message({ type: 'STATE' });
  assert.match(status.error, /已撤销/);
});

test('status cannot retarget a tab while its /next request is pending', async () => {
  let enabled = false, navigated = false, nextStarted = false, release;
  const gate = new Promise(resolve => { release = resolve; });
  const w = await worker({ fixed: true, initial: { [KEY]: { token: TOKEN, tabId: 1 } },
    tabs: [{ id: 7, url: 'https://gemini.google.com/app' }],
    getTab: async id => ({ id, url: id === 1 && navigated ? 'https://example.com/' : 'https://gemini.google.com/app' }),
    host: () => ({ enabled, busy: true, delivered: false }),
    beforeFetch: async path => { if (path === 'next') { nextStarted = true; await gate; } },
    receive: async () => ({ ready: true, composerEmpty: true, ok: true }),
  });
  enabled = true;
  const poll = w.message({ type: 'POLL' });
  for (let n = 0; n < 200 && !nextStarted; n++) await Promise.resolve();
  assert.equal(nextStarted, true);
  navigated = true;
  const status = await w.message({ type: 'STATE' });
  assert.equal(status.contentOnline, false);
  assert.equal(w.store[KEY].tabId, 1, 'a status read cannot change the identity of the long-poll owner');
  release();
  await poll;
});

test('first automatic binding does not claim Host online before its response arrives', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const w = await worker({ fixed: true, beforeFetch: async path => { if (path === 'bind') await gate; } });
  const status = await w.message({ type: 'STATE' });
  assert.equal(status.hostOnline, undefined);
  release();
  for (let n = 0; n < 200 && vm.runInContext('polling', w.context); n++) await Promise.resolve();
});
