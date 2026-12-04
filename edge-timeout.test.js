import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const contentRawSource = await readFile(new URL('./edge/content.js', import.meta.url), 'utf8');
// Unwrap only the lexical isolation; production duplicate-injection behavior is tested separately.
const contentSource = contentRawSource.replace("if (globalThis.__dshGeminiPageAdapter?.runtime === chrome.runtime) return;\n", '').replace(/^\(\(\) => \{\n/, '').replace(/\n\}\)\(\);\s*$/, '');
const workerSource = await readFile(new URL('./edge/service-worker.js', import.meta.url), 'utf8');
const KEY = 'dshGeminiPair';
const TOKEN = 'a'.repeat(64);
const noopEvent = () => ({ addListener() {} });
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
// Advance only explicit fake time. No network, browser, real-time sleeps or production profile.
async function drain() { for (let n = 0; n < 80; n++) await Promise.resolve(); }
function fakeClock() {
  let now = 0, nextId = 0;
  const timers = new Map();
  return {
    get now() { return now; },
    timers,
    Date: { now: () => now },
    setTimeout(fn, ms) { const id = ++nextId; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval() {},
    jump(ms) { now += ms; }, // Simulate a throttled event loop before any callbacks resume.
    async advance(ms) {
      const target = now + ms;
      await drain();
      for (let n = 0; n < 10000; n++) {
        const next = [...timers].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next) { now = target; await drain(); return; }
        const [id, timer] = next;
        timers.delete(id);
        now = Math.max(now, timer.at);
        timer.fn();
        await drain();
      }
      throw new Error('Fake timer runaway.');
    },
  };
}
function observed(promise) {
  const outcome = { settled: false };
  outcome.promise = promise.then(value => { outcome.settled = true; outcome.value = value; }, error => { outcome.settled = true; outcome.error = error; });
  return outcome;
}
function content({ send = async message => message.type === 'CHECK_JOB' ? { active: true } : { ok: true }, responseAt = Infinity } = {}) {
  const clock = fakeClock();
  const calls = [];
  let handler, clicks = 0;
  class Textarea { get value() { return this.text || ''; } set value(value) { this.text = value; } }
  const root = { querySelectorAll: () => [button], closest: () => null };
  const box = Object.assign(new Textarea(), {
    tagName: 'TEXTAREA', isConnected: true, getClientRects: () => [1],
    closest: selector => selector.includes('aria-hidden') ? null : root,
    focus() {}, dispatchEvent() {},
  });
  const button = {
    isConnected: true, disabled: false, innerText: 'Send', getClientRects: () => [1],
    getAttribute: name => name === 'aria-label' ? 'Send' : null,
    click() { clicks++; box.value = ''; },
  };
  const response = { innerText: 'A late model answer', isConnected: true, getClientRects: () => [1], closest: () => null };
  const context = vm.createContext({
    Date: clock.Date, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, setInterval: clock.setInterval,
    HTMLTextAreaElement: Textarea, InputEvent: class {}, location: { href: 'https://gemini.google.com/app' },
    document: { visibilityState: 'hidden', addEventListener() {}, querySelectorAll(selector) {
      if (selector === 'model-response') return clicks && clock.now >= responseAt ? [response] : [];
      return selector.includes('textarea') || selector.includes('contenteditable') ? [box] : [];
    } },
    chrome: { runtime: {
      sendMessage(message) { calls.push({ ...message, at: clock.now }); return send(message, clock); },
      onMessage: { addListener(fn) { handler = fn; } },
    } },
  });
  vm.runInContext(contentSource, context);
  return {
    clock, calls, box, context, get clicks() { return clicks; },
    get active() { return vm.runInContext('activeRun', context); },
    run(id = 'job-1') { return observed(vm.runInContext(`run({ id: ${JSON.stringify(id)}, prompt: 'An offline fake prompt' })`, context)); },
    message(message) { return observed(new Promise(resolve => handler(message, {}, resolve))); },
  };
}
async function worker({ receive = async () => ({ ready: true, composerEmpty: true }), host, executeScript, fixed = false, tabs = [], runtimeSend = async () => {}, getTab = async id => ({ id, url: 'https://gemini.google.com/app' }) } = {}) {
  const clock = fakeClock();
  const calls = [], messages = [], notifications = [], removed = [], clears = [];
  const store = {};
  let handler, onRemoved;
  const chrome = {
    ...(executeScript ? { scripting: { executeScript } } : {}),
    storage: { local: {
      async get(key) { return { [key]: store[key] }; },
      async set(values) { Object.assign(store, values); },
      async remove(key) { removed.push(key); delete store[key]; },
    } },
    tabs: {
      get: getTab, async query() { return [...tabs]; },
      sendMessage(id, message) { messages.push({ id, ...message, at: clock.now }); return receive(id, message); },
      onRemoved: { addListener(fn) { onRemoved = fn; } },
    },
    alarms: { async create() {}, async clear(name) { clears.push(name); }, onAlarm: noopEvent() },
    runtime: {
      getURL: () => `chrome-extension://${fixed ? 'laeifjceckiaddmbicgacfgfdjbkeoob' : 'a'.repeat(32)}/`,
      sendMessage(message) { notifications.push(message); return runtimeSend(message); },
      onMessage: { addListener(fn) { handler = fn; } }, onStartup: noopEvent(), onInstalled: noopEvent(),
    },
  };
  const context = vm.createContext({
    chrome, AbortController, Date: clock.Date, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    async fetch(url, options) {
      const path = url.split('/').at(-1);
      const call = { path, body: JSON.parse(options.body), signal: options.signal, at: clock.now };
      calls.push(call);
      const custom = await host?.(path, call, clock);
      if (custom?.response) return custom.response;
      const data = custom ?? (path === 'state' ? { enabled: true, busy: false } : path === 'next' ? { job: { id: `job-${calls.filter(c => c.path === 'next').length}`, prompt: 'Offline mock prompt' } } : path === 'check' ? { active: true } : path === 'bind' ? { ok: true, token: TOKEN } : { ok: true });
      return { ok: true, status: 200, async json() { return data; } };
    },
  });
  vm.runInContext(workerSource, context);
  await context.__dshGeminiStarted;
  await drain();
  if (!fixed) store[KEY] = { token: TOKEN, tabId: 7, pairedAt: 123 };
  return {
    clock, calls, messages, notifications, store, removed, clears, context,
    get polling() { return vm.runInContext('polling', context); },
    message(message, sender = {}) { return observed(new Promise(resolve => handler(message, sender, resolve))); },
    removeTab(id) { return onRemoved(id); },
  };
}

