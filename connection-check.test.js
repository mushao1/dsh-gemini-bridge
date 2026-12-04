import test from 'node:test';
import assert from 'node:assert/strict';
import { connectionChallenge, matchesConnectionReply, hasAnswerContent, CONNECTION_CHECK_TIMEOUT_MS } from './connection-check.js';

process.env.DSH_GEMINI_PORT = '43182';
const { apply } = await import('./index.js');
const { FIXED_ORIGIN } = await import('./fixed-binding.js');
const API = 'http://127.0.0.1:43182/v1';
const flush = async () => { for (let n = 0; n < 30; n++) await Promise.resolve(); };

// Only an isolated loopback server + in-memory credentials, no browser or Google calls.
async function fixture(options = {}) {
  const records = new Map(), commands = new Map(), tools = new Map();
  let dispose;
  const credentials = {
    async readRecord(key) { return records.get(key); },
    async modifyRecord(key, change) {
      if (options.failWrite) throw new Error('Offline fixture store write failed');
      records.set(key, change(records.get(key)));
    },
  };
  apply({
    get: name => name === 'credentials' ? credentials : undefined,
    logger: () => ({ error() {}, warn() {}, info() {} }),
    systemPrompt: { section() {} }, on() {},
    commands: { register(def) { commands.set(def.name, def); } },
    tools: { get: name => tools.get(name), register(def) { tools.set(def.name, def); } },
    effect(fn) { dispose = fn(); },
  });
  const post = async (path, body = {}) => {
    const token = records.get('dsh-gemini-bridge/fixed-local')?.payload?.token;
    return await fetch(`${API}/${path}`, { method: 'POST', headers: { Origin: FIXED_ORIGIN, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
  };
  let ready = false;
  for (let n = 0; n < 50; n++) {
    try { await post('state'); ready = true; break; } catch { await new Promise(resolve => setTimeout(resolve, 10)); }
  }
  if (!ready) { dispose?.(); throw new Error('Offline test server did not start'); }
  return {
    records, tools, post,
    invoke: (name, signal = new AbortController().signal) => commands.get(name).handler({ rawInput: '', signal }),
    async next() { return (await (await post('next', { wait: true })).json()).job; },
    stop() { dispose?.(); },
  };
}
const markerOf = job => /DSH_GEMINI_CHECK_[a-f0-9]{24}/.exec(job.prompt)[0];

test('challenges are fresh and only a full matching nonce passes, not headers or prompt echoes', () => {
  const one = connectionChallenge(), two = connectionChallenge();
  assert.notEqual(one.marker, two.marker);
  assert.match(one.marker, /^DSH_GEMINI_CHECK_[a-f0-9]{24}$/);
  for (const answer of [one.marker, `Gemini said\n\n${one.marker}`, `\`\`\`text\n${one.marker}\n\`\`\``]) assert.equal(matchesConnectionReply(answer, one.marker), true);
  for (const answer of ['', 'Gemini said', one.prompt, two.marker, one.marker.slice(0, -1), `${one.marker}\nOther output`, undefined]) assert.equal(matchesConnectionReply(answer, one.marker), false);
  assert.equal(hasAnswerContent('Gemini said\n\n'), false);
  assert.equal(hasAnswerContent('   '), false);
  assert.equal(hasAnswerContent('Gemini said\nActual text'), true);
});

test('enabling alone sends no probe and no check can grant authority while off', { timeout: 5000 }, async () => {
  const bridge = await fixture();
  try {
    assert.equal((await bridge.invoke('gemini-check')).kind, 'error');
    assert.equal(bridge.records.size, 0, 'readiness check never creates or enables a binding');
    const enabled = await bridge.invoke('gemini-on');
    assert.equal(enabled.kind, 'success');
    assert.match(enabled.text, /尚未验证/);
    assert.equal((await (await bridge.post('next')).json()).job, null);
    assert.equal(bridge.tools.size, 3, 'grant/check commands do not add an authority tool');
    assert.match((await bridge.invoke('gemini-status')).text, /真实收发检测：尚未检测/);
  } finally { bridge.stop(); }
});

test('failed switch save reports that connectivity checking never began', { timeout: 5000 }, async () => {
  const bridge = await fixture({ failWrite: true });
  try {
    const result = await bridge.invoke('gemini-on-check');
    assert.equal(result.kind, 'error');
    assert.match(result.text, /开启／保存开关未成功，连通检测未开始/);
    assert.equal(bridge.records.size, 0);
    assert.match((await bridge.invoke('gemini-status')).text, /真实收发检测：尚未检测/);
  } finally { bridge.stop(); }
});

test('enable-and-check succeeds only after a real delivered matching result and records no actual consultation', { timeout: 5000 }, async () => {
  const bridge = await fixture();
  try {
    const checking = bridge.invoke('gemini-on-check');
    await flush();
    const before = await bridge.invoke('gemini-status');
    assert.match(before.text, /正在检测，最多60秒/);
    const job = await bridge.next();
    assert.match(job.prompt, /连接检测，不是咨询任务/);
    await bridge.post('result', { id: job.id, answer: `Gemini said\n\n${markerOf(job)}` });
    const result = await checking;
    assert.equal(result.kind, 'success');
    assert.match(result.text, /检测成功.*随机测试标记/);
    assert.match(result.text, /不代表主模型每个任务都已咨询/);
    const status = (await bridge.invoke('gemini-status')).text;
    assert.match(status, /真实收发检测：成功，只证明当时连通/);
    assert.match(status, /最近实际咨询：本次插件运行尚无记录/);
  } finally { bridge.stop(); }
});

for (const invalid of ['empty-header', 'prompt-echo', 'old-nonce']) {
  test(`a ${invalid} result does not falsely mark successful connectivity`, { timeout: 5000 }, async () => {
    const bridge = await fixture();
    try {
      const checking = bridge.invoke('gemini-on-check');
      await flush();
      const job = await bridge.next();
      const answer = invalid === 'empty-header' ? 'Gemini said' : invalid === 'prompt-echo' ? job.prompt : connectionChallenge().marker;
      await bridge.post('result', { id: job.id, answer });
      const result = await checking;
      assert.equal(result.kind, 'error');
      assert.match(result.text, /开关已开启，但真实收发检测未通过/);
      assert.match((await bridge.invoke('gemini-status')).text, /真实收发检测：未通过/);
      assert.equal((await (await bridge.post('next')).json()).job, null, 'never automatically resubmit after an invalid answer');
    } finally { bridge.stop(); }
  });
}

test('no receiver fails at 45s and clears the probe rather than waiting for the normal 6-minute deadline', { timeout: 5000 }, async t => {
  const bridge = await fixture();
  try {
    await bridge.invoke('gemini-on');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const checking = bridge.invoke('gemini-check');
    await flush();
    t.mock.timers.tick(45000);
    const result = await checking;
    assert.equal(result.kind, 'error');
    assert.match(result.text, /45 秒.*未发送到 Gemini/);
    t.mock.timers.reset();
    assert.equal((await (await bridge.post('next')).json()).job, null);
    assert.equal((await (await bridge.post('state')).json()).busy, false);
  } finally { t.mock.timers.reset(); bridge.stop(); }
});

test('a delivered probe times out at 60s and a matching late result is discarded', { timeout: 5000 }, async t => {
  const bridge = await fixture();
  try {
    await bridge.invoke('gemini-on');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const checking = bridge.invoke('gemini-check');
    const job = await bridge.next();
    t.mock.timers.tick(CONNECTION_CHECK_TIMEOUT_MS);
    const result = await checking;
    assert.equal(result.kind, 'error');
    assert.match(result.text, /60 秒.*本次检测等待已结束/);
    t.mock.timers.reset();
    const late = await (await bridge.post('result', { id: job.id, answer: markerOf(job) })).json();
    assert.deepEqual(late, { ok: true, stale: true });
    assert.match((await bridge.invoke('gemini-status')).text, /真实收发检测：未通过/);
    assert.equal((await (await bridge.post('state')).json()).busy, false);
  } finally { t.mock.timers.reset(); bridge.stop(); }
});

for (const action of ['abort', 'gemini-off', 'gemini-unpair']) {
  test(`${action} ends a running probe and a stale answer cannot restore success`, { timeout: 5000 }, async () => {
    const bridge = await fixture();
    try {
      const controller = new AbortController();
      const checking = bridge.invoke('gemini-on-check', controller.signal);
      await flush();
      const job = await bridge.next();
      if (action === 'abort') controller.abort(); else await bridge.invoke(action);
      assert.equal((await checking).kind, 'error');
      if (action !== 'gemini-unpair') await bridge.post('result', { id: job.id, answer: markerOf(job) });
      assert.doesNotMatch((await bridge.invoke('gemini-status')).text, /真实收发检测：成功/);
    } finally { bridge.stop(); }
  });
}

test('an existing consultation is not cancelled or overwritten by a connectivity check', { timeout: 5000 }, async () => {
  const bridge = await fixture();
  try {
    await bridge.invoke('gemini-on');
    const asking = bridge.tools.get('ask_gemini').execute({ question: 'Offline real-question fixture' }, { signal: new AbortController().signal });
    const job = await bridge.next();
    const check = await bridge.invoke('gemini-check');
    assert.equal(check.kind, 'error');
    assert.match(check.text, /未开始新检测/);
    assert.equal((await (await bridge.post('check', { id: job.id })).json()).active, true);
    await bridge.post('result', { id: job.id, answer: 'Substantive fixture reply' });
    await asking;
    assert.match((await bridge.invoke('gemini-status')).text, /最近实际咨询：成功收到有效正文.*主模型工具调用/);
  } finally { bridge.stop(); }
});

test('shell-only real consultation is reported as failed rather than successful', { timeout: 5000 }, async () => {
  const bridge = await fixture();
  try {
    await bridge.invoke('gemini-on');
    const asking = bridge.tools.get('ask_gemini').execute({ question: 'Offline empty reply fixture' }, { signal: new AbortController().signal });
    const rejected = assert.rejects(asking, /没有返回有效正文/);
    const job = await bridge.next();
    await bridge.post('result', { id: job.id, answer: 'Gemini said\n\n' });
    await rejected;
    assert.match((await bridge.invoke('gemini-status')).text, /最近实际咨询：失败/);
    assert.equal((await (await bridge.post('next')).json()).job, null);
  } finally { bridge.stop(); }
});

test('a newer enable while checking prevents an old matching response from becoming current success', { timeout: 5000 }, async () => {
  const bridge = await fixture();
  try {
    const checking = bridge.invoke('gemini-on-check');
    await flush();
    const job = await bridge.next();
    await bridge.invoke('gemini-on');
    await bridge.post('result', { id: job.id, answer: markerOf(job) });
    assert.equal((await checking).kind, 'error');
    assert.match((await bridge.invoke('gemini-status')).text, /真实收发检测：尚未检测/);
  } finally { bridge.stop(); }
});

test('adapter installation failure releases the request and a new explicit check succeeds in the same lifetime', { timeout: 5000 }, async () => {
  const bridge = await fixture();
  try {
    const first = bridge.invoke('gemini-on-check');
    await flush();
    const oldJob = await bridge.next();
    await bridge.post('result', { id: oldJob.id, error: 'Adapter installation acknowledgement timed out.' });
    const failure = await first;
    assert.equal(failure.kind, 'error');
    assert.match(failure.text, /刷新.*Gemini.*重新检测/);
    assert.match(failure.text, /无需新建会话/);
    const status = await bridge.invoke('gemini-status');
    assert.match(status.text, /最近检测失败原因：Adapter installation acknowledgement timed out/);
    const state = await (await bridge.post('state')).json();
    assert.equal(state.enabled, true);
    assert.equal(state.busy, false);
    assert.equal((await (await bridge.post('next')).json()).job, null, 'a failed task is not automatically replayed');
    const second = bridge.invoke('gemini-check');
    const newJob = await bridge.next();
    assert.notEqual(newJob.id, oldJob.id);
    assert.notEqual(markerOf(newJob), markerOf(oldJob));
    await bridge.post('result', { id: oldJob.id, answer: markerOf(oldJob) });
    assert.equal((await (await bridge.post('check', { id: newJob.id })).json()).active, true, 'late old result cannot end the new check');
    await bridge.post('result', { id: newJob.id, answer: markerOf(newJob) });
    assert.equal((await second).kind, 'success');
    assert.doesNotMatch((await bridge.invoke('gemini-status')).text, /最近检测失败原因/);
  } finally { bridge.stop(); }
});

test('a duplicate enable-and-check does not invalidate the check already running', { timeout: 5000 }, async () => {
  const bridge = await fixture();
  try {
    const first = bridge.invoke('gemini-on-check');
    await flush();
    const job = await bridge.next();
    const duplicate = await bridge.invoke('gemini-on-check');
    assert.equal(duplicate.kind, 'error');
    assert.match(duplicate.text, /未修改原请求/);
    await bridge.post('result', { id: job.id, answer: markerOf(job) });
    assert.equal((await first).kind, 'success');
    assert.match((await bridge.invoke('gemini-status')).text, /真实收发检测：成功/);
  } finally { bridge.stop(); }
});

test('enabling again invalidates old connectivity proof and a new plugin lifetime has no cached success', { timeout: 5000 }, async () => {
  let bridge = await fixture();
  try {
    const checking = bridge.invoke('gemini-on-check');
    await flush();
    const job = await bridge.next();
    await bridge.post('result', { id: job.id, answer: markerOf(job) });
    await checking;
    await bridge.invoke('gemini-on');
    assert.match((await bridge.invoke('gemini-status')).text, /真实收发检测：尚未检测/);
  } finally { bridge.stop(); }
  bridge = await fixture();
  try { assert.match((await bridge.invoke('gemini-status')).text, /真实收发检测：尚未检测/); }
  finally { bridge.stop(); }
});
