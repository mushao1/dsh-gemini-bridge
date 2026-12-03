import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { apply } from './api-safety.js';

// Offline only: real installed Context/SessionStore/query/projection/Responses
// conversion; no SQLite, HTTP listener, provider stream, credentials or tool work.
// The callback facade isolates the recovery listener from unrelated live plugins.
let api;
let skip;
const anchor = process.env.DSH_INSTALL_DIR;
if (anchor?.includes('app.asar') && !process.versions.electron) {
  skip = 'Use DSH_NODE_EXECUTABLE with ELECTRON_RUN_AS_NODE=1 for Desktop ASAR.';
} else {
  try {
    const require = createRequire(anchor ? pathToFileURL(join(anchor, 'package.json')) : import.meta.url);
    const load = name => import(pathToFileURL(require.resolve(name)).href);
    const [cordis, session, query, llm] = await Promise.all([
      load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-session'),
      load('@deepseek-ai/dsh-session-query'), load('@deepseek-ai/dsh-llm'),
    ]);
    const adapterRoot = dirname(require.resolve('@deepseek-ai/dsh-llm-pi-ai/package.json'));
    const responses = await import(pathToFileURL(join(adapterRoot, '..', '..', '@earendil-works', 'pi-ai', 'dist', 'api', 'openai-responses-shared.js')).href);
    api = { ...cordis, ...session, ...query, ...llm, ...responses };
  } catch (error) {
    if (!['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) throw error;
    skip = `Installed DSH API unavailable (${error.code}); use the running installation/runtime.`;
  }
}
const offline = (name, fn) => test(name, { skip: skip || false }, fn);
const MODEL = { id: 'fixture', provider: 'offline-fixture', api: 'openai-responses', reasoning: false, input: ['text'], compat: { supportsDeveloperRole: true } };
const CONFIG = { provider: MODEL.provider, model: MODEL.id };
const schema = name => ({ name, description: 'Offline fixture.', parameters: { type: 'object', properties: {} } });
const failure = name => ({ code: 'HTTP_400', message: `tool "${name}" in namespace "" was not declared` });

function fixture(removed = 'legacy_other_tool', current = ['read_fixture']) {
  const ctx = new api.Context();
  new api.SessionStore(ctx);
  class OfflineQuery extends api.SessionQueryEngine {
    async searchSessions() { throw new Error('Offline fixture never searches.'); }
    async searchEvents() { throw new Error('Offline fixture never searches.'); }
  }
  new OfflineQuery(ctx);
  const session = ctx.sessions.create(`api-safety-${removed}`);
  const handlers = new Map();
  let executions = 0;
  apply({
    sessionQuery: ctx.sessionQuery,
    tools: { get() { throw new Error('Recovery must use the failed header, not registry guesses.'); }, execute() { executions++; throw new Error('No tool may execute.'); } },
    logger() { return { info() {}, warn() {} }; },
    on(name, handler) { handlers.set(name, handler); return () => handlers.delete(name); },
    get() { return undefined; },
  });
  const agent = { session };
  const signal = new AbortController().signal;
  const header = tools => ({ header: { config: CONFIG, ...(tools.length ? { tools: tools.map(schema) } : {}) } });
  session.append('request/header', { ...header([removed, ...current]), reason: 'initial' });
  const calls = [removed, ...current].map((name, index) => ({ type: 'tool-call', id: `call_${index}|fc_${index}`, name, arguments: '{}' }));
  session.append('assistant/message', {
    turn: 1, step: 1, stream: [],
    message: api.createAssistantMessage({ source: CONFIG, content: [{ type: 'text', text: 'Original assistant text.' }, ...calls] }),
  }, { surfaceOp: 'append' });
  // An unrelated node between call and results must not be shadowed.
  const unrelated = session.append('user/message', api.createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Keep this separate user message.' }] }), { surfaceOp: 'append' });
  for (const call of calls) session.append('tool/result', {
    turn: 1, step: 1,
    message: api.createToolResultMessage({ callId: call.id, isError: false, content: [{ type: 'text', text: `Recorded result: ${call.name}` }] }),
  }, { surfaceOp: 'append' });
  session.append('request/header', { ...header(current), reason: 'change' });
  session.append('developer/message', { turn: 2, step: 1, message: api.createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [{ type: 'tool-removal', toolName: removed }] }) }, { surfaceOp: 'append' });
  return {
    ctx, session, agent, signal, unrelated, calls, current,
    executions: () => executions,
    async recover(error = failure(removed), position = { turn: 2, step: 1 }) {
      let delegated = false;
      const action = await handlers.get('agent/request-error')({ agent, signal, failure: error, ...position }, async () => { delegated = true; return undefined; });
      return { action, delegated };
    },
    series() { session.append('request/header', { ...header(current), reason: 'series' }); },
  };
}

// The canonical-to-pi handoff below is intentionally text/tool-only (not signed
// replay or native images); actual installed Responses serialization runs here.
function wire(session, mode) {
  const projected = api.projectToolUpdates(session.deriveMessages(), session.requestHeader().tools, mode, session.toolHistory());
  const names = new Map();
  const messages = projected.messages.map(message => {
    if (message.role === 'assistant') {
      const content = message.content.flatMap(block => {
        if (block.type === 'tool-call') { names.set(block.id, block.name); return [{ type: 'toolCall', id: block.id, name: block.name, arguments: JSON.parse(block.arguments) }]; }
        return block.type === 'text' ? [{ type: 'text', text: block.text }] : [];
      });
      return { role: 'assistant', provider: MODEL.provider, model: MODEL.id, api: MODEL.api, content, stopReason: 'toolUse', timestamp: 0 };
    }
    if (message.role === 'tool') return { role: 'toolResult', toolCallId: message.toolCallId, toolName: names.get(message.toolCallId), content: message.content, isError: message.isError ?? false, timestamp: 0 };
    return { role: message.role === 'developer' ? 'system' : message.role, content: message.content.filter(block => block.type === 'text').map(block => block.text).join('\n'), timestamp: 0 };
  });
  const tools = (projected.tools ?? []).filter(tool => !tool.deferLoading).map(({ name, description, parameters }) => ({ name, description, parameters }));
  return { tools: api.convertResponsesTools(tools), input: api.convertResponsesMessages(MODEL, { messages, tools }, new Set([MODEL.provider])) };
}
function declared(wire) {
  const names = new Set(wire.tools.map(tool => tool.name));
  return wire.input.filter(item => item.type === 'function_call').every(item => names.has(item.name));
}

offline('real query: generic removed tool + mixed batch repair is atomic, replayable and preserves raw transcript', async () => {
  const f = fixture();
  const original = await f.ctx.sessionQuery.readSession(f.session.id);
  assert.equal(declared(wire(f.session)), false, 'reproduce undeclared historical Responses call');
  const beforeSeq = f.session.seq;
  const publications = [];
  f.ctx.on('session/event', (session, event) => { if (session === f.session && event.seq >= beforeSeq) publications.push({ type: event.type, seqAtPublication: session.seq }); });
  const recovered = await f.recover();
  assert.deepEqual(recovered, { action: { kind: 'retry' }, delegated: false });
  assert.equal(f.executions(), 0);
  assert.equal(publications.length, 1 + f.calls.length);
  assert.ok(publications.every(item => item.seqAtPublication === f.session.seq), 'all replacement nodes land before publication');
  assert.ok(f.session.surface.nodes.includes(f.unrelated.seq), 'interleaved unrelated user node survives');
  assert.equal(f.session.deriveMessages().some(message => message.role === 'tool' || message.content.some(block => block.type === 'tool-call')), false, 'convert all paired calls/results, including valid peers');
  f.series(); // emulate the loop's documented contentGeneration-triggered retry header
  for (const mode of [undefined, 'addition-only', 'in-history']) assert.equal(declared(wire(f.session, mode)), true);
  assert.deepEqual(f.session.toolHistory().tools.map(tool => tool.name), f.current);
  const raw = await f.ctx.sessionQuery.readSession(f.session.id);
  assert.deepEqual(raw.events.slice(0, original.events.length), original.events, 'raw original append events are unchanged');
  const replay = api.Session.create(f.session.id, raw.events, raw.session, raw.inheritedEventCount);
  assert.deepEqual(replay.deriveMessages(), f.session.deriveMessages());
  assert.deepEqual(replay.toolHistory(), f.session.toolHistory());
  const seq = f.session.seq;
  assert.equal((await f.recover()).delegated, true, 'one recovery maximum per step');
  assert.equal(f.session.seq, seq);
});

offline('consult_gemini failure with zero current tools recovers without resending any tool', async () => {
  const f = fixture('consult_gemini', []);
  assert.equal(declared(wire(f.session)), false);
  assert.equal((await f.recover()).action.kind, 'retry');
  f.series();
  assert.equal(wire(f.session).tools.length, 0);
  assert.equal(wire(f.session).input.some(item => item.type === 'function_call' || item.type === 'function_call_output'), false);
  assert.equal(f.executions(), 0);
});

offline('a reported tool already in the exact failed header must not modify history', async () => {
  const f = fixture();
  const before = await f.ctx.sessionQuery.readSession(f.session.id);
  assert.equal((await f.recover(failure('read_fixture'))).delegated, true);
  assert.deepEqual((await f.ctx.sessionQuery.readSession(f.session.id)).events, before.events);
  assert.equal(f.executions(), 0);
});

offline('unrelated errors and asynchronous stale query observations delegate without mutation', async () => {
  const f = fixture();
  for (const error of [{ code: 'HTTP_400', message: 'Invalid parameter.' }, { code: 'HTTP_429', message: failure('legacy_other_tool').message }]) {
    const seq = f.session.seq;
    assert.equal((await f.recover(error)).delegated, true);
    assert.equal(f.session.seq, seq);
  }
  const read = f.ctx.sessionQuery.readSurface.bind(f.ctx.sessionQuery);
  f.ctx.sessionQuery.readSurface = async id => {
    const snapshot = await read(id);
    f.session.append('user/message', api.createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Concurrent steering.' }] }), { surfaceOp: 'append' });
    return snapshot;
  };
  const generation = f.session.surface.contentGeneration;
  assert.equal((await f.recover()).delegated, true);
  assert.equal(f.session.surface.contentGeneration, generation, 'no stale positional replacement');
  assert.equal(f.executions(), 0);
});