test('never-resolving initial CHECK_JOB times out, unlocks run, and late authorization cannot click', async () => {
  const late = deferred();
  let permit = true;
  const c = content({ send: async message => message.type === 'CHECK_JOB' ? permit ? late.promise : { active: false } : { ok: true } });
  const first = c.run();
  await c.clock.advance(6999);
  assert.equal(first.settled, false);
  assert.equal(c.active, true);
  await c.clock.advance(1);
  assert.match(first.error.message, /CHECK_JOB.*timed out/);
  assert.equal(c.active, false);
  assert.equal(c.clicks, 0);
  late.resolve({ active: true });
  await drain();
  assert.equal(c.clicks, 0);
  permit = false;
  const second = c.run('job-2');
  await drain();
  assert.match(second.error.message, /no longer active/);
});

test('never-resolving second CHECK_JOB leaves inserted draft and never clicks after a late reply', async () => {
  const late = deferred();
  let checks = 0;
  const c = content({ send: async message => message.type === 'CHECK_JOB' ? ++checks === 1 ? { active: true } : late.promise : { ok: true } });
  const task = c.run();
  await c.clock.advance(300);
  assert.equal(checks, 2);
  assert.equal(c.box.value, 'An offline fake prompt');
  await c.clock.advance(7000);
  assert.match(task.error.message, /CHECK_JOB.*timed out/);
  late.resolve({ active: true });
  await drain();
  assert.equal(c.clicks, 0);
  assert.equal(c.active, false);
  assert.equal(c.box.value, 'An offline fake prompt');
});

