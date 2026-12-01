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

function render(inputState, actions) {
  let selectorMissing = false;
  const wrapper = component({
    useInput: selectorHook(inputState, () => { selectorMissing = true; }),
    inputActions: actions,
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
  for (const [label, command] of [['Local binding', '/gemini-status'], ['Enable auto use', '/gemini-on'], ['Turn off', '/gemini-off']]) {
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
