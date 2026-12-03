import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from './index.js';
import { fixedBinding, FIXED_ORIGIN } from './fixed-binding.js';
import { boundedWait, RESTORE_TIMEOUT_MS, STORE_TIMEOUT_MS } from './bounded-wait.js';

const flush = async () => { for (let n = 0; n < 30; n++) await Promise.resolve(); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const saved = () => ({ kind: 'grant', payload: { origin: FIXED_ORIGIN, token: 'a'.repeat(64), enabled: true, revoked: false } });
function fixture(credentials) {
  const tools = new Map(), commands = new Map();
  apply({
    get: name => name === 'credentials' ? credentials : undefined,
    logger: () => ({ error() {}, warn() {}, info() {} }),
    systemPrompt: { section() {} }, on() {}, effect() {}, // No listener, file, browser or Google traffic.
    commands: { register(def) { commands.set(def.name, def); } },
    tools: { get: name => tools.get(name), register(def) { tools.set(def.name, def); } },
  });
  return {
    tools,
    invoke: (name, signal) => commands.get(name).handler({ signal, rawInput: '' }),
    ask: signal => tools.get('ask_gemini').execute({ question: 'offline cancellation fixture' }, { signal }),
  };
}

test('never-resolving restoration settles tools and commands within 10 seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const bridge = fixture({ readRecord: () => new Promise(() => {}) });
  const rejected = assert.rejects(bridge.ask(new AbortController().signal), /10 秒|恢复超时/);
  const status = bridge.invoke('gemini-status');
  await flush();
  t.mock.timers.tick(RESTORE_TIMEOUT_MS);
  await flush();
  await rejected;
  assert.equal((await status).kind, 'error');
  assert.equal(bridge.tools.size, 3, 'failure retains historical tool schemas');
});

test('tool and status abort during restoration immediately, without waiting for timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = deferred();
  const bridge = fixture({ readRecord: () => gate.promise });
  const controller = new AbortController();
  const rejected = assert.rejects(bridge.ask(controller.signal), /取消/);
  const status = bridge.invoke('gemini-status', controller.signal);
  await flush();
  controller.abort();
  await rejected;
  assert.match((await status).text, /取消/);
  gate.resolve(undefined);
  await flush();
});

test('a restoration arriving after its deadline never restores authority', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = deferred();
  const fixed = fixedBinding({ credentials: { readRecord: () => gate.promise } });
  const rejected = assert.rejects(fixed.ready, /10 秒/);
  await flush();
  t.mock.timers.tick(RESTORE_TIMEOUT_MS);
  await rejected;
  gate.resolve(saved());
  await flush();
  assert.equal(fixed.get(), undefined);
  assert.equal(fixed.pairing(), undefined);
  assert.ok(fixed.error());
  await assert.rejects(fixed.enable(), /10 秒|恢复超时/);
});

for (const command of ['gemini-off', 'gemini-unpair']) {
  test(`${command} during restoration wins over late enabled credentials`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const gate = deferred();
    let record = saved();
    const bridge = fixture({ readRecord: () => gate.promise, async modifyRecord(_key, change) { record = change(record); } });
    const stopping = bridge.invoke(command);
    await flush();
    gate.resolve(record);
    await stopping;
    assert.equal(record.payload.enabled, false);
    assert.equal(record.payload.revoked, command === 'gemini-unpair');
    await assert.rejects(bridge.ask(new AbortController().signal), /未启用/);
  });
}

test('stop/revoke during a permanently hung restoration return explicit failure after 10 seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const bridge = fixture({ readRecord: () => new Promise(() => {}) });
  const off = bridge.invoke('gemini-off');
  const unpair = bridge.invoke('gemini-unpair');
  await flush();
  t.mock.timers.tick(RESTORE_TIMEOUT_MS);
  await flush();
  assert.equal((await off).kind, 'error');
  assert.equal((await unpair).kind, 'error');
  await assert.rejects(bridge.ask(new AbortController().signal), /绑定无法恢复/);
});

test('credential write timeout invalidates a provider callback that has not executed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let mutation;
  const fixed = fixedBinding({ credentials: {
    async readRecord() {},
    modifyRecord(_key, change) { mutation = change; return new Promise(() => {}); },
  } });
  await fixed.ready;
  const rejected = assert.rejects(fixed.enable(), /35 秒.*持久保存状态未确认/);
  await flush();
  t.mock.timers.tick(STORE_TIMEOUT_MS);
  await rejected;
  assert.throws(() => mutation(undefined), /已失效/);
  assert.equal(fixed.get(), undefined);
  await assert.rejects(fixed.bind(), /保存超时/);
});

test('late credential commit cannot adopt an enabled grant in this plugin lifetime', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const commit = deferred();
  let written;
  const fixed = fixedBinding({ credentials: {
    async readRecord() {},
    modifyRecord(_key, change) { written = change(undefined); return commit.promise; },
  } });
  await fixed.ready;
  const rejected = assert.rejects(fixed.enable(), /持久保存状态未确认/);
  await flush();
  assert.equal(written.payload.enabled, true, 'provider may already have begun a commit; we cannot cancel its API');
  t.mock.timers.tick(STORE_TIMEOUT_MS);
  await rejected;
  commit.resolve();
  await flush();
  assert.equal(fixed.get(), undefined);
  assert.equal(fixed.pairing(), undefined);
});

test('bounded waits consume late rejection after abort and clean timeout observers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = deferred(), controller = new AbortController();
  let timedOut = false;
  const rejected = assert.rejects(boundedWait(gate.promise, { signal: controller.signal, timeoutMs: 100, onTimeout() { timedOut = true; } }), /取消/);
  controller.abort();
  await rejected;
  gate.reject(new Error('late provider rejection'));
  await flush();
  t.mock.timers.tick(100);
  assert.equal(timedOut, false);
});