test('run deadline starts before initial CHECK_JOB and limits the final authorization to remaining time', async () => {
  const initial = deferred(), late = deferred();
  let checks = 0;
  const c = content({ send: async message => message.type === 'CHECK_JOB' ? ++checks === 1 ? initial.promise : late.promise : { ok: true } });
  const task = c.run();
  await drain();
  c.clock.jump(299600);
  initial.resolve({ active: true });
  await drain();
  await c.clock.advance(300);
  assert.equal(checks, 2);
  assert.ok([...c.clock.timers.values()].some(timer => timer.at === 300000), 'CHECK watchdog uses 100ms remaining, not its full 7s');
  await c.clock.advance(100);
  assert.equal(task.settled, true);
  assert.equal(c.clock.now, 300000);
  late.resolve({ active: true });
  await drain();
  assert.equal(c.clicks, 0);
  assert.equal(c.active, false);
});

test('an authorization that resumes after a throttled 5-minute deadline cannot submit', async () => {
  const late = deferred();
  let checks = 0;
  const c = content({ send: async message => message.type === 'CHECK_JOB' ? ++checks === 1 ? { active: true } : late.promise : { ok: true } });
  const task = c.run();
  await c.clock.advance(300);
  c.clock.jump(300000);
  late.resolve({ active: true });
  await drain();
  assert.match(task.error.message, /5-minute deadline/);
  assert.equal(c.clicks, 0);
  assert.equal(c.active, false);
});

test('a blocked response-phase CHECK_JOB cannot cross the run deadline or upload a late answer', async () => {
  const late = deferred();
  const c = content({ responseAt: 301000, send: async (message, clock) => message.type === 'CHECK_JOB' ? clock.now >= 294000 ? late.promise : { active: true } : { ok: true } });
  const task = c.message({ type: 'RUN_JOB', job: { id: 'job-1', prompt: 'An offline fake prompt' } });
  await c.clock.advance(300000);
  assert.equal(c.active, false);
  assert.equal(c.clicks, 1);
  assert.equal(task.value.ok, true);
  const uploads = c.calls.filter(call => call.type === 'CONTENT_JOB');
  assert.equal(uploads.length, 1);
  assert.match(uploads[0].payload.error, /timed out|deadline/);
  assert.equal(uploads[0].payload.answer, undefined);
  late.resolve({ active: true });
  await c.clock.advance(4000);
  assert.equal(c.calls.filter(call => call.type === 'CONTENT_JOB').length, 1);
  assert.equal(c.clicks, 1, 'the prompt is never reissued');
});

test('never-resolving CONTENT_JOB acknowledgements retry only the identical result and stop after 37.5s', async () => {
  const late = deferred();
  const c = content({ send: message => message.type === 'CONTENT_JOB' ? late.promise : Promise.resolve({ ok: true }) });
  const task = observed(vm.runInContext(`reportResult({ id: 'job-1', answer: 'Only this result may be retried' })`, c.context));
  await c.clock.advance(37500);
  assert.match(task.error.message, /CONTENT_JOB.*timed out/);
  const uploads = c.calls.filter(call => call.type === 'CONTENT_JOB');
  assert.equal(uploads.length, 3);
  assert.deepEqual(uploads.map(call => call.at), [0, 12500, 25500]);
  assert.ok(uploads.every(call => call.payload === uploads[0].payload && call.payload.error === undefined));
  late.resolve({ ok: true });
  await drain();
  assert.equal(c.calls.filter(call => call.type === 'CONTENT_JOB').length, 3);
  assert.equal(c.clicks, 0);
});

