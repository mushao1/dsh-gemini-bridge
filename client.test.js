import test from 'node:test';
import assert from 'node:assert/strict';

// Existing element/selector behavior harness only: no browser, DOM renderer,
// screenshots, or claim that these tests verify the running plugin visually.
const loaded = [];
globalThis.window = { __ModuleLoader__: { load(value) { loaded.push(value); } } };
await import('./client.js');
function fakeReact() {
  return {
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useState(value) { return [value, () => {}]; },
    useRef(value) { return { current: value }; },
    useEffect() {},
  };
}
function loadFactory(shape) {
  return loaded.at(-1).factory(name => {
    if (name === 'react') return shape();
    throw new Error(`Unavailable client module: ${name}`);
  });
}
const receipt = (commandId, kind = 'success', text = 'Actual command result') => ({ ok: true, value: { commandId, result: { kind, text } } });
function createHarness(module, execute = (_sessionId, line) => receipt(`receipt-${line}`)) {
  const locale = { getLocale() { return { active: 'en' }; }, subscribe() { return () => {}; } }, calls = [];
  let register, options, component;
  module.apply({
    get(name) { return name === 'locale' ? locale : undefined; },
    remote: { commands: { execute(...args) { calls.push(args); return execute(...args); } } },
    slots: {
      inject(_name, callback) { register = callback; },
      register(entryOptions, value) { options = entryOptions; component = value; return () => {}; },
    },
  });
  register();
  return { locale, options, component, calls };
}
function selectorHook(inputState, onMissingSelector) {
  return function select(selector) {
    if (typeof selector !== 'function') { onMissingSelector(); throw new TypeError('selector is not a function'); }
    return selector(inputState);
  };
}
const { locale, options, component } = createHarness(loadFactory(fakeReact));
const plainInput = () => ({ draft: '', attachmentIds: [], phase: 'plain' });
const noActions = { setDraft() {}, submit() {} };
function render(inputState = plainInput(), actions = noActions, chatNodes = []) {
  let selectorMissing = false;
  const wrapper = component({
    sessionId: 'session-1', useInput: selectorHook(inputState, () => { selectorMissing = true; }), inputActions: actions,
    useChat: selectorHook({ legacy: { nodes: chatNodes } }, () => { throw new Error('useChat selector missing'); }),
  });
  return { tree: wrapper.type(wrapper.props), selectorMissing, wrapper };
}
function findNode(tree, predicate) {
  if (!tree || typeof tree !== 'object') return undefined;
  if (predicate(tree)) return tree;
  for (const child of tree.children || []) { const match = findNode(child, predicate); if (match) return match; }
}
function findButton(tree, label) { return findNode(tree, node => node.type === 'button' && node.children[0] === label); }
const actionsRow = tree => findNode(tree, node => node.props?.['data-gemini-actions'] !== undefined);
const textOf = tree => typeof tree === 'string' ? tree : (tree?.children || []).map(textOf).join(' ');
const checkNode = (commandId, seq, outcome, name = 'gemini-on-check') => ({ kind: 'command', commandId, seq, name, outcome });
const resultView = tree => findNode(tree, node => node.props?.['data-gemini-check-result'] !== undefined);
const statusView = tree => findNode(tree, node => node.props?.['data-gemini-status-result'] !== undefined);
const waitingView = tree => findNode(tree, node => node.props?.['data-gemini-check-waiting'] !== undefined);
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
async function flush() { for (let n = 0; n < 8; n++) await Promise.resolve(); }
function waitingHarness(execute) {
  const values = [], refs = [], effects = [];
  let cursor = 0, refCursor = 0, effectCursor = 0, queued = [], changed = false, updates = 0, lateUpdates = 0, disposed = false;
  const React = fakeReact();
  React.useState = initial => {
    const index = cursor++;
    if (!(index in values)) values[index] = initial;
    return [values[index], value => {
      if (disposed) lateUpdates++;
      const next = typeof value === 'function' ? value(values[index]) : value;
      if (!Object.is(values[index], next)) { values[index] = next; changed = true; updates++; }
    }];
  };
  React.useRef = initial => { const index = refCursor++; if (!(index in refs)) refs[index] = { current: initial }; return refs[index]; };
  React.useEffect = (run, deps) => {
    const index = effectCursor++, old = effects[index];
    if (!old || deps.length !== old.deps.length || deps.some((value, i) => !Object.is(value, old.deps[i]))) queued.push(() => {
      old?.cleanup?.(); effects[index] = { deps, cleanup: run() };
    });
  };
  const state = { input: plainInput(), nodes: [], sessionId: 'session-1', submits: 0, draftWrites: [] }, h = createHarness(loadFactory(() => React), execute);
  const actions = { setDraft(value) { state.sentDraft = value; state.draftWrites.push(value); }, submit() { state.submits++; } };
  return {
    state, actions, locale: h.locale, calls: h.calls, get updates() { return updates; }, get lateUpdates() { return lateUpdates; },
    render() {
      assert.equal(disposed, false, 'a disposed component cannot be rendered again');
      for (let n = 0; n < 20; n++) {
        changed = false; cursor = 0; refCursor = 0; effectCursor = 0; queued = [];
        const wrapper = h.component({ sessionId: state.sessionId, inputActions: actions,
          useInput: selectorHook(state.input, () => { throw new Error('useInput selector missing'); }),
          useChat: selectorHook({ legacy: { nodes: state.nodes } }, () => { throw new Error('useChat selector missing'); }),
        });
        const tree = wrapper.type(wrapper.props); for (const run of queued) run(); if (!changed) return tree;
      }
      throw new Error('State did not settle');
    },
    dispose() { if (!disposed) { disposed = true; for (const effect of effects) effect?.cleanup?.(); } },
  };
}
function waitingEnvironment(t, execute) {
  const previous = globalThis.document, listeners = new Set();
  globalThis.document = { addEventListener(_name, fn) { listeners.add(fn); }, removeEventListener(_name, fn) { listeners.delete(fn); } };
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 10000 });
  const h = waitingHarness(execute); t.after(() => { h.dispose(); globalThis.document = previous; }); return { h, listeners };
}
function assertMainUntouched(h, original) { assert.deepEqual(h.state.input, original); assert.deepEqual(h.state.draftWrites, []); assert.equal(h.state.submits, 0); }

