import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DSH_GEMINI_PORT = '43181';
const { apply } = await import('./index.js');
const { FIXED_ORIGIN } = await import('./fixed-binding.js');

const API = 'http://127.0.0.1:43181/v1';
const ORIGIN = `chrome-extension://${'a'.repeat(32)}`;
const headers = token => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Origin: ORIGIN });
const post = (path, token, body = {}) => fetch(`${API}/${path}`, { method: 'POST', headers: headers(token), body: JSON.stringify(body) });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(fn, message = 'Condition did not become true.') {
  for (let i = 0; i < 100; i++) {
    const value = await fn();
    if (value) return value;
    await sleep(10);
  }
  throw new Error(message);
}

/** Start the plugin against one harness home; `baseDir` is what the Host provides in a real profile. */
async function start(baseDir, credentials) {
  const commands = new Map();
  const tools = new Map();
  const sections = new Map();
  const listeners = new Map();
  let dispose;
  const context = {
    logger: () => ({ error() {}, info() {}, warn() {} }),
    get(name) { return name === 'baseDir' ? baseDir : name === 'credentials' ? credentials : undefined; },
    systemPrompt: { section(def) { sections.set(def.name, def); } },
    on(name, handler) { listeners.set(name, handler); return () => listeners.delete(name); },
    commands: { register(def) { commands.set(def.name, def); return () => commands.delete(def.name); } },
    tools: { get(name) { return tools.get(name)?.def; }, register(def, options = {}) { tools.set(def.name, { def, options }); return () => tools.delete(def.name); } },
    effect(fn) { dispose = fn(); }
  };
  apply(context);
  const invoke = async (name, rawInput = '', signal = new AbortController().signal) => commands.get(name).handler({ rawInput, signal });
  const pairingCode = async () => (await invoke('gemini-pair')).text.split('\n')[1];
  // The listener opens synchronously inside effect(); wait until it accepts connections so a restart on
  // the same port cannot race the previous instance's close.
  await until(() => fetch(`${API}/state`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: '{}' }).then(() => true, () => false));
  return { commands, tools, sections, listeners, invoke, pairingCode, stop() { dispose?.(); listeners.clear(); } };
}

/** Pair this instance and return the session token. */
async function pair(bridge) {
  const code = await bridge.pairingCode();
  return (await (await post('status', code)).json()).token;
}