test('never-resolving POLL acknowledgement releases only the content poll guard after 30s', async () => {
  const late = deferred();
  const c = content({ send: message => message.type === 'POLL' ? late.promise : Promise.resolve({ active: true }) });
  vm.runInContext('pollTab()', c.context);
  await c.clock.advance(29999);
  assert.equal(vm.runInContext('pollInFlight', c.context), true);
  await c.clock.advance(1);
  assert.equal(vm.runInContext('pollInFlight', c.context), false);
  vm.runInContext('pollTab()', c.context);
  await drain();
  assert.equal(c.calls.filter(call => call.type === 'POLL').length, 2);
  late.resolve({ ok: true });
  await drain();
});

test('never-resolving RUN_JOB releases worker polling after 345s, reports once, and next poll proceeds', async () => {
  const late = deferred();
  let runs = 0;
  const w = await worker({ receive: (_id, message) => message.type === 'RUN_JOB' && ++runs === 1 ? late.promise : Promise.resolve({ ok: true }) });
  const first = w.message({ type: 'POLL' });
  await w.clock.advance(344999);
  assert.equal(w.polling, true);
  assert.equal(first.settled, false);
  await w.clock.advance(1);
  assert.equal(w.polling, false);
  assert.equal(first.value.ok, true);
  const errors = w.calls.filter(call => call.path === 'result');
  assert.equal(errors.length, 1);
  assert.match(errors[0].body.error, /RUN_JOB.*timed out/);
  const second = w.message({ type: 'POLL' });
  await drain();
  assert.equal(second.value.ok, true);
  assert.equal(w.messages.filter(message => message.type === 'RUN_JOB').length, 2);
  assert.deepEqual(w.messages.map(message => message.job.id), ['job-1', 'job-2']);
  late.reject(new Error('A late receiver failure'));
  await drain();
  assert.equal(w.calls.filter(call => call.path === 'result').length, 1);
  assert.equal(w.store[KEY].tabId, 7);
});

test('worker check/result HTTP budgets are 5s and a stalled RUN error report still unlocks polling', async () => {
  const w = await worker({ receive: async () => { throw new Error('No receiver'); }, host: (path, call) => {
    if (path !== 'check') return;
    return new Promise((_, reject) => call.signal.addEventListener('abort', () => reject(new Error('HTTP aborted')), { once: true }));
  } });
  const task = w.message({ type: 'POLL' });
  await w.clock.advance(4999);
  assert.equal(task.settled, false);
  await w.clock.advance(1);
  assert.equal(task.value.ok, true);
  assert.equal(w.polling, false);
  assert.equal(w.calls.find(call => call.path === 'check').signal.aborted, true);
  assert.equal(w.calls.some(call => call.path === 'result'), false);
});

test('old 401 poll failure does not erase a newer RECONNECT identity or its alarm', async () => {
  const old = deferred();
  let stateCalls = 0;
  const w = await worker({ host: path => path === 'state' && ++stateCalls === 1 ? old.promise : path === 'state' ? { enabled: true, busy: false } : undefined });
  const poll = w.message({ type: 'POLL' });
  await drain();
  assert.equal(stateCalls, 1);
  const reconnect = w.message({ type: 'RECONNECT', tabId: 8 });
  await drain();
  assert.equal(reconnect.value.ok, true);
  assert.equal(w.store[KEY].tabId, 8);
  old.resolve({ response: { ok: false, status: 401, async json() { return { error: 'Not paired (401)' }; } } });
  await drain();
  assert.equal(poll.value.ok, true);
  assert.equal(w.store[KEY].tabId, 8);
  assert.equal(w.store[KEY].token, TOKEN);
  assert.equal(w.removed.includes(KEY), false);
  assert.equal(w.clears.length, 0);
  assert.equal(w.notifications.length, 0);
  assert.equal(w.polling, false);
});

