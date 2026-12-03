import test from 'node:test';
import assert from 'node:assert/strict';

// Regression guards for the two failures this plugin already hit in the real Desktop page:
//   1. `require('react')` may hand back the CommonJS namespace, so the element factory has to
//      be resolved before use (a stub React object in the test used to hide this).
//   2. Standard Session hooks are SELECTOR hooks; `useInput()` without a selector throws
//      "selector is not a function" inside useSyncExternalStore and blanks the dock entry.
const loaded = [];
globalThis.window = { __ModuleLoader__: { load(value) { loaded.push(value); } } };
await import('./client.js');

function fakeReact() {
  return {
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useState(value) { return [value, () => {}]; },
    useEffect() {},
  };
}

function loadFactory(shape) {
  const definition = loaded.at(-1);
  return definition.factory(name => {
    if (name === 'react') return shape();
    throw new Error(`Unavailable client module: ${name}`);
  });
}

function createHarness(module) {
  const locale = {
    getLocale() { return { active: 'en' }; },
    subscribe() { return () => {}; },
  };
  let register;
  let options;
  let component;
  module.apply({
    get(name) { return name === 'locale' ? locale : undefined; },
    slots: {
      inject(_name, callback) { register = callback; },
      register(entryOptions, value) { options = entryOptions; component = value; return () => {}; },
    },
  });
  register();
  return { locale, options, component };
}

/**
 * Build the standard `useInput` seat the way the DSH renderer does: a selector hook that
 * throws when the component forgets its selector, matching useSyncExternalStoreWithSelector.
 */
function selectorHook(inputState, onMissingSelector) {
  return function useInput(selector) {
    if (typeof selector !== 'function') {
      onMissingSelector();
      throw new TypeError('selector is not a function');
    }
    return selector(inputState);
  };
}

const { locale, options, component } = createHarness(loadFactory(fakeReact));

function render(inputState, actions, chatNodes = []) {
  let selectorMissing = false;
  const wrapper = component({
    useInput: selectorHook(inputState, () => { selectorMissing = true; }),
    inputActions: actions,
    useChat: selectorHook({ legacy: { nodes: chatNodes } }, () => { throw new Error('useChat selector missing'); }),
    __geminiLocale: locale,
  });
  const tree = wrapper.type(wrapper.props);
  return { tree, selectorMissing };
}

function findNode(tree, predicate) {
  if (!tree || typeof tree !== 'object') return undefined;
  if (predicate(tree)) return tree;
  for (const child of tree.children || []) { const match = findNode(child, predicate); if (match) return match; }
}
function findButton(tree, label) { return findNode(tree, node => node.type === 'button' && node.children[0] === label); }
const actionsRow = tree => findNode(tree, node => node.props?.['data-gemini-actions'] !== undefined);
const textOf = tree => typeof tree === 'string' ? tree : (tree?.children || []).map(textOf).join(' ');

test('the dock reads input through the selector hook the renderer supplies', () => {
  const { tree, selectorMissing } = render({ draft: '', attachmentIds: [], phase: 'plain' }, { setDraft() {}, submit() {} });
  assert.equal(selectorMissing, false, 'useInput was called without a selector');
  for (const label of ['Status', 'Enable auto use', 'Turn off', 'Ask Gemini']) {
    assert.notEqual(findButton(tree, label), undefined, `missing ${label}`);
  }
});

test('a CommonJS-namespace React peer still renders the dock', () => {
  const React = fakeReact();
  const namespace = createHarness(loadFactory(() => ({ default: React, ...React })));
  assert.equal(typeof namespace.component, 'function');
  const wrapper = namespace.component({
    useInput: selectorHook({ draft: '', attachmentIds: [], phase: 'plain' }, () => {}),
    inputActions: { setDraft() {}, submit() {} },
    __geminiLocale: namespace.locale,
  });
  assert.notEqual(findButton(wrapper.type(wrapper.props), 'Status'), undefined);
});