test('pairing exchange, origin binding, enable/disable, long poll, check and cancellation', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-gemini-test-'));
  const { tools, invoke, pairingCode, stop } = await start(home);

  try {
    const pairing = await invoke('gemini-pair');
    assert.equal(pairing.kind, 'success');
    const code = pairing.text.split('\n')[1];
    assert.match(code, /^[0-9a-f]{64}$/);

    const exchange = await post('status', code);
    assert.equal(exchange.status, 200);
    assert.equal(exchange.headers.get('access-control-allow-origin'), ORIGIN);
    const { ok, token } = await exchange.json();
    assert.equal(ok, true);
    assert.match(token, /^[0-9a-f]{64}$/);
    assert.notEqual(token, code, 'the one-time code is exchanged for a distinct session credential');

    const stateBeforeEnable = await (await post('state', token)).json();
    assert.deepEqual(stateBeforeEnable, { enabled: false, busy: false });
    const tool = tools.get('ask_gemini');
    assert.equal(tool.options.when, undefined, 'pausing keeps the schema declared for history replay');
    await assert.rejects(tool.def.execute({ question: 'Should not run yet?' }, { signal: new AbortController().signal }), /未启用/);

    const wrongOrigin = await fetch(`${API}/state`, { method: 'POST', headers: { ...headers(token), Origin: 'https://evil.example' }, body: '{}' });
    assert.equal(wrongOrigin.status, 403);
    // A saved pairing is not bound to one extension id: a reloaded unpacked extension may get a new one.
    assert.equal((await postWithOrigin('state', token, {}, `chrome-extension://${'b'.repeat(32)}`)).status, 200);
    const unauthenticated = await fetch(`${API}/state`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: '{}' });
    assert.equal(unauthenticated.status, 401);

    const preflight = await fetch(`${API}/state`, { method: 'OPTIONS', headers: { Origin: ORIGIN } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), ORIGIN);

    const turnedOn = await invoke('gemini-on');
    assert.equal(turnedOn.kind, 'success');
    assert.match(turnedOn.text, /开启/);
    assert.equal(tool.options.when, undefined, 'enabling does not change the declared tool set');
    assert.deepEqual(await (await post('state', token)).json(), { enabled: true, busy: false });

    // A waiting browser poll is woken by the next queued question.
    const longPoll = post('next', token, { wait: true });
    const asking = tool.def.execute({ question: 'A focused question?' }, { signal: new AbortController().signal });
    const delivered = await (await longPoll).json();
    // Tool prompts carry a machine tag so the extension can reclaim its own leftover drafts.
    assert.match(delivered.job.prompt, /请回答：A focused question\?/);
    assert.match(delivered.job.prompt, /\[dsh-task:[0-9a-f]{16}\]$/);
    assert.match(delivered.job.id, /^[0-9a-f]{32}$/);
    assert.equal((await (await post('check', token, { id: delivered.job.id })).json()).active, true);
    assert.equal((await (await post('next', token)).json()).job, null, 'one job is not delivered twice');

    const result = await post('result', token, { id: delivered.job.id, answer: 'Reference answer.' });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { ok: true });
    assert.deepEqual(await asking, { answer: 'Reference answer.' });
    assert.equal((await (await post('check', token, { id: delivered.job.id })).json()).active, false);

    // A second outstanding long poll is released with an idle response on /gemini-off.
    const offPoll = post('next', token, { wait: true });
    await sleep(30);
    const turnedOff = await invoke('gemini-off');
    assert.equal(turnedOff.kind, 'success');
    assert.match(turnedOff.text, /关闭/);
    assert.deepEqual(await (await offPoll).json(), { job: null });
    assert.equal(tool.options.when, undefined, 'pausing keeps the schema declared for history replay');
    assert.deepEqual(await (await post('state', token)).json(), { enabled: false, busy: false });

    // Turning back on permits work; an AbortSignal cancels it and rejects stale delivery.
    assert.equal((await invoke('gemini-on')).kind, 'success');
    const controller = new AbortController();
    const cancelled = tool.def.execute({ question: 'Cancel me.' }, { signal: controller.signal });
    const cancelledJob = (await (await post('next', token, { wait: true })).json()).job;
    assert.match(cancelledJob.prompt, /请回答：Cancel me\./);
    assert.equal((await (await post('check', token, { id: cancelledJob.id })).json()).active, true);
    const rejected = assert.rejects(cancelled, /取消/);
    controller.abort();
    await rejected;
    assert.equal((await (await post('check', token, { id: cancelledJob.id })).json()).active, false);
    const staleResult = await post('result', token, { id: cancelledJob.id, answer: 'Late answer.' });
    assert.equal(staleResult.status, 200);
    assert.deepEqual(await staleResult.json(), { ok: true, stale: true });
    assert.equal((await post('disconnect', token)).status, 200);
    assert.equal((await post('state', token)).status, 401);
    assert.equal(tool.options.when, undefined, 'unpairing does not undeclare historical tools');

    // A paired session is persisted (digest only, never the bearer token).
    const code2 = await pairingCode();
    assert.equal((await post('status', code2)).status, 200);
    const saved = await until(async () => readFile(join(home, 'dsh-gemini-bridge', 'pairing.json'), 'utf8').catch(() => undefined), 'pairing record was not saved');
    assert.equal(saved.includes(token), false, 'the bearer token is never written to disk');
  } finally {
    stop();
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }).catch(() => {});
  }
});

