const assert = require('node:assert/strict');
const test = require('node:test');
const { authoredOutcomeRequirements, bindObservedOutcomeAliases, assertAuthoredOutcomes, completeDirectNavigationOutcomes, strengthenScopedButtonAssertions,
  strengthenScopedVisibleTextAssertions, groupedFormContract, groupedFormOutcomes, signInFormIntent,
  observedSignInForm, signInControlSource } = require('../../backend/lib/upstream/automationUpstreamOutcome');
const { nativeDialogAssertionTargets, nativeSnapshotTargets } = require('../../backend/lib/upstream/automationUpstreamNextActions');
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

const dialogSnapshot = (name, extra = '') => ({ content: [{ type: 'text', text: `### Snapshot
- main [ref=f2e1]:
  - button "${name}" [ref=f2e2]
  - dialog "${name}" [ref=f2e3]:
    - button "${name} information" [ref=f2e4]
    - button "Close ${name.toLowerCase()} dialog" [ref=f2e5]
    - button "${name}" [ref=f2e6]
${extra}` }] });

test('saving native role and user dialog sections tightens only the ambiguous final button assertion', async () => {
  for (const name of ['Create role', 'Create user']) {
    const action = `await page.getByRole('button', { name: '${name}' }).click();`;
    const fuzzy = `await expect(page.getByRole('dialog').getByRole('button', { name: '${name}' })).toBeVisible();`;
    const draft = await generate({
      step: { id: 'open-dialog', step_order: 3, action: 'Open the creation dialog', expected_result: 'The dialog shows the creation action.' },
      emitted: `${action}\n${fuzzy}`,
      dialogAssertionTargets: nativeDialogAssertionTargets(dialogSnapshot(name)),
      complete: async ({ phase, prompt }) => {
        assert.equal(phase, 'upstream_source');
        assert.match(JSON.parse(prompt).scoped_button_assertion_contract, /Close and information buttons/);
        return { automation_code: `${action}\n${fuzzy}` };
      }
    });
    assert.equal(draft.automation_code, `// @hellotest-parameter-bindings expressions-v1\n${action}\nawait expect(page.getByRole("dialog", { name: "${name}", exact: true }).getByRole("button", { name: "${name}", exact: true })).toBeVisible();`);
  }
});

test('dialog button evidence leaves explicit fuzzy matching, ambiguous or incomplete scope, and actions as authored', () => {
  const name = 'Create role';
  const snapshot = dialogSnapshot(name);
  const targets = nativeDialogAssertionTargets(snapshot);
  const plain = `expect(page.getByRole('dialog').getByRole('button', { name: '${name}' })).toBeVisible()`;
  const assertion = `await ${plain};`;
  const locator = `page.getByRole('dialog').getByRole('button', { name: '${name}' })`;
  const action = `await ${locator}.click();`;
  const explicitlyFuzzy = assertion.replace(`'${name}'`, `'${name}', exact: false`);
  const regex = assertion.replace(`'${name}'`, '/Create role/');
  for (const input of [action, `${assertion}\n${action}`, explicitlyFuzzy, regex, assertion.replace('toBeVisible()', 'toHaveCount(3)'), assertion.replace('page.', "page.frameLocator('iframe').")]) {
    assert.equal(strengthenScopedButtonAssertions(input, targets), input);
  }
  for (const impossible of [
    dialogSnapshot(name, '    - region "Form" [ref=f2e7]:\n      - group "One" [ref=f2e8]:\n        - group "Two" [ref=f2e9]:\n          - group "Three" [ref=f2e10]:\n            - button "Create role" [ref=f2e11]'),
    dialogSnapshot(name, '  - dialog "Other dialog" [ref=f2e7]'),
    dialogSnapshot(name, '    [20 native page lines omitted; their contents are unknown.]'),
    { ...snapshot, text_truncated: true },
    dialogSnapshot(name, '    - button "Create role" [ref=f2e6]')
  ]) assert.equal(strengthenScopedButtonAssertions(assertion, nativeDialogAssertionTargets(impossible)), assertion);
  assert.equal(strengthenScopedButtonAssertions(assertion, targets.filter(node => !/information|^Close/.test(node.name))), assertion);
});