test('pair, enable, and disable buttons call their matching registered commands', () => {
  for (const [label, command] of [['Status', '/gemini-status'], ['Enable auto use', '/gemini-on-check'], ['Turn off', '/gemini-off']]) {
    let draft;
    let submits = 0;
    const actions = { setDraft(value) { draft = value; }, submit() { submits++; } };
    const { tree } = render({ draft: '', attachmentIds: [], phase: 'plain' }, actions);
    findButton(tree, label).props.onClick();
    assert.equal(draft, command);
    assert.equal(submits, 1);
  }
});

test('composer buttons do not overwrite a non-empty draft', () => {
  let draft;
  let submits = 0;
  const actions = { setDraft(value) { draft = value; }, submit() { submits++; } };
  const { tree } = render({ draft: 'keep my current work', attachmentIds: [], phase: 'plain' }, actions);
  const enable = findButton(tree, 'Enable auto use');
  assert.equal(enable.props.disabled, false);
  enable.props.onClick();
  assert.equal(draft, undefined);
  assert.equal(submits, 0);
});

test('busy feedback follows the Host submission phase and recovers after settlement', () => {
  let submits = 0;
  const actions = { setDraft() { throw new Error('Busy input must not be changed'); }, submit() { submits++; } };
  for (const phase of ['adjudicating', 'submitting', 'sending']) {
    const { tree } = render({ draft: '', attachmentIds: [], phase }, actions);
    for (const label of ['Status', 'Enable auto use', 'Turn off', 'Ask Gemini']) {
      assert.equal(findButton(tree, label).props.disabled, true, `${label} should be disabled in ${phase}`);
    }
    findButton(tree, 'Enable auto use').props.onClick();
    assert.ok(actionsRow(tree).children.some(child => child?.props?.role === 'status' && child.children[0] === 'Working…'));
  }
  assert.equal(submits, 0);
  const { tree } = render({ draft: '', attachmentIds: [], phase: 'plain' }, actions);
  assert.equal(findButton(tree, 'Enable auto use').props.disabled, false);
  assert.equal(actionsRow(tree).children.some(child => child?.props?.role === 'status'), false);
});

test('waiting feedback is explicit in both locales and does not promise command cancellation', () => {
  for (const [language, expected] of [['en', /command to finish.*deadlines/], ['zh', /命令完成.*时限/]]) {
    const original = locale.getLocale;
    locale.getLocale = () => ({ active: language });
    try {
      for (const phase of ['adjudicating', 'submitting', 'sending']) {
        const { tree } = render({ draft: '', attachmentIds: [], phase }, { setDraft() {}, submit() {} });
        assert.ok(expected.test(textOf(tree)));
      }
    } finally { locale.getLocale = original; }
  }
});

test('the form collapse action does not pretend to cancel an in-flight request', () => {
  for (const [language, label] of [['en', 'Collapse'], ['zh', '收起']]) {
    const React = fakeReact();
    let stateIndex = 0;
    React.useState = value => [stateIndex++ === 1 ? true : value, () => {}];
    const h = createHarness(loadFactory(() => React));
    h.locale.getLocale = () => ({ active: language });
    let submissions = 0;
    const wrapper = h.component({ useInput: selectorHook({ draft: '', attachmentIds: [], phase: 'plain' }, () => {}), inputActions: { setDraft() {}, submit() { submissions++; } } });
    const tree = wrapper.type(wrapper.props);
    const form = tree.children.find(child => child?.type === 'form');
    const collapse = findButton(form, label);
    assert.ok(collapse);
    collapse.props.onClick();
    assert.equal(submissions, 0);
  }
});

const checkNode = (commandId, seq, outcome, name = 'gemini-on-check') => ({ kind: 'command', commandId, seq, name, outcome });
const resultView = tree => findNode(tree, node => node.props?.['data-gemini-check-result'] !== undefined);

