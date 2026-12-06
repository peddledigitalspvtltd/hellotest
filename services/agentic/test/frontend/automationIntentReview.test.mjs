import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../../platform/frontend/package.json', import.meta.url));
const ts = require('typescript'), React = require('react'), { renderToStaticMarkup } = require('react-dom/server');
function load(path, modules = {}) {
  const exports = {};
  new Function('exports', 'require', ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
  }).outputText)(exports, name => modules[name] || require(name));
  return exports;
}
const results = load('../../frontend/workflows/sprintDraftResults.ts');
const evidence = load('../../frontend/workflows/WorkflowAutomationEvidence.tsx', { './sprintDraftResults': results });
const render = element => renderToStaticMarkup(element);
const { AutomationIntentReview, AutomationVerificationStatus } = evidence;

test('reviewers see matched controls, likely steps, questions and review points in plain language', () => {
  const html = render(React.createElement(AutomationIntentReview, { items: [
    { step_order: 1, mode: 'reconcile', resolution: 'use_equivalent', equivalents: [{ authored_label: 'Username', name: 'Email', role: 'textbox', confidence: 'high', rationale: 'Sign-in identity field.' }] },
    { step_order: 2, mode: 'plan', resolution: 'decompose', substeps: ['Open the create form', 'Tick the View Stories ability'] },
    { step_order: 3, mode: 'reconcile', resolution: 'ask_user', questions: [{ id: 'q1', question: 'Which control starts creation?', options: [{ label: 'Create role', value: 'e4' }, { label: 'Search roles', value: 'e6' }] }] },
    { step_order: 4, mode: 'fidelity', resolution: 'fidelity', gaps: [{ kind: 'authored_action_not_performed', detail: 'No click ticks View Stories.' }] }
  ] }));
  assert.match(html, /Agent decisions \(4\)/);
  assert.match(html, /“Username” matched to the textbox “Email” · high confidence · Sign-in identity field\./);
  assert.match(html, /<ol aria-label="Likely steps"><li>Open the create form<\/li><li>Tick the View Stories ability<\/li><\/ol>/);
  assert.match(html, /Needs your decision[\s\S]*Which control starts creation\?[\s\S]*Create role \/ Search roles/);
  assert.match(html, /Authored action not performed: No click ticks View Stories\./);
  assert.match(html, /<details class="automation-intent-review" open="">/, 'a pending question opens the panel');
});

test('reviewers see which routes the agent explored and which form fields it filled, with no question to answer', () => {
  const review = render(React.createElement(AutomationIntentReview, { items: [
    { step_order: 1, mode: 'reconcile', resolution: 'explore', alternatives: [
      { rank: 1, role: 'button', name: 'Product Management', action: 'expand', rationale: 'Collapsed group that may contain it.' }, { rank: 2, name: 'Test Plan', action: 'open' }] }] }));
  assert.match(review, /Looked for the next control by trying the best-ranked routes/);
  assert.match(review, /<ol aria-label="Ranked routes"><li>Expand button “Product Management”<span class="studio-caption"> · Collapsed group that may contain it\.<\/span><\/li><li>Open “Test Plan”<\/li><\/ol>/);
  assert.doesNotMatch(review, /Needs your decision/);
  const blocked = render(React.createElement(AutomationVerificationStatus, { draft: { verification_status: 'unverified', steps: [], live_validation: { status: 'blocked',
    reason: 'No Sprint control. Tried 2 alternative routes.', stopped_at_step_order: 1, explored_routes: [{ rank: 1, role: 'button', name: 'Product Management', action: 'expand' }, { rank: 2, name: 'Test Plan', action: 'open' }],
    completed_form_fields: ['Sprint name', 'Goal'] } } }));
  assert.match(blocked, /Tried 2 alternative routes before stopping/);
  assert.match(blocked, /Filled the empty form fields “Sprint name”, “Goal” before stopping\./);
  assert.doesNotMatch(blocked, /Needs your decision/);
});

test('nothing renders when the agent had no decision to report', () => {
  assert.equal(render(React.createElement(AutomationIntentReview, { items: [] })), '');
  assert.equal(render(React.createElement(AutomationIntentReview, { items: [{ mode: 'plan', resolution: 'proceed' }] })), '');
});

test('a blocked section shows its question and says an agent-reported difference was not confirmed by a failing check', () => {
  const html = render(React.createElement(AutomationVerificationStatus, { draft: {
    verification_status: 'unverified', steps: [], live_validation: { status: 'blocked', reason: 'The page has Email, not Username.', stopped_at_step_order: 1, model_asserted: true,
      needs_decision: true, questions: [{ id: 'q1', question: 'Is Email the account identity?', options: [{ label: 'Yes', value: 'e16' }] }] } } }));
  assert.match(html, /The page has Email, not Username\./);
  assert.match(html, /Is Email the account identity\?/);
  assert.match(html, /could not be confirmed with a failing browser check/);
});