test('the dock reads input through the selector hook the renderer supplies', () => {
  const { tree, selectorMissing } = render(); assert.equal(selectorMissing, false);
  for (const label of ['Status', 'Enable auto use', 'Turn off', 'Ask Gemini']) assert.ok(findButton(tree, label), `missing ${label}`);
});
test('a CommonJS-namespace React peer still renders the dock', () => {
  const React = fakeReact(), namespace = createHarness(loadFactory(() => ({ default: React, ...React })));
  const wrapper = namespace.component({ sessionId: 'cjs-session', useInput: selectorHook(plainInput(), () => {}), inputActions: noActions }); assert.ok(findButton(wrapper.type(wrapper.props), 'Status'));
});
test('the dock has a callable localized label and session key', () => {
  assert.equal(options.name, 'conversation.input.dock'); assert.equal(options.label(), 'Gemini'); assert.equal(locale.getLocale().active, 'en'); assert.equal(typeof component, 'function');
  const second = component({ sessionId: 'another-session', useInput: selectorHook(plainInput(), () => {}), inputActions: noActions }); assert.equal(render().wrapper.props.key, 'session-1'); assert.equal(second.props.key, 'another-session');
});
test('status, enable, and off call the commands Remote without submitting the composer', async t => {
  const { h } = waitingEnvironment(t);
  for (const [label, line] of [['Status', '/gemini-status'], ['Enable auto use', '/gemini-on-check'], ['Turn off', '/gemini-off']]) {
    await findButton(h.render(), label).props.onClick(); const [sessionId, actual, attachments, signal] = h.calls.at(-1);
    assert.equal(sessionId, 'session-1'); assert.equal(actual, line); assert.deepEqual(attachments, []); assert.ok(signal instanceof AbortSignal); assert.equal(signal.aborted, false);
  }
  assert.equal(h.calls.length, 3); assertMainUntouched(h, plainInput());
});
for (const phase of ['plain', 'claimed', 'adjudicating', 'submitting', 'sending']) {
  test(`controls work with a main draft and attachments in ${phase}`, async t => {
    const { h } = waitingEnvironment(t), original = { draft: 'Keep my draft and reference chips', attachmentIds: ['file-1'], phase, claim: { name: 'gemini-on-check' } }; h.state.input = structuredClone(original);
    for (const [label, line] of [['Enable auto use', '/gemini-on-check'], ['Status', '/gemini-status'], ['Turn off', '/gemini-off']]) {
      const button = findButton(h.render(), label); assert.equal(button.props.disabled, false, `${label} must not depend on the main input phase`); await button.props.onClick(); assert.equal(h.calls.at(-1)[1], line); assertMainUntouched(h, original);
    }
  });
}
test('Host busy feedback disables manual questions while recovery controls stay available', () => {
  for (const phase of ['adjudicating', 'submitting', 'sending']) {
    const { tree } = render({ draft: '', attachmentIds: [], phase }); assert.equal(findButton(tree, 'Ask Gemini').props.disabled, true);
    for (const label of ['Status', 'Enable auto use', 'Turn off']) assert.equal(findButton(tree, label).props.disabled, false);
    assert.ok(actionsRow(tree).children.some(child => child?.props?.role === 'status' && child.children[0] === 'Working…'));
  }
  assert.equal(actionsRow(render().tree).children.some(child => child?.props?.role === 'status'), false);
});
test('waiting feedback in both locales explains command deadlines and the session Stop button', () => {
  for (const [language, expected] of [['en', /command to finish.*deadlines/], ['zh', /命令完成.*时限/]]) {
    const original = locale.getLocale; locale.getLocale = () => ({ active: language });
    try { for (const phase of ['adjudicating', 'submitting', 'sending']) assert.match(textOf(render({ draft: '', attachmentIds: [], phase }).tree), expected); } finally { locale.getLocale = original; }
  }
});
test('enable discloses the random external test and only a real outcome can pass', () => {
  for (const language of ['en', 'zh']) {
    const original = locale.getLocale; locale.getLocale = () => ({ active: language });
    try {
      const { tree } = render(), enable = findButton(tree, language === 'zh' ? '开启自动咨询' : 'Enable auto use'); assert.match(enable.props.title, /随机测试标记|random test marker/); assert.match(textOf(tree), /不发送会话或文件|not your conversation or files/);
      const waiting = render(plainInput(), noActions, [checkNode('pending', 1, undefined)]).tree; assert.ok(waitingView(waiting)); assert.ok(actionsRow(waiting).children.some(child => /开启并验证中|Enabling and checking/.test(child?.children?.[0]))); assert.equal(resultView(waiting), undefined); assert.equal(resultView(tree), undefined);
    } finally { locale.getLocale = original; }
  }
});
test('historical outcomes render and a newer close hides old connectivity proof', () => {
  for (const kind of ['success', 'error']) {
    const node = checkNode('check-1', 1, { kind, text: kind === 'success' ? 'Verified marker' : 'No matching reply' }), view = resultView(render(plainInput(), noActions, [node]).tree);
    assert.equal(view.props['data-gemini-check-result'], kind); assert.match(textOf(view.children[0]), kind === 'success' ? /Passed/ : /Failed/); assert.match(textOf(findNode(view, child => child.props?.['data-gemini-result-limit'] !== undefined)), /Historical check result/);
    assert.equal(resultView(render(plainInput(), noActions, [node, checkNode('off', 2, { kind: 'success' }, 'gemini-off')]).tree), undefined);
  }
  assert.equal(resultView(render(plainInput(), noActions, [checkNode('pending', 3, null)]).tree), undefined);
});
for (const kind of ['success', 'error']) {
  test(`a direct ${kind} receipt is shown even when command history never arrives`, async t => {
    const pending = deferred(), { h } = waitingEnvironment(t, () => pending.promise), task = findButton(h.render(), 'Enable auto use').props.onClick(); assert.ok(waitingView(h.render())); assert.equal(resultView(h.render()), undefined);
    pending.resolve(receipt('direct-check', kind, `Real ${kind} response`)); await task; const tree = h.render(); assert.equal(waitingView(tree), undefined); assert.equal(resultView(tree).props['data-gemini-check-result'], kind); assert.match(textOf(resultView(tree)), new RegExp(`Real ${kind} response`)); assert.deepEqual(h.state.nodes, []); assert.equal(h.calls.length, 1); assert.equal(findButton(tree, 'Enable auto use').props.disabled, false);
    if (kind === 'error') { assert.ok(findButton(resultView(tree), 'Check again')); assert.match(textOf(resultView(tree)), /No new conversation is needed/); } assertMainUntouched(h, plainInput());
  });
}
test('new click hides old success and pending history cannot hide its real receipt', async t => {
  const pending = deferred(), { h } = waitingEnvironment(t, () => pending.promise); h.state.nodes = [checkNode('old-success', 1, { kind: 'success', text: 'Old check' })]; assert.ok(resultView(h.render()));
  const task = findButton(h.render(), 'Enable auto use').props.onClick(); assert.equal(resultView(h.render()), undefined); h.state.nodes.push(checkNode('current', 2, undefined)); assert.ok(waitingView(h.render())); pending.resolve(receipt('current', 'error', 'Failed current check')); await task; let tree = h.render();
  assert.equal(resultView(tree).props['data-gemini-check-result'], 'error'); assert.match(textOf(resultView(tree)), /Failed current check/); assert.equal(waitingView(tree), undefined); h.state.nodes = [h.state.nodes[0], checkNode('current', 2, { kind: 'error', text: 'Authoritative history details' })]; tree = h.render(); assert.match(textOf(resultView(tree)), /Authoritative history details/);
});
test('status receipt after a direct check is visible without history', async t => {
  const { h } = waitingEnvironment(t, (_sessionId, line) => receipt(line, 'success', line === '/gemini-status' ? 'Fresh local status' : 'Actual check')); await findButton(h.render(), 'Enable auto use').props.onClick(); assert.ok(resultView(h.render())); await findButton(h.render(), 'Status').props.onClick(); const tree = h.render(); assert.ok(statusView(tree), 'local status needs usable ordering'); assert.match(textOf(statusView(tree)), /Fresh local status/); assert.ok(resultView(tree)); assert.deepEqual(h.state.nodes, []);
});
test('status queried during a check does not replace its final connectivity result', async t => {
  const check = deferred(), { h } = waitingEnvironment(t, (_sessionId, line) => line === '/gemini-status' ? receipt('snapshot', 'success', 'Checking at query time') : check.promise), task = findButton(h.render(), 'Enable auto use').props.onClick(); let tree = h.render(); assert.equal(findButton(tree, 'Status').props.disabled, false); await findButton(tree, 'Status').props.onClick(); assert.ok(waitingView(h.render()));
  check.resolve(receipt('check', 'error', 'Actual completed failure')); await task; tree = h.render(); assert.equal(waitingView(tree), undefined); assert.match(textOf(resultView(tree)), /Actual completed failure/); assert.ok(statusView(tree)); assertMainUntouched(h, plainInput());
});
test('status overlapping a newly started check releases its flight and can refresh', async t => {
  const status = deferred(), check = deferred(), { h } = waitingEnvironment(t, (_sessionId, line) => line === '/gemini-status' ? status.promise : check.promise), statusTask = findButton(h.render(), 'Status').props.onClick(), checkTask = findButton(h.render(), 'Enable auto use').props.onClick(); check.resolve(receipt('check', 'success', 'Current check finished')); await checkTask; status.resolve(receipt('snapshot', 'success', 'Status RPC completed')); await statusTask;
  assert.equal(findButton(h.render(), 'Status').props.disabled, false); await findButton(h.render(), 'Status').props.onClick(); assert.match(textOf(statusView(h.render())), /Status RPC completed/); assert.equal(h.calls.filter(call => call[1] === '/gemini-status').length, 2);
});
test('direct status errors are explicit and never a passed check', async t => {
  const { h } = waitingEnvironment(t, () => receipt('status-error', 'error', 'Local status read failed')); await findButton(h.render(), 'Status').props.onClick(); const view = statusView(h.render()); assert.equal(view.props['data-gemini-status-result'], 'error'); assert.match(textOf(view), /Could not retrieve/); assert.match(textOf(view), /Local status read failed/); assert.doesNotMatch(textOf(view.children[0]), /Passed/); assert.equal(resultView(h.render()), undefined);
});
test('off error receipt provides visible failure feedback without history', async t => {
  const { h } = waitingEnvironment(t, () => receipt('off-error', 'error', 'Turn off could not save its setting')); await findButton(h.render(), 'Turn off').props.onClick(); const tree = h.render(); assert.match(textOf(tree), /Turn off could not save its setting/); assert.equal(findButton(tree, 'Turn off').props.disabled, false); assert.equal(resultView(tree), undefined);
});
test('historical pending commands release recovery after the 120 second escape deadline', async t => {
  const { h, listeners } = waitingEnvironment(t), original = { draft: '/gemini-on-check', attachmentIds: ['preserved'], phase: 'claimed', claim: { name: 'gemini-on-check' } }; h.state.input = structuredClone(original); h.state.nodes = [checkNode('interrupted-old-command', 9, undefined)]; let tree = h.render(); assert.ok(waitingView(tree)); assert.equal(findButton(tree, 'Status').props.disabled, false); assert.equal(findButton(tree, 'Turn off').props.disabled, false);
  t.mock.timers.tick(119999); assert.ok(waitingView(h.render())); t.mock.timers.tick(1); tree = h.render(); assert.equal(waitingView(tree), undefined); assert.equal(resultView(tree), undefined); assert.equal(findButton(tree, 'Enable auto use').props.disabled, false); assert.equal(listeners.size, 0); assert.equal(h.calls.length, 0, 'history expiry never resends'); await findButton(tree, 'Enable auto use').props.onClick(); assert.equal(h.calls.length, 1); assert.ok(resultView(h.render())); assertMainUntouched(h, original);
});
test('local timeout permits explicit same-session recheck without automatic retry', async t => {
  const first = deferred(); let attempt = 0; const { h } = waitingEnvironment(t, () => ++attempt === 1 ? first.promise : receipt('recovered', 'success', 'Recovered without a new session')), original = { draft: 'My current work', attachmentIds: ['file-1'], phase: 'submitting' }; h.state.input = structuredClone(original); const task = findButton(h.render(), 'Enable auto use').props.onClick(); await flush(); assert.equal(h.calls.length, 1); const signal = h.calls[0][3]; t.mock.timers.tick(120000); await task; let tree = h.render();
  assert.equal(signal.aborted, true); assert.equal(waitingView(tree), undefined); assert.equal(resultView(tree).props['data-gemini-check-result'], 'error'); assert.ok(findButton(resultView(tree), 'Check again')); t.mock.timers.tick(240000); await flush(); assert.equal(h.calls.length, 1, 'timeout never automatically resends'); await findButton(resultView(h.render()), 'Check again').props.onClick(); tree = h.render(); assert.equal(h.calls.length, 2); assert.equal(h.calls[1][0], h.calls[0][0]); assert.equal(h.calls[1][1], '/gemini-check'); assert.equal(resultView(tree).props['data-gemini-check-result'], 'success'); assert.match(textOf(resultView(tree)), /Recovered without a new session/); first.resolve(receipt('late-first', 'error', 'Old late timeout failure')); await flush(); assert.doesNotMatch(textOf(h.render()), /Old late timeout failure/); assertMainUntouched(h, original);
});
test('timeout fallback is not replaced by interrupted pending history', async t => {
  const never = deferred(), { h } = waitingEnvironment(t, () => never.promise), task = findButton(h.render(), 'Enable auto use').props.onClick(); h.render(); await flush(); t.mock.timers.tick(120000); await task; assert.ok(findButton(resultView(h.render()), 'Check again')); h.state.nodes = [checkNode('late-pending-history', 1, undefined)]; const tree = h.render(); assert.equal(waitingView(tree), undefined); assert.ok(findButton(resultView(tree), 'Check again')); assert.equal(findButton(tree, 'Enable auto use').props.disabled, false);
});
for (const [label, line, milliseconds] of [['Status', '/gemini-status', 15000], ['Turn off', '/gemini-off', 45000]]) {
  test(`${label} has its own ${milliseconds / 1000} second deadline and no automatic retry`, async t => {
    const pending = deferred(), { h } = waitingEnvironment(t, () => pending.promise), task = findButton(h.render(), label).props.onClick(); await flush(); assert.equal(findButton(h.render(), label).props.disabled, true); t.mock.timers.tick(milliseconds - 1); await flush(); assert.equal(h.calls[0][3].aborted, false); t.mock.timers.tick(1); await task; assert.equal(h.calls[0][3].aborted, true); assert.equal(findButton(h.render(), label).props.disabled, false); t.mock.timers.tick(240000); await flush(); assert.equal(h.calls.length, 1); assert.equal(h.calls[0][1], line); assertMainUntouched(h, plainInput());
  });
}
test('same-render double clicks are synchronously blocked by the ref single flight', async t => {
  const pending = deferred(), { h } = waitingEnvironment(t, () => pending.promise), enable = findButton(h.render(), 'Enable auto use'), first = enable.props.onClick(), second = enable.props.onClick(); assert.ok(waitingView(h.render())); await flush(); assert.equal(h.calls.length, 1); pending.resolve(receipt('only-once')); await Promise.all([first, second]); assert.equal(findButton(h.render(), 'Enable auto use').props.disabled, false);
});
test('status and off work during checks, and off preempts late RPC failure', async t => {
  const check = deferred(), status = deferred(), off = deferred(), { h } = waitingEnvironment(t, (_sessionId, line) => line === '/gemini-status' ? status.promise : line === '/gemini-off' ? off.promise : check.promise), checkTask = findButton(h.render(), 'Enable auto use').props.onClick(); let tree = h.render(); assert.equal(findButton(tree, 'Status').props.disabled, false); assert.equal(findButton(tree, 'Turn off').props.disabled, false); const statusButton = findButton(tree, 'Status'), statusTask = statusButton.props.onClick(); statusButton.props.onClick(); await flush(); assert.equal(h.calls.filter(call => call[1] === '/gemini-status').length, 1); tree = h.render(); assert.equal(findButton(tree, 'Status').props.disabled, true); assert.equal(findButton(tree, 'Turn off').props.disabled, false);
  const offTask = findButton(tree, 'Turn off').props.onClick(); await flush(); tree = h.render(); assert.equal(h.calls.find(call => call[1] === '/gemini-on-check')[3].aborted, true); assert.equal(waitingView(tree), undefined); assert.equal(findButton(tree, 'Turn off').props.disabled, true); assert.equal(findButton(tree, 'Enable auto use').props.disabled, true); off.resolve(receipt('off', 'success', 'Closed')); await offTask; check.resolve(receipt('late-check', 'error', 'Late obsolete check failure')); status.resolve(receipt('old-status', 'success', 'Stale before-off snapshot')); await Promise.all([checkTask, statusTask]); tree = h.render(); assert.equal(waitingView(tree), undefined); assert.equal(resultView(tree), undefined); assert.doesNotMatch(textOf(tree), /Late obsolete check failure|Stale before-off snapshot/); assert.equal(findButton(tree, 'Enable auto use').props.disabled, false);
});
test('off preempts late check history when neither command was initially projected', async t => {
  const check = deferred(), { h } = waitingEnvironment(t, (_sessionId, line) => line === '/gemini-off' ? receipt('off', 'success', 'Closed') : check.promise), checkTask = findButton(h.render(), 'Enable auto use').props.onClick(); h.render(); await findButton(h.render(), 'Turn off').props.onClick(); check.resolve(receipt('older-check', 'error', 'Obsolete projected failure')); await checkTask; h.state.nodes = [checkNode('older-check', 1, { kind: 'error', text: 'Obsolete projected failure' })]; let tree = h.render(); assert.equal(resultView(tree), undefined); assert.doesNotMatch(textOf(tree), /Obsolete projected failure/); assert.equal(waitingView(tree), undefined); h.state.nodes = [checkNode('older-check', 1, undefined)]; tree = h.render(); assert.equal(waitingView(tree), undefined); assert.equal(findButton(tree, 'Enable auto use').props.disabled, false);
});
test('unmount aborts calls and stops timers with no late updates or automatic retry', async t => {
  const check = deferred(), status = deferred(), { h, listeners } = waitingEnvironment(t, (_sessionId, line) => line === '/gemini-status' ? status.promise : check.promise), checkTask = findButton(h.render(), 'Enable auto use').props.onClick(), statusTask = findButton(h.render(), 'Status').props.onClick(); h.render(); await flush(); assert.ok(listeners.size > 0); h.dispose(); assert.ok(h.calls.every(call => call[3].aborted)); assert.equal(listeners.size, 0); const updates = h.updates; t.mock.timers.tick(240000); check.resolve(receipt('after-unmount', 'error', 'Late failure')); status.resolve(receipt('after-unmount-status')); await Promise.all([checkTask, statusTask]); assert.equal(h.updates, updates); assert.equal(h.lateUpdates, 0); assert.equal(h.calls.length, 2);
});
test('acknowledgement failures show recovery and never automatically resend', async t => {
  const { h } = waitingEnvironment(t, () => ({ ok: false, error: { message: 'Adapter installation acknowledgement timed out' } })); await findButton(h.render(), 'Enable auto use').props.onClick(); let tree = h.render(); assert.equal(resultView(tree).props['data-gemini-check-result'], 'error'); assert.match(textOf(tree), /Adapter installation acknowledgement timed out/); assert.match(textOf(tree), /No new conversation is needed/); assert.ok(findButton(resultView(tree), 'Check again')); t.mock.timers.tick(240000); await flush(); tree = h.render(); assert.equal(h.calls.length, 1); assert.equal(findButton(tree, 'Status').props.disabled, false); assert.equal(findButton(tree, 'Turn off').props.disabled, false);
});
test('malformed acknowledgements cannot produce fake success', async t => {
  const { h } = waitingEnvironment(t, () => ({ ok: true, value: { commandId: 'missing-result' } })); await findButton(h.render(), 'Enable auto use').props.onClick(); assert.equal(resultView(h.render()).props['data-gemini-check-result'], 'error'); assert.equal(waitingView(h.render()), undefined); assert.equal(h.calls.length, 1);
});
test('compact view collapses help while keeping the external test disclosure visible', () => {
  for (const language of ['en', 'zh']) {
    const original = locale.getLocale; locale.getLocale = () => ({ active: language });
    try { const { tree } = render(), help = findNode(tree, node => node.props?.['data-gemini-help'] !== undefined), disclosure = findNode(tree, node => node.props?.['data-gemini-disclosure'] !== undefined); assert.equal(help.type, 'details'); assert.notEqual(help.props.open, true); assert.match(textOf(disclosure), /Google Gemini/); assert.match(textOf(disclosure), /随机测试标记|random test marker/); assert.match(textOf(disclosure), /不发送会话或文件|not your conversation or files/); assert.equal(findNode(tree, node => node.type === 'form'), undefined); assert.deepEqual(actionsRow(tree).children.filter(node => node?.type === 'button').map(node => node.props.key), ['on', 'ask', 'status', 'off']); assert.equal(findButton(tree, language === 'zh' ? '开启自动咨询' : 'Enable auto use').props.className.includes('primary'), true); } finally { locale.getLocale = original; }
  }
});
test('failure card exposes explicit recheck and same-session Chinese recovery instructions', async t => {
  const { h } = waitingEnvironment(t, () => receipt('failed', 'error', 'Adapter installation acknowledgement timed out')); h.locale.getLocale = () => ({ active: 'zh-CN' }); await findButton(h.render(), '开启自动咨询').props.onClick(); const view = resultView(h.render()); assert.match(textOf(view), /未通过/); assert.match(textOf(view), /无需新建会话/); assert.match(textOf(view), /刷新.*Gemini/); assert.match(textOf(view), /重载.*扩展/); assert.match(textOf(view), /查看状态和关闭均不需要清空主输入框草稿/); assert.ok(findButton(view, '重新检测'));
});
test('click shows indeterminate waiting and elapsed time until the real receipt arrives', async t => {
  const pending = deferred(), { h, listeners } = waitingEnvironment(t, () => pending.promise), task = findButton(h.render(), 'Enable auto use').props.onClick(); assert.ok(waitingView(h.render())); assert.equal(h.state.submits, 0); h.state.nodes = [checkNode('new', 1, null)]; assert.ok(waitingView(h.render())); t.mock.timers.tick(5000); const card = waitingView(h.render()), elapsed = findNode(card, node => node.props?.['data-gemini-wait-elapsed'] !== undefined); assert.match(elapsed.children[0], /Waited 5s/); assert.equal(findNode(card, node => node.props?.role === 'progressbar').props['aria-valuenow'], undefined); assert.equal(elapsed.props['aria-hidden'], true); assert.ok(listeners.size > 0); pending.resolve(receipt('new', 'success', 'Actual result')); await task; const tree = h.render(); assert.equal(waitingView(tree), undefined); assert.equal(resultView(tree).props['data-gemini-check-result'], 'success'); const updates = h.updates; t.mock.timers.tick(5000); assert.equal(h.updates, updates); assert.equal(listeners.size, 0);
});
test('projected checks wait, a newer close stops them, and unmount cleans the timer', t => {
  const { h, listeners } = waitingEnvironment(t); h.state.nodes = [checkNode('manual', 1, null, 'gemini-check')]; assert.ok(waitingView(h.render())); h.state.nodes.push(checkNode('off', 2, { kind: 'success' }, 'gemini-off')); assert.equal(waitingView(h.render()), undefined); assert.equal(listeners.size, 0); h.state.nodes.push(checkNode('another', 3, null)); assert.ok(waitingView(h.render())); h.dispose(); const updates = h.updates; t.mock.timers.tick(120000); assert.equal(h.updates, updates); assert.equal(h.lateUpdates, 0); assert.equal(listeners.size, 0);
});
test('long errors retain full text in collapsed details without crowding the preview', t => {
  const { h } = waitingEnvironment(t), text = 'Detailed cause\n' + 'More diagnostic context '.repeat(150) + '\nEND OF DETAILS'; h.state.nodes = [checkNode('long-error', 1, { kind: 'error', text })]; const view = resultView(h.render()), details = findNode(view, node => node.props?.['data-gemini-result-details'] !== undefined); assert.equal(details.type, 'details'); assert.equal(details.props.open, undefined); assert.ok(textOf(details).includes(text)); assert.ok(findNode(view, node => node.props?.className === 'dgb-result-preview').children[0].length < 155); findButton(view, 'Dismiss').props.onClick(); assert.equal(resultView(h.render()), undefined); h.state.nodes.push(checkNode('new-result', 2, { kind: 'success', text: 'New actual result' })); assert.ok(resultView(h.render()));
});
test('historical status is a local snapshot and never a passed connectivity check', () => {
  const { tree } = render(plainInput(), noActions, [checkNode('snapshot', 1, { kind: 'success', text: 'Bridge closed; no receiver' }, 'gemini-status')]), status = statusView(tree); assert.ok(status); assert.match(textOf(status.children[0]), /Retrieved/); assert.doesNotMatch(textOf(status.children[0]), /Passed/); assert.equal(resultView(tree), undefined);
});
test('manual shortcuts preserve IME, drafts, attachments, and busy phase protection', t => {
  const { h } = waitingEnvironment(t); findButton(h.render(), 'Ask Gemini').props.onClick(); let tree = h.render(), textarea = findNode(tree, node => node.type === 'textarea'); assert.ok(textarea); assert.match(textOf(findNode(tree, node => node.type === 'form')), /sent to Google Gemini/); assert.equal(findButton(tree, 'Send question').props.disabled, true); textarea.props.onChange({ target: { value: 'Complete context and question' } }); textarea = findNode(h.render(), node => node.type === 'textarea');
  for (const event of [{ ctrlKey: true, key: 'Enter', isComposing: true }, { ctrlKey: true, key: 'Enter', nativeEvent: { isComposing: true } }, { metaKey: true, key: 'Enter', isComposing: false, nativeEvent: { isComposing: true } }]) { textarea.props.onKeyDown({ ...event, preventDefault() { assert.fail('IME must not be intercepted'); } }); assert.equal(h.state.submits, 0); }
  for (const input of [{ draft: 'Keep my draft', attachmentIds: [], phase: 'plain' }, { draft: '', attachmentIds: ['keep-my-file'], phase: 'plain' }, ...['claimed', 'adjudicating', 'submitting', 'sending'].map(phase => ({ draft: '', attachmentIds: [], phase }))]) { h.state.input = structuredClone(input); tree = h.render(); assert.equal(findButton(tree, 'Send question').props.disabled, true); findNode(tree, node => node.type === 'textarea').props.onKeyDown({ metaKey: true, key: 'Enter', preventDefault() { assert.fail('blocked shortcut must not submit'); } }); findNode(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} }); assertMainUntouched(h, input); }
  h.state.input = plainInput(); tree = h.render(); let prevented = false; findNode(tree, node => node.type === 'textarea').props.onKeyDown({ metaKey: true, key: 'Enter', preventDefault() { prevented = true; } }); assert.equal(prevented, true); assert.equal(h.state.submits, 1); assert.equal(h.state.sentDraft, '/gemini Complete context and question'); assert.deepEqual(h.state.draftWrites, ['/gemini Complete context and question']); assert.equal(findNode(h.render(), node => node.type === 'form'), undefined); assert.equal(h.calls.length, 0);
});
test('drawer collapse does not cancel a connection check or submit a question', async t => {
  const pending = deferred(), { h } = waitingEnvironment(t, () => pending.promise); findButton(h.render(), 'Ask Gemini').props.onClick(); const task = findButton(h.render(), 'Enable auto use').props.onClick(); await flush(); const collapse = findButton(findNode(h.render(), node => node.type === 'form'), 'Collapse'); assert.ok(collapse); assert.equal(collapse.props.disabled, false); collapse.props.onClick(); assert.equal(h.calls[0][3].aborted, false); assert.equal(h.state.submits, 0); assert.equal(findNode(h.render(), node => node.type === 'form'), undefined); assert.ok(waitingView(h.render())); pending.resolve(receipt('check-after-collapse')); await task;
});
test('form collapse keeps its neutral label in both locales', () => {
  for (const [language, label] of [['en', 'Collapse'], ['zh', '收起']]) { const React = fakeReact(); let stateIndex = 0; React.useState = value => [stateIndex++ === 1 ? true : value, () => {}]; const h = createHarness(loadFactory(() => React)); h.locale.getLocale = () => ({ active: language }); let submissions = 0; const wrapper = h.component({ sessionId: 'locale-session', useInput: selectorHook(plainInput(), () => {}), inputActions: { setDraft() {}, submit() { submissions++; } } }); const collapse = findButton(findNode(wrapper.type(wrapper.props), node => node.type === 'form'), label); assert.ok(collapse); collapse.props.onClick(); assert.equal(submissions, 0); assert.equal(h.calls.length, 0); }
});
test('styles provide theme tokens, responsive wrapping, keyboard focus, and reduced motion', () => {
  const css = findNode(render().tree, node => node.type === 'style').children[0]; for (const pattern of [/var\(--dsw-alias-bg-layer-1\)/, /var\(--dsw-alias-label-primary\)/, /var\(--dsw-alias-state-warn-primary\)/, /max-width:100%/, /flex-wrap:wrap/, /focus-visible/, /prefers-reduced-motion/]) assert.match(css, pattern); assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|https?:/i);
});