test('stale cleanup checks both current identity and queued lifecycle epoch', async () => {
  const w = await worker();
  const oldIdentity = { ...w.store[KEY] };
  w.context.oldIdentity = oldIdentity;
  w.store[KEY] = { token: 'b'.repeat(64), tabId: 8, pairedAt: 456 };
  assert.equal(await vm.runInContext('clearStateIfCurrent(oldIdentity, lifecycleEpoch)', w.context), false);
  assert.equal(w.store[KEY].tabId, 8);
  const gate = deferred();
  w.context.gate = gate.promise;
  vm.runInContext('mutateStorage(() => gate)', w.context);
  const cleanup = vm.runInContext('clearStateIfCurrent(oldIdentity, lifecycleEpoch)', w.context);
  vm.runInContext('++lifecycleEpoch', w.context);
  gate.resolve();
  assert.equal(await cleanup, false);
  assert.equal(w.store[KEY].tabId, 8);
});

test('never-resolving PING and tab lookup have bounded ordinary-operation waits', async () => {
  const never = deferred();
  const w = await worker({ receive: () => never.promise });
  const reconnect = w.message({ type: 'RECONNECT', tabId: 7 });
  await w.clock.advance(5000);
  assert.match(reconnect.value.error, /adapter unavailable/);
  assert.equal(w.store[KEY].tabId, 7);
  const other = await worker({ getTab: () => never.promise });
  const poll = other.message({ type: 'POLL' });
  await other.clock.advance(5000);
  assert.equal(poll.value.ok, true);
  assert.equal(other.polling, false);
  assert.equal(other.store[KEY].tabId, 7, 'tab timeout is not proof the tab vanished');
});

test('current auth error releases polling even if PAIR_ERROR has no acknowledgement', async () => {
  const never = deferred();
  const w = await worker({ runtimeSend: () => never.promise, host: path => {
    if (path === 'state') throw new Error('Not paired (401)');
  } });
  const poll = w.message({ type: 'POLL' });
  await w.clock.advance(5000);
  assert.equal(poll.value.ok, true);
  assert.equal(w.polling, false);
  assert.equal(w.store[KEY], undefined);
  assert.equal(w.notifications.length, 1);
});

test('a never-settling installation acknowledgement is verified by a later-ready receiver within five seconds', async () => {
  const installation = deferred();
  let ready = false, installs = 0;
  const w = await worker({
    executeScript: () => { installs++; return installation.promise; },
    receive: async () => { if (!ready) throw new Error('No receiver'); return { ready: true, composerEmpty: true }; },
  });
  w.clock.setTimeout(() => { ready = true; }, 3500);
  const probe = w.message({ type: 'STATE' });
  await w.clock.advance(3999);
  assert.equal(probe.settled, false);
  assert.equal(vm.runInContext('adapterRepairs.size', w.context), 1);
  await w.clock.advance(1);
  assert.equal(probe.value.contentOnline, true);
  assert.equal(installs, 1);
  assert.deepEqual(w.messages.map(message => [message.type, message.at]), [['PING', 0], ['PING', 4000]]);
  assert.equal(vm.runInContext('adapterRepairs.size', w.context), 0);
  assert.equal(w.clock.timers.size, 0);
  assert.equal(w.calls.some(call => call.path === 'next'), false);
});

test('slow initial PING, lookup, installation and final verification share one strict budget and release for explicit detection', async () => {
  const installation = deferred(), lookup = deferred(), missing = deferred();
  let ready = false, installedAt;
  const w = await worker({
    getTab: () => lookup.promise,
    executeScript: () => { installedAt = w.clock.now; return installation.promise; },
    receive: () => ready ? Promise.resolve({ ready: true, composerEmpty: true }) : missing.promise,
  });
  w.clock.setTimeout(() => lookup.resolve({ id: 7, url: 'https://gemini.google.com/app' }), 2000);
  const first = observed(vm.runInContext('pageAdapter(7)', w.context));
  await w.clock.advance(4999);
  assert.equal(first.settled, false);
  assert.equal(installedAt, 2000);
  assert.deepEqual(w.messages.map(message => message.at), [0, 4000]);
  await w.clock.advance(1);
  assert.match(first.error.message, /installation.*timed out/i);
  assert.equal(w.clock.now, 5000);
  assert.equal(vm.runInContext('adapterRepairs.size', w.context), 0);
  assert.equal(w.clock.timers.size, 0);
  ready = true;
  const next = w.message({ type: 'STATE' });
  await drain();
  assert.equal(next.value.contentOnline, true);
  assert.equal(installedAt, 2000, 'the later ready probe does not inject again');
  installation.reject(new Error('Late installation failure'));
  missing.resolve({ ready: true });
  await drain();
  assert.equal(w.calls.some(call => call.path === 'next'), false);
  assert.equal(w.messages.some(message => message.type === 'RUN_JOB'), false);
});

