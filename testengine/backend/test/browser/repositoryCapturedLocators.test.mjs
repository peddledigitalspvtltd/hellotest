import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { chromium } from 'playwright';
import { recorderInitScript as recorderInit } from '../../dist/lib/recorder.js';
import { countCapturedLocatorMatches, normalizeCapturedCodegenLocator, validateInspectionLocatorCandidates } from '../../dist/lib/inspectionLocatorCandidates.js';
import { portableCodegenLocator } from '../../dist/lib/recorderCodegenLocator.js';
import { resolveRepositoryLocator } from '../../dist/lib/repositoryLocator.js';
const require=createRequire(import.meta.url),ts=require('typescript');
const source=await readFile(new URL('../../src/lib/recorder.ts',import.meta.url),'utf8');
const declaration=source.slice(source.indexOf('const installInspectDocument ='),source.indexOf('const repositoryInspectModes'));
const module={exports:{}};
vm.runInNewContext(ts.transpileModule(declaration+'\nexports.installInspectMode=page => installInspectDocument(page.mainFrame(), randomUUID());',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports:module.exports,randomUUID});

test('captured locators identify only the clicked field using actual Playwright semantics, including password and duplicate contracts',async t=>{
  const browser=await chromium.launch({headless:true});t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.setContent('<form><label for="password">Password</label><input id="password" type="password" data-test="duplicate"><input id="other" data-test="duplicate"><div id="card" role="group" aria-label="Account"><input aria-label="Nested input"></div></form>');
  await page.evaluate(recorderInit);
  const inspect=async selector=>{
    await module.exports.installInspectMode(page);
    // Install a deliberately unsuitable recorder heuristic. Inspection must
    // capture the selected node rather than redirecting it to a descendant.
    await page.evaluate(()=>{window.__hellotestRecorderLocatorFor=()=> 'getByTestId("duplicate")';});
    await page.locator(selector).click();
    const field=await page.evaluate(()=>window.__hellotestInspectSelections.at(-1));
    const candidates=await validateInspectionLocatorCandidates(page,field.locator_candidates,field.selection_token);
    assert.ok(candidates.length);
    for(const candidate of candidates)assert.equal(candidate.matchCount,await resolveRepositoryLocator(page,candidate.locator).count());
    const primary=resolveRepositoryLocator(page,candidates[0].locator);
    assert.equal(await primary.count(),1);assert.equal(await primary.getAttribute('id'),selector.slice(1));
    const withWrongTarget=await validateInspectionLocatorCandidates(page,[...field.locator_candidates,{locator:'#other',confidenceScore:1,matchCount:1,warning:null,recommended:true}],field.selection_token);
    assert.ok(!withWrongTarget.some(row=>row.locator==='#other'),'a unique locator for a different field cannot become a fallback');
    return candidates;
  };
  const password=await inspect('#password');
  assert.ok(!password.some(row=>row.locator.startsWith('getByTestId')),'data-test is not data-testid');
  assert.equal(password.find(row=>row.locator==='[data-test="duplicate"]').matchCount,2);
  const group=await inspect('#card');assert.equal(group[0].locator,'div#card');
});

