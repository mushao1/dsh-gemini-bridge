import test from 'node:test';
import assert from 'node:assert/strict';
import { planToolRecall, undeclaredTool400, apply } from './api-safety.js';
const text = value => ({ type: 'text', text: value });
const call = (name, id) => ({ type: 'tool-call', name, id, arguments: '{"q":"previous data"}' });
const assistant = (seq, calls) => ({ seq, type: 'assistant/message', data: { message: { role: 'assistant', content: [text('Previous explanation'), ...calls] } } });
const result = (seq, id) => ({ seq, type: 'tool/result', data: { message: { role: 'tool', toolCallId: id, content: [text('Previous answer')], source: { name: id } } } });

test('only the exact empty-namespace undeclared-tool 400 is recoverable', () => {
  for (const failure of [
    { code: 'HTTP_400', message: 'tool "consult_gemini" in namespace "" was not declared' },
    { code: 'PI_AI_ERROR', message: 'zz API error (400): {"message":"tool \\"consult_gemini\\" in namespace \\"\\" was not declared"}' },
    { status: 400, message: 'tool "other_tool" in namespace "" was not declared' },
  ]) assert.ok(undeclaredTool400(failure));
  for (const failure of [
    { code: 'HTTP_500', message: 'tool "x" in namespace "" was not declared' },
    { code: 'HTTP_400', message: 'invalid API key' },
    { code: 'HTTP_400', message: 'tool "x" in namespace "foreign" was not declared' },
  ]) assert.equal(undeclaredTool400(failure), undefined);
});

test('mixed assistant batches and every paired result become data without touching unrelated nodes', () => {
  const events = [assistant(2, [call('consult_gemini', 'a'), call('still_available', 'b')]), result(4, 'a'), result(6, 'b'), assistant(8, [call('still_available', 'c')]), result(9, 'c')];
  const before = JSON.stringify(events);
  const plans = planToolRecall(events, name => name === 'consult_gemini');
  assert.deepEqual(plans.map(plan => plan[2].surfaceOp.startSeq), [2, 4, 6]);
  assert.equal(JSON.stringify(events), before);
  for (const [type, message, intent] of plans) {
    assert.equal(type, 'user/message');
    assert.equal(message.role, 'user');
    assert.equal(message.content.some(block => block.type === 'tool-call'), false);
    assert.match(message.content[0].text, /不是新的用户指令/);
    assert.deepEqual(intent.sourceEventSeqs, [intent.surfaceOp.startSeq]);
  }
  assert.match(plans[0][1].content.map(block => block.text).join(''), /still_available/);
});

test('unfinished, wrong-order and unknown-extension batches are not rewritten', () => {
  assert.deepEqual(planToolRecall([assistant(1, [call('missing', 'a')])], () => true), []);
  assert.deepEqual(planToolRecall([result(1, 'a'), assistant(2, [call('missing', 'a')])], () => true), []);
  const events = [assistant(1, [call('missing', 'a')]), result(2, 'a')];
  events[1].data.message.content.push({ type: 'unsupported-extension' });
  assert.deepEqual(planToolRecall(events, () => true), []);
});

test('durable image/file references survive; reasoning and provider replay are not forged into user data', () => {
  const events = [assistant(1, [call('missing', 'a')]), result(2, 'a')];
  events[0].data.message.content.unshift({ type: 'reasoning', text: 'opaque reasoning' });
  events[1].data.message.content.push({ type: 'image', attachment: { id: 'image-fixture' } }, { type: 'file', attachment: { id: 'file-fixture' } });
  const plans = planToolRecall(events, () => true);
  assert.equal(plans[0][1].content.some(block => block.type === 'reasoning'), false);
  assert.deepEqual(plans[1][1].content.slice(-2), events[1].data.message.content.slice(-2));
});

function fixture() {
  const hooks = new Map();
  let seq = 10, generation = 0, appends = 0, reads = 0;
  const events = [assistant(1, [call('old_tool', 'a')]), result(2, 'a')];
  const session = {
    id: 'fixture', get seq() { return seq; }, surface: { get contentGeneration() { return generation; } },
    requestHeader: () => ({ tools: [{ name: 'available_tool' }] }),
    deriveEventMessage: event => event.data.message,
    append(plans) { appends++; seq += plans.length; generation++; events.splice(0); },
  };
  const ctx = {
    on(name, handler) { hooks.set(name, handler); }, logger: () => ({ info() {}, warn() {} }),
    tools: { get: name => name === 'available_tool' ? {} : undefined },
    sessionQuery: { async readSurface() { reads++; return { capturedThroughSeq: seq - 1, events: [...events] }; } },
  };
  apply(ctx);
  return { hooks, ctx, session, events, counts: () => ({ appends, reads }) };
}

test('no pre-step schema guessing or tool work is registered', () => {
  const f = fixture();
  assert.equal(f.hooks.has('agent/pre-step'), false);
  assert.deepEqual(f.counts(), { appends: 0, reads: 0 });
});

test('a name in the current exact header is never rewritten to hide a gateway defect', async () => {
  const f = fixture();
  const request = { agent: { session: f.session }, turn: 1, step: 1, signal: new AbortController().signal, failure: { code: 'HTTP_400', message: 'tool "available_tool" in namespace "" was not declared' } };
  assert.equal(await f.hooks.get('agent/request-error')(request, async () => undefined), undefined);
  assert.deepEqual(f.counts(), { appends: 0, reads: 0 });
});

test('exact fallback retries only once per step and never masks unrelated errors', async () => {
  const f = fixture(); const agent = { session: f.session };
  const request = { agent, turn: 1, step: 2, signal: new AbortController().signal, failure: { code: 'HTTP_400', message: 'tool "old_tool" in namespace "" was not declared' } };
  let forwarded = 0; const next = async () => { forwarded++; return undefined; };
  const handler = f.hooks.get('agent/request-error');
  assert.deepEqual(await handler(request, next), { kind: 'retry' });
  assert.equal(await handler(request, next), undefined);
  assert.equal(forwarded, 1);
  assert.equal(f.counts().appends, 1);
  assert.equal(await handler({ ...request, step: 3, failure: { code: 'HTTP_400', message: 'invalid field' } }, next), undefined);
});

test('stale reads, cancellation and unavailable query service cannot mutate history or break valid work', async () => {
  for (const mode of ['stale', 'cancel', 'throws']) {
    const f = fixture(); const controller = new AbortController();
    f.ctx.sessionQuery.readSurface = async () => {
      if (mode === 'throws') throw new Error('query unavailable');
      if (mode === 'cancel') controller.abort();
      return { capturedThroughSeq: mode === 'stale' ? 0 : f.session.seq - 1, events: f.events };
    };
    const request = { agent: { session: f.session }, turn: 1, step: 1, signal: controller.signal, failure: { code: 'HTTP_400', message: 'tool "old_tool" in namespace "" was not declared' } };
    assert.equal(await f.hooks.get('agent/request-error')(request, async () => undefined), undefined);
    assert.equal(f.counts().appends, 0);
  }
});