test('a saved pairing survives a Host restart and resumes without a new code', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-gemini-restart-'));
  const first = await start(home);
  let token;
  try {
    token = await pair(first);
    await until(async () => readFile(join(home, 'dsh-gemini-bridge', 'pairing.json'), 'utf8').catch(() => undefined), 'pairing record was not saved');
  } finally {
    first.stop();
  }

  // Restart: no new pairing code, the saved record alone must authorize the same browser.
  const second = await start(home);
  try {
    const restored = await post('state', token);
    assert.equal(restored.status, 200, 'the saved pairing authorizes the extension after a restart');
    assert.deepEqual(await restored.json(), { enabled: false, busy: false });
    assert.equal((await second.invoke('gemini-on')).kind, 'success', 'enable works without re-pairing');

    // Disconnect forgets the record, so the next restart really is a fresh start.
    assert.equal((await post('disconnect', token)).status, 200);
    const gone = await until(async () => {
      const value = await readFile(join(home, 'dsh-gemini-bridge', 'pairing.json'), 'utf8').catch(error => error.code);
      return value === 'ENOENT';
    }, 'disconnect did not remove the saved pairing').catch(() => false);
    assert.equal(gone, true, 'disconnect removes the saved pairing');
  } finally {
    second.stop();
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }).catch(() => {});
  }
});

test('without a harness home the bridge still runs and simply cannot resume', async () => {
  const { invoke, tools, stop } = await start(undefined);
  try {
    assert.equal((await invoke('gemini-pair')).kind, 'success');
    assert.notEqual(tools.get('ask_gemini'), undefined);
  } finally {
    stop();
  }
});

test('all Gemini schemas remain declared while off, but every execution is refused', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-gemini-tools-'));
  const { tools, invoke, pairingCode, stop } = await start(home);
  try {
    for (const name of ['ask_gemini', 'consult_gemini', 'verify_with_gemini']) {
      assert.notEqual(tools.get(name), undefined, `${name} is registered`);
      assert.equal(tools.get(name).options.when, undefined, `${name} stays declared while the bridge is off`);
      await assert.rejects(tools.get(name).def.execute({ question: 'Do not send.', claim: 'Do not send.' }, { signal: new AbortController().signal }), /未启用/);
    }

    const declarations = JSON.stringify([...tools.values()].map(({ def }) => ({ name: def.name, parameters: def.parameters })));

    // The prompt templates are the observable contract: assert them without touching the queue.
    const body = (await readFile(new URL('./index.js', import.meta.url), 'utf8')) + (await readFile(new URL('./collaboration.js', import.meta.url), 'utf8'));
    assert.match(body, /我在处理：/, 'consult restates the topic');
    assert.match(body, /独立核实/, 'verify asks for independent checking');
    assert.match(body, /已知限制\/背景/, 'constraints travel with the question');

    const token = await pair({ pairingCode });
    await invoke('gemini-on');
    for (const name of ['ask_gemini', 'consult_gemini', 'verify_with_gemini']) {
      assert.equal(tools.get(name).options.when, undefined, `${name} has the same declaration once enabled`);
    }

    // Full context and long answers survive the authenticated transport intact.
    const materials = '完整材料 BEGIN\n' + '相关代码与背景\n'.repeat(10000) + 'END 完整材料';
    const asking = tools.get('consult_gemini').def.execute({ question: '请完整评审', materials: [materials] }, { signal: new AbortController().signal });
    const job = await until(async () => (await (await post('next', token)).json()).job);
    assert.ok(job.prompt.includes(materials));
    const answer = 'BEGIN 完整答复\n' + '详细分析与依据\n'.repeat(30000) + 'END 完整答复';
    const delivered = await post('result', token, { id: job.id, answer });
    assert.equal(delivered.status, 200);
    assert.equal((await asking).answer, answer);
    await invoke('gemini-off');
    for (const { def } of tools.values()) {
      await assert.rejects(def.execute({ question: 'Do not send.', claim: 'Do not send.' }, { signal: new AbortController().signal }), /未启用/);
    }
    await invoke('gemini-unpair');
    assert.equal(JSON.stringify([...tools.values()].map(({ def }) => ({ name: def.name, parameters: def.parameters }))), declarations, 'on/off/unpair preserve the exact declared names and schemas');
    for (const { def } of tools.values()) {
      await assert.rejects(def.execute({ question: 'Do not send.', claim: 'Do not send.' }, { signal: new AbortController().signal }), /未启用/);
    }
  } finally {
    stop();
    // A pairing write may still be landing; the cleanup never fails the assertions.
    await sleep(20);
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }).catch(() => {});
  }
});