test('recorder selectors survive hidden label decorations and choose the actual field among repeated controls', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(
    '<label id="email-label" for=":r0:"><span>Email</span><span aria-hidden="true"> *</span></label>'
    + '<input id=":r0:" type="email" aria-labelledby="email-label">'
    + '<label>Password<input id="headlessui-input-1" type="password" autocomplete="current-password"></label>'
    + '<input id="search" data-qa="search-field">'
    + '<input data-qa="search-without-id">'
    + '<section data-cy="shipping"><label>City<input name="city" data-test="city"></label></section>'
    + '<section data-cy="billing"><label>City<input name="city" data-test="city"></label></section>'
    + '<fieldset aria-label="Shipping preferences"><label for=":r4:">Region</label><div><input id=":r4:"></div></fieldset>'
    + '<fieldset aria-label="Billing preferences"><label for=":r5:">Region</label><div><input id=":r5:"></div></fieldset>'
    + '<div id="widget"></div>'
    + '<div data-test="clickable-wrapper"><input aria-label="Nested field"></div>'
  );
  await page.locator('#widget').evaluate(node => { node.attachShadow({ mode: 'open' }).innerHTML = '<button id="widget-open">Open</button>'; });
  await page.evaluate(recorderInit);
  const observe = selector => page.locator(selector).evaluate(element => window.__hellotestRecorderLocatorFor(element));
  const inspect = async selector => {
    await module.exports.installInspectMode(page);
    await page.locator(selector).click();
    const field = await page.evaluate(() => window.__hellotestInspectSelections.at(-1));
    const candidates = await validateInspectionLocatorCandidates(page, field.locator_candidates, field.selection_token);
    await page.evaluate(() => window.__hellotestInspectCleanup());
    return candidates;
  };

  const email = await observe('input[type=email]');
  assert.equal(email, 'getByRole("textbox", { name: "Email", exact: true })');
  assert.equal((await inspect('input[type=email]'))[0].locator, email);
  await page.locator('#email-label [aria-hidden]').evaluate(node => { node.textContent = ' required'; });
  await resolveRepositoryLocator(page, email).fill('recorder@example.test');
  assert.equal(await page.locator('input[type=email]').inputValue(), 'recorder@example.test');

  const password = await observe('input[type=password]');
  assert.equal(password, 'getByLabel("Password", { exact: true })');
  await page.locator('input[type=password]').evaluate(node => { node.id = 'headlessui-input-77'; });
  await resolveRepositoryLocator(page, password).fill('fixture-password');
  assert.equal(await page.locator('input[type=password]').inputValue(), 'fixture-password');

  const search = await observe('#search');
  assert.equal(search, 'input#search');
  assert.equal(await observe('[data-qa="search-without-id"]'), '[data-qa="search-without-id"]');
  assert.equal(await resolveRepositoryLocator(page, search).getAttribute('id'), 'search');

  const city = await observe('[data-cy=billing] input');
  assert.equal(city, '[data-cy="billing"] [data-test="city"]');
  assert.equal((await inspect('[data-cy=billing] input'))[0].locator, city);
  await page.locator('[data-cy=shipping]').evaluate(section => section.before(section.cloneNode(true)));
  await resolveRepositoryLocator(page, city).fill('Dallas');
  assert.equal(await page.locator('[data-cy=billing] input').inputValue(), 'Dallas');

  const region = await observe('fieldset[aria-label="Billing preferences"] input');
  assert.match(region, /^locator\(.+\)\.getByRole\("textbox", \{ name: "Region", exact: true \}\)$/);
  assert.equal((await inspect('fieldset[aria-label="Billing preferences"] input'))[0].locator, region);

  const wrapper = await observe('[data-test=clickable-wrapper]');
  assert.equal(wrapper, '[data-test="clickable-wrapper"]');
  assert.equal(await resolveRepositoryLocator(page, wrapper).evaluate(node => node.tagName), 'DIV');
  const shadowButton = 'button#widget-open';
  assert.equal(await observe('#widget-open'), shadowButton);
  assert.equal((await inspect('#widget-open'))[0].locator, shadowButton);
});

