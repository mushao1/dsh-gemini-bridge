import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { apply } from './index.js';

// Offline integration only: no HTTP listener, filesystem credential store, browser,
// provider stream or model call is started. The bridge's server effect is suppressed;
// its definitions go through the installed real Cordis/ToolsService/SystemPrompt.
// Desktop ASAR requires DSH_NODE_EXECUTABLE with ELECTRON_RUN_AS_NODE=1.
// Ordinary `node --test dsh.integration.test.js` explicitly skips an ASAR install.
const NAMES = ['ask_gemini', 'consult_gemini', 'verify_with_gemini'];
const MODEL = {
  id: 'offline-fixture', provider: 'offline-fixture', api: 'openai-responses',
  reasoning: false, input: ['text'], compat: { supportsDeveloperRole: true },
};
const anchor = process.env.DSH_INSTALL_DIR;
let installed;
let skipReason;
if (anchor?.includes('app.asar') && !process.versions.electron) {
  skipReason = 'Desktop ASAR is unreadable by ordinary Node; rerun with DSH_NODE_EXECUTABLE and ELECTRON_RUN_AS_NODE=1.';
} else {
  try {
    const require = createRequire(anchor ? pathToFileURL(join(anchor, 'package.json')) : import.meta.url);
    const load = name => import(pathToFileURL(require.resolve(name)).href);
    const [cordis, tools, prompt, native, llm, scope] = await Promise.all([
      load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-tools'),
      load('@deepseek-ai/dsh-system-prompt'), load('@deepseek-ai/dsh-tool-executor-native'),
      load('@deepseek-ai/dsh-llm'), load('@deepseek-ai/dsh-scope'),
    ]);
    // pi-ai intentionally does not export package.json to require(). Resolve its
    // shipped narrow API through the verified installation's package layout.
    const adapterRoot = dirname(require.resolve('@deepseek-ai/dsh-llm-pi-ai/package.json'));
    const responses = await import(pathToFileURL(join(adapterRoot, '..', '..', '@earendil-works', 'pi-ai', 'dist', 'api', 'openai-responses-shared.js')).href);
    installed = { ...cordis, ...tools, ...prompt, ...native, ...llm, ...scope, ...responses };
  } catch (error) {
    const unavailable = ['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'];
    if (!unavailable.includes(error.code)) throw error;
    skipReason = `Installed DSH API unavailable (${error.code}); set DSH_INSTALL_DIR to the running installation and use its runtime.`;
  }
}
const offlineTest = (name, fn) => test(name, { skip: skipReason || false }, fn);

function memoryCredentials() {
  const records = new Map();
  return {
    async readRecord(key) { return records.get(key); },
    async modifyRecord(key, change) {
      const value = await change(records.get(key));
      if (value !== undefined) records.set(key, structuredClone(value));
    },
  };
}

