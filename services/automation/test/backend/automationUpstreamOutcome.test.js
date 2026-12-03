const assert = require('node:assert/strict');
const test = require('node:test');
const { authoredOutcomeRequirements, assertAuthoredOutcomes } = require('../../backend/lib/upstream/automationUpstreamOutcome');
const { generateUpstreamSectionSource } = require('../../backend/lib/upstream/automationUpstreamSectionSource');
const { inspectExecutablePlan } = require('../../backend/services/automationReadiness.service');

const submit = 'await page.getByRole("button", {name: "Submit", exact: true}).click();';
const button = 'page.getByRole("button", {name: "Save draft", exact: true})';
const email = 'page.getByLabel("Email address", {exact: true})';
const step = {
  id: 'account', step_order: 4, step_type: 'web', action: 'Click Submit',
  expected_result: 'The "Save draft" button is visible and disabled; The Email address field retains @t.email; The final URL equals "https://app.test/profile".'
};
const assertions = [
  `const save = ${button};`,
  'await expect(save).toBeVisible();',
  'await expect(save).toBeDisabled({timeout: 2500});',
  `await expect(${email}).toHaveValue(params["t.email"]);`,
  'await expect(page).toHaveURL("https://app.test/profile");'
].join('\n');

function generate(overrides) {
  return generateUpstreamSectionSource({
    step, emitted: submit, sourceContext: {}, validate: inspectExecutablePlan,
    privateScope: { assertSource() {}, references: {}, availability: {} },
    sourceBindings: { parameterValues: { 't.email': 'qa@app.test', 'r.duplicate_url': 'https://app.test/profile', 'r.duplicate_button_name': 'Save draft' }, secretBindings: {} },
    ...overrides
  });
}