test('enable discloses the random external test and checking phase never becomes a fake success', () => {
  for (const language of ['en', 'zh']) {
    const original = locale.getLocale;
    locale.getLocale = () => ({ active: language });
    try {
      const { tree } = render({ draft: '', attachmentIds: [], phase: 'plain' }, { setDraft() {}, submit() {} });
      const enable = findButton(tree, language === 'zh' ? '开启自动咨询' : 'Enable auto use');
      assert.match(enable.props.title, /随机测试标记|random test marker/);
      assert.ok(tree.children.some(child => /不发送会话或文件|not your conversation or files/.test(child?.children?.[0])));
      const { tree: waiting } = render({ draft: '', attachmentIds: [], phase: 'submitting', claim: { name: 'gemini-on-check' } }, { setDraft() {}, submit() {} });
      assert.ok(actionsRow(waiting).children.some(child => /开启并验证中|Enabling and checking/.test(child?.children?.[0])));
      assert.equal(resultView(waiting), undefined);
      assert.equal(resultView(tree), undefined, 'plain without an actual result is not success');
    } finally { locale.getLocale = original; }
  }
});

test('dock renders the real command outcome and a newer close hides old connectivity proof', () => {
  const state = { draft: '', attachmentIds: [], phase: 'plain' }, actions = { setDraft() {}, submit() {} };
  for (const kind of ['success', 'error']) {
    const node = checkNode('check-1', 1, { kind, text: kind === 'success' ? 'Verified marker' : 'No matching reply' });
    const view = resultView(render(state, actions, [node]).tree);
    assert.equal(view.props['data-gemini-check-result'], kind);
    assert.match(textOf(view.children[0]), kind === 'success' ? /Passed/ : /Not completed/);
    assert.match(view.children[2].children[0], /Historical check result/);
    assert.equal(resultView(render(state, actions, [node, checkNode('off', 2, { kind: 'success' }, 'gemini-off')]).tree), undefined);
  }
  assert.equal(resultView(render(state, actions, [checkNode('pending', 3, null)]).tree), undefined);
});

test('click baseline hides an old success until a new command actually settles', () => {
  const React = fakeReact(), values = [];
  let cursor = 0;
  React.useState = initial => {
    const index = cursor++;
    if (!(index in values)) values[index] = initial;
    return [values[index], value => { values[index] = typeof value === 'function' ? value(values[index]) : value; }];
  };
  const h = createHarness(loadFactory(() => React));
  let nodes = [checkNode('old-success', 1, { kind: 'success', text: 'Old check' })];
  const rerender = () => {
    cursor = 0;
    const wrapper = h.component({ useInput: selectorHook({ draft: '', attachmentIds: [], phase: 'plain' }, () => {}), useChat: selectorHook({ legacy: { nodes } }, () => {}), inputActions: { setDraft() {}, submit() {} } });
    return wrapper.type(wrapper.props);
  };
  const initial = rerender();
  assert.ok(resultView(initial));
  findButton(initial, 'Enable auto use').props.onClick();
  assert.equal(resultView(rerender()), undefined, 'old result cannot be the new click result');
  nodes = [...nodes, checkNode('new-check', 2, null)];
  assert.equal(resultView(rerender()), undefined);
  nodes = [nodes[0], checkNode('new-check', 2, { kind: 'error', text: 'Failed current check' })];
  assert.equal(resultView(rerender()).props['data-gemini-check-result'], 'error');
});

test('slot is registered in the DSH input dock', () => {
  assert.equal(options.name, 'conversation.input.dock');
});

test('slot label is callable from the plugin scope', () => {
  assert.equal(options.label(), 'Gemini');
});

test('client component does not register a global locale namespace', () => {
  assert.equal(locale.getLocale().active, 'en');
  assert.equal(typeof component, 'function');
});