test('recording chooses durable local scope for repeated clicks and skips library-generated IDs', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(
    '<form name="shipping"><button type="button"><span>Edit</span></button></form>'
    + '<form name="billing"><button type="button"><span>Edit</span></button></form>'
    + '<label for="mat-input-102">Search filter</label><input id="mat-input-102">'
    + '<input type="submit" value="Confirm payment">'
    + '<div aria-hidden="true"><button>Apply filters</button></div><button>Apply filters</button>'
    + '<input name="postcode" autocomplete="shipping postal-code"><input name="postcode" autocomplete="billing postal-code">'
    + '<div tabindex="0" title="Show details"></div>'
    + '<span tabindex="0">Review &quot;order&quot;</span>'
    + '<a href="/help/start">Learn more</a><a href="/help/details">Learn more</a>'
    + '<div data-test-id="preferences">Preferences</div>'
    + '<div role="textbox" contenteditable="true">editable fixture content</div>'
  );
  await page.evaluate(recorderInit);
  const observe = selector => page.locator(selector).evaluate(element => window.__hellotestRecorderLocatorFor(element));
  const verify = async (selector, expected) => {
    const source = await observe(selector);
    assert.equal(source, expected);
    const observed = resolveRepositoryLocator(page, source);
    assert.equal(await observed.count(), 1);
    const target = await page.locator(selector).elementHandle();
    assert.equal(await observed.evaluate((element, captured) => element === captured, target), true);
    await target.dispose();
    return observed;
  };

  const edit = await verify('form[name=billing] button', 'locator("form[name=\\"billing\\"]").getByRole("button", { name: "Edit", exact: true })');
  await page.locator('form[name=billing]').evaluate(form => {
    form.prepend(Object.assign(document.createElement('button'), { textContent: 'Back' }));
    form.before(form.ownerDocument.querySelector('form[name=shipping]').cloneNode(true));
  });
  assert.equal(await edit.count(), 1);
  assert.equal(await edit.evaluate(button => button.form.name), 'billing');

  const searchFilter = await verify('#mat-input-102', 'getByRole("textbox", { name: "Search filter", exact: true })');
  await page.locator('#mat-input-102').evaluate(input => {
    input.labels[0].htmlFor = 'mat-input-124';
    input.id = 'mat-input-124';
  });
  assert.equal(await searchFilter.getAttribute('id'), 'mat-input-124');

  await verify('input[type=submit]', 'getByRole("button", { name: "Confirm payment", exact: true })');
  await verify('body > button', 'getByRole("button", { name: "Apply filters", exact: true })');
  await verify('[autocomplete^=billing]', 'input[name="postcode"][autocomplete="billing\\ postal-code"]');
  await verify('[title]', 'getByTitle("Show details", { exact: true })');
  await verify('body > span', 'getByText(' + JSON.stringify('Review "order"') + ', { exact: true })');
  await verify('[href="/help/details"]', 'a[href="\\/help\\/details"]');
  await verify('[data-test-id=preferences]', '[data-test-id="preferences"]');
  assert.doesNotMatch(await observe('[contenteditable]'), /editable fixture content/);
});

test('shared capture extracts and verifies escaped CSS, relative XPath and full XPath for the selected node', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`<section><p>Context</p><div><span>Sibling</span><button aria-label="Review" class="review:later"></button>
    <button aria-label="Review" class="review:now" data-capture="selected">Review</button></div></section>`);
  await page.locator('section').evaluate(node => { node.id = 'panel\'s "review"'; });
  await page.evaluate(recorderInit);
  await module.exports.installInspectMode(page);
  const selected = page.locator('[data-capture=selected]');
  await selected.click();
  const field = await page.evaluate(() => window.__hellotestInspectSelections.at(-1));
  const actual = await validateInspectionLocatorCandidates(page, field.locator_candidates, field.selection_token);
  const { candidates, primary } = await selected.evaluate(element => ({ candidates: window.__hellotestRecorderLocatorCandidates(element), primary: window.__hellotestRecorderLocatorFor(element) }));
  assert.equal(primary, actual[0].locator, 'Inspect and record rank the same verified candidates.');
  const optimized = actual.find(candidate => candidate.strategy === 'optimized CSS');
  const relative = actual.find(candidate => candidate.strategy === 'relative XPath');
  const absolute = actual.find(candidate => candidate.strategy === 'full XPath');
  assert.match(optimized?.locator, /#panel\\'s\\ \\"review\\" > div > button\.review\\:now/);
  assert.match(relative?.locator, /^xpath=\/\/\*\[@id=concat\(/);
  assert.match(relative.locator, /\/div\/button\[2\]$/);
  assert.equal(absolute?.locator, 'xpath=/html/body/section/div/button[2]');
  for (const candidate of [optimized, relative, absolute]) {
    assert.equal(candidate.matchCount, 1);
    assert.equal(candidate.recommended, false);
    assert.ok(candidate.warning);
    assert.equal(await resolveRepositoryLocator(page, candidate.locator).getAttribute('data-capture'), 'selected');
    assert.ok(candidates.some(row => row.locator === candidate.locator));
  }
});

test('structural CSS counts all sibling elements while XPath distinguishes namespaces and stops at open shadow roots', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`<section id="panel"><p>First</p><button aria-label="Action"></button><button aria-label="Action" data-capture="positional">Action</button></section>
    <svg><defs><linearGradient id="gradient"></linearGradient></defs></svg><my-example id="host"></my-example>`);
  await page.locator('#host').evaluate(element => { element.attachShadow({ mode: 'open' }).innerHTML = '<span>Context</span><button>Inside</button>'; });
  await page.evaluate(recorderInit);
  const observed = selector => page.locator(selector).evaluate(element => window.__hellotestRecorderLocatorCandidates(element, true));
  const positional = await observed('[data-capture=positional]');
  assert.ok(positional.some(candidate => candidate.strategy === 'optimized CSS' && candidate.locator.endsWith('button:nth-child(3)')));
  assert.ok(positional.some(candidate => candidate.strategy === 'full XPath' && candidate.locator.endsWith('button[2]')));
  const svg = await observed('#gradient');
  const svgXPath = svg.find(candidate => candidate.strategy === 'full XPath');
  assert.match(svgXPath?.locator, /local-name\(\)='linearGradient'/);
  assert.equal(await resolveRepositoryLocator(page, svgXPath.locator).getAttribute('id'), 'gradient');
  const shadow = await observed('#host button');
  const shadowCss = shadow.find(candidate => candidate.strategy === 'optimized CSS');
  assert.match(shadowCss?.locator, /#host button/);
  assert.equal(await resolveRepositoryLocator(page, shadowCss.locator).innerText(), 'Inside');
  assert.ok(!shadow.some(candidate => candidate.strategy.includes('XPath')));
});