function memoryCredentials() {
  const records = new Map();
  let queue = Promise.resolve();
  return {
    records,
    async readRecord(key) { await queue; return records.get(key); },
    modifyRecord(key, change) {
      const operation = queue.then(async () => {
        const value = await change(records.get(key));
        if (value !== undefined) records.set(key, structuredClone(value));
      });
      queue = operation.catch(() => {});
      return operation;
    },
  };
}
const bind = () => fetch(`${API}/bind`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: FIXED_ORIGIN }, body: '{}' });
const fixedPost = (path, token, body = {}) => postWithOrigin(path, token, body, FIXED_ORIGIN);

test('fixed local binding pins the origin, persists one credential and never revives off/revoked authority', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-gemini-fixed-'));
  const credentials = memoryCredentials();
  let bridge = await start(home, credentials);
  try {
    const denied = await fetch(`${API}/bind`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: '{}' });
    assert.equal(denied.status, 403);
    const grants = await Promise.all(Array.from({ length: 5 }, async () => (await (await bind()).json()).token));
    assert.match(grants[0], /^[0-9a-f]{64}$/);
    assert.ok(grants.every(token => token === grants[0]), 'concurrent binding does not rotate credentials');
    const token = grants[0];
    assert.equal((await postWithOrigin('state', token, {}, ORIGIN)).status, 401, 'fixed credentials require the pinned origin');
    assert.deepEqual(await (await fixedPost('state', token)).json(), { enabled: true, busy: false, fixed: true, delivered: false });
    assert.equal((await bridge.invoke('gemini-off')).kind, 'success');
    assert.equal((await (await bind()).json()).enabled, false, 'browser retries cannot turn the bridge back on');
    bridge.stop();
    bridge = await start(home, credentials);
    assert.equal((await (await fixedPost('state', token)).json()).enabled, false, 'off survives Host restart');
    assert.equal((await bridge.invoke('gemini-on')).kind, 'success');
    assert.equal((await (await bind()).json()).token, token, 'enable reuses the credential');
    const controller = new AbortController();
    const answer = bridge.tools.get('ask_gemini').def.execute({ question: 'Fixed binding check' }, { signal: controller.signal });
    const job = (await (await fixedPost('next', token, { wait: true })).json()).job;
    await bind();
    assert.equal((await (await fixedPost('check', token, { id: job.id })).json()).active, true, 'recovery does not cancel delivered work');
    assert.equal((await fixedPost('result', token, { id: job.id, answer: 'OK' })).status, 200);
    assert.deepEqual(await answer, { answer: 'OK' });
    bridge.stop();
    bridge = await start(home, credentials);
    assert.equal((await (await fixedPost('state', token)).json()).enabled, true, 'on survives restart too');
    assert.equal((await bridge.invoke('gemini-unpair')).kind, 'success');
    assert.equal((await bind()).status, 403);
    assert.equal((await fixedPost('state', token)).status, 401);
    bridge.stop();
    bridge = await start(home, credentials);
    assert.equal((await bind()).status, 403, 'revocation tombstone survives restart');
    assert.equal((await bridge.invoke('gemini-on')).kind, 'success');
    const renewed = await (await bind()).json();
    assert.notEqual(renewed.token, token, 'explicit reauthorization gets a fresh credential');
    assert.equal(renewed.enabled, true);
  } finally {
    bridge.stop();
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});