const waitingView = tree => findNode(tree, node => node.props?.['data-gemini-check-waiting'] !== undefined);
function waitingHarness() {
  const values = [], effects = [];
  let cursor = 0, effectCursor = 0, queued = [], changed = false, updates = 0;
  const React = fakeReact();
  React.useState = initial => {
    const index = cursor++;
    if (!(index in values)) values[index] = initial;
    return [values[index], value => {
      const next = typeof value === 'function' ? value(values[index]) : value;
      if (!Object.is(values[index], next)) { values[index] = next; changed = true; updates++; }
    }];
  };
  React.useEffect = (run, deps) => {
    const index = effectCursor++;
    const old = effects[index];
    if (!old || deps.some((value, i) => !Object.is(value, old.deps[i]))) queued.push(() => {
      old?.cleanup?.();
      effects[index] = { deps, cleanup: run() };
    });
  };
  const h = createHarness(loadFactory(() => React));
  const state = { input: { draft: '', attachmentIds: [], phase: 'plain' }, nodes: [], submits: 0 };
  const actions = { setDraft(value) { state.sentDraft = value; }, submit() { state.submits++; } };
  return {
    state, actions, locale: h.locale, get updates() { return updates; },
    render() {
      let tree;
      for (let n = 0; n < 10; n++) {
        changed = false; cursor = 0; effectCursor = 0; queued = [];
        const wrapper = h.component({ useInput: selectorHook(state.input, () => {}), useChat: selectorHook({ legacy: { nodes: state.nodes } }, () => {}), inputActions: actions });
        tree = wrapper.type(wrapper.props);
        for (const run of queued) run();
        if (!changed) return tree;
      }
      throw new Error('State did not settle');
    },
    dispose() { for (const effect of effects) effect?.cleanup?.(); },
  };
}
function waitingEnvironment(t) {
  const previous = globalThis.document;
  const listeners = new Set();
  globalThis.document = { addEventListener(name, fn) { listeners.add(fn); }, removeEventListener(name, fn) { listeners.delete(fn); } };
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 10000 });
  const h = waitingHarness();
  t.after(() => { h.dispose(); globalThis.document = previous; });
  return { h, listeners };
}

test('click shows waiting immediately and plain input keeps the pending command visible with elapsed time', t => {
  const { h, listeners } = waitingEnvironment(t);
  findButton(h.render(), 'Enable auto use').props.onClick();
  let tree = h.render();
  assert.ok(waitingView(tree), 'no command node is required for immediate click feedback');
  assert.equal(h.state.submits, 1);
  h.state.nodes = [checkNode('new', 1, null)];
  tree = h.render();
  assert.ok(waitingView(tree), 'plain composer must not hide a pending command');
  t.mock.timers.tick(5000);
  const card = waitingView(h.render());
  const elapsed = findNode(card, node => node.props?.['data-gemini-wait-elapsed'] !== undefined);
  assert.match(elapsed.children[0], /Waited 5s/);
  assert.equal(findNode(card, node => node.props?.role === 'progressbar').props['aria-valuenow'], undefined, 'indeterminate progress has no invented percentage');
  assert.match(findNode(h.render(), node => node.type === 'style').children[0], /prefers-reduced-motion/);
  assert.equal(elapsed.props['aria-hidden'], true, 'seconds are not announced every tick');
  assert.ok(listeners.size > 0);
  h.state.nodes = [checkNode('new', 1, { kind: 'success', text: 'Actual result' })];
  tree = h.render();
  assert.equal(waitingView(tree), undefined);
  assert.equal(resultView(tree).props['data-gemini-check-result'], 'success');
  assert.equal(findButton(tree, 'Enable auto use').props.disabled, false);
  const updates = h.updates;
  t.mock.timers.tick(5000);
  assert.equal(h.updates, updates, 'elapsed timer stops at settlement');
  assert.equal(listeners.size, 0);
});

test('projected manual checks show waiting, a newer close stops it, and unmount clears the timer', t => {
  const { h, listeners } = waitingEnvironment(t);
  h.state.nodes = [checkNode('manual', 1, null, 'gemini-check')];
  assert.ok(waitingView(h.render()));
  h.state.nodes.push(checkNode('off', 2, { kind: 'success' }, 'gemini-off'));
  assert.equal(waitingView(h.render()), undefined);
  assert.equal(listeners.size, 0);
  h.state.nodes.push(checkNode('another', 3, null));
  assert.ok(waitingView(h.render()));
  h.dispose();
  const updates = h.updates;
  t.mock.timers.tick(5000);
  assert.equal(h.updates, updates);
  assert.equal(listeners.size, 0);
});