test('generated application-row label visibility ignores a hidden editor copy without broadening its exact region', async () => {
  const action = 'await page.getByRole("button", {name: "Add application", exact: true}).click();';
  const scope = 'page.getByRole("dialog", {name: "Create Project", exact: true}).getByRole("region", {name: "Applications", exact: true})';
  const text = 'applications.getByText("Web", {exact: true})';
  const source = `${action}\nconst applications = ${scope};\nconst platform = ${text};\nawait expect(platform).toBeVisible({timeout: 4000});`;
  const draft = await generate({
    step: {id: 'application-row', step_order: 7, action: 'Click the "Add application" button', expected_result: 'The Applications region shows Web.'},
    emitted: action,
    complete: async ({phase}) => {
      assert.equal(phase, 'upstream_source');
      return {automation_code: source};
    }
  });
  assert.equal(draft.automation_code, `// @hellotest-parameter-bindings expressions-v1\n${source.replace('expect(platform)', 'expect(platform.filter({ visible: true }))')}`);
  assert.equal(strengthenScopedVisibleTextAssertions(draft.automation_code), draft.automation_code);
});

test('visibility narrowing preserves dynamic exact text and skips negative, indexed, fuzzy, unscoped, and mutating uses', () => {
  const region = 'page.getByRole("region", {name:"Applications",exact:true})';
  const text = `${region}.getByText(params["t.platform"],{exact:true})`;
  const trueCheck = `await expect(${text}).toBeVisible();`;
  assert.equal(strengthenScopedVisibleTextAssertions(trueCheck), trueCheck.replace(')).toBeVisible', ').filter({ visible: true })).toBeVisible'));
  for (const source of [
    `await expect(${text}).not.toBeVisible();`, `await expect(${text}).toHaveCount(1);`,
    `await expect(${text}.first()).toBeVisible();`, `await ${text}.click();`,
    trueCheck.replace('{exact:true}', '{exact:false}'), trueCheck.replace('params["t.platform"]', '/Web/'),
    trueCheck.replace(region, 'page'), trueCheck.replace('exact:true}).getByText', 'exact:false}).getByText')
  ]) assert.equal(strengthenScopedVisibleTextAssertions(source), source);
});

test('grouped input proof refuses additional authored work and differing values', () => {
  const selection = { target: 'Privacy', expected: { literal: 'Private' } };
  const action = 'Complete project details: enter Title=@t.[name, fixture]; enter Summary=@t.details; retain Privacy Private';
  const expectedResult = 'The Title field shows @t.[name, fixture], Summary shows @t.details, and Privacy indicates Private';
  assert.deepEqual(groupedFormOutcomes({action, expected_result: expectedResult}, selection), [
    {target: 'Title', expected: {parameter: 't.name, fixture'}}, {target: 'Summary', expected: {parameter: 't.details'}}
  ]);
  for (const pending of [
    {action: `${action}; click Save`, expected_result: expectedResult},
    {action, expected_result: `${expectedResult}; the notification is visible`},
    {action, expected_result: expectedResult.replace('@t.details', '@t.other')},
    {action, expected_result: expectedResult.replace('Privacy indicates Private', 'Privacy indicates Public')}
  ]) assert.equal(groupedFormOutcomes(pending, selection), null);
});

test('the Project form contract preserves the Web application row and retained platform independently of confirmed field values', () => {
  const selected = { target: 'Project type', expected: { literal: 'Private — only you' } };
  const project = {
    action: 'Complete the creation form: set Project name to @t.project_name, Project description to @t.project_description, and in the application editor set App Name to @t.app_name (retain platform Web).',
    expected_result: 'The form shows Project name=@t.project_name, Project description=@t.project_description, and App Name=@t.app_name on the Web application row; project type remains "Private — only you".'
  };
  const fields = [
    { target: 'Project name', expected: { parameter: 't.project_name' } },
    { target: 'Project description', expected: { parameter: 't.project_description' } },
    { target: 'App Name', expected: { parameter: 't.app_name' } }
  ];
  assert.deepEqual(groupedFormContract(project, selected), {
    fields,
    outstanding: [
      { kind: 'outcome_scope', target: 'App Name', scope: 'Web application row' },
      { kind: 'action_scope', target: 'App Name', scope: 'application editor' },
      { kind: 'retained_state', instruction: 'retain platform Web' }
    ]
  });
  assert.equal(groupedFormOutcomes(project, selected), null);

  const plain = {
    action: project.action.replace('in the application editor ', '').replace(' (retain platform Web)', ''),
    expected_result: project.expected_result.replace(' on the Web application row', '')
  };
  assert.deepEqual(groupedFormOutcomes(plain, selected), fields);
  for (const other of [
    { ...plain, action: plain.action.replace('@t.app_name', '@t.unrelated') },
    { ...plain, action: plain.action.replace('and set App Name', 'and only if required set App Name') },
    { ...plain, action: plain.action.replace('and set App Name', 'then set App Name') },
    { ...plain, action: plain.action + ' Click Save.' },
    { ...plain, expected_result: plain.expected_result + ' The form closes.' }
  ]) assert.equal(groupedFormContract(other, selected), null);
});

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

