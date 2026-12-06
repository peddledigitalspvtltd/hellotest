const test = require('node:test');
const assert = require('node:assert/strict');
const routes = require('../../backend/lib/upstream/automationRouteAlternatives');
const forms = require('../../backend/lib/upstream/automationFormCompletion');

const nav = [
  { ref: 'e1', role: 'link', name: 'Overview' },
  { ref: 'e2', role: 'button', name: 'Product Management', expanded: false, context: [{ role: 'navigation', name: 'Main' }] },
  { ref: 'e3', role: 'button', name: 'Test Plan', expanded: false, context: [{ role: 'navigation', name: 'Main' }] },
  { ref: 'e4', role: 'button', name: 'Settings', expanded: false },
  { ref: 'e5', role: 'link', name: 'Sign out' }, { ref: 'e6', role: 'button', name: 'Delete project' }, { ref: 'e7', role: 'link', name: 'Help' },
  { ref: 'e8', role: 'button', name: 'Locked group', expanded: false, disabled: true }
];
const sprintStep = { action: "Open the selected project's Sprint records/list.", expected_result: "The selected project's Sprint records/list is displayed." };

test('what a section needs is read from its wording, not from the words that describe how to act', () => {
  assert.deepEqual(routes.needTerms({ step: sprintStep }), ['sprint']);
  assert.deepEqual(routes.needTerms({ step: { action: 'Click "Save" and enter @t.name', expected_result: '' }, discrepancy: 'No Iteration tab' }), ['save', 'iteration', 'tab']);
});

test('the best three routes are collapsed groups and navigation, never sign out, delete, help or a disabled control', () => {
  const ranked = routes.rankRoutes({ step: sprintStep, targets: nav });
  assert.deepEqual(ranked.map(route => [route.rank, route.name, route.action]), [[1, 'Product Management', 'expand'], [2, 'Test Plan', 'expand'], [3, 'Settings', 'expand']]);
  assert.ok(ranked.every(route => route.ref && route.rationale && route.source === 'host'));
});

test('a control that names the target, or a synonym of it, outranks a generic group', () => {
  const targets = [...nav, { ref: 'e9', role: 'link', name: 'Iterations' }, { ref: 'e10', role: 'link', name: 'Sprint planning' }];
  assert.deepEqual(routes.rankRoutes({ step: sprintStep, targets }).slice(0, 2).map(route => route.name), ['Sprint planning', 'Iterations']);
  assert.equal(routes.rankRoutes({ step: sprintStep, targets })[0].action, 'open', 'a named control is opened, a group is expanded');
});

test('a route already tried is never offered again and the same route is found again on a later snapshot', () => {
  const tried = new Set([routes.routeKey(nav[1])]);
  assert.deepEqual(routes.rankRoutes({ step: sprintStep, targets: nav, tried }).map(route => route.name), ['Test Plan', 'Settings']);
  const later = [{ ref: 'f1e77', role: 'button', name: 'Test Plan' }];
  assert.equal(routes.locateRoute({ role: 'button', name: 'test  plan' }, later).ref, 'f1e77');
  assert.equal(routes.locateRoute({ role: 'link', name: 'Test Plan' }, later), null);
});

test('model proposals are kept only for observed, safe controls and the host ranking fills the rest up to three', () => {
  const merged = routes.mergeRoutes(
    [{ ref: 'e3', action: 'expand', rationale: 'Plans often hold sprints.' }, { ref: 'e99', rationale: 'not on the page' }, { ref: 'e6' }, { ref: 'e5' }],
    routes.rankRoutes({ step: sprintStep, targets: nav }), { targets: nav });
  assert.deepEqual(merged.map(route => [route.rank, route.name, route.source]), [[1, 'Test Plan', 'model'], [2, 'Product Management', 'host'], [3, 'Settings', 'host']]);
});

test('nothing on the page to open means no routes rather than invented ones', () => {
  assert.deepEqual(routes.rankRoutes({ step: sprintStep, targets: [{ ref: 'e1', role: 'textbox', name: 'Search' }, { ref: 'e2', role: 'link', name: 'Sign out' }] }), []);
});

const dialog = fields => ({ content: [{ type: 'text', text: `### Snapshot\n\`\`\`yaml\n- main [ref=e1]:\n  - dialog "Create sprint" [ref=e2]:\n${fields.map(line => `    ${line}`).join('\n')}\n  - textbox "Page search" [ref=e90]\n\`\`\`` }] });

test('an open form with a disabled control lists its empty fields, required first, and ignores the filled, secret and outside ones', () => {
  const form = forms.unfilledFormFields(dialog([
    '- textbox "Goal" [ref=e3]', '- textbox "Sprint name" [required] [ref=e4]', '- textbox "Start date" [ref=e5]: 2026-12-01',
    '- textbox "API key" [ref=e6]', '- combobox "State" [ref=e7]: Select', '- button "Create sprint" [disabled] [ref=e8]']));
  assert.equal(form.scope, 'dialog');
  assert.deepEqual(form.disabled_controls, ['Create sprint']);
  assert.deepEqual(form.unfilled_fields.map(field => [field.rank, field.name, field.required]), [[1, 'Sprint name', true], [2, 'State', false], [3, 'Goal', false]]);
});

test('an incomplete form is only a blocker while something it guards is disabled', () => {
  assert.equal(forms.unfilledFormFields(dialog(['- textbox "Sprint name" [required] [ref=e4]', '- button "Create sprint" [ref=e8]'])), null);
  assert.equal(forms.unfilledFormFields(dialog(['- textbox "Sprint name" [ref=e4]: Alpha', '- button "Create sprint" [disabled] [ref=e8]'])), null);
  assert.equal(forms.unfilledFormFields({ content: [{ type: 'text', text: 'no snapshot here' }] }), null);
});

test('only wording about a disabled or incomplete form triggers form completion', () => {
  assert.equal(forms.looksLikeIncompleteForm('The Create sprint button is disabled even after entering the dates.'), true);
  assert.equal(forms.looksLikeIncompleteForm('The form requires additional input.'), true);
  assert.equal(forms.looksLikeIncompleteForm('There is no Sprint control on the page.'), false);
});