test('the source model receives separate authored checks and only corrects the uncovered source', async () => {
  const prompts = [], progress = [];
  const draft = await generate({ onProgress: async event => progress.push(event), complete: async ({ phase, prompt }) => {
    assert.equal(phase, 'upstream_source');
    const packet = JSON.parse(prompt);
    prompts.push(packet);
    assert.equal(packet.step.expected_result, step.expected_result);
    assert.equal(packet.native_emitted_code, submit);
    if (prompts.length === 1) {
      assert.deepEqual(packet.authored_outcomes.map(outcome => outcome.kind), ['visible', 'disabled', 'exact value', 'exact URL']);
      assert.deepEqual(packet.authored_outcomes[2].expected, { parameter: 't.email' });
      return { automation_code: `${submit}\nawait expect(${button}).toBeVisible();` };
    }
    assert.match(packet.feedback, /toBeDisabled or !toBeEnabled.*Save draft/);
    assert.match(packet.feedback, /toHaveValue.*Email address/);
    assert.match(packet.feedback, /toHaveURL/);
    return { automation_code: `${submit}\n${assertions}` };
  } });
  assert.equal(prompts.length, 2);
  assert.match(draft.automation_code, /toHaveURL\("https:\/\/app\.test\/profile"\)/, 'an incidental binding with the same value cannot change the authored URL');
  assert.match(draft.automation_code, /name: "Save draft"/);
  assert.doesNotMatch(draft.automation_code, /duplicate_url|duplicate_button_name/);
  assert.equal(draft.automation_code.match(/\.click\(/g).length, 1);
  const correction = progress.find(event => event.phase === 'automation.agent.source.correction');
  assert.equal(correction.details.retry_attempt, 2);
  assert.equal(correction.details.retry_scope, 'source_only');
  assert.doesNotMatch(JSON.stringify(correction), /qa@app\.test|https:\/\//);
});

test('wrong subject, weakened route, changed scope and pre-action checks cannot cover a pinned expected outcome', () => {
  const requirements = authoredOutcomeRequirements(step);
  assert.doesNotThrow(() => assertAuthoredOutcomes(`${submit}\n${assertions}`, requirements));
  const badProofs = [
    assertions.replace('expect(save).toBeDisabled', 'expect(page.getByRole("button", {name: "Delete"})).toBeDisabled'),
    assertions.replace('toBeDisabled({timeout: 2500})', 'not.toBeDisabled({timeout: 2500})'),
    assertions.replaceAll(', exact: true', ''),
    assertions.replace('Save draft', 'Save Draft'),
    assertions.replace('params["t.email"]', 'params["r.email"]'),
    assertions.replace('toHaveURL("https://app.test/profile")', 'toHaveURL(/profile/)'),
    assertions.replace('toHaveURL("https://app.test/profile")', 'toHaveURL(params["r.duplicate_url"])'),
    `${assertions}\n${submit}`
  ];
  for (const proposal of badProofs) assert.throws(() => assertAuthoredOutcomes(proposal, requirements), {
    code: 'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE'
  });
  assert.deepEqual(authoredOutcomeRequirements({ expected_result: 'Open items and accounts have the correct state for this scenario.' }), []);
});

test('rich-text paragraphs keep separate manual outcomes and preserve labeled CSS and scoped parameter names', () => {
  const requirements = authoredOutcomeRequirements({ expected_result: '<p>The &quot;Save draft&quot; button is disabled</p><p>The Email address field retains @t.[email;fixture]</p>' });
  assert.deepEqual(requirements.map(({kind}) => kind), ['disabled', 'exact value']);
  assert.deepEqual(requirements[1].expected, { parameter: 't.email;fixture' });
  assert.doesNotThrow(() => assertAuthoredOutcomes('await expect(page.locator(\'[aria-label="Save draft"]\')).toBeDisabled();\nawait expect(page.locator(\'input[name="Email address"]\')).toHaveValue(params["t.email;fixture"]);',requirements));
});

test('quoted and scoped business text requires the exact authored value on the corresponding named field', () => {
  const requirements = authoredOutcomeRequirements({ expected_result: 'The current price is exactly "399"; The cart total equals @r.total; The error message is "Payment pending"' });
  assert.deepEqual(requirements.map(({kind,target}) => ({kind,target})), [
    {kind:'exact text',target:'price'}, {kind:'exact text',target:'cart total'}, {kind:'exact text',target:'error message'}
  ]);
  const source = [submit,
    'await expect(page.getByTestId("price")).toHaveText("399");',
    'await expect(page.locator("#cart-total")).toHaveText(params["r.total"]);',
    'await expect(page.getByRole("alert")).toHaveText("Payment pending");'
  ].join('\n');
  assert.doesNotThrow(() => assertAuthoredOutcomes(source, requirements));
  for (const wrong of [source.replace('"399"','"400"'),source.replace('"price"','"other-price"'),source.replace('toHaveText("399")','toContainText("399")'),source.replace('"r.total"','"t.total"')]) {
    assert.throws(() => assertAuthoredOutcomes(wrong, requirements), { code:'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE' });
  }
});

test('authored outcome overflow reports a context gap instead of dropping the later checks', () => {
  assert.throws(() => authoredOutcomeRequirements({ expected_result: Array.from({length:21},(_,index)=>`The "Action ${index}" button is visible`).join('; ') }), {
    code:'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_LIMIT'
  });
});

test('bounded source correction returns safe requirement-specific failure diagnostics', async () => {
  let attempts = 0;
  await assert.rejects(generate({ complete: async ({ phase }) => {
    assert.equal(phase, 'upstream_source');
    attempts++;
    return { automation_code: `${submit}\nawait expect(${button}).toBeVisible();` };
  } }), error => {
    assert.equal(error.code, 'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE');
    assert.deepEqual(error.validation_errors.map(row => row.path), ['/expected_result/outcome-2', '/expected_result/outcome-3', '/expected_result/outcome-4']);
    assert.doesNotMatch(JSON.stringify(error.validation_errors), /qa@app\.test|https:\/\//);
    return true;
  });
  assert.equal(attempts, 3);
});

test('an ambiguous or vague response prompts a source-only correction and a concrete missing dependency stops the build', async () => {
  const prompts = [];
  await assert.rejects(generate({ complete: async ({phase,prompt}) => {
    assert.equal(phase,'upstream_source');
    const packet=JSON.parse(prompt);prompts.push(packet);
    assert.match(packet.response_contract,/at least one concrete item/);
    if(prompts.length===1)return {automation_code:submit,input_required:{reason:'Need data',required_context:[],required_parameters:[]}};
    assert.match(packet.feedback,/either one executable automation_code string or one input_required response/);
    if(prompts.length===2)return {input_required:{reason:'Need something'}};
    return {input_required:{reason:'The paid account fixture is missing.',required_context:['Paid account fixture'],required_parameters:[]}};
  } }), error => {
    assert.equal(error.code,'AUTOMATION_DEPENDENCY_MISSING');
    assert.deepEqual(error.blocked_steps[0].required_context,['Paid account fixture']);
    return true;
  });
  assert.equal(prompts.length,3);
});