test('source authoring receives the still-unproved grouped form scope', async () => {
  const selectedLabel = { target: 'Privacy', expected: { literal: 'Private' }, required_matchers: ['toHaveText'] };
  const scopedStep = {
    ...step,
    action: 'Set Title to @t.title, and in the application editor set Name to @t.name (retain platform Web).',
    expected_result: 'The form shows Title=@t.title, and Name=@t.name on the Web application row; privacy remains Private.'
  };
  const confirmation = new Error('source prompt collected');
  await assert.rejects(generate({ step: scopedStep, selectedLabel, complete: async ({ prompt }) => {
    const packet = JSON.parse(prompt);
    assert.deepEqual(packet.authored_form_scope.requirements, [
      { kind: 'outcome_scope', target: 'Name', scope: 'Web application row' },
      { kind: 'action_scope', target: 'Name', scope: 'application editor' },
      { kind: 'retained_state', instruction: 'retain platform Web' }
    ]);
    assert.match(packet.authored_form_scope.instruction, /same row/);
    throw confirmation;
  } }), error => error === confirmation);
});

const signInEntry = {
  ...step,
  action:'Open the HelloTest application sign-in page',
  expected_result:'The sign-in form is displayed with Username and Password inputs and a way to submit credentials'
};
const signInCredentials = {
  ...step,
  action:'Enter credentials on the sign-in form: Username=@r.username and Password=@r.password',
  expected_result:'The Username field shows @r.username and the Password field is populated'
};
const signInInventory = `- main [ref=e1]:
  - generic [ref=e2]:
    - generic [ref=e3]:
      - textbox "Email" [ref=e4]
    - generic [ref=e5]:
      - textbox "Password" [ref=e6]
    - button "Sign in to HelloTest" [ref=e7]`;
const authTargets = text=>nativeSnapshotTargets({content:[{type:'text',text:`### Snapshot\n${text}`}]},{options:true,states:true});

