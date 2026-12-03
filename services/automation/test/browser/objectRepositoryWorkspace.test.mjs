import { fulfillAutomationFixtureRequest } from './helpers/automationFixtureTransport.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import {readFile,writeFile,rm} from 'node:fs/promises';import {randomUUID} from 'node:crypto';import {runInNewContext} from 'node:vm';import {createRequire} from 'node:module';
const require=createRequire(new URL('../../../../testengine/backend/package.json',import.meta.url));const {chromium}=require('playwright');const expect=require('playwright/test').expect.configure({timeout:12000});const root=new URL('../../../platform/frontend/',import.meta.url);
test('independent repository route and embedded case editor share bindings, writes and deep-link selection',{timeout:90000},async()=>{
 const template=await readFile(new URL('../../../testing/test/browser/testCaseDataSets.test.mjs',import.meta.url),'utf8');let fixture=runInNewContext(template.match(/const fixture\s*=\s*(`[\s\S]*?`);/)[1]);
 fixture=fixture.replace("import {TestCasesPage} from '/services/testing/frontend/pages/TestCasesPage';", `
import {ObjectRepositoryPage} from '/services/automation/frontend/routes/ObjectRepositoryPage';
import {AutomationPage} from '/services/automation/frontend/pages/AutomationPage';
import {AutomationCaseObjectsWorkspace} from '/services/automation/frontend/workspaces/repository/AutomationCaseObjectsWorkspace';
import {repositoryInspectionApi} from '/services/automation/frontend/lib/repositoryInspectionApi';
import '/src/platform/components/workspace-surfaces.css';
import '/src/product-experience.css';
repositoryInspectionApi.localAgentSetup=async()=>({download_url:'/test-agent.mjs',expires_at:new Date(Date.now()+600000).toISOString()});
`);
 fixture=fixture.replace("role:'admin'","role:mode==='read-only'?'member':'admin',project_permissions:{p:['automation.view']}");
 fixture=fixture.replace('element:<TestCasesPage/>',`element:['standalone','read-only'].includes(mode)?<ObjectRepositoryPage/>:<AutomationCaseObjectsWorkspace projectId="p" appTypeId="a" caseId="case1" parameterValues={{}} sourceAccess={mode!=='no-source'} steps={mode==='no-source'?[{id:'s1',automation_code:'await page.locator("#password").fill("value");',objectRefs:[]}]:[{id:'s1',objectRefs:['Login.Email']}]}/>`);
 fixture=fixture.replace("initialEntries:['/test-cases?case=case1']","initialEntries:['/test-cases?repository=legacy-email']");
 fixture=fixture.replace("}],{initialEntries", "},{path:'/automation',element:<AutomationPage/>}],{initialEntries");
 fixture=fixture.replace('<main style=', '<div className="workspace-experience-v2"><main className="workspace-main" style=')
   .replace('</main></LocalizationProvider>', '</main></div></LocalizationProvider>');
 const dom='<form><input name="email" aria-label="Email"><input id="password" aria-label="Password"></form>';
 const email={id:'email',project_id:'p',app_type_id:'a',test_case_id:'case1',page_key:'Login',page_url:'https://app.example.test/login',locator_intent:'Email',locator:'input[name="email"]',locator_kind:'css',confidence:.8,metadata:{screen_name:'Login',object_name:'Email',object_role:'input / textbox',source_owners:[{entry_id:'legacy-email'}],screen_dom_compressed:dom,dom_structure:'<input name="email">'}};
 const rows=[email,{...email,id:'password',locator:'#password',metadata:{...email.metadata,object_name:'Password',source_owners:[]}},{...email,id:'address',page_key:'Checkout',metadata:{...email.metadata,screen_name:'Checkout',object_name:'Address',source_owners:[]}}];
 fixture=fixture.replace('const client=new QueryClient',`const entries=${JSON.stringify(rows)};window.repositoryWrites=[];api.testCases.learningCache=async()=>structuredClone(entries);api.testCases.updateLearningCacheEntry=async(id,input)=>{window.repositoryWrites.push({id,input});const entry=entries.find(row=>row.id===id);Object.assign(entry,input,{updated_at:new Date().toISOString()});return structuredClone(entry)};api.repositoryInspection.capabilities=async()=>({remote:{available:false},local:{available:true}});const client=new QueryClient`);
 const name='repository-independent-'+randomUUID();let browser;const errors=[];
 try{await writeFile(new URL(name+'.tsx',root),fixture);await writeFile(new URL(name+'.html',root),`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});const page=await browser.newPage({viewport:{width:1600,height:1050}});page.setDefaultTimeout(12000);page.on('pageerror',error=>errors.push(error.message));await page.route('**/api/**',async route=>{if (await fulfillAutomationFixtureRequest(page, route)) return;errors.push('Unexpected API '+route.request().url());return route.abort();});
  await page.addInitScript(() => {
    const fetchOriginal = window.fetch.bind(window);
    window.fetch = (url, options) => url === 'http://127.0.0.1:4311/api/v1/recorder/agent/status'
      ? Promise.resolve(Response.json({ service: 'hellotest-inspection-agent', protocol_version: 1, ready: true }))
      : fetchOriginal(url, options);
  });
  await page.goto(`${process.env.VITE_TEST_URL||'http://127.0.0.1:5197'}/${name}.html?mode=standalone`);
  await expect(page.getByLabel('Object configuration',{exact:true}).getByText('Element Configuration: Email',{exact:true})).toBeVisible();
  await page.setViewportSize({width:390,height:844});
  const narrowGeometry=await page.evaluate(()=>{
    const bounds=selector=>{const node=document.querySelector(selector);const box=node.getBoundingClientRect();return {width:box.width,left:box.left,right:box.right,scroll:node.scrollWidth,client:node.clientWidth};};
    return {list:bounds('.pom-page-list'),screen:bounds('.pom-class-panel'),input:bounds('.repository-screen-overview-grid input'),locator:bounds('.repository-locator-list code'),fieldset:bounds('.repository-config-fields'),overflow:document.documentElement.scrollWidth>innerWidth+1};
  });
  assert.equal(narrowGeometry.overflow,false,'phone layout must not create document overflow');
  assert.ok(narrowGeometry.screen.width>=280,'screen editor must use the available phone width');
  assert.ok(narrowGeometry.input.width>=260,'screen inputs must remain readable and usable');
  assert.ok(narrowGeometry.locator.width>=260,'locator source must not collapse into a character-wide column');
  assert.ok(Math.abs(narrowGeometry.list.left-narrowGeometry.screen.left)<2,'phone screen list and editor must stack');
  assert.ok(narrowGeometry.fieldset.scroll<=narrowGeometry.fieldset.client+1,'fieldset intrinsic minimum must not clip the editor');
  await page.setViewportSize({width:1600,height:1050});
  await page.getByRole('button',{name:'Close object configuration',exact:true}).click();await page.locator('.pom-page-select').filter({hasText:'Checkout'}).click();await expect(page.getByRole('region',{name:'Checkout repository page'})).toBeVisible();
  await verifyAgentHeading(page, 'Object Repository');
  await page.evaluate(() => window.navigate('/automation'));
  await verifyAgentHeading(page, 'Automation');
  await page.goto(`${process.env.VITE_TEST_URL||'http://127.0.0.1:5197'}/${name}.html?mode=embedded`);
  await expect(page.getByRole('heading',{name:'Objects used by this case',exact:true})).toBeVisible();await expect(page.locator('.pom-page-select')).toHaveCount(1);await expect(page.locator('.pom-page-select')).toContainText('Login');
  await expect(page.locator('.repository-members-table').getByRole('button',{name:'Email',exact:true})).toBeVisible();assert.equal(await page.locator('.repository-members-table').getByText('Password',{exact:true}).count(),0);await page.locator('.repository-members-table').getByRole('button',{name:'Email',exact:true}).click();
  const editor=page.getByLabel('Object configuration',{exact:true});await expect(editor).toBeVisible();await editor.getByLabel(/Primary locator/).fill('#updated-email');await editor.getByRole('button',{name:'Save field',exact:true}).click();await page.waitForFunction(()=>window.repositoryWrites.some(row=>row.id==='email'&&row.input.locator==='#updated-email'));
  await editor.getByRole('tab',{name:/Evidence/}).click();await expect(editor.getByText('Parent / ancestor DOM snapshot',{exact:true})).toBeVisible();
  await page.goto(`${process.env.VITE_TEST_URL||'http://127.0.0.1:5197'}/${name}.html?mode=no-source`);await expect(page.getByText('Bindings unavailable',{exact:true})).toBeVisible();await expect(page.getByText('Source access is required to inspect this case’s repository bindings.',{exact:true})).toBeVisible();assert.equal(await page.locator('.pom-page-select').count(),0);
  await page.goto(`${process.env.VITE_TEST_URL||'http://127.0.0.1:5197'}/${name}.html?mode=read-only`);await expect(page.getByLabel('Object configuration',{exact:true})).toBeVisible();await page.getByRole('tab',{name:/Evidence/}).click();await expect(page.getByLabel('Object configuration',{exact:true}).getByText('Parent / ancestor DOM snapshot',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'New screen',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Import',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Export CSV',exact:true})).toBeDisabled();
  assert.deepEqual(errors,[]);
 }catch(error){error.message+='\nBrowser errors: '+JSON.stringify(errors);throw error;}finally{await browser?.close();await Promise.all([rm(new URL(name+'.tsx',root),{force:true}),rm(new URL(name+'.html',root),{force:true})]);}
});

async function verifyAgentHeading(page, title) {
  const heading = page.getByRole('heading', { name: title, exact: true, level: 1 });
  const header = page.locator('header.page-header').filter({ has: heading });
  await header.getByRole('button', { name: 'Connect local agent', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect local agent', exact: true });
  await expect(dialog.getByText('Agent connected', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  const status = header.getByRole('button', { name: 'Agent connected', exact: true });
  for (const width of [1600, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(status).toBeVisible();
    const geometry = await status.evaluate(button => {
      const header = button.closest('header');
      const title = header.querySelector('h1');
      const style = getComputedStyle(header);
      const titleBox = title.getBoundingClientRect();
      const statusBox = button.getBoundingClientRect();
      const sample = document.createElement('span');
      sample.style.color = getComputedStyle(button).getPropertyValue('--ui-green-text').trim();
      return {
        headerEdge: header.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth),
        statusEdge: statusBox.right,
        centerDifference: Math.abs((statusBox.top + statusBox.bottom - titleBox.top - titleBox.bottom) / 2),
        hasSpace: statusBox.left >= titleBox.right && statusBox.right <= innerWidth,
        green: sample.style.color
      };
    });
    assert.ok(Math.abs(geometry.headerEdge - geometry.statusEdge) <= 2, `${title} status reaches the right edge at ${width}px (${JSON.stringify(geometry)})`);
    assert.ok(geometry.centerDifference <= 2 && geometry.hasSpace, `${title} status fits alongside its heading at ${width}px`);
    await expect(status).toHaveCSS('color', geometry.green);
  }
  await page.setViewportSize({ width: 1600, height: 1050 });
}