function harness(credentials = memoryCredentials()) {
  const ctx = new installed.Context();
  new installed.SystemPrompt(ctx, { includeHarnessIdentity: false });
  new installed.ToolsService(ctx);
  const executorDispose = ctx.tools.setExecutor(new installed.NativeToolExecutor(ctx));
  const commands = new Map();
  const registrations = [];
  const definitions = [];
  // Only the bridge facade is mocked: the actual registry, step resolution,
  // native schema description, prompt assembly and projection are not mocked.
  apply({
    get(name) { return name === 'credentials' ? credentials : undefined; },
    logger() { return { error() {}, warn() {}, info() {} }; },
    effect() { return () => {}; }, // never execute createServer()/listen()
    systemPrompt: { section(def) { registrations.push(ctx.systemPrompt.section(def)); } },
    on(name, handler) { registrations.push(ctx.on(name, handler)); },
    commands: { register(def) { commands.set(def.name, def); return () => commands.delete(def.name); } },
    tools: { get: (name, scope, toolSet) => ctx.tools.get(name, scope, toolSet), register(def, options) {
      definitions.push({ def, options });
      const dispose = ctx.tools.register(def, options);
      registrations.push(dispose);
      return dispose;
    } },
  });
  const agent = {};
  const signal = new AbortController().signal;
  return {
    definitions,
    async hiddenPolicy(deny = NAMES) {
      const scoped = installed.createScope(ctx, agent);
      const dispose = scoped.ctx.tools.restrict({ deny });
      try {
        const assembly = await ctx.systemPrompt.assemble({ scope: agent, signal });
        return assembly.sections.find(section => section.name === 'dsh-gemini-bridge:collaboration')?.text;
      } finally { dispose(); await scoped.dispose(); }
    },
    async invoke(name) {
      const result = await commands.get(name).handler({ rawInput: '', signal });
      assert.equal(result.kind, 'success', `${name}: ${result.text}`);
    },
    async policy() {
      const assembly = await ctx.systemPrompt.assemble({ scope: agent, signal });
      return assembly.sections.find(section => section.name === 'dsh-gemini-bridge:collaboration')?.text;
    },
    async schemas() {
      const toolSet = await ctx.tools.resolve({ agent, signal, modelSelection: { provider: MODEL.provider, model: MODEL.id } });
      try {
        const assembly = await ctx.systemPrompt.assemble({ scope: agent, signal, toolSet });
        const schemas = ctx.tools.schemas(agent, toolSet);
        assert.deepEqual(assembly.tools, [...schemas].sort((a, b) => a.name.localeCompare(b.name)), 'actual prompt assembly agrees with actual step-owned registry');
        return assembly.tools;
      } finally { toolSet.dispose(); }
    },
    stop() { registrations.forEach(dispose => dispose()); executorDispose(); },
  };
}

function projected(schemas, messages = [], history = { tools: schemas, updates: [] }, mode) {
  return installed.projectToolUpdates(messages, schemas, mode, history);
}

// This is the adapter's simple text/tool handoff shape, not its full image or
// replay-envelope implementation. Actual pi-ai Responses conversion runs below.
function wireRequest(projection, historicalCall = false) {
  const piTools = projection.tools.filter(tool => !tool.deferLoading)
    .map(({ name, description, parameters }) => ({ name, description, parameters }));
  const messages = [{ role: 'user', content: 'offline regression fixture', timestamp: 0 }];
  if (historicalCall) {
    messages.push({
      role: 'assistant', provider: MODEL.provider, api: MODEL.api, model: MODEL.id,
      content: [{ type: 'toolCall', id: 'call_fixture|fc_fixture', name: 'verify_with_gemini', arguments: { claim: 'offline claim' } }],
      stopReason: 'toolUse', timestamp: 0,
    }, {
      role: 'toolResult', toolCallId: 'call_fixture|fc_fixture', toolName: 'verify_with_gemini',
      content: [{ type: 'text', text: 'offline reference' }], isError: false, timestamp: 0,
    });
  }
  return {
    tools: installed.convertResponsesTools(piTools),
    input: installed.convertResponsesMessages(MODEL, { tools: piTools, messages }, new Set([MODEL.provider])),
  };
}

// A deliberately strict local fixture validator for the reported gateway rule.
// This does not claim to execute the remote server's proprietary validator.
function validateDeclaredCalls(wire) {
  const names = new Set(wire.tools.filter(tool => tool.type === 'function').map(tool => tool.name));
  for (const item of wire.input) {
    if (item.type !== 'function_call') continue;
    const namespace = item.namespace ?? '';
    assert.ok(namespace === '' && names.has(item.name), `tool "${item.name}" in namespace "${namespace}" was not declared`);
  }
}

function assertWire(schemas, historicalCall = false) {
  for (const mode of [undefined, 'addition-only', 'in-history']) {
    const wire = wireRequest(projected(schemas, [], { tools: schemas, updates: [] }, mode), historicalCall);
    assert.deepEqual(wire.tools.map(tool => tool.name).sort(), [...NAMES].sort());
    for (const tool of wire.tools) {
      assert.equal(tool.type, 'function');
      assert.equal(Object.hasOwn(tool, 'namespace'), false);
      assert.equal(tool.name.includes('.'), false, 'no provider namespace prefix introduced');
    }
    for (const item of wire.input.filter(item => item.type === 'function_call')) {
      assert.equal(item.name, 'verify_with_gemini');
      assert.equal(Object.hasOwn(item, 'namespace'), false);
    }
    validateDeclaredCalls(wire);
  }
}

