import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const { createEngineTypes } = require('../../../../services/automation/backend/services/dispatch/engineTypes.js');
const { normalizeObjectRepositoryEntry } = createEngineTypes({ exports: {}, require, normalizeText: value => typeof value === 'string' && value.trim() || null });

test('merged screen aliases execute helper and native Playwright operations against canonical repository fields',{timeout:45000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'hellotest-screen-alias-'));
  const oldRoot=process.env.ARTIFACT_ROOT;process.env.ARTIFACT_ROOT=root;
  const {createWebRunSession}=await import('../../dist/lib/webEngine.js');
  const app=Fastify();app.get('/',async(_req,reply)=>reply.type('text/html').send('<!doctype html><label>Email<input id="email"></label><button id="primary" onclick="document.querySelector(\'output\').textContent=\'Canonical\'">Primary</button><button id="secondary" onclick="document.querySelector(\'output\').textContent=\'Wrong\'">Secondary</button><output></output>'));
  const base=await app.listen({host:'127.0.0.1',port:0});
  const session=createWebRunSession({engine_run_id:'screen-alias-fixture',hellotest_test_case_id:'main-case',browser:'chromium',headless:true,web_engine:{active:'playwright'},environment:{base_url:base},run_timeout_seconds:20,max_repair_attempts:0,artifact_policy:{video_mode:'off',trace_mode:'off',screenshot_on_success:false,screenshot_on_failure:false,capture_console:false,capture_network:false},steps:[],object_repository:[
    {id:'redirect',page_key:'Login',object_name:'Email',locator_intent:'Email',locator:'#retired',metadata:{merged_into_entry_id:'email'}},
    {id:'email',page_key:'Account',object_name:'Email',locator_intent:'Email',locator:'getByRole("textbox", {name: "Email"})',metadata:{reference_aliases:['Login.Email']}},
    {id:'secondary',page_key:'Login',screen_name:'Account',object_name:'Submit',locator_intent:'Login.Submit',locator:'#secondary',reference_aliases:['Login.Submit','Old.Submit']},
    {id:'primary',page_key:'Login',object_name:'Submit',locator_intent:'Submit',locator:'#primary'},
    {id:'conflict',page_key:'Other',object_name:'Submit',locator_intent:'Submit',locator:'#email',metadata:{reference_aliases:['Old.Submit']}},
    {id:'main-action',test_case_id:'main-case',page_key:'Fixture',object_name:'Action',locator_intent:'Action',locator:'#primary'},
    {id:'hook-action',source_case_ids:['hook-case'],page_key:'Fixture',object_name:'Action',locator_intent:'Action',locator:'#secondary'},
    {id:'canonical-a',page_key:'Duplicate',object_name:'Action',locator_intent:'Action',locator:'#primary'},
    {id:'canonical-b',page_key:'Duplicate',object_name:'Action',locator_intent:'Action',locator:'#secondary'},
    normalizeObjectRepositoryEntry({id:'recorded-conflict',page_key:'Recorded',object_name:'Action',locator_intent:'Action',locator:'#primary',metadata:{
      fallback_locators:[{locator:'#secondary',recorded:true}]
    }})
  ]});
  t.after(async()=>{await session.stop('failed');await app.close();await rm(root,{recursive:true,force:true});if(oldRoot===undefined)delete process.env.ARTIFACT_ROOT;else process.env.ARTIFACT_ROOT=oldRoot;});
  await session.start();
  const passed=await session.runStep({id:'source',order:1,step_type:'web',action:'Use merged fields',automation_code:'await page.fill("Login.Email","reader");\nawait page.locator("Login.Email").press("Tab");\nawait expect(page.locator("Account.Email")).toHaveValue("reader");\nawait page.fill("Login.Email","updated");\nawait expect(page.locator("Account.Email")).toHaveValue("updated");\nconst emailHandle = await page.waitForSelector("Login.Email", {state:"visible"});\nif (!emailHandle) throw new Error("Email handle missing");\nawait emailHandle.dispose();\nawait page.click("Login.Email");\nawait web.click("Login.Submit");\nawait expect(page.locator("output")).toHaveText("Canonical");'});
  assert.equal(passed.status,'passed',passed.note);
  const ambiguous=await session.runStep({id:'ambiguous',order:2,step_type:'web',action:'Reject ambiguous historical field',automation_code:'await web.click("Old.Submit");'});
  assert.equal(ambiguous.status,'failed');assert.match(ambiguous.note,/historical repository reference matches multiple fields/);
  const hook=await session.runStep({id:'hook',source_case_id:'hook-case',order:3,step_type:'web',action:'Use hook source repository',automation_code:'await page.locator("Fixture.Action").click();\nawait expect(page.locator("output")).toHaveText("Wrong");'});
  assert.equal(hook.status,'passed',hook.note);
  const main=await session.runStep({id:'main',order:4,step_type:'web',action:'Resume reviewed case scope',automation_code:'await web.click("Fixture.Action");\nawait expect(page.locator("output")).toHaveText("Canonical");'});
  assert.equal(main.status,'passed',main.note);
  const duplicate=await session.runStep({id:'duplicate',order:5,step_type:'web',action:'Reject ambiguous canonical field',automation_code:'await page.locator("Duplicate.Action").click();'});
  assert.equal(duplicate.status,'failed');assert.match(duplicate.note,/canonical repository reference matches multiple fields/);
  const conflict=await session.runStep({id:'recorded-conflict',order:6,step_type:'web',action:'Reject conflicting recorded selectors',automation_code:'await page.locator("output").evaluate(node => node.textContent = "Untouched");\nawait web.click("Recorded.Action", {timeoutMs:650});'});
  assert.equal(conflict.status,'failed');assert.match(conflict.note,/candidates matched different elements/);
  const fallback=await session.runStep({id:'recorded-fallback',order:7,step_type:'web',action:'Use independently verified alternative after a selector disappears',automation_code:'await expect(page.locator("output")).toHaveText("Untouched");\nawait page.locator("#primary").evaluate(node => node.remove());\nawait web.click("Recorded.Action");\nawait expect(page.locator("output")).toHaveText("Wrong");'});
  assert.equal(fallback.status,'passed',fallback.note);
});

