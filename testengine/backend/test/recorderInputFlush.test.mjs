import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { recorderInitScript as init } from '../dist/lib/recorder.js';

function recorder() {
  const events = [], listeners = new Map(), timers = new Map();let sequence = 0;
  const window = { location: { href: 'https://fixture.test/form' }, addEventListener() {}, __hellotestRecorderEmit: async event => { events.push(event); } };
  const document = { addEventListener: (name, handler) => listeners.set(name, handler) };
  vm.runInNewContext(init, { window, document, Node: { ELEMENT_NODE: 1 },
    setTimeout: callback => { timers.set(++sequence, callback);return sequence; }, clearTimeout: id => timers.delete(id) });
  const input = { nodeType: 1, tagName: 'INPUT', type: 'text', value: '', getAttribute: name => name === 'id' ? 'name' : '', querySelector: () => null };
  return { events, input, window, document, timers, fire: (name, details = {}) => listeners.get(name)({ target: input, ...details }) };
}

test('Enter flushes debounced field input before the key and preserves exact whitespace and explicit blanks', async () => {
  const state = recorder();state.input.value = '  exact value  ';
  state.fire('input');assert.equal(state.events.length, 0);
  state.fire('keydown', { key: 'Enter' });
  await state.window.__hellotestRecorderFlush();
  assert.deepEqual(state.events.map(event => [event.type, event.value]), [['fill', '  exact value  '], ['press', 'Enter']]);
  state.input.value = '';state.fire('input');await state.window.__hellotestRecorderFlush();
  assert.equal(state.events.at(-1).value, '');assert.equal(state.timers.size, 0);
});

test('saving before the input debounce fires captures the final value and waits for all emitted bindings', async () => {
  const state = recorder();let finish;
  state.window.__hellotestRecorderEmit = event => { state.events.push(event);return new Promise(resolve => { finish = resolve; }); };
  state.input.value = 'Final unsaved field';state.fire('input');
  let completed = false;
  const flushed = state.window.__hellotestRecorderFlush().then(() => { completed = true; });
  assert.equal(state.events[0].value, 'Final unsaved field');assert.equal(completed, false);
  finish();await flushed;assert.equal(completed, true);assert.equal(state.timers.size, 0);
});

test('private fields carry a capture hint with the stable tag and ID locator', async () => {
  const state = recorder();
  state.input.type = 'password';
  state.input.labels = [{ textContent: 'Sign-in key' }];
  state.input.value = 'fixture-credential';
  state.fire('input'); await state.window.__hellotestRecorderFlush();
  assert.equal(state.events[0].private_input, true);
  assert.equal(state.events[0].locator, 'input#name');

  state.input.type = 'text';
  state.input.getAttribute = name => ({ id: 'field-2', autocomplete: 'section-signin one-time-code' })[name] || '';
  state.input.value = '987654';
  state.fire('input'); await state.window.__hellotestRecorderFlush();
  assert.equal(state.events[1].private_input, true);
});

test('a change event cancels its pending timer and cannot later reorder a recorded click', async () => {
  const state = recorder();state.input.value = 'Customer';state.fire('input');state.fire('change');
  const button = { ...state.input, tagName: 'BUTTON', innerText: 'Save', closest() { return this; } };
  state.fire('click', { target: button });await state.window.__hellotestRecorderFlush();
  assert.deepEqual(state.events.map(event => event.type), ['change', 'click']);assert.equal(state.timers.size, 0);
});

test('blurring a button or unedited field does not invent a fill action', async () => {
  const state = recorder();
  const button = { ...state.input, tagName: 'BUTTON', type: 'submit', value: 'submit-form', innerText: 'Save' };
  state.input.value = 'Existing account';
  state.fire('blur');
  state.fire('input', { target: button });
  state.fire('change', { target: button });
  state.fire('blur', { target: button });
  await state.window.__hellotestRecorderFlush();
  assert.deepEqual(state.events, []);

  state.input.value = 'Edited account';
  state.fire('input');
  state.fire('blur');
  await state.window.__hellotestRecorderFlush();
  assert.deepEqual(state.events.map(event => [event.type, event.value]), [['change', 'Edited account']]);
});

test('stop and action boundaries flush final absolute viewport scroll including a return to zero', async () => {
  const state = recorder();
  state.window.scrollX = 20; state.window.scrollY = 500;
  state.fire('wheel', { isTrusted: true });
  state.fire('scroll', { target: state.document, isTrusted: true });
  state.window.scrollX = 0; state.window.scrollY = 0;
  state.fire('scroll', { target: state.document, isTrusted: true });
  state.fire('keydown', { key: 'Tab' });
  await state.window.__hellotestRecorderFlush();
  assert.deepEqual(state.events.map(event => event.type), ['scroll', 'tab']);
  assert.deepEqual(JSON.parse(state.events[0].value), { x: 0, y: 0, target: 'viewport' });
  assert.equal(state.timers.size, 0);
});

test('nested-container scroll captures its locator and position rather than window coordinates', async () => {
  const state = recorder();
  const panel = { ...state.input, tagName: 'DIV', type: '', scrollLeft: 10, scrollTop: 80, getAttribute: name => name === 'id' ? 'panel' : '' };
  state.fire('wheel', { target: panel, isTrusted: true });
  state.fire('scroll', { target: panel, isTrusted: true });
  await state.window.__hellotestRecorderFlush();
  assert.equal(state.events[0].locator, 'div#panel');
  assert.deepEqual(JSON.parse(state.events[0].value), { x: 10, y: 80, target: 'element' });
});

test('automatic scrolls after a pointer or keyboard action never become extra playback steps', async () => {
  const state = recorder();
  state.window.scrollY = 350;
  state.fire('scroll', { target: state.document, isTrusted: true });
  state.fire('wheel', { isTrusted: true });
  state.window.scrollY = 400;
  state.fire('scroll', { target: state.document, isTrusted: true });
  const unrelated = { ...state.input, scrollTop: 50 };
  state.fire('scroll', { target: unrelated, isTrusted: true });
  state.fire('pointerdown', { isTrusted: true, button: 0, pointerType: 'mouse' });
  state.fire('click');
  state.window.scrollY = 900;
  state.fire('scroll', { target: state.document, isTrusted: true });
  state.fire('keydown', { key: 'Home', ctrlKey: true, isTrusted: true });
  state.window.scrollY = 0;
  state.fire('scroll', { target: state.document, isTrusted: true });
  await state.window.__hellotestRecorderFlush();

  assert.deepEqual(state.events.map(event => event.type), ['scroll', 'click', 'press']);
  assert.deepEqual(JSON.parse(state.events[0].value), { x: 0, y: 400, target: 'viewport' });
  assert.equal(state.events.at(-1).value, 'Control+Home');
});
