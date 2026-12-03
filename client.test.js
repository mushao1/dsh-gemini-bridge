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

function findButton(tree, label) {
  const row = tree.children[0];
  return row.children.find(child => child?.type === 'button' && child.children[0] === label);
}

test('the dock reads input through the selector hook the renderer supplies', () => {
  const { tree, selectorMissing } = render({ draft: '', attachmentIds: [], phase: 'plain' }, { setDraft() {}, submit() {} });
  assert.equal(selectorMissing, false, 'useInput was called without a selector');
  for (const label of ['Local binding', 'Enable auto use', 'Turn off', 'Ask Gemini']) {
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
  assert.notEqual(findButton(wrapper.type(wrapper.props), 'Local binding'), undefined);
});

test('pair, enable, and disable buttons call their matching registered commands', () => {
  for (const [label, command] of [['Local binding', '/gemini-status'], ['Enable auto use', '/gemini-on-check'], ['Turn off', '/gemini-off']]) {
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
    for (const label of ['Local binding', 'Enable auto use', 'Turn off', 'Ask Gemini']) {
      assert.equal(findButton(tree, label).props.disabled, true, `${label} should be disabled in ${phase}`);
    }
    findButton(tree, 'Enable auto use').props.onClick();
    assert.ok(tree.children[0].children.some(child => child?.props?.role === 'status' && child.children[0] === 'Working…'));
  }
  assert.equal(submits, 0);
  const { tree } = render({ draft: '', attachmentIds: [], phase: 'plain' }, actions);
  assert.equal(findButton(tree, 'Enable auto use').props.disabled, false);
  assert.equal(tree.children[0].children.some(child => child?.props?.role === 'status'), false);
});

test('waiting feedback is explicit in both locales and does not promise command cancellation', () => {
  for (const [language, expected] of [['en', /command to finish.*deadlines/], ['zh', /命令完成.*时限/]]) {
    const original = locale.getLocale;
    locale.getLocale = () => ({ active: language });
    try {
      for (const phase of ['adjudicating', 'submitting', 'sending']) {
        const { tree } = render({ draft: '', attachmentIds: [], phase }, { setDraft() {}, submit() {} });
        assert.ok(tree.children.some(child => child?.props?.role === 'status' && expected.test(child.children[0])));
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
    const collapse = form.children.at(-1).children.find(child => child?.type === 'button' && child.children[0] === label);
    assert.ok(collapse);
    collapse.props.onClick();
    assert.equal(submissions, 0);
  }
});

const checkNode = (commandId, seq, outcome, name = 'gemini-on-check') => ({ kind: 'command', commandId, seq, name, outcome });
const resultView = tree => tree.children.find(child => child?.props?.['data-gemini-check-result']);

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
      assert.ok(waiting.children[0].children.some(child => /开启并验证中|Enabling and checking/.test(child?.children?.[0])));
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
    assert.match(view.children[0], kind === 'success' ? /Passed/ : /Not completed/);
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