test('a delayed capture cannot verify a new document’s node through its previous action token', async t => {
  const browser = await chromium.launch({ headless: true });
  const pending = [];
  t.after(async () => {
    pending.forEach(complete => complete());
    await browser.close();
  });
  const page = await browser.newPage();
  const captures = [];
  let receiveClick;
  await page.exposeBinding('__hellotestRecorderEmit', ({ frame }, action) => {
    if (action.type !== 'click') return;
    captures.push({ frame, action });
    receiveClick();
    return new Promise(complete => pending.push(complete));
  });
  await page.addInitScript(recorderInit);
  for (const title of ['Original', 'Replacement']) {
    await page.goto('data:text/html,' + encodeURIComponent(`<title>${title}</title><button id="review">Review</button>`));
    const clicked = new Promise(complete => { receiveClick = complete; });
    await page.getByRole('button', { name: 'Review' }).click();
    await clicked;
  }
  const [original, replacement] = captures;
  assert.equal(original.frame, replacement.frame);
  assert.equal(original.action.locator, replacement.action.locator);
  assert.notEqual(original.action.target_token, replacement.action.target_token);
  const prove = action => countCapturedLocatorMatches(original.frame, action.locator, { kind: 'recording', token: action.target_token });
  assert.equal(await prove(original.action), null);
  assert.equal(await prove(replacement.action), 1);
});

test('Codegen emits an exact portable locator only for the actual captured node', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<button id="decoy">Confirm order</button><iframe id="workspace"></iframe>');
  const frame = page.frames()[1];
  await frame.setContent('<button id="target">Confirm order</button><input id="secret" type="password" data-testid="secret-fixture">'
    + '<input id="code" aria-label="Review code Private fixture value" value="Private fixture value">'
    + '<input id="otp" autocomplete="one-time-code" aria-label="Confirmation code">'
    + '<div data-private><button id="hidden-label">Private named control</button></div>');
  for (const id of ['target', 'secret', 'code', 'otp', 'hidden-label']) {
    await frame.locator('#' + id).evaluate((element, token) => {
      window.__hellotestInspectTargets ??= new Map();
      window.__hellotestInspectTargets.set(token, element);
    }, id);
  }
  const normalize = (seed, token) => normalizeCapturedCodegenLocator(frame, seed, { kind: 'inspection', token });
  const original = await normalize('#target', 'target');
  assert.deepEqual(original, { locator: 'getByRole("button", { name: "Confirm order", exact: true })', strength: 'semantic' });
  assert.equal(await normalize('#secret', 'secret'), null, 'Password locator generation must remain in the safe capture path.');
  assert.equal(await normalize('#otp', 'otp'), null, 'OTP fields must remain in the safe capture path.');
  assert.equal(await normalize('#code', 'code'), null, 'A generated label cannot copy a current editable value.');
  assert.equal(await normalize('#hidden-label', 'hidden-label'), null);
  await frame.locator('#target').evaluate(element => element.replaceWith(element.cloneNode(true)));
  assert.equal(await normalize('#target', 'target'), null, 'An identical matching replacement does not own the captured token.');
  await frame.locator('#target').evaluate(element => { element.id = 'refactored'; });
  assert.equal(await resolveRepositoryLocator(frame, original.locator).getAttribute('id'), 'refactored');
});