test('unconfirmed admission stops local waiting without declaring failure, and a late real command is tracked', t => {
  const { h } = waitingEnvironment(t);
  findButton(h.render(), 'Enable auto use').props.onClick();
  assert.ok(waitingView(h.render()));
  t.mock.timers.tick(3000);
  let tree = h.render();
  assert.equal(waitingView(tree), undefined);
  assert.equal(resultView(tree), undefined, 'no completed command means no success or failure claim');
  assert.ok(tree.children.some(child => /not been confirmed as started/.test(child?.children?.[0])));
  h.state.nodes = [checkNode('late', 1, null)];
  assert.ok(waitingView(h.render()));
  h.state.nodes = [checkNode('late', 1, { kind: 'error', text: 'Actual failure' })];
  tree = h.render();
  assert.equal(waitingView(tree), undefined);
  assert.equal(resultView(tree).props['data-gemini-check-result'], 'error');
});

test('close remains available while the composer is idle and a check is still pending', t => {
  const { h } = waitingEnvironment(t);
  h.state.nodes = [checkNode('pending', 1, null)];
  let tree = h.render();
  const close = findButton(tree, 'Turn off');
  assert.equal(close.props.disabled, false);
  close.props.onClick();
  assert.equal(h.state.submits, 1);
  h.state.nodes.push(checkNode('off', 2, { kind: 'success', text: 'Closed' }, 'gemini-off'));
  tree = h.render();
  assert.equal(waitingView(tree), undefined);
});

test('compact default view collapses help but keeps the external test disclosure visible', () => {
  for (const language of ['en', 'zh']) {
    const original = locale.getLocale;
    locale.getLocale = () => ({ active: language });
    try {
      const { tree } = render({ draft: '', attachmentIds: [], phase: 'plain' }, { setDraft() {}, submit() {} });
      const help = findNode(tree, node => node.props?.['data-gemini-help'] !== undefined);
      const disclosure = findNode(tree, node => node.props?.['data-gemini-disclosure'] !== undefined);
      assert.equal(help.type, 'details');
      assert.notEqual(help.props.open, true);
      assert.match(textOf(disclosure), /Google Gemini/);
      assert.match(textOf(disclosure), /随机测试标记|random test marker/);
      assert.match(textOf(disclosure), /不发送会话或文件|not your conversation or files/);
      assert.equal(findNode(tree, node => node.type === 'form'), undefined);
      const row = actionsRow(tree);
      assert.deepEqual(row.children.filter(node => node?.type === 'button').map(node => node.props.key), ['on', 'ask', 'status', 'off']);
      assert.equal(findButton(tree, language === 'zh' ? '开启自动咨询' : 'Enable auto use').props.className.includes('primary'), true);
    } finally { locale.getLocale = original; }
  }
});

test('long errors keep their full text in expandable details without crowding the summary', t => {
  const { h } = waitingEnvironment(t);
  const text = 'Detailed cause\n' + 'More diagnostic context '.repeat(150) + '\nEND OF DETAILS';
  h.state.nodes = [checkNode('long-error', 1, { kind: 'error', text })];
  let view = resultView(h.render());
  const details = findNode(view, node => node.props?.['data-gemini-result-details'] !== undefined);
  assert.equal(details.type, 'details');
  assert.equal(details.props.open, undefined);
  assert.ok(textOf(details).includes(text), 'expanded detail preserves more than 1000 characters and the tail');
  assert.ok(view.children[1].children[0].length < 155, 'summary is deliberately concise');
  findButton(view, 'Dismiss').props.onClick();
  assert.equal(resultView(h.render()), undefined);
  h.state.nodes.push(checkNode('new-result', 2, { kind: 'success', text: 'New actual result' }));
  assert.ok(resultView(h.render()), 'dismiss applies only to the old record');
});