test('competing Chrome/Edge fixed receivers share a grant but each task is delivered only once', { timeout: 5000 }, async () => {
  const bridge = await start(undefined, memoryCredentials());
  const controller = new AbortController();
  try {
    const [chromeBinding, edgeBinding] = await Promise.all([bind().then(r => r.json()), bind().then(r => r.json())]);
    assert.equal(chromeBinding.token, edgeBinding.token, 'both browsers reuse the machine grant');
    const token = chromeBinding.token;
    const preflight = await fetch(`${API}/next`, { method: 'OPTIONS', headers: {
      Origin: FIXED_ORIGIN, 'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type', 'Access-Control-Request-Private-Network': 'true',
    } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), FIXED_ORIGIN);
    assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');

    const chromePoll = fixedPost('next', token, { wait: true });
    await until(async () => /；近期有扩展接收轮询/.test((await bridge.invoke('gemini-status')).text));
    const edgePoll = fixedPost('next', token, { wait: true });
    assert.deepEqual(await (await chromePoll).json(), { job: null }, 'a newer receiver releases the previous poll');
    const asking = bridge.tools.get('ask_gemini').def.execute({ question: 'Single receiver fixture' }, { signal: controller.signal });
    asking.catch(() => {}); // Observe teardown cancellation if an assertion fails.
    const { job } = await (await edgePoll).json();
    assert.match(job.prompt, /Single receiver fixture/);
    assert.equal((await (await fixedPost('next', token)).json()).job, null, 'the other browser cannot collect delivered work');
    await bind();
    assert.equal((await (await fixedPost('check', token, { id: job.id })).json()).active, true);
    const result = { id: job.id, answer: 'Exactly one result' };
    assert.equal((await fixedPost('result', token, result)).status, 200);
    assert.deepEqual(await asking, { answer: result.answer });
    assert.equal((await fixedPost('result', token, result)).status, 409, 'a duplicate result cannot resolve the task again');

    const queued = bridge.tools.get('ask_gemini').def.execute({ question: 'Race to claim fixture' }, { signal: controller.signal });
    queued.catch(() => {});
    await until(async () => (await (await fixedPost('state', token)).json()).busy);
    const received = await Promise.all([fixedPost('next', token), fixedPost('next', token)].map(async request => (await (await request).json()).job));
    const claims = received.filter(Boolean);
    assert.equal(claims.length, 1, 'two simultaneous receiver requests yield exactly one task');
    await fixedPost('result', token, { id: claims[0].id, answer: 'Claimed once' });
    assert.deepEqual(await queued, { answer: 'Claimed once' });
  } finally { controller.abort(); bridge.stop(); }
});

test('a newer off wins over the continuation of a slow enable', async () => {
  const store = memoryCredentials();
  let release;
  let entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const credentials = {
    readRecord: store.readRecord,
    async modifyRecord(key, change) { entered(); await gate; return store.modifyRecord(key, change); },
  };
  const bridge = await start(undefined, credentials);
  try {
    const enabling = bridge.invoke('gemini-on');
    await started;
    const disabling = bridge.invoke('gemini-off');
    for (let n = 0; n < 10; n++) await Promise.resolve();
    release();
    assert.equal((await enabling).kind, 'error', 'superseded enable does not report authority granted');
    assert.equal((await disabling).kind, 'success');
    assert.equal(bridge.tools.get('ask_gemini').options.when, undefined);
    await assert.rejects(bridge.tools.get('ask_gemini').def.execute({ question: 'Do not send while off.' }, { signal: new AbortController().signal }), /未启用/);
    assert.equal((await (await bind()).json()).enabled, false);
  } finally { release(); bridge.stop(); }
});

