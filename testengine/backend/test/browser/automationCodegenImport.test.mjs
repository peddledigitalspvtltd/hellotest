import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildPlaywrightArtifact, createPlaywrightExecutionOptions } from '../../../../services/automation/shared/playwrightArtifact.mjs';
import { assertTypeScriptExportCompiles } from '../../../../services/automation/test/browser/playwrightExportFixture.mjs';
import { createWebRunSession } from '../../dist/lib/webEngine.js';

const require = createRequire(import.meta.url);
const { compilePlaywrightCodegen } = require('../../../../services/automation/backend/lib/recording/automationCodegenImport');

test('imported Codegen replays scoped locators, literal data and one popup in the managed engine and standalone export', {timeout:45_000}, async t => {
  const visits = [];
  const routes = new Map([
    ['/checkout', '<h1>Checkout</h1><iframe id="contact" src="/contact"></iframe><a href="/receipt" target="_blank">Open receipt</a>'],
    ['/contact', '<label>Name<input></label><label>Password<input type="password"></label>'],
    ['/receipt', '<title>Receipt page</title><h1>Receipt for order 42</h1>']
  ]);
  const server=createServer((request,response)=>{
    visits.push(request.url);
    response.writeHead(routes.has(request.url)?200:404,{'content-type':'text/html'});
    response.end(routes.get(request.url) || 'Missing');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const parameters = {'t.name':'must not replace the literal recording','r.password':'runtime fixture password'};
  const recording=compilePlaywrightCodegen(`import { test, expect } from '@playwright/test';
test('Checkout receipt', async ({page}) => {
  await page.goto('${origin}/checkout');
  await page.waitForURL('/checkout');
  await expect(page).toHaveURL('/checkout');
  await page.locator('#contact').contentFrame().getByLabel('Name').fill('Literal @t.name');
  await expect(page.locator('#contact').contentFrame().getByLabel('Name')).toHaveValue('Literal @t.name');
  await page.frameLocator('#contact').getByLabel('Password').fill(params['r.password']);
  await expect(page.frameLocator('#contact').getByLabel('Password')).toHaveValue(params['r.password']);
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'receipt' }).click();
  const receipt = await popupPromise;
  await expect(receipt.getByRole('heading')).toHaveText('Receipt for order 42');
  await expect(receipt).toHaveTitle('Receipt page');
  await expect(page.getByRole('heading')).toHaveText('Checkout');
});`);
  assert.equal(recording.ready,true,JSON.stringify(recording.diagnostics));
  assert.equal(recording.operation_count,11);
  assert.deepEqual(recording.required_parameters,['r.password']);
  assert.equal(visits.length,0,'Static import never visits its application');
  const steps = recording.sections.map((section,index)=>({id:`codegen-${index+1}`,order:index+1,...section}));
  const engine=createWebRunSession({engine_run_id:'codegen-import-roundtrip',headless:true,browser:'chromium',web_engine:{active:'playwright'},
    environment:{base_url:origin+'/checkout'},run_parameters:parameters,run_timeout_seconds:15,max_repair_attempts:0,
    timeouts:{domcontentloaded_wait_ms:100,network_idle_wait_ms:100,action_timeout_ms:3_000},artifact_policy:{trace_mode:'off',video_mode:'off',screenshot_mode:'off'},steps});
  t.after(async()=>{try{await engine.stop('passed');}finally{await new Promise(resolve=>server.close(resolve));}});
  await engine.start();
  assert.equal(visits.length,0,'Matching environment bootstrap yields to the explicit Codegen navigation');
  for(const section of steps){
    const result=await engine.runStep(section);
    assert.equal(result.status,'passed',result.note);
  }
  assert.equal(visits.filter(path=>path==='/checkout').length,1);
  assert.equal(visits.filter(path=>path==='/receipt').length,1);

  const directory = await mkdtemp(join(tmpdir(), 'hellotest-codegen-export-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const spec = join(directory, 'imported.spec.ts');
  const artifact = buildPlaywrightArtifact({
    testCase: { title: 'Imported Codegen', id: 'imported' }, steps: recording.sections, rows: [parameters],
    executionOptions: createPlaywrightExecutionOptions({ screenshot_on_success: false, screenshot_on_failure: false })
  });
  assert.doesNotMatch(artifact, /Export limitation:|Standalone export blocked:/);
  await writeFile(spec, artifact);
  assertTypeScriptExportCompiles([spec]);

  const forwarding = join(directory, 'node_modules', '@playwright', 'test');
  await mkdir(forwarding, { recursive: true });
  await writeFile(join(forwarding, 'package.json'), JSON.stringify({ type: 'module', exports: './index.mjs' }));
  await writeFile(join(forwarding, 'index.mjs'), `export * from ${JSON.stringify(new URL('../../node_modules/playwright/test.mjs', import.meta.url).href)};`);
  const config = join(directory, 'playwright.config.cjs');
  await writeFile(config, 'module.exports=' + JSON.stringify({
    testDir: directory, testMatch: 'imported.spec.ts', outputDir: join(directory, 'results'), workers: 1, reporter: 'json',
    use: { headless: true, launchOptions: process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {} }
  }));
  const cli = fileURLToPath(new URL('../../node_modules/playwright/cli.js', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'test', '--config', config], {
    timeout: 25_000, env: { ...process.env, QAIRA_BASE_URL: origin+'/checkout', QAIRA_DATA_JSON: '{}' }
  }).catch(error => assert.fail(error.stdout || error.message));
  assert.equal(JSON.parse(stdout).stats.expected, 1);
  assert.equal(visits.filter(path=>path==='/checkout').length,2);
  assert.equal(visits.filter(path=>path==='/receipt').length,2);
});