test('a concurrent short-budget probe does not wait for or duplicate the shared repair', async () => {
  const installation = deferred();
  let installs = 0;
  const w = await worker({
    executeScript: () => { installs++; return installation.promise; },
    receive: async () => { throw new Error('No receiver'); },
  });
  const owner = observed(vm.runInContext('pageAdapter(7)', w.context));
  await drain();
  const joined = observed(vm.runInContext('pageAdapter(7, 200)', w.context));
  await w.clock.advance(200);
  assert.match(joined.error.message, /installation.*timed out/i);
  assert.equal(owner.settled, false);
  assert.equal(installs, 1);
  assert.equal(vm.runInContext('adapterRepairs.size', w.context), 1, 'the original repair still owns the entry');
  await w.clock.advance(4800);
  assert.match(owner.error.message, /installation.*timed out/i);
  assert.equal(vm.runInContext('adapterRepairs.size', w.context), 0);
  assert.equal(w.clock.timers.size, 0);
});

test('adapter replies after a throttled total deadline cannot succeed or continue installation', async t => {
  for (const stage of ['initial PING', 'tab lookup', 'installation', 'final PING']) {
    await t.test(stage, async () => {
      const late = deferred();
      let pings = 0, installs = 0;
      const w = await worker({
        getTab: async id => stage === 'tab lookup' ? late.promise : { id, url: 'https://gemini.google.com/app' },
        executeScript: async () => { installs++; if (stage === 'installation') await late.promise; },
        receive: async () => {
          pings++;
          if (stage === 'initial PING' || (stage === 'final PING' && pings === 2)) return late.promise;
          if (pings === 1) throw new Error('No receiver');
          return { ready: true };
        },
      });
      const probe = observed(vm.runInContext('pageAdapter(7)', w.context));
      await drain();
      w.clock.jump(5001);
      late.resolve(stage === 'tab lookup' ? { id: 7, url: 'https://gemini.google.com/app' } : { ready: true });
      await drain();
      assert.match(probe.error.message, /timed out/i);
      assert.equal(installs, stage === 'installation' || stage === 'final PING' ? 1 : 0);
      assert.equal(pings, stage === 'final PING' ? 2 : 1);
      assert.equal(vm.runInContext('adapterRepairs.size', w.context), 0);
      assert.equal(w.clock.timers.size, 0);
      assert.equal(w.calls.some(call => call.path === 'next'), false);
    });
  }
});

test('a failed automatic adapter scan releases recovery and the next explicit detection can succeed with Host disabled', async () => {
  const installation = deferred(), tabs = [];
  let ready = false, installs = 0;
  const w = await worker({ fixed: true, tabs,
    host: path => path === 'state' ? { enabled: false, busy: false } : undefined,
    executeScript: () => { installs++; return installation.promise; },
    receive: async () => { if (!ready) throw new Error('No receiver'); return { ready: true, composerEmpty: true }; },
  });
  tabs.push({ id: 7, url: 'https://gemini.google.com/app' });
  const first = w.message({ type: 'STATE' });
  await w.clock.advance(5000);
  assert.equal(first.value.paired, false);
  assert.match(first.value.error, /installation.*timed out/i);
  assert.equal(vm.runInContext('adapterRepairs.size', w.context), 0);
  assert.equal(vm.runInContext('recovering', w.context), undefined);
  assert.equal(w.polling, false);
  ready = true;
  const second = w.message({ type: 'STATE' });
  await drain();
  assert.equal(second.value.contentOnline, true);
  assert.equal(second.value.enabled, false);
  assert.equal(w.store[KEY].tabId, 7);
  assert.equal(installs, 1);
  assert.equal(w.calls.some(call => call.path === 'next'), false);
  assert.equal(w.calls.some(call => /enable|on/.test(call.path)), false);
  assert.equal(w.messages.some(message => message.type === 'RUN_JOB'), false);
});