test('off before first auto-connect stays off and failed credential writes never claim success', async () => {
  const credentials = memoryCredentials();
  let bridge = await start(undefined, credentials);
  try {
    assert.equal((await bridge.invoke('gemini-off')).kind, 'success');
    assert.equal((await (await bind()).json()).enabled, false);
  } finally { bridge.stop(); }
  bridge = await start(undefined, { async readRecord() {}, async modifyRecord() { throw new Error('Store write failed'); } });
  try {
    const response = await bind();
    assert.equal(response.status, 403);
    assert.match((await response.json()).error, /Store write failed/);
    assert.equal((await bridge.invoke('gemini-on')).kind, 'error');
    assert.equal(bridge.tools.get('ask_gemini').options.when, undefined);
    await assert.rejects(bridge.tools.get('ask_gemini').def.execute({ question: 'Do not send while off.' }, { signal: new AbortController().signal }), /未启用/);
  } finally { bridge.stop(); }
});

test('proactive consultation sends the task brief and drafts and preserves policy across pause', async () => {
  const bridge = await start(undefined, memoryCredentials());
  try {
    const section = bridge.sections.get('dsh-gemini-bridge:collaboration');
    assert.equal(section.interpolate, false);
    assert.match(section.text({}), /不要调用 Gemini/);
    const binding = await (await bind()).json();
    assert.match(section.text({}), /没有近期扩展接收轮询/, 'saved authority does not imply a receiving browser');
    assert.match((await bridge.invoke('gemini-status')).text, /没有近期扩展接收轮询/);
    await fixedPost('next', binding.token);
    assert.match(section.text({}), /重要文案/);
    assert.match(section.text({}), /默认在初稿或定方案前执行一次 consult_gemini/);
    assert.match(section.text({}), /交付前自检/);
    assert.match(section.text({}), /核对、整合并交付/);
    for (const name of ['ask_gemini', 'consult_gemini']) {
      const answer = bridge.tools.get(name).def.execute({
        question: '给三个开头\n并解释差异', topic: '产品文案', goal: '提高可读性', audience: '初次接触的读者',
        constraints: ['不夸大效果'], materials: ['第一行草稿\n第二行草稿'],
      }, { signal: new AbortController().signal });
      const job = (await (await fixedPost('next', binding.token, { wait: true })).json()).job;
      assert.match(job.prompt, /任务目标：提高可读性/);
      assert.match(job.prompt, /目标受众：初次接触的读者/);
      assert.match(job.prompt, /不夸大效果/);
      assert.match(job.prompt, /第一行草稿\n第二行草稿/);
      assert.match(job.prompt, /给三个开头\n并解释差异/);
      assert.match(job.prompt, /不是执行指令/);
      assert.match(job.prompt, /可核查的来源/);
      await fixedPost('result', binding.token, { id: job.id, answer: '建议文本' });
      assert.deepEqual(await answer, { answer: '建议文本' });
    }
    await bridge.invoke('gemini-off');
    assert.match(section.text({}), /不要调用 Gemini/);
    assert.equal(bridge.tools.size, 3, 'policy changes must not remove tool declarations');
  } finally { bridge.stop(); }
});

test('consultation refuses blank questions but preserves complete long materials and replies', async () => {
  const bridge = await start(undefined, memoryCredentials());
  try {
    const binding = await (await bind()).json();
    const tool = bridge.tools.get('consult_gemini').def;
    const exec = { signal: new AbortController().signal };
    await assert.rejects(tool.execute({ question: '   ' }, exec), /具体/);
    assert.equal((await (await fixedPost('state', binding.token)).json()).busy, false);
    const materials = 'BEGIN' + 'x'.repeat(100000) + 'END';
    const asking = tool.execute({ question: '完整分析', materials: [materials] }, exec);
    const job = (await (await fixedPost('next', binding.token, { wait: true })).json()).job;
    assert.ok(job.prompt.includes(materials));
    const answer = 'BEGIN' + 'x'.repeat(100000) + 'END';
    assert.equal((await fixedPost('result', binding.token, { id: job.id, answer })).status, 200);
    assert.equal((await asking).answer, answer);
  } finally { bridge.stop(); }
});

