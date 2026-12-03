import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {assertTypeScriptExportCompiles} from './playwrightExportFixture.mjs';

const require=createRequire(import.meta.url);
const engineRequire=createRequire(new URL('../../../../testengine/backend/package.json',import.meta.url));
const {compileRecordedProgram}=require("../../backend/lib/browser/automationRecordedProgram");
const {createPortableAutomationArtifact}=require("../../backend/lib/build/automationPortableArtifact");

test('lean native export runs validation, readiness and verified locator alternatives in a fresh Playwright runner',{timeout:150000},async t=>{
 let runActions = 0;
 let recordedClicks = 0;
 let popupSaves = 0;
 const server=createServer((request,response)=>{
  if (request.url === '/keep-busy') {
   const timer = setTimeout(() => response.end(), 3_000);
   response.on('close', () => clearTimeout(timer));
   return;
  }
  if (request.url === '/run-action') { runActions++; response.end('ok'); return; }
  if (request.url === '/recorded-click') { recordedClicks++; response.end('ok'); return; }
  if (request.url === '/popup-save') { popupSaves++; response.end('ok'); return; }
  response.setHeader('Content-Type','text/html');
  if (request.url === '/window-flow') {
   response.end(`<button id="open" onclick="window.open('/owned-popup', 'profile-editor', 'popup,width=600,height=400')">Open editor</button>
    <button class="duplicate">First</button><button class="duplicate">Second</button><output id="main-output">Original tab</output>`);
   return;
  }
  if (request.url === '/owned-popup') {
   response.end(`<button onclick="setTimeout(() => window.close(), 250)">Close editor</button><profile-editor></profile-editor><script>
    const root = document.querySelector('profile-editor').attachShadow({mode:'open'});
    root.innerHTML = '<iframe data-testid="profile-frame" src="/profile-frame"></iframe>';
    window.replaceEditor = () => { const iframe = root.querySelector('iframe'); iframe.replaceWith(iframe.cloneNode()); };
    </script>`);
   return;
  }
  if (request.url === '/profile-frame') {
   response.end(`<profile-form></profile-form><script>
    const root = document.querySelector('profile-form').attachShadow({mode:'open'});
    root.innerHTML = '<button disabled>Save profile</button><output role="status">Draft</output>';
    const save = root.querySelector('button');
    setTimeout(() => { save.disabled = false; }, 260);
    save.onclick = async () => { await fetch('/popup-save',{method:'POST'}); root.querySelector('output').textContent = 'Saved in editor'; };
    </script>`);
   return;
  }
  if (request.url === '/scoped-repository') {
   response.end(`<section data-testid="personal"><label>Display name <input></label><button>Save {profile}</button></section>
    <section data-testid="work"><label>Display name <input></label><button id="work-save">Save {profile}</button></section>
    <output data-testid="saved"></output><script>
    document.querySelectorAll('button').forEach(button => button.onclick = () => {
     document.querySelector('output').textContent = button.closest('section').dataset.testid + ': ' + button.previousElementSibling.querySelector('input').value;
    });</script>`);
   return;
  }
  if (request.url.startsWith('/locator-root/')) {
   const scenario = request.url.split('/').at(-1);
   response.end(`<button>Save changes</button><iframe data-testid="settings" ${scenario === 'opaque' ? 'sandbox="allow-scripts"' : ''} src="/locator-frame/${scenario}"></iframe>`);
   return;
  }
  if (request.url.startsWith('/locator-frame/')) {
   const scenario = request.url.split('/').at(-1);
   const decoy = ['conflict','transient-conflict'].includes(scenario) ? '<button id="original-save">Delete changes</button>'
     : scenario === 'overlap' ? '<button id="duplicate-save">Save changes</button>' : '';
   response.end(`${decoy}<output id="saved"></output><script>
   function onClick(event) {
     fetch('/recorded-click',{method:'POST'}).then(() => document.querySelector('#saved').textContent=event.target.textContent);
   }
   document.querySelector('button')?.addEventListener('click',onClick);
   const mountSave = () => {
     const button=document.createElement('button');button.id=${JSON.stringify(['overlap','different-frame'].includes(scenario) ? 'original-save' : 'new-save')};button.textContent='Save changes';
     button.addEventListener('click',onClick);document.body.append(button);
   };
   ${scenario === 'changed' ? 'setTimeout(mountSave,450);' : 'mountSave();'}
   </script>`);
   return;
  }
  if (request.url.startsWith('/readiness')) {
   response.end(`<img src="/keep-busy"><output id="result"></output><script>
   setTimeout(() => {
     const button=document.createElement('button');button.id='late';button.textContent='Late';document.body.append(button);
     button.onclick=async()=>{await fetch('/run-action',{method:'POST'});document.querySelector('#result').textContent='Clicked';};
   },550);
   </script>`);
   return;
  }
  response.end(`<label>Email<input id="email" type="email" required aria-invalid="true" aria-describedby="hint"></label><p id="hint">Use your test address</p><script>document.querySelector('input').oninput=()=>{if(!location.pathname.includes('invalid'))setTimeout(()=>document.querySelector('input').setAttribute('aria-invalid','false'),100)}</script>`);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
 const origin=`http://127.0.0.1:${server.address().port}`;
 const directory=await mkdtemp(path.join(tmpdir(),'qaira-lean-export-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const program=compileRecordedProgram([
  {name:'browser_fill',arguments:{locator:'#email',value:'@t.email'}},
  {name:'browser_assert',arguments:{assertion:'value',locator:'#email',value:'@t.email'}},
  {name:'browser_assert',arguments:{assertion:'field_valid',locator:'#email'}}
 ]);
 assert.ok(program);
 const source=await createPortableAutomationArtifact({testCase:{id:'lean',title:'Field validation'},updates:[{step:{id:'email',step_order:1,step_type:'web',action:'Enter a valid email without errors'},automation_code:program.source}],values:{'t.email':'fixture@example.test'},baseURL:origin,runtimeSettings:{assertion_timeout_ms:300}});
 assert.doesNotMatch(source,/const findTab|uploadRemoteFile:|lastResponse|request.fetch\(/);
 assert.match(source,/expect.poll/,'custom native validity still needs a bounded retrying predicate');
 const file=path.join(directory,'automation.spec.ts');await writeFile(file,source);assertTypeScriptExportCompiles([file]);
 const playwrightRoot=path.dirname(engineRequire.resolve('playwright/package.json'));
 await writeFile(file,source.replace("'@playwright/test'",JSON.stringify(path.join(playwrightRoot,'test.mjs'))));
 const config=path.join(directory,'playwright.config.cjs');
 await writeFile(config,'module.exports='+JSON.stringify({testDir:directory,testMatch:'*.spec.ts',outputDir:path.join(directory,'results'),workers:1,reporter:'json',use:{headless:true,launchOptions:{executablePath:process.env.CHROME_EXECUTABLE||engineRequire('playwright').chromium.executablePath()}}}));
 const run=base=>new Promise((resolve,reject)=>{
  let output='',errors='';const child=spawn(process.execPath,[path.join(playwrightRoot,'cli.js'),'test','--config',config,'--global-timeout','40000'],{signal:t.signal,env:{...process.env,QAIRA_BASE_URL:base}});
  child.stdout.on('data',data=>output+=data);child.stderr.on('data',data=>errors+=data);child.once('error',reject);child.once('close',code=>resolve({code,output,errors}));
 });
 const passed=await run(origin);assert.equal(passed.code,0,passed.output+passed.errors);assert.equal(JSON.parse(passed.output).stats.expected,1);
 const failed=await run(origin+'/invalid');assert.equal(failed.code,1,failed.output+failed.errors);assert.equal(JSON.parse(failed.output).stats.unexpected,1);
 const wrapped=await createPortableAutomationArtifact({testCase:{id:'wrapped',title:'Aliased compatibility bindings'},baseURL:origin,updates:[
  {step:{id:'positional',step_order:1,step_type:'web',action:'Fill through positional helper'},automation_code:'async function automate(current, ui, check) { await ui.fill("#email","fixture@example.test"); await check(current.locator("#email")).toHaveValue("fixture@example.test"); }'},
  {step:{id:'context',step_order:2,step_type:'web',action:'Use computed context binding'},automation_code:'async function automate(ctx) { await ctx["web"].expectValue("#email","fixture@example.test"); }'}
 ]});
 await writeFile(file,wrapped);assertTypeScriptExportCompiles([file]);
 await writeFile(file,wrapped.replace("'@playwright/test'",JSON.stringify(path.join(playwrightRoot,'test.mjs'))));
 const legacy=await run(origin);assert.equal(legacy.code,0,legacy.output+legacy.errors);assert.equal(JSON.parse(legacy.output).stats.expected,1);

 const readiness = await createPortableAutomationArtifact({testCase:{id:'waits',title:'Exported waits'},baseURL:origin,
  runtimeSettings:{action_timeout_ms:250,navigation_timeout_ms:2500,assertion_timeout_ms:1100,domcontentloaded_wait_ms:200,network_idle_wait_ms:125,screenshot_on_success:false,screenshot_on_failure:false},
  updates:[{step:{id:'late',step_order:1,step_type:'web',action:'Click a late control'},automation_code:`
if (page.url().endsWith('required')) await web.waitForLoadState('networkidle',{timeoutMs:150});
if (page.url().endsWith('full-load')) await page.waitForLoadState('load',{timeout:150});
await web.waitForRecordedReadiness();
const target = page.locator('#late');
await target.waitFor({state:'visible'});
await web.waitForRecordedTarget(target,'visible-enabled');
await target.click();
await expect(page.locator('#result')).toHaveText('Clicked');
const route = new URL('?ready=true', page.url()).href;
await page.evaluate(() => { setTimeout(() => history.replaceState(null, '', '?ready=true'), 1400); });
await page.waitForURL(route, {waitUntil:'commit'});
await web.expectUrl(route, {match:'equals'});`}]});
 await writeFile(file,readiness);assertTypeScriptExportCompiles([file]);
 await writeFile(file,readiness.replace("'@playwright/test'",JSON.stringify(path.join(playwrightRoot,'test.mjs'))));
 const withTraffic=await run(origin+'/readiness');
 assert.equal(withTraffic.code,0,withTraffic.output+withTraffic.errors);
 assert.equal(runActions,1,'A slow optional resource does not prevent the locator wait and a single click.');
 const explicitWait=await run(origin+'/readiness/required');
 assert.equal(explicitWait.code,1,explicitWait.output+explicitWait.errors);
 assert.match(explicitWait.output,/Timeout 150ms exceeded/);
 assert.equal(runActions,1,'A required network wait still fails before the click.');
 const fullLoad=await run(origin+'/readiness/full-load');
 assert.equal(fullLoad.code,1,fullLoad.output+fullLoad.errors);
 assert.match(fullLoad.output,/Timeout 150ms exceeded/);
 assert.equal(runActions,1,'An explicitly required full load waits for the slow asset.');

 const locatorReplay=await createPortableAutomationArtifact({testCase:{id:'locator',title:'Recorded target'},baseURL:origin,
  runtimeSettings:{action_timeout_ms:1100,domcontentloaded_wait_ms:200,network_idle_wait_ms:125,screenshot_on_success:false,screenshot_on_failure:false},
  repositoryRows:[
   {id:'work-name',page_key:'Settings',locator_intent:'Name',locator:'locator("[data-testid=\\"work\\"]").getByLabel("Display name", { exact: true })'},
   {id:'work-save',page_key:'Settings',locator_intent:'Save',locator:'page.locator("[data-testid=\\"work\\"]").getByRole("button", { name: "Save {profile}", exact: true });',
    metadata:{fallback_locators:[{locator:'#work-save',recorded:true},{locator:'fixture-old-locator',recorded:false}]}},
   {id:'popup-save',page_key:'Popup',locator_intent:'Save',page_url:origin+'/owned-popup?token=PRIVATE_NOT_EXPORTED',
    locator:'frameLocator("iframe[data-testid=\\"profile-frame\\"]").getByRole("button", { name: "Save previous profile", exact: true })',
    metadata:{repository_page_scope:'popup',observed_route_sha256:createHash('sha256').update(origin+'/owned-popup').digest('hex'),
     fallback_locators:[{locator:'frameLocator("iframe[data-testid=\\"profile-frame\\"]").getByRole("button", { name: "Save profile", exact: true })',recorded:true}]}}
  ],
  updates:[{step:{id:'save',step_order:1,step_type:'web',action:'Click Save changes'},automation_code:`
// Keyword: web.click("Save changes")
for (const scenario of ['changed', 'overlap', 'conflict', 'transient-conflict', 'different-frame', 'opaque']) {
 await page.goto('/locator-root/' + scenario);
 const frame = page.frameLocator('iframe[data-testid="settings"]');
 const alternativeFrame = page.frameLocator(scenario === 'different-frame' ? 'iframe[data-testid="other-settings"]' : 'iframe[data-testid="settings"]');
 const clickRecordedTarget = async () => {
   const target = await web.resolveRecordedTarget([frame.locator('button#original-save'), alternativeFrame.getByRole('button',{name:'Save changes',exact:true})]);
   await web.waitForRecordedTarget(target,'visible-enabled');
   await target.click();
 };
 if (scenario === 'transient-conflict') await frame.locator('#original-save').evaluate(button => {
   setTimeout(() => button.remove(), 350);
 });
 if (['conflict', 'transient-conflict'].includes(scenario)) {
   await expect(clickRecordedTarget()).rejects.toThrow('Recorded locator candidates matched different elements.');
 } else if (scenario === 'different-frame') {
   await expect(clickRecordedTarget()).rejects.toThrow('Recorded locator candidates must belong to the same document in the current browser page.');
 } else if (scenario === 'opaque') {
   await expect(clickRecordedTarget()).rejects.toThrow('unique visible same-origin frame');
 } else {
   await clickRecordedTarget();
   await expect(frame.locator('#saved')).toHaveText('Save changes');
 }
}`}, {step:{id:'scope',step_order:2,step_type:'web',action:'Save the work profile'},automation_code:`
await page.goto('/scoped-repository');
await page.locator('Settings.Name').fill('Fixture User');
await page.evaluate(() => {
 const original = document.querySelector('#work-save');
 const decoy = document.querySelector('[data-testid="personal"] button');
 if (original && decoy) { original.id = 'former-save'; decoy.id = 'work-save'; }
});
await expect(web.click('Settings.Save')).rejects.toThrow('Recorded locator candidates matched different elements');
await expect(page.getByTestId('saved')).toBeEmpty();
await page.evaluate(() => {
 const original = document.querySelector('#former-save');
 const decoy = document.querySelector('#work-save');
 if (original && decoy) { decoy.removeAttribute('id'); original.id = 'work-save'; }
});
await web.click('Settings.Save');
await expect(page.getByTestId('saved')).toHaveText('work: Fixture User');`}, {step:{id:'window',step_order:3,step_type:'web',action:'Save in owned popup and return'},automation_code:`
await page.goto('/window-flow');
const main = page.url();
const popup = new URL('/owned-popup', main).href;
await expect(web.waitForCurrentTabClosed()).rejects.toThrow('requires the current owned popup');
await expect(page.click('.duplicate')).rejects.toThrow(/strict mode violation/i);
await expect(web.click('Popup.Save')).rejects.toThrow('Select the captured owned popup');
const [nativePopup] = await Promise.all([page.waitForEvent('popup'),page.locator('#open').click()]);
await expect(nativePopup.frameLocator('iframe[data-testid="profile-frame"]').getByRole('button',{name:'Save profile',exact:true})).toBeEnabled();
await expect(page.locator('#main-output')).toHaveText('Original tab');
await web.switchTab({identity:{schema:'hellotest.tab-identity.v1',url:popup},opener:'current'});
await web.click('Popup.Save');
const editorFrame = page.frameLocator('iframe[data-testid="profile-frame"]');
await expect(editorFrame.getByRole('status')).toHaveText('Saved in editor');
const savedLocator = page.locator('Popup.Save');
const combinedLocator = editorFrame.getByRole('button',{name:'Save profile',exact:true}).and(savedLocator);
await page.evaluate(() => history.replaceState(null, '', '?other=1'));
await expect(savedLocator.click()).rejects.toThrow('does not match the verified repository route');
await expect(combinedLocator.click()).rejects.toThrow('does not match the verified repository route');
await page.evaluate(() => history.replaceState(null, '', '/owned-popup'));
await page.evaluate(() => Reflect.get(window,'replaceEditor')());
await expect(web.click('Popup.Save')).rejects.toThrow('unique visible same-origin frame');
await page.getByRole('button',{name:'Close editor',exact:true}).click();
await web.waitForCurrentTabClosed();
await web.switchTab({identity:{schema:'hellotest.tab-identity.v1',url:main}});
await expect(page.locator('#main-output')).toHaveText('Original tab');
await page.evaluate(() => { window.open('/owned-popup','first-editor'); window.open('/owned-popup','second-editor'); });
await expect.poll(() => context.pages().filter(candidate => candidate.url() === popup).length).toBe(2);
await expect(web.switchTab({url:popup})).rejects.toThrow('More than one browser tab matches');
await expect(page.locator('#main-output')).toHaveText('Original tab');`}]});
 assert.doesNotMatch(locatorReplay,/PRIVATE_NOT_EXPORTED|fixture-old-locator/);
 await writeFile(file,locatorReplay);assertTypeScriptExportCompiles([file]);
 await writeFile(file,locatorReplay.replace("'@playwright/test'",JSON.stringify(path.join(playwrightRoot,'test.mjs'))));
 const recorded=await run(origin);
 assert.equal(recorded.code,0,recorded.output+recorded.errors);
 assert.equal(recordedClicks,2,'Only the verified fallback and uniquely intersecting candidates click their control.');
 assert.equal(popupSaves,1,'The framed repository action waits for the enabled control and stays bound to the original frame.');
});