test('functional sign-in synonyms need one corroborated form and keep explicit labels and authorized data exact',()=>{
  const fields=authTargets(signInInventory);
  assert.deepEqual(signInFormIntent(signInEntry),{mode:'open',identity:'Username',password:'Password'});
  assert.equal(observedSignInForm(signInEntry,[]),null);
  const entry=observedSignInForm(signInEntry,fields);
  assert.equal(entry.controls.identity.name,'Email');
  assert.equal(entry.controls.submit.name,'Sign in to HelloTest');
  assert.equal(entry.outcomes.length,3);
  const credentials=observedSignInForm(signInCredentials,fields);
  assert.deepEqual(credentials.bindings.map(({name,parameter})=>({name,parameter})),[
    {name:'Email',parameter:'r.username'},{name:'Password',parameter:'r.password'}
  ]);
  const checks=credentials.outcomes.map(signInControlSource).join('\n');
  assert.match(checks,/name: "Email", exact: true.*toHaveValue\(params\["r.username"\]\)/);
  assert.match(checks,/name: "Password", exact: true.*not.toHaveValue\(""\)/);
  assert.doesNotThrow(()=>assertAuthoredOutcomes(checks,credentials.outcomes));
  assert.throws(()=>assertAuthoredOutcomes(checks.replace('params["r.username"]','params["r.other"]'),credentials.outcomes),
    {code:'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE'});
  assert.equal(signInFormIntent({...signInEntry,expected_result:signInEntry.expected_result.replace('Username','"Username"')}),null);
  assert.equal(signInFormIntent({...signInEntry,action:'Open the user registration page'}),null);
  assert.equal(signInFormIntent({...signInCredentials,expected_result:signInCredentials.expected_result.replace('@r.username','@r.other')}),null);
  const bothIdentities=authTargets(signInInventory+'\n    - textbox "Username" [ref=e8]');
  assert.equal(observedSignInForm(signInEntry,bothIdentities)?.controls.identity.name,'Username');
  assert.equal(observedSignInForm(signInEntry,authTargets(signInInventory+'\n    - textbox "Email address" [ref=e8]')),null);
  assert.equal(observedSignInForm(signInEntry,authTargets(signInInventory.replace('textbox "Password" [ref=e6]','textbox "Password" [disabled] [ref=e6]'))),null);
  assert.ok(observedSignInForm(signInEntry,authTargets(signInInventory.replace('button "Sign in to HelloTest" [ref=e7]','button "Sign in to HelloTest" [disabled] [ref=e7]'))));
  assert.equal(observedSignInForm(signInEntry,authTargets(`- main [ref=e1]:
  - form "One" [ref=e2]:
    - textbox "Email" [ref=e4]
  - form "Two" [ref=e5]:
    - textbox "Password" [ref=e6]
    - button "Sign in to HelloTest" [ref=e7]`)),null);
  assert.equal(observedSignInForm(signInEntry,authTargets(`- main [ref=e1]:
  - generic [ref=e2]:
    - textbox "Email" [ref=e4]
  - generic [ref=e5]:
    - textbox "Password" [ref=e6]
    - button "Sign in to HelloTest" [ref=e7]`)),null);
});