test('a timed-out claimed-job installation releases polling, never replays that job, and allows the next explicit poll', async () => {
  const installation = deferred();
  let ready = false;
  const w = await worker({
    executeScript: async () => { await installation.promise; ready = true; },
    receive: async (_id, message) => {
      if (message.type === 'PING') { if (!ready) throw new Error('No receiver'); return { ready: true }; }
      return { ok: true };
    },
  });
  const first = w.message({ type: 'POLL' });
  await w.clock.advance(5000);
  assert.equal(first.value.ok, true);
  assert.equal(w.polling, false);
  assert.equal(vm.runInContext('adapterRepairs.size', w.context), 0);
  const failures = w.calls.filter(call => call.path === 'result');
  assert.equal(failures.length, 1);
  assert.equal(failures[0].body.id, 'job-1');
  assert.match(failures[0].body.error, /installation.*timed out/i);
  assert.equal(w.messages.some(message => message.type === 'RUN_JOB'), false);
  installation.resolve();
  await drain();
  assert.equal(w.messages.some(message => message.type === 'RUN_JOB'), false);
  const second = w.message({ type: 'POLL' });
  await drain();
  assert.equal(second.value.ok, true);
  assert.deepEqual(w.messages.filter(message => message.type === 'RUN_JOB').map(message => message.job.id), ['job-2']);
  assert.equal(w.calls.filter(call => call.path === 'result').length, 1);
});

test('disconnect during a lost installation acknowledgement prevents delivery even if the final PING is ready', async () => {
  const installation = deferred();
  let ready = false;
  const w = await worker({
    executeScript: () => installation.promise,
    receive: async (_id, message) => {
      if (message.type === 'PING') { if (!ready) throw new Error('No receiver'); return { ready: true }; }
      return { ok: true };
    },
  });
  const poll = w.message({ type: 'POLL' });
  await drain();
  assert.equal(vm.runInContext('adapterRepairs.size', w.context), 1);
  const disconnect = w.message({ type: 'DISCONNECT' });
  await drain();
  assert.equal(disconnect.value.ok, true);
  ready = true;
  await w.clock.advance(5000);
  assert.equal(poll.value.ok, true);
  assert.equal(w.polling, false);
  assert.equal(vm.runInContext('adapterRepairs.size', w.context), 0);
  assert.equal(w.store[KEY], undefined);
  assert.equal(w.store.dshGeminiAutoPaused, true);
  assert.equal(w.messages.some(message => message.type === 'RUN_JOB'), false);
  assert.equal(w.calls.some(call => call.path === 'result'), false);
});

test('a stalled adapter installation fails within five seconds and a late completion never delivers a task', async () => {
  const gate = deferred();
  let ready = false;
  const w = await worker({
    executeScript: async () => { await gate.promise; ready = true; },
    receive: async (id, message) => {
      if (message.type === 'PING') { if (!ready) throw new Error('Receiving end does not exist'); return { ready: true, composerEmpty: true }; }
      return { ok: true };
    },
  });
  const reconnect = w.message({ type: 'RECONNECT', tabId: 7 });
  await w.clock.advance(5000);
  assert.equal(reconnect.settled, true);
  assert.match(reconnect.value.error, /installation.*timed out/i);
  assert.equal(vm.runInContext('adapterRepairs.size', w.context), 0);
  gate.resolve();
  await drain();
  assert.equal(w.messages.some(message => message.type === 'RUN_JOB'), false);
  assert.equal(w.calls.some(call => call.path === 'next'), false);
  const nextAttempt = w.message({ type: 'RECONNECT', tabId: 7 });
  await drain();
  assert.equal(nextAttempt.value.ok, true);
});
