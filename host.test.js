import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DSH_GEMINI_PORT = '43181';
const { apply } = await import('./index.js');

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

test('pairing exchange, origin binding, enable/disable, long poll, check and cancellation', async () => {
  const commands = new Map();
  const tools = new Map();
  let dispose;
  const ctx = {
    logger: () => ({ error() {} }),
    commands: { register(def) { commands.set(def.name, def); return () => commands.delete(def.name); } },
    tools: { register(def, options) { tools.set(def.name, { def, options }); return () => tools.delete(def.name); } },
    effect(fn) { dispose = fn(); }
  };
  apply(ctx);
  const invoke = (name, rawInput = '', signal = new AbortController().signal) => commands.get(name).handler({ rawInput, signal });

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
    assert.notEqual(token, code, 'one-time code is exchanged for a distinct session credential');
    const secondExchange = await post('status', code);
    assert.equal(secondExchange.status, 401, 'the one-time code is no longer a valid credential after exchange');

    const stateBeforeEnable = await (await post('state', token)).json();
    assert.deepEqual(stateBeforeEnable, { enabled: false, busy: false });
    const tool = tools.get('ask_gemini');
    assert.equal(await tool.options.when({}), false);
    await assert.rejects(tool.def.execute({ question: 'Should not run yet?' }, { signal: new AbortController().signal }), /未启用/);

    const wrongOrigin = await fetch(`${API}/state`, { method: 'POST', headers: { ...headers(token), Origin: 'https://evil.example' }, body: '{}' });
    assert.equal(wrongOrigin.status, 403);
    const changedOrigin = await postWithOrigin('state', token, {}, `chrome-extension://${'b'.repeat(32)}`);
    assert.equal(changedOrigin.status, 401, 'credential remains bound to the extension that paired');
    const unauthenticated = await fetch(`${API}/state`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: '{}' });
    assert.equal(unauthenticated.status, 401);

    const preflight = await fetch(`${API}/state`, { method: 'OPTIONS', headers: { Origin: ORIGIN } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), ORIGIN);

    const turnedOn = await invoke('gemini-on');
    assert.equal(turnedOn.kind, 'success');
    assert.match(turnedOn.text, /开启/);
    assert.equal(await tool.options.when({}), true);
    assert.deepEqual(await (await post('state', token)).json(), { enabled: true, busy: false });

    // A waiting Edge poll is woken by the next queued question.
    const longPoll = post('next', token, { wait: true });
    const asking = tool.def.execute({ question: 'A focused question?' }, { signal: new AbortController().signal });
    const delivered = await (await longPoll).json();
    assert.equal(delivered.job.prompt, 'A focused question?');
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
    assert.equal(await tool.options.when({}), false);
    assert.deepEqual(await (await post('state', token)).json(), { enabled: false, busy: false });

    // Turning back on permits work; an AbortSignal cancels it and rejects stale delivery.
    assert.equal((await invoke('gemini-on')).kind, 'success');
    const controller = new AbortController();
    const cancelled = tool.def.execute({ question: 'Cancel me.' }, { signal: controller.signal });
    const cancelledJob = (await (await post('next', token, { wait: true })).json()).job;
    assert.equal(cancelledJob.prompt, 'Cancel me.');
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
    assert.equal(tool.options.when({}), false);
  } finally {
    dispose?.();
  }
});

function postWithOrigin(path, token, body, origin) {
  return fetch(`${API}/${path}`, { method: 'POST', headers: { ...headers(token), Origin: origin }, body: JSON.stringify(body) });
}