test('popup repository aliases resolve nested shadow controls only on the selected captured popup', {timeout:45_000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'hellotest-popup-repo-'));
  const previous=process.env.ARTIFACT_ROOT;process.env.ARTIFACT_ROOT=root;
  const {createWebRunSession}=await import('../../dist/lib/webEngine.js');
  const app=Fastify();
  app.get('/',async(_req,reply)=>reply.type('text/html').send(`<!doctype html>
    <button id="open" onclick="window.open('/?mode=popup#review')">Open popup</button>
    <iframe id="workspace" src="/content"></iframe>`));
  app.get('/content',async(_req,reply)=>reply.type('text/html').send(`<!doctype html>
    <div id="widget"></div><output></output>
    <script>const shadow=document.querySelector('#widget').attachShadow({mode:'open'});
    shadow.innerHTML='<button id="approve">Approve</button>';
    shadow.querySelector('button').addEventListener('click',()=>document.querySelector('output').textContent='Approved');</script>`));
  const base=await app.listen({host:'127.0.0.1',port:0});
  const popupUrl=base+'/?mode=popup#review';
  const entry=normalizeObjectRepositoryEntry({
    id:'popup-approve',page_key:'Review Popup',locator_intent:'Approve',page_url:popupUrl,
    locator:'frameLocator("#workspace").getByRole("button", {name:"Approve", exact:true})',
    metadata:{repository_page_scope:'popup',observed_route_sha256:createHash('sha256').update(popupUrl).digest('hex')}
  });
  assert.equal(entry.page_url,base+'/');
  const session=createWebRunSession({engine_run_id:'popup-repository-fixture',browser:'chromium',headless:true,web_engine:{active:'playwright'},environment:{base_url:base},run_timeout_seconds:20,max_repair_attempts:0,artifact_policy:{video_mode:'off',trace_mode:'off',screenshot_on_success:false,screenshot_on_failure:false},steps:[],object_repository:[
    entry
  ]});
  t.after(async()=>{await session.stop('failed');await app.close();await rm(root,{recursive:true,force:true});if(previous===undefined)delete process.env.ARTIFACT_ROOT;else process.env.ARTIFACT_ROOT=previous;});
  const run=(order,automation_code)=>session.runStep({id:'scoped-'+order,order,step_type:'web',action:'Verify repository scope',automation_code});
  await session.start();
  const open=await run(1,'await page.evaluate(() => history.replaceState({}, "", "/?mode=popup#review"));\nawait page.click("#open");');
  assert.equal(open.status,'passed',open.note);
  for(const [index,action] of ['await web.click("Review Popup.Approve");','await page.locator("Review Popup.Approve").click();'].entries()){
    const rejected=await run(index+2,action);
    assert.equal(rejected.status,'failed');assert.match(rejected.note,/belongs to a captured popup/);
  }
  const verified=await run(4,`await expect(page.frameLocator("#workspace").locator("output")).toHaveText("");
    await web.switchTab({identity:{schema:"hellotest.tab-identity.v1",url:${JSON.stringify(popupUrl)}},opener:"current"});
    await web.expectEnabled("Review Popup.Approve");
    await page.locator("Review Popup.Approve").click();
    await expect(page.frameLocator("#workspace").locator("output")).toHaveText("Approved");
    await web.click("Review Popup.Approve");`);
  assert.equal(verified.status,'passed',verified.note);
  const stale=await run(5,'const saved=page.locator("Review Popup.Approve").filter({ hasText:"Approve" });\nawait page.evaluate(() => history.replaceState({}, "", "/?mode=other#review"));\nawait saved.click();');
  assert.equal(stale.status,'failed');assert.match(stale.note,/belongs to a captured popup/);
  const staleRead=await run(6,'await page.evaluate(() => history.replaceState({}, "", "/?mode=popup#review"));\nconst saved=page.locator("Review Popup.Approve");\nawait page.evaluate(() => history.replaceState({}, "", "/?mode=other#review"));\nawait expect(saved).toBeVisible();');
  assert.equal(staleRead.status,'failed');assert.match(staleRead.note,/belongs to a captured popup/);
});
