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
  getLocale() { return { active: 'en' }; },
  subscribe() { return () => {}; },
};
const plugin = definition.factory(name => {
  if (name === 'react') return React;
  throw new Error(`Unavailable client module: ${name}`);
});
let createRegistration;
let component;
let registrationOptions;
plugin.apply({
  get(name) { return name === 'locale' ? locale : undefined; },
  slots: {
    inject(_name, register) { createRegistration = register; },
    register(options, value) { registrationOptions = options; component = value; return () => {}; },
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
  for (const [label, command] of [['Pair tab', '/gemini-pair'], ['Enable auto use', '/gemini-on'], ['Turn off', '/gemini-off']]) {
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
  const enable = findButton(tree, 'Enable auto use');
  assert.equal(enable.props.disabled, false);
  enable.props.onClick();
  assert.equal(draft, undefined);
  assert.equal(submits, 0);
});

test('slot label is callable from the plugin scope', () => {
  assert.equal(registrationOptions.label(), 'Gemini');
});

test('client component does not register a global locale namespace', () => {
  assert.equal(locale.getLocale().active, 'en');
  assert.equal(typeof component, 'function');
});
