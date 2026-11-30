import test from 'node:test';
import assert from 'node:assert/strict';

let definition;
globalThis.window = { __ModuleLoader__: { load(value) { definition = value; } } };
await import('./client.js');

const React = {
  createElement(type, props, ...children) { return { type, props: props || {}, children }; },
  useState(value) { return [value, () => {}]; },
  useEffect() {},
};
const locale = {
  removed: 0,
  register() { return () => { this.removed++; }; },
  bind() { return key => key; },
  subscribe() { return () => {}; },
};
const styles = { removed: 0, insert() { return () => { this.removed++; }; } };
const plugin = definition.factory(name => ({ react: React, styles }[name]));
let createRegistration;
let component;
let cleanup;
plugin.apply({
  get(name) { return name === 'locale' ? locale : undefined; },
  effect(fn) { cleanup = fn(); },
  slots: {
    inject(_name, register) { createRegistration = register; },
    register(_options, value) { component = value; return () => {}; },
  },
});
createRegistration();

function render(inputState, actions) {
  const wrapper = component({ useInput: () => inputState, inputActions: actions, __geminiLocale: locale });
  return wrapper.type(wrapper.props);
}
function findButton(tree, label) {
  const row = tree.children[0];
  return row.children.find(child => child?.type === 'button' && child.children[0] === label);
}

test('pair, enable, and disable buttons call their matching registered commands', () => {
  for (const [label, command] of [['pair', '/gemini-pair'], ['enable', '/gemini-on'], ['disable', '/gemini-off']]) {
    let draft;
    let submits = 0;
    const actions = { setDraft(value) { draft = value; }, submit() { submits++; } };
    const tree = render({ draft: '', attachmentIds: [], phase: 'plain' }, actions);
    findButton(tree, label).props.onClick();
    assert.equal(draft, command);
    assert.equal(submits, 1);
  }
});

test('composer buttons do not overwrite a non-empty draft', () => {
  let draft;
  let submits = 0;
  const actions = { setDraft(value) { draft = value; }, submit() { submits++; } };
  const state = { draft: 'keep my current work', attachmentIds: [], phase: 'plain' };
  const tree = render(state, actions);
  const enable = findButton(tree, 'enable');
  assert.equal(enable.props.disabled, false);
  enable.props.onClick();
  assert.equal(draft, undefined);
  assert.equal(submits, 0);
});

test('locale and stylesheet registrations live until plugin disposal', () => {
  assert.equal(locale.removed, 0);
  assert.equal(styles.removed, 0);
  cleanup?.();
  assert.equal(locale.removed, 2);
  assert.equal(styles.removed, 1);
});