test('Codegen locator translation excludes positional targets, unsafe identities, and unsupported predicates', () => {
  const fromFrame = portableCodegenLocator(`locator('#outer').contentFrame().locator('#inner').contentFrame().getByTestId('submit-action')`);
  assert.equal(fromFrame?.locator, 'getByTestId("submit-action")');
  assert.equal(portableCodegenLocator(`getByTestId('contact').getByRole('button', { name: 'Save' })`)?.locator,
    'locator("[data-testid=\\"contact\\"]").getByRole("button", { name: "Save", exact: true })');
  for (const source of [
    `getByRole('button', { name: 'Save' }).nth(1)`, `getByRole('button', { name: /Save/i })`,
    `getByRole('button', { name: 'Save', disabled: true })`, `getByText('qa@example.test')`,
    `getByTestId('fixture-123456789')`, `locator('#private').getByText('Save')`,
    `getByRole('button', { name: 'Save' }).click()`, `getByLabel('Name'); getByLabel('Other')`
  ]) assert.equal(portableCodegenLocator(source), null, source);
});

test('repeated row and list actions follow a visible item key through insertion and reordering', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(
    '<table><tbody>'
    + '<tr><th scope="row">Subscription</th><td><button>Edit</button></td></tr>'
    + '<tr><th scope="row">Billing</th><td><button>Edit</button></td></tr>'
    + '<tr data-private><th scope="row">Private fixture reference</th><td><button>Edit</button></td></tr>'
    + '</tbody></table>'
    + '<ul><li><h3>Keyboard shortcuts</h3><button>Edit</button></li>'
    + '<li><h3>Display language</h3><button>Edit</button></li></ul>'
  );
  await page.evaluate(recorderInit);
  const observe = selector => page.locator(selector).evaluate(element => window.__hellotestRecorderLocatorFor(element));
  const rowLocator = await observe('tr:first-child button');
  const listLocator = await observe('li:first-child button');
  assert.equal(rowLocator, 'tr:has(> th:text-is("Subscription")) button:text-is("Edit")');
  assert.equal(listLocator, 'li:has(> h3:text-is("Keyboard shortcuts")) button:text-is("Edit")');
  assert.doesNotMatch(await observe('tr[data-private] button'), /Private fixture reference/);

  const rowAction = resolveRepositoryLocator(page, rowLocator);
  const listAction = resolveRepositoryLocator(page, listLocator);
  assert.equal(await rowAction.count(), 1);
  assert.equal(await listAction.count(), 1);

  await page.locator('tbody').evaluate(table => {
    table.append(table.firstElementChild);
    table.insertAdjacentHTML('afterbegin', '<tr><td>Shipping</td><td><button>Edit</button></td></tr>');
  });
  await page.locator('ul').evaluate(list => {
    list.append(list.firstElementChild);
    list.insertAdjacentHTML('afterbegin', '<li><h3>Date and time</h3><button>Edit</button></li>');
  });
  await page.evaluate(() => document.addEventListener('click', event => {
    const item = event.target.closest('tr,li');
    if (item) item.setAttribute('data-edited', 'true');
  }));
  await rowAction.click();
  await listAction.click();
  assert.deepEqual(await page.locator('[data-edited]').evaluateAll(items => items.map(item => item.firstElementChild.textContent)),
    ['Subscription', 'Keyboard shortcuts']);
  assert.equal(await observe('tr:first-child button'), 'tr:has(> td:text-is("Shipping")) button:text-is("Edit")');
});