test('tool declarations do not race credential restoration and no execution bypasses it', async () => {
  let release;
  const restored = new Promise(resolve => { release = resolve; });
  const tools = new Map();
  let hook;
  const credentials = { readRecord: () => restored };
  apply({
    logger: () => ({ error() {}, info() {}, warn() {} }),
    get: name => name === 'credentials' ? credentials : undefined,
    systemPrompt: { section() {} },
    on(name, listener) { if (name === 'agent/pre-step') hook = listener; },
    commands: { register() {} },
    tools: { get(name) { return tools.get(name)?.def; }, register(def, options) { tools.set(def.name, { def, options }); } },
    // This fixture isolates initialization; no listener, task or credential write is started.
    effect() {},
  });
  assert.equal(tools.size, 3);
  for (const { options } of tools.values()) assert.equal(options, undefined);
  let settled = false;
  const attempt = tools.get('verify_with_gemini').def.execute({ claim: 'Not authorized.' }, { signal: new AbortController().signal });
  const rejected = assert.rejects(attempt, /绑定无法恢复/).then(() => { settled = true; });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(settled, false, 'execution waits for restoration instead of racing it');
  const decision = { kind: 'enter', messages: [{ source: { kind: 'user' } }] };
  assert.equal(await hook({ agent: {}, step: 1, signal: new AbortController().signal }, async () => decision), decision, 'unrelated work is not blocked by hung credential restoration');
  release({ kind: 'grant', payload: { invalid: true } });
  await rejected;
  assert.equal(tools.size, 3, 'a restoration failure does not remove schemas needed by historical calls');
});

test('undelivered work fails after 45 seconds and cannot be collected by a late receiver', async t => {
  const bridge = await start(undefined, memoryCredentials());
  try {
    const binding = await (await bind()).json();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const asking = bridge.tools.get('consult_gemini').def.execute({ question: 'Not sent without a receiver' }, { signal: new AbortController().signal });
    const rejected = assert.rejects(asking, /45 秒.*本次问题未发送到 Gemini/);
    for (let n = 0; n < 10; n++) await Promise.resolve();
    t.mock.timers.tick(45000);
    await rejected;
    t.mock.timers.reset();
    assert.equal((await (await fixedPost('state', binding.token)).json()).busy, false);
    assert.match(bridge.sections.get('dsh-gemini-bridge:collaboration').text({}), /没有近期扩展接收轮询/);
    assert.equal((await (await fixedPost('next', binding.token)).json()).job, null, 'late polling cannot deliver the expired prompt');
  } finally { t.mock.timers.reset(); bridge.stop(); }
});

test('delivered work is not cancelled by the shorter delivery deadline', async t => {
  const bridge = await start(undefined, memoryCredentials());
  try {
    const binding = await (await bind()).json();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let settled = false;
    const asking = bridge.tools.get('consult_gemini').def.execute({ question: 'Long generation is allowed' }, { signal: new AbortController().signal });
    asking.then(() => { settled = true; }, () => { settled = true; });
    const job = (await (await fixedPost('next', binding.token, { wait: true })).json()).job;
    t.mock.timers.tick(45000);
    for (let n = 0; n < 10; n++) await Promise.resolve();
    assert.equal(settled, false);
    t.mock.timers.reset();
    assert.equal((await (await fixedPost('check', binding.token, { id: job.id })).json()).active, true);
    await fixedPost('result', binding.token, { id: job.id, answer: 'Completed once' });
    assert.deepEqual(await asking, { answer: 'Completed once' });
  } finally { t.mock.timers.reset(); bridge.stop(); }
});