test('retrieved status never pretends to be a passed connectivity check', () => {
  const { tree } = render({ draft: '', attachmentIds: [], phase: 'plain' }, { setDraft() {}, submit() {} }, [
    checkNode('snapshot', 1, { kind: 'success', text: 'Bridge closed; no receiver' }, 'gemini-status'),
  ]);
  const status = findNode(tree, node => node.props?.['data-gemini-status-result'] !== undefined);
  assert.ok(status);
  assert.match(textOf(status.children[0]), /Retrieved/);
  assert.doesNotMatch(textOf(status.children[0]), /Passed/);
  assert.equal(resultView(tree), undefined);
});

test('status requested during a check does not hide the final check result', t => {
  const { h } = waitingEnvironment(t);
  h.state.nodes = [checkNode('check', 1, null)];
  let tree = h.render();
  assert.equal(findButton(tree, 'Status').props.disabled, false);
  findButton(tree, 'Status').props.onClick();
  assert.equal(h.state.sentDraft, '/gemini-status');
  const snapshot = checkNode('snapshot', 2, { kind: 'success', text: 'Checking at query time' }, 'gemini-status');
  h.state.nodes.push(snapshot);
  assert.ok(waitingView(h.render()));
  h.state.nodes = [checkNode('check', 1, { kind: 'error', text: 'Actual completed failure' }), snapshot];
  tree = h.render();
  assert.equal(waitingView(tree), undefined);
  assert.ok(textOf(resultView(tree)).includes('Actual completed failure'));
  assert.ok(findNode(tree, node => node.props?.['data-gemini-status-result'] !== undefined));
});

test('question drawer supports shortcuts without overwriting drafts or submitting IME composition', t => {
  const { h } = waitingEnvironment(t);
  findButton(h.render(), 'Ask Gemini').props.onClick();
  let tree = h.render();
  let textarea = findNode(tree, node => node.type === 'textarea');
  assert.ok(textarea);
  assert.match(textOf(findNode(tree, node => node.type === 'form')), /sent to Google Gemini/);
  assert.equal(findButton(tree, 'Send question').props.disabled, true);
  textarea.props.onChange({ target: { value: 'Complete context and question' } });
  tree = h.render();
  textarea = findNode(tree, node => node.type === 'textarea');
  for (const event of [
    { ctrlKey: true, key: 'Enter', isComposing: true },
    { ctrlKey: true, key: 'Enter', nativeEvent: { isComposing: true } },
    { metaKey: true, key: 'Enter', isComposing: false, nativeEvent: { isComposing: true } },
  ]) {
    textarea.props.onKeyDown({ ...event, preventDefault() { assert.fail('IME composition must not be intercepted'); } });
    assert.equal(h.state.submits, 0, 'composing text must never be sent by the shortcut');
  }
  h.state.input = { draft: 'Keep my draft', attachmentIds: [], phase: 'plain' };
  tree = h.render();
  assert.equal(findButton(tree, 'Send question').props.disabled, true);
  findNode(tree, node => node.type === 'textarea').props.onKeyDown({ metaKey: true, key: 'Enter' });
  assert.equal(h.state.submits, 0);
  h.state.input.draft = '';
  tree = h.render();
  let prevented = false;
  findNode(tree, node => node.type === 'textarea').props.onKeyDown({ metaKey: true, key: 'Enter', preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(h.state.submits, 1);
  assert.equal(h.state.sentDraft, '/gemini Complete context and question');
  assert.equal(findNode(h.render(), node => node.type === 'form'), undefined);
});

test('design stylesheet supplies responsive wrapping keyboard focus and reduced motion', () => {
  const { tree } = render({ draft: '', attachmentIds: [], phase: 'plain' }, { setDraft() {}, submit() {} });
  const css = findNode(tree, node => node.type === 'style').children[0];
  assert.match(css, /max-width:100%/);
  assert.match(css, /flex-wrap:wrap/);
  assert.match(css, /focus-visible/);
  assert.match(css, /prefers-reduced-motion/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|https?:/i);
});
