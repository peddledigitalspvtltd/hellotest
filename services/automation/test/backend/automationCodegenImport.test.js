const assert = require('node:assert/strict');
const test = require('node:test');
const { compilePlaywrightCodegen: compile } = require('../../backend/lib/recording/automationCodegenImport');
const { createRecordedProgram } = require('../../backend/services/builder/recordedProgram');

test('one Playwright Test recording translates every supported action and assertion in its original order', () => {
  const result = compile(`import { test, expect } from '@playwright/test';
test('Sign in', async ({ page }) => {
  await page.goto('https://app.test/login');
  await page.getByRole('textbox', { name: 'Email' }).fill('test@example.test');
  await page.getByRole('button', { name: 'Continue', exact: true }).click({ modifiers: ['Shift'] });
  await expect(page.getByText('Welcome')).toContainText('Welcome back');
  await expect(page.getByLabel('Remember me')).not.toBeChecked();
  await expect(page.getByTestId('summary')).toBeVisible();
});`);
  assert.equal(result.ready, true);
  assert.equal(result.title, 'Sign in');
  assert.equal(result.start_url, 'https://app.test/login');
  assert.equal(result.operation_count, 6);
  assert.equal(result.action_count, 3);
  assert.equal(result.assertion_count, 3);
  assert.deepEqual(result.sections.map(section => section.source_line), [3,4,5,6,7,8]);
  assert.ok(result.sections.every(section=>section.automation_code.startsWith('// @hellotest-parameter-bindings expressions-v1\n')));
  assert.match(result.sections[1].automation_code, /"name": "Email".*fill\("test@example\.test"\)/);
  assert.doesNotMatch(result.sections[1].automation_code, /exact/);
  assert.match(result.sections[2].automation_code, /"exact": true.*"modifiers": \["Shift"\]/);
  assert.match(result.sections[3].expected_result, /contains text Welcome back/);
  assert.match(result.sections[4].automation_code, /not\.toBeChecked\(/);
  assert.deepEqual(result.repository_candidates.map(candidate => candidate.label), ['Continue button','Test ID summary']);
});

test('same-page navigation, nested frame paths, scoped text filters, option selections and input whitespace survive compilation', () => {
  const result=compile(`import { test as scenario, expect as check } from '@playwright/test';
scenario('Scoped controls', async ({ page: app }) => {
  const fields = app.frameLocator('#outer').locator('#inner').contentFrame();
  const row = fields.getByRole('row').filter({ hasText: /Invoice 45/i });
  await row.getByRole('textbox').fill('  preserve space  ');
  await row.getByLabel('Region').selectOption([{ label: 'East' }, { value: 'west' }]);
  await check(row.getByPlaceholder('Account')).toHaveValue(params['r.account']);
  await app.waitForURL(/\\/orders$/i);
  await check(app).toHaveTitle('Invoices');
});`);
  assert.equal(result.ready, true);
  assert.deepEqual(result.required_parameters, ['r.account']);
  assert.match(result.sections[0].automation_code, /frameLocator\("#outer"\)\.locator\("#inner"\)\.contentFrame\(\).*filter\(\{.*\/Invoice 45\/i.*fill\("  preserve space  "\)/);
  assert.match(result.sections[1].automation_code, /selectOption\(\[\{ "label": "East" \}, \{ "value": "west" \}\]\)/);
  assert.match(result.sections[2].automation_code, /expect\(page.*toHaveValue\(params\["r\.account"\]\)/);
  assert.match(result.sections[3].automation_code, /waitForURL\(\/\\\/orders\$\/i\)/);
});

test('Codegen popup wait and the opening operation replay together exactly once and retain their dependent scope', () => {
  const result=compile(`await page.goto('https://app.test/start');
const page1Promise = page.waitForEvent('popup');
await page.getByRole('link', { name: 'Open receipt' }).click();
const page1 = await page1Promise;
await expect(page1.getByRole('heading')).toHaveText('Receipt');
await page1.getByRole('button', { name: 'Confirm' }).click();
await expect(page.getByText('Review')).toBeVisible();`);
  assert.equal(result.ready, true);
  assert.equal(result.sections.length, 2);
  assert.equal(result.operation_count, 5);
  assert.deepEqual([result.sections[1].source_line,result.sections[1].source_end_line,result.sections[1].operation_count],[2,7,4]);
  assert.match(result.sections[1].automation_code, /const \[popup1\] = await Promise\.all\(\[\s+page\.waitForEvent\("popup"\),\s+page.getByRole/);
  assert.equal((result.sections[1].automation_code.match(/Open receipt/g)||[]).length,1);
  assert.match(result.sections[1].automation_code, /expect\(popup1\.getByRole/);
  assert.match(result.sections[1].automation_code, /expect\(page\.getByText/);
});

test('a closed popup ends its section and stored popup locators cannot be used again', () => {
  const recording = `const popupPromise = page.waitForEvent('popup');
await page.getByRole('link', { name: 'Open receipt' }).click();
const receipt = await popupPromise;
const confirm = receipt.getByRole('button', { name: 'Confirm' });
await confirm.click();
await receipt.close();`;
  const result=compile(`${recording}\nawait page.getByRole('button', { name:'Continue' }).click();`);
  assert.equal(result.ready,true);
  assert.equal(result.sections.length,2);
  assert.deepEqual(result.sections.map(({source_end_line,operation_count})=>[source_end_line,operation_count]),[[6,3],[7,1]]);
  const invalid=compile(`${recording}\nawait confirm.click();`);
  assert.equal(invalid.ready,false);
  assert.equal(invalid.diagnostics[0].line,7);
  assert.match(invalid.diagnostics[0].message,/popup has already closed/);
  assert.deepEqual(invalid.sections,[]);
});

test('relative URL checks use only an authored navigation origin on their own page', () => {
  const result=compile(`await page.goto('https://app.test/start');
await page.waitForURL('/confirm?scope=order');
await expect(page).toHaveURL('/confirm?scope=order');
await page.goto('/receipt');`);
  assert.equal(result.ready,true);
  assert.equal(result.requires_base_url,false);
  assert.match(result.sections[1].automation_code,/waitForURL\("https:\/\/app\.test\/confirm\?scope=order"\)/);
  assert.match(result.sections[2].automation_code,/toHaveURL\("https:\/\/app\.test\/confirm\?scope=order"\)/);
  assert.match(result.sections[3].automation_code,/goto\("https:\/\/app\.test\/receipt"\)/);
  assert.equal(compile(`await page.goto('/start');`).requires_base_url,true);
  const unanchored=compile(`await page.goto('/start');\nawait expect(page).toHaveURL('/confirm');`);
  assert.equal(unanchored.ready,false);
  assert.equal(unanchored.diagnostics[0].line,2);
  assert.match(unanchored.diagnostics[0].message,/before an absolute navigation on this page/);
  const popup=compile(`await page.goto('https://app.test/start');
const receiptPromise=page.waitForEvent('popup');
await page.getByRole('link').click();
const receipt=await receiptPromise;
await expect(receipt).toHaveURL('/confirm');`);
  assert.equal(popup.ready,false);
  assert.equal(popup.diagnostics[0].line,5);
});

test('explicit auto and none scrolling survives only on supported Playwright pointer operations', () => {
  for (const [method, scroll] of [['click','none'],['dblclick','auto'],['hover','none'],['check','auto'],['uncheck','none']]) {
    const result=compile(`await page.locator('#field').${method}({ scroll: '${scroll}' });`);
    assert.equal(result.ready,true);
    assert.ok(result.sections[0].automation_code.includes(`.${method}({ "scroll": "${scroll}" })`));
  }
  for (const invalid of [
    `await page.locator('input').fill('recorded input', { scroll: 'none' });`,
    `await page.locator('input').selectOption('value', { scroll: 'none' });`,
    `await page.locator('input').press('Enter', { scroll: 'none' });`,
    `await page.locator('button').click({ scroll: 'always' });`
  ]) assert.equal(compile(invalid).ready,false);
});

test('unsupported source, unsafe options and raw private values block the whole import with sanitized locations', () => {
  const fixtures=[
    [`await page.locator('#field').fill('sample');\nawait page.evaluate(() => process.env.DONT_RETURN_ME);`, 'UNSUPPORTED_CODEGEN_SOURCE',2,'DONT_RETURN_ME'],
    [`await page.getByLabel('Password').fill('dont-return-this-secret');`, 'CODEGEN_PRIVATE_INPUT',1,'dont-return-this-secret'],
    [`await page.goto('https://test-user:dont-return-this-secret@app.test');`, 'CODEGEN_PRIVATE_INPUT',1,'dont-return-this-secret'],
    [`await page.goto('https://app.test/?access_token=dont-return-this-secret');`, 'CODEGEN_PRIVATE_INPUT',1,'dont-return-this-secret'],
    [`await page.goto('https://app.test/auth/callback?code=dont-return-this-secret&state=test');`, 'CODEGEN_PRIVATE_INPUT',1,'dont-return-this-secret'],
    [`await page.goto('https://app.test/#/callback?code=dont-return-this-secret');`, 'CODEGEN_PRIVATE_INPUT',1,'dont-return-this-secret'],
    [`await expect(page).toHaveURL(/access_token=dont-return-this-secret/);`, 'CODEGEN_PRIVATE_INPUT',1,'dont-return-this-secret'],
    [`await page.locator('#otp_1').press('Shift+Digit4');`, 'CODEGEN_PRIVATE_INPUT',1,'Shift+Digit4'],
    [`await expect(page.getByLabel('Password')).toHaveAttribute('value', 'dont-return-this-secret');`, 'CODEGEN_PRIVATE_INPUT',1,'dont-return-this-secret'],
    [`await page.getByRole('button').click({ force: true });`, 'UNSUPPORTED_CODEGEN_SOURCE',1,'force'],
    [`const receipt = page.waitForEvent('download');\nawait page.locator('button').click();`, 'UNSUPPORTED_CODEGEN_SOURCE',1,'download'],
    [`await page.locator('input').setInputFiles('/dont-return-this-secret/file.txt');`, 'CODEGEN_PRIVATE_INPUT',1,'dont-return-this-secret'],
    [`await expect(page.getByRole('heading')).toMatchAriaSnapshot('- heading "dont-return-this-secret"');`, 'UNSUPPORTED_CODEGEN_SOURCE',1,'dont-return-this-secret'],
    [`import { test } from '@playwright/test'; test('x', async ({ page }) => {await page.toBeVisible();});`, 'UNSUPPORTED_CODEGEN_SOURCE',1,'toBeVisible'],
    [`await page.getByTestId('dont-return-this-secret').click(`,'CODEGEN_SYNTAX',1,'dont-return-this-secret']
  ];
  for(const [source,code,line,secret] of fixtures){
    const result=compile(source);
    assert.equal(result.ready,false,source);
    assert.deepEqual(result.sections,[]);
    assert.equal(result.diagnostics[0].code,code,source);
    assert.equal(result.diagnostics[0].line,line,source);
    assert.ok(!JSON.stringify(result).includes(secret),source);
  }
  const bound=compile(`await page.getByLabel('Password').fill(params['t.password']);\nawait expect(page.getByLabel('Password')).toHaveValue(params['t.password']);`);
  assert.equal(bound.ready,true);
  assert.deepEqual(bound.required_parameters,['t.password']);
  assert.equal(compile(`await page.goto('https://store.test/catalog?code=SKU-42');`).ready,true);
  const key=compile(`await page.getByLabel('Password').press('Enter');`);
  assert.equal(key.ready,true);
  assert.match(key.sections[0].automation_code,/press\("Enter"\)/);
});

test('imports above the persisted plan section limit report the precise cutoff without returning truncated source', () => {
  const result=compile(Array.from({length:101},()=>`await page.getByRole('button').click();`).join('\n'));
  assert.equal(result.ready,false);
  assert.deepEqual(result.sections,[]);
  assert.equal(result.diagnostics[0].line,101);
  assert.match(result.diagnostics[0].message,/100 independently editable sections/);
});

test('capture normalization retains only the verified native Codegen locator provenance', () => {
  const {normalizeCapturedActions} = createRecordedProgram({require,exports:{},normalizeText:value=>typeof value==='string'?value.trim():null,MAX_CAPTURED_ACTIONS:10});
  const locator='getByTestId("submit")';
  const normalized=normalizeCapturedActions([
    {type:'click',locator,locator_origin:'playwright-codegen',locator_verification:'playwright'},
    {type:'click',locator,locator_origin:'playwright-codegen',locator_verification:'capture-dom'},
    {type:'click',locator,locator_origin:'unknown',locator_verification:'playwright'}
  ]);
  assert.deepEqual(normalized.map(action=>action.locator_origin),['playwright-codegen',undefined,undefined]);
  assert.ok(normalized.every(action=>action.locator===locator));
});