offlineTest('real DSH registry accepts raw Gemini schemas and includes them while initially off', async () => {
  const bridge = harness();
  try {
    for (const { def, options } of bridge.definitions) {
      installed.assertSupportedJsonSchema(def.parameters);
      installed.assertSupportedJsonSchema(def.output.schema);
      assert.equal(options?.when, undefined, `${def.name} must not disappear when authority changes`);
      const valid = def.name === 'verify_with_gemini' ? { claim: 'fixture' } : { question: 'fixture' };
      assert.deepEqual(installed.validateJsonSchemaValue(def.parameters, valid), []);
      assert.notDeepEqual(installed.validateJsonSchemaValue(def.parameters, {}), []);
    }
    const schemas = await bridge.schemas();
    assert.deepEqual(schemas.map(tool => tool.name).sort(), [...NAMES].sort());
    assertWire(schemas);
    assert.equal(await bridge.hiddenPolicy(), '', 'an agent with Gemini restricted receives no collaboration directive');
    await assert.rejects(bridge.definitions.find(({ def }) => def.name === 'verify_with_gemini').def.execute(
      { claim: 'must not send while off' }, { signal: new AbortController().signal }), /未启用/);
  } finally { bridge.stop(); }
});

offlineTest('on -> off -> unpair -> restart retains declarations and historical Responses calls', async () => {
  const credentials = memoryCredentials();
  let bridge = harness(credentials);
  try {
    const initial = await bridge.schemas();
    assert.match(await bridge.policy(), /不要调用 Gemini/);
    assertWire(initial, true);
    for (const command of ['gemini-on', 'gemini-off', 'gemini-unpair']) {
      await bridge.invoke(command);
      assert.match(await bridge.policy(), command === 'gemini-on' ? /没有近期扩展接收轮询/ : /不要调用 Gemini/);
      assert.equal(await bridge.hiddenPolicy(), '');
      const onlyVerify = await bridge.hiddenPolicy(['consult_gemini', 'ask_gemini']);
      assert.equal(onlyVerify.includes('调用一次 consult_gemini'), false, 'verify-only agents are never directed to a hidden collaboration tool');
      const schemas = await bridge.schemas();
      assert.deepEqual(schemas, initial, `${command} must not change declarations`);
      assertWire(schemas, true);
    }
    bridge.stop();
    bridge = harness(credentials);
    const restored = await bridge.schemas();
    assert.deepEqual(restored, initial, 'startup/revoked restore does not remove declarations');
    assertWire(restored, true);
    await assert.rejects(bridge.definitions.find(({ def }) => def.name === 'verify_with_gemini').def.execute(
      { claim: 'must not send after revoke' }, { signal: new AbortController().signal }), /未启用/);
  } finally { bridge.stop(); }
});

offlineTest('old removal fixture reproduces undeclared historical function call without networking', async () => {
  const bridge = harness();
  try {
    const schemas = await bridge.schemas();
    const removed = {
      role: 'developer', id: 'fixture-remove', source: { kind: 'tool-registry' },
      content: schemas.map(tool => ({ type: 'tool-removal', toolName: tool.name })),
    };
    const history = { tools: schemas, updates: [{ messageId: removed.id, additions: [] }] };
    const oldProjection = projected([], [removed], history, 'addition-only');
    assert.deepEqual(oldProjection.tools, []);
    const wire = wireRequest(oldProjection, true);
    assert.equal(wire.input.some(item => item.type === 'function_call' && item.name === 'verify_with_gemini'), true);
    assert.throws(() => validateDeclaredCalls(wire), /tool "verify_with_gemini" in namespace "" was not declared/);
    assertWire(schemas, true);
  } finally { bridge.stop(); }
});