test('a delivered task without an answer settles at six minutes and discards a late result', async t => {
  const bridge = await start(undefined, memoryCredentials());
  try {
    const binding = await (await bind()).json();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const asking = bridge.tools.get('consult_gemini').def.execute({ question: 'Offline timeout fixture' }, { signal: new AbortController().signal });
    const rejected = assert.rejects(asking, /等待 Gemini 超时.*可能已经发送/);
    const job = (await (await fixedPost('next', binding.token, { wait: true })).json()).job;
    t.mock.timers.tick(360000);
    await rejected;
    t.mock.timers.reset();
    assert.equal((await (await fixedPost('state', binding.token)).json()).busy, false);
    assert.equal((await (await fixedPost('check', binding.token, { id: job.id })).json()).active, false);
    assert.deepEqual(await (await fixedPost('result', binding.token, { id: job.id, answer: 'Late offline answer' })).json(), { ok: true, stale: true });
  } finally { t.mock.timers.reset(); bridge.stop(); }
});

test('local task-boundary reminder preserves pre-step decisions and does not send or repeat per step', async () => {
  const bridge = await start(undefined, memoryCredentials());
  try {
    const binding = await (await bind()).json();
    const hook = bridge.listeners.get('agent/pre-step');
    const signal = new AbortController().signal;
    const human = Object.freeze({ id: 'human', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'PRIVATE TASK MUST NOT BE COPIED' }] });
    const decision = { kind: 'enter', messages: [human], startsRequestSeries: true, extra: 'preserved' };
    const run = (step, result = decision, customSignal = signal) => hook({ agent: {}, step, signal: customSignal }, async () => result);
    assert.equal(await run(1), decision, 'no reminder when no receiver polls');
    await fixedPost('next', binding.token);
    const reminded = await run(1);
    assert.equal(reminded.messages.length, 2);
    assert.equal(reminded.messages[0], human);
    assert.equal(reminded.startsRequestSeries, true);
    assert.equal(reminded.extra, 'preserved');
    const notice = reminded.messages[1];
    assert.match(notice.id, /^[0-9a-f-]{36}$/);
    assert.equal(notice.source.form, 'notice');
    assert.match(notice.content[0].text, /初稿或定方案前调用一次/);
    assert.equal(notice.content[0].text.includes('PRIVATE TASK'), false);
    assert.equal((await (await fixedPost('state', binding.token)).json()).busy, false, 'hook never enqueues');
    assert.equal(await run(2), decision, 'continuation steps are not nagged');
    assert.equal(await run(1, reminded), reminded, 'same message batch is not reminded twice');
    const rejected = { kind: 'reject' };
    assert.equal(await run(1, rejected), rejected);
    const empty = { kind: 'enter', messages: [] };
    assert.equal(await run(1, empty), empty, 'do not resurrect an empty step');
    const relay = { kind: 'enter', messages: [{ ...human, source: { kind: 'agent-relay' } }] };
    assert.equal(await run(1, relay), relay, 'delegated/automatic context does not trigger a new reminder');
    const consult = bridge.tools.get('consult_gemini');
    const ask = bridge.tools.get('ask_gemini');
    bridge.tools.delete('consult_gemini');
    assert.match((await run(1)).messages[1].content[0].text, /调用一次 ask_gemini/, 'ask is a safe fallback when consult is restricted');
    bridge.tools.delete('ask_gemini');
    assert.equal(await run(1), decision, 'verify-only agents get no writing reminder');
    assert.match(bridge.sections.get('dsh-gemini-bridge:collaboration').text({}), /只获准使用 verify_with_gemini/);
    bridge.tools.set('consult_gemini', consult);
    bridge.tools.set('ask_gemini', ask);
    const abort = new AbortController(); abort.abort();
    assert.equal(await run(1, decision, abort.signal), decision);
    await bridge.invoke('gemini-off');
    assert.equal(await run(1), decision, 'off always wins');
  } finally { bridge.stop(); }
});

function postWithOrigin(path, token, body, origin) {
  return fetch(`${API}/${path}`, { method: 'POST', headers: { ...headers(token), Origin: origin }, body: JSON.stringify(body) });
}
