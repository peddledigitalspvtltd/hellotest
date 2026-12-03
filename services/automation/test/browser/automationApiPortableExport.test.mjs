import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { assertTypeScriptExportCompiles } from './playwrightExportFixture.mjs';

const engineRequire = createRequire(new URL('../../../../testengine/backend/package.json', import.meta.url));
const { createPortableAutomationArtifact } = createRequire(import.meta.url)('../../backend/lib/build/automationPortableArtifact');
const playwrightRoot = dirname(engineRequire.resolve('playwright/package.json'));
const run = promisify(execFile);

test('standalone API plans run without a browser and publish only complete asserted captures', { timeout:45_000 }, async t => {
  const received = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const url = new URL(request.url,'http://api.fixture');
    received.push({ method:request.method, url, body, headers:request.headers });
    response.setHeader('content-type','application/json');
    response.setHeader('ETag','"version-one"');
    if (url.pathname === '/start') response.statusCode = 201;
    response.end(JSON.stringify({token:'next-test-token',record:{id:9},pathId:'order/123?#new',ready:true}));
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const baseURL = `http://127.0.0.1:${server.address().port}/browser-must-not-open`;
  const directory = await mkdtemp(join(tmpdir(),'qaira-portable-api-'));
  t.after(() => rm(directory,{recursive:true,force:true}));
  const config = join(directory,'playwright.config.cjs');
  await writeFile(config,'module.exports='+JSON.stringify({testDir:directory,workers:1,reporter:'json',outputDir:join(directory,'results'),
    use:{launchOptions:{executablePath:join(directory,'browser-not-installed')}}}));
  const update = (order, action, api_request) => ({step:{id:`s${order}`,step_order:order,action,step_type:'api'},api_request});
  const good = {method:'POST',url:'/start?seed=author',body_mode:'form',body:'label=one&label=two',
    query_params:[{key:'filter',value:'a'},{key:'filter',value:'b'}],
    auth:{type:'bearer',credential_reference:'@r.fixture_auth'},
    validations:[{kind:'status',expected:'201'}],
    captures:[{path:'$.token',parameter:'token'},{path:'$.record',parameter:'@r.record'},{path:'$.pathId',parameter:'@r.pathId'},{path:'header:etag',parameter:'@r.version'}]};
  const consume = {method:'GET',url:'/consume/{@r.pathId}',auth:{type:'bearer',credential_reference:'@r.token'},headers:[{key:'If-Match',value:'@r.version'}],
    query_params:[{key:'record',value:'@r.record'}],validations:[{kind:'json_path',target:'$.ready',expected:'true'}]};
  const incomplete = {method:'GET',url:'/incomplete',captures:[{path:'$.token',parameter:'should_be_atomic'},{path:'$.missing',parameter:'missing'}]};
  const cases = [
    ['ordered',[update(1,'Send form',good),update(2,'Use captured inputs',consume)]],
    ['incomplete',[update(1,'// @hellotest-options optional\nReject incomplete captures',incomplete),
      update(2,'Refuse missing output',{method:'GET',url:'/must-not-run/@r.should_be_atomic'})]]
  ];
  const files = [];
  for (const [name, updates] of cases) {
    const file = join(directory,`${name}.spec.ts`);
    const source = await createPortableAutomationArtifact({testCase:{id:name,title:name},updates,baseURL});
    await writeFile(file,source);
    files.push(file);
  }
  assertTypeScriptExportCompiles(files);
  for (const [name, updates] of cases) {
    const source = await createPortableAutomationArtifact({testCase:{id:name,title:name},updates,baseURL});
    await writeFile(join(directory,`${name}.spec.ts`), source
      .replace("'@playwright/test'",JSON.stringify(join(playwrightRoot,'test.mjs')))
      .replace("'jsonpath-plus'",JSON.stringify(engineRequire.resolve('jsonpath-plus'))));
  }
  const outcome = await run(process.execPath,[join(playwrightRoot,'cli.js'),'test','--config',config,'--global-timeout','25000'],{
    env:{...process.env,QAIRA_DATA_JSON:JSON.stringify({'r.fixture_auth':'authorized-fixture'})},signal:t.signal
  }).catch(error => error);
  assert.equal(outcome.code,1,outcome.stderr);
  const report = JSON.parse(outcome.stdout);
  assert.equal(report.stats.expected,1,outcome.stdout);
  assert.equal(report.stats.unexpected,1,outcome.stdout);
  assert.match(outcome.stdout,/Required response capture missing was not found/);
  assert.match(outcome.stdout,/Missing parameter @r\.should_be_atomic/);
  assert.deepEqual(received.map(entry=>entry.url.pathname).sort(),['/consume/order%2F123%3F%23new','/incomplete','/start']);
  const first = received.find(entry=>entry.url.pathname==='/start');
  assert.deepEqual([...first.url.searchParams.entries()],[['seed','author'],['filter','a'],['filter','b']]);
  assert.equal(first.body,'label=one&label=two');
  assert.match(first.headers['content-type'],/^application\/x-www-form-urlencoded/i);
  assert.equal(first.headers.authorization,'Bearer authorized-fixture');
  const next = received.find(entry=>entry.url.pathname.startsWith('/consume/'));
  assert.equal(next.headers['if-match'],'"version-one"');
  assert.equal(next.headers.authorization,'Bearer next-test-token');
  assert.equal(next.url.searchParams.get('record'),'{"id":9}');
});