test('source authoring recovers an incorrect functional sign-in alias and adds exact observed assertions',async()=>{
  const observed=observedSignInForm(signInEntry,authTargets(signInInventory));
  const emitted='await page.goto("https://app.test/login");';
  const prompts=[];
  const draft=await generate({step:signInEntry,emitted,sourceOutcomes:observed.outcomes,complete:async ({prompt})=>{
    const packet=JSON.parse(prompt);
    prompts.push(packet);
    assert.match(packet.sign_in_control_assertions.source.join('\n'),/name: "Email", exact: true/);
    if(prompts.length===1)return {automation_code:emitted+'\nawait expect(page.getByRole("textbox",{name:"Username",exact:true})).toBeVisible();'};
    assert.match(packet.feedback,/exact native role and accessible-name locators/);
    return {automation_code:emitted};
  }});
  assert.equal(prompts.length,2);
  assert.doesNotMatch(draft.automation_code,/Username/);
  assert.doesNotThrow(()=>assertAuthoredOutcomes(draft.automation_code,observed.outcomes));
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

test('an unquoted control can use a unique full observed label but still needs the exact role selector',()=>{
 const original=authoredOutcomeRequirements({expected_result:'The Sign in control is enabled.'});
 const observed={ref:'f2e182',role:'button',name:'Sign in to HelloTest',context:[]};
 const aliases=bindObservedOutcomeAliases(original,[observed,{ref:'f2e185',role:'button',name:'Forgot password?',context:[]}]);
 assert.deepEqual([aliases[0].authored_target,aliases[0].target,aliases[0].observed_role],['Sign in','Sign in to HelloTest','button']);
 const exact='await expect(page.getByRole("button", {name:"Sign in to HelloTest",exact:true})).toBeEnabled();';
 assert.doesNotThrow(()=>assertAuthoredOutcomes(exact,aliases));
 for(const invalid of [
  exact.replace(',exact:true',''),
  exact.replace('"button"','"link"'),
  'await expect(page.getByText("Sign in to HelloTest",{exact:true})).toBeEnabled();',
  'await expect(page.locator("[aria-label=\'Sign in to HelloTest\']")).toBeEnabled();',
  exact.replace('page.getByRole','page.frameLocator("#not-observed").getByRole')
 ])assert.throws(()=>assertAuthoredOutcomes(invalid,aliases),/getByRole\("button", \{ name: "Sign in to HelloTest", exact: true \}\)/);
 const quoted=authoredOutcomeRequirements({expected_result:'The "Sign in" control is enabled.'});
 assert.deepEqual(bindObservedOutcomeAliases(quoted,[observed]),quoted);
 assert.deepEqual(bindObservedOutcomeAliases(original,[{...observed,in_frame:true}]),original);
 assert.deepEqual(bindObservedOutcomeAliases(original,[{...observed,name:'Resign in to HelloTest'}]),original);
 assert.deepEqual(bindObservedOutcomeAliases(original,[{...observed,name:'Sign inside HelloTest'}]),original);
 assert.deepEqual(bindObservedOutcomeAliases(original,[observed,{...observed,ref:'f2e200',name:'Sign in with Google'}]),original);
 assert.deepEqual(bindObservedOutcomeAliases(original,[observed,{...observed,ref:'f2e200'}]),original);
});

test('rich-text paragraphs keep separate manual outcomes and preserve labeled CSS and scoped parameter names', () => {
  const requirements = authoredOutcomeRequirements({ expected_result: '<p>The &quot;Save draft&quot; button is disabled</p><p>The Email address field retains @t.[email;fixture]</p>' });
  assert.deepEqual(requirements.map(({kind}) => kind), ['disabled', 'exact value']);
  assert.deepEqual(requirements[1].expected, { parameter: 't.email;fixture' });
  assert.doesNotThrow(() => assertAuthoredOutcomes('await expect(page.locator(\'[aria-label="Save draft"]\')).toBeDisabled();\nawait expect(page.locator(\'input[name="Email address"]\')).toHaveValue(params["t.email;fixture"]);',requirements));
});

test('a redirect and each named protected region, heading and dialog require independent checks', () => {
  const requirements = authoredOutcomeRequirements({ expected_result: [
    'The final URL equals "https://app.test/login".',
    'The "Users" region is not shown.',
    'The "Roles" region is not displayed.',
    'The "Project Overview" heading is hidden.',
    'The "User details" dialog must not be displayed.'
  ].join(' ') });
  assert.deepEqual(requirements.map(({kind,control,target}) => [kind,control,target]), [
    ['exact URL',undefined,undefined], ['hidden','region','Users'], ['hidden','region','Roles'],
    ['hidden','heading','Project Overview'], ['hidden','dialog','User details']
  ]);
  const redirect = 'await expect(page).toHaveURL("https://app.test/login");';
  const users = 'await expect(page.getByRole("region", {name: "Users", exact: true})).toHaveCount(0, {timeout: 2500});';
  const roles = 'await expect(page.getByRole("region", {name: "Roles", exact: true})).toBeHidden();';
  const project = 'await expect(page.getByRole("heading", {name: "Project Overview", exact: true})).not.toBeVisible();';
  const dialog = 'await expect(page.getByRole("dialog", {name: "User details", exact: true})).toHaveCount(0);';
  const proof = [submit, redirect, users, roles, project, dialog].join('\n');
  assert.doesNotThrow(() => assertAuthoredOutcomes(proof, requirements));
  for (const invalid of [
    [submit, redirect].join('\n'),
    proof.replace(users, users.replace('"Users"','"Account"')),
    proof.replace(users, users.replace('"region"','"link"')),
    proof.replace(users, users.replace(', exact: true','')),
    proof.replace(users, users.replace('toHaveCount(0','toHaveCount(1')),
    proof.replace(users, users.replace('toHaveCount(0','toHaveCount("0"')),
    proof.replace(users, users.replace('.toHaveCount(0','.not.toHaveCount(0')),
    proof.replace(project, project.replace('exact: true','exact: true, level: 3')),
    proof.replace(project, project.replace('page.getByRole','page.getByTestId("footer").getByRole')),
    proof.replace(roles, 'await expect(page.getByText("Roles", {exact: true})).toBeHidden();'),
    `${proof}\n${submit}\n${redirect}`
  ]) assert.throws(() => assertAuthoredOutcomes(invalid, requirements), { code:'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE' });
  assert.deepEqual(authoredOutcomeRequirements({ expected_result: 'Protected content is not displayed.' }), []);
});

const signedOut = {
  id: 'signed-out-projects', step_order: 1, step_type: 'web',
  action: 'Open http://localhost:8080/projects in a fresh signed-out browser session.',
  expected_result: 'The URL equals http://localhost:8080/login; The "Welcome back" heading is visible; The "Sign in to HelloTest" button is visible; The "Project Overview" heading is not visible for /projects.'
};
const signedOutEntry = 'await page.goto("http://localhost:8080/");';
const signedOutNavigation = 'await page.goto("http://localhost:8080/projects");';
const signedOutRedirect = 'await expect(page).toHaveURL("http://localhost:8080/login");';
const signedOutProof = [
  "await page.waitForURL('http://localhost:8080/login', {waitUntil: 'commit'});",
  signedOutRedirect,
  'await expect(page.getByRole("heading", {name: "Welcome back", exact: true})).toBeVisible();',
  'await expect(page.getByRole("button", {name: "Sign in to HelloTest", exact: true})).toBeVisible();',
  'await expect(page.getByRole("heading", {name: "Project Overview", exact: true})).toBeHidden();'
].join('\n');

test('a start-page login cannot satisfy the authored protected-route navigation', async () => {
  const wrong = "await page.goto('http://localhost:8080/', {waitUntil: 'commit', timeout: 3500});";
  const visited = 'await page.goto("http://localhost:8080/projects", {waitUntil: \'commit\', timeout: 3500});';
  const validated = [];
  const draft = await generate({ step:signedOut, startUrl:'http://localhost:8080', emitted:signedOutEntry, interactive:false,
    sourceBindings:{parameterValues:{'r.incidental_route':'http://localhost:8080/projects'},secretBindings:{}},
    validate(steps) { validated.push(steps[0].automation_code); return inspectExecutablePlan(steps); },
    complete:async()=>({automation_code:`${wrong}\n${signedOutProof}`})
  });
  assert.ok(draft.automation_code.includes(`${visited}\n${signedOutProof}`));
  assert.equal(validated[0], draft.automation_code);
  assert.doesNotMatch(draft.automation_code, /r\.incidental_route|goto\('http:\/\/localhost:8080\/'/);
});

test('explicit preview destinations reject uncertain navigation and side effects despite complete login assertions', async () => {
  for (const action of [
    '',
    'await page.goto("https://outside.test/projects");',
    'await page.goto("/projects");',
    'await page.goto(params["r.url"]);',
    'const origin = "http://localhost:8080/"; await page.goto(origin);',
    `${signedOutEntry}\nawait page.goto("http://localhost:8080/people");`,
    `${signedOutNavigation}\n${signedOutEntry}`,
    `${signedOutNavigation}\n${submit}`,
    `${signedOutEntry}\nawait page.waitForURL(async () => { await page.goto("https://outside.test/"); return true; });`,
    `${signedOutEntry}\nawait expect(page.frameLocator("iframe").getByText("Notice", {exact: true})).toBeVisible();`
  ]) await assert.rejects(generate({step:signedOut,startUrl:'http://localhost:8080',emitted:signedOutEntry,interactive:false,
    complete:async()=>({automation_code:`${action}\n${signedOutProof}`})}), {
    code:'AUTOMATION_UPSTREAM_AUTHORED_NAVIGATION_SOURCE_INCOMPLETE'
  });
  await assert.rejects(generate({step:signedOut,startUrl:'https://outside.test/',emitted:signedOutEntry,interactive:false,
    complete:async()=>assert.fail('the model cannot override the reviewed origin')}), {code:'AUTOMATION_UPSTREAM_NAVIGATION_DENIED'});
});

test('the correct preview destination keeps legitimate nested assertions and interactive evidence stays authoritative', async () => {
  const nested = 'await expect(page.frameLocator("iframe").getByText("Notice", {exact: true})).toBeVisible();';
  const preview = await generate({step:signedOut,startUrl:'http://localhost:8080',emitted:signedOutEntry,interactive:false,
    complete:async()=>({automation_code:`${signedOutNavigation}\n${signedOutProof}\n${nested}`})});
  assert.ok(preview.automation_code.includes(`${signedOutNavigation}\n${signedOutProof}\n${nested}`));
  await assert.rejects(generate({step:signedOut,startUrl:'http://localhost:8080',emitted:signedOutEntry,interactive:true,
    complete:async()=>({automation_code:`${signedOutEntry}\n${signedOutProof}`})}), {
    code:'AUTOMATION_UPSTREAM_AUTHORED_NAVIGATION_SOURCE_INCOMPLETE'
  });
  const actualNavigation = `${signedOutEntry}\n${signedOutNavigation}`;
  const interactive = await generate({step:signedOut,startUrl:'http://localhost:8080',emitted:actualNavigation,interactive:true,
    complete:async()=>({automation_code:`${actualNavigation}\n${signedOutProof}`})});
  assert.ok(interactive.automation_code.includes(`${actualNavigation}\n${signedOutProof}`));
});

test('read-only direct signed-out navigation completes exact post-redirect checks while preserving valid generated assertions', async () => {
  const heading = 'await expect(page.getByRole("heading", {name: "Welcome back", exact: true})).toBeVisible({timeout: 2000});';
  const proposal = [signedOutEntry, signedOutNavigation, signedOutRedirect, heading].join('\n');
  const requests = [], validated = [];
  const draft = await generate({ step:signedOut, emitted:signedOutEntry, interactive:false,
    validate(steps) { validated.push(steps[0].automation_code); return inspectExecutablePlan(steps); },
    complete:async ({phase,prompt}) => {
      requests.push(phase);
      assert.deepEqual(JSON.parse(prompt).authored_outcomes.map(({kind,target}) => [kind,target]), [
        ['exact URL',undefined], ['visible','Welcome back'], ['visible','Sign in to HelloTest'], ['hidden','Project Overview']
      ]);
      return {automation_code:proposal};
    }
  });
  assert.deepEqual(requests, ['upstream_source']);
  assert.equal(validated[0], draft.automation_code);
  assert.ok(draft.automation_code.includes(proposal));
  assert.equal(draft.automation_code.match(/Welcome back/g).length, 1);
  assert.match(draft.automation_code, /getByRole\("button", \{name: "Sign in to HelloTest", exact: true\}\)\)\.toBeVisible\(\)/);
  assert.match(draft.automation_code, /getByRole\("heading", \{name: "Project Overview", exact: true\}\)\)\.toBeHidden\(\)/);
});

test('direct-navigation completion avoids contradictory and ambiguous targets, changed actions, frames, tabs and groups', async () => {
  const requirements = authoredOutcomeRequirements(signedOut);
  const proposal = [signedOutNavigation, signedOutRedirect].join('\n');
  assert.match(completeDirectNavigationOutcomes(proposal, signedOut, requirements), /Welcome back.*toBeVisible/);
  assert.equal(authoredOutcomeRequirements({...signedOut,action:signedOut.action.replace('/projects','/people')}).length,3);
  const contextual = {...signedOut,expected_result:'The Welcome back heading is visible; The "Email" input is visible; The "Welcome back" heading inside the Sign-in dialog is visible.'};
  assert.equal(completeDirectNavigationOutcomes(proposal, contextual, authoredOutcomeRequirements(contextual)),proposal);
  const contradictory = `${proposal}\nawait expect(page.getByRole("heading", {name: "Welcome"})).toHaveCount(0);`;
  assert.doesNotMatch(completeDirectNavigationOutcomes(contradictory,signedOut,requirements), /Welcome back.*toBeVisible/);
  const conflictedStep = {...signedOut, expected_result:signedOut.expected_result+' The "Welcome back" heading is hidden.'};
  assert.doesNotMatch(completeDirectNavigationOutcomes(proposal,conflictedStep,authoredOutcomeRequirements(conflictedStep)), /Welcome back.*toBe/);
  for(const guarded of [
    proposal.replace('/projects', '/people'),
    proposal.replace('localhost:8080/projects', 'another.test/projects'),
    proposal.replace(signedOutNavigation, 'await page.goto(params["r.url"]);'),
    `${signedOutEntry}\n${proposal}`,
    `${proposal}\n${submit}`,
    `${proposal}\nawait web.switchTab({index: 1});`,
    `${proposal}\nawait expect(page.frameLocator("#frame").getByText("Noise")).toBeVisible();`,
    `${proposal}\nawait expect(page.getByRole("group", {name: "Account", exact: true})).toBeVisible();`
  ]) assert.equal(completeDirectNavigationOutcomes(guarded,signedOut,requirements),guarded);
  await assert.rejects(generate({step:signedOut,emitted:signedOutNavigation,interactive:true,complete:async()=>({automation_code:proposal})}), {
    code:'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE'
  });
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
