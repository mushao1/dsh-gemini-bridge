import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DSH_GEMINI_PORT = '43181';
const { apply } = await import('./index.js');

const API = 'http://127.0.0.1:43181/v1';
const auth = token => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function listenUntil(token) {
  for (let i = 0; i < 50; i++) {
    const response = await fetch(`${API}/next`, { method: 'POST', headers: auth(token), body: '{}' });
    if (response.ok) return response.json();
    await sleep(20);
  }
  throw new Error('Local listener did not start.');
}

test('pair, explicit question, one delivery, result and disable', async () => {
  const commands = new Map();
  const tools = new Map();
  let disposer;
  const ctx = {
    logger: () => ({ error() {} }),
    commands: { register(def) { commands.set(def.name, def); return () => commands.delete(def.name); } },
    tools: { register(def, options) { tools.set(def.name, { def, options }); return () => tools.delete(def.name); } },
    effect(fn) { disposer = fn(); }
  };
  const teardown = apply(ctx);
  try {
    const paired = await commands.get('gemini-pair').handler({ rawInput: '' });
    assert.equal(paired.kind, 'success');
    const token = paired.text.split('\n')[1];
    assert.match(token, /^[0-9a-f]{64}$/);
    const headers = auth(token);
    const status = await fetch(`${API}/status`, { method: 'POST', headers, body: '{}' });
    assert.equal(status.status, 200);
    assert.equal((await status.json()).ok, true);
    const replayPair = await fetch(`${API}/status`, { method: 'POST', headers, body: '{}' });
    assert.equal(replayPair.status, 409);

    const tool = tools.get('ask_gemini');
    assert.equal(await tool.options.when({}), true);
    const asked = tool.def.execute({ question: 'A focused question?' }, { signal: new AbortController().signal });
    let job;
    for (let i = 0; i < 50 && !job; i++) { job = (await (await fetch(`${API}/next`, { method: 'POST', headers, body: '{}' })).json()).job; if (!job) await sleep(10); }
    assert.deepEqual(job && { prompt: job.prompt }, { prompt: 'A focused question?' });
    assert.equal((await (await fetch(`${API}/next`, { method: 'POST', headers, body: '{}' })).json()).job, null);
    const result = await fetch(`${API}/result`, { method: 'POST', headers, body: JSON.stringify({ id: job.id, answer: 'Reference answer.' }) });
    assert.equal(result.status, 200);
    assert.deepEqual(await asked, { answer: 'Reference answer.' });

    const direct = commands.get('gemini').handler({ rawInput: 'another question' });
    const cancelledJob = (await (await fetch(`${API}/next`, { method: 'POST', headers, body: '{}' })).json()).job;
    assert.equal(cancelledJob.prompt, 'another question');
    const off = await commands.get('gemini-off').handler({ rawInput: '' });
    assert.match(off.text, /off/i);
    assert.match((await direct).text, /off|cancel/i);
    const stale = await fetch(`${API}/result`, { method: 'POST', headers, body: JSON.stringify({ id: cancelledJob.id, error: 'cancelled after UI wait' }) });
    assert.equal(stale.status, 200);
    assert.equal((await stale.json()).stale, true);
    assert.equal(await tool.options.when({}), false);
    const offPoll = await fetch(`${API}/next`, { method: 'POST', headers, body: '{}' });
    assert.equal(offPoll.status, 200);
    assert.equal((await offPoll.json()).job, null);
  } finally {
    teardown();
    disposer?.();
  }
});
