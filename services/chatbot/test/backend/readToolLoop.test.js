'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const loop=require('../../backend/services/assistant/readToolLoop');
const { scopeProjection } = require('../../backend/services/assistant/projectReadEvidence');
const catalog=require('@hellotest/mcp/backend/server').tools;

test('only analytical questions enter the model-directed read path',()=>{
  assert.equal(loop.classifyIntent({},'Compare failed runs across releases'),'comparison');
  assert.equal(loop.classifyIntent({},'Which tests cover STORY-12?'),'traceability');
  assert.equal(loop.classifyIntent({},'How many open defects are there?'),'aggregate');
  assert.equal(loop.classifyIntent({},'Average duration of test runs'),'aggregate');
  assert.equal(loop.classifyIntent({ intent_class: 'lookup' },'Average duration of test runs'),'aggregate');
  assert.equal(loop.classifyIntent({},'Pie chart of defects by severity'),'aggregate');
  assert.equal(loop.classifyIntent({},'How do I configure a project?'),'lookup');
  assert.equal(loop.classifyIntent({intent_class:'product_help'},'Which tests cover STORY-12?'),'product_help');
});

test('the planner receives the published input contracts for allowlisted read tools only', () => {
  const tools = loop.toolContracts();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [...loop.ALLOWED_TOOLS].sort());
  const projection = tools.find(tool => tool.name === 'hellotest_database_query');
  assert.ok(projection.arguments_schema.properties.entity.enum.includes('defects'));
  assert.equal(projection.arguments_schema.additionalProperties, false);
});

test('a verified projection contributes bounded page evidence with the exact selected application', async () => {
  const args = { entity: 'test_cases', fields: ['id', 'title'], limit: 5, filters: [] };
  assert.deepEqual(scopeProjection(args, 'app-1').filters, [{ field: 'app_type_id', op: 'eq', value: 'app-1' }]);
  assert.throws(() => scopeProjection({ ...args, filters: [{ field: 'app_type_id', op: 'eq', value: 'another-app' }] }, 'app-1'),
    { code: 'MCP_CONTEXT_SCOPE_MISMATCH' });
  assert.throws(() => scopeProjection({ ...args, entity: 'defects' }, 'app-1'), { code: 'MCP_CONTEXT_SCOPE_MISMATCH' });
  const result = await loop.run({
    intentClass: 'comparison', projectId: 'project', appTypeId: 'app-1', maxCalls: 1,
    proposedCalls: [{ name: 'hellotest_database_query', arguments: args }],
    dispatch: async () => ({ entity: 'test_cases', source: 'authorized_postgresql_projection', next_offset: 5,
      rows: [{ id: 'case-1', title: 'Checkout verifies an expired card.' }] })
  });
  const [hit] = result.evidence;
  assert.equal(hit.citation.source_id, 'live-project-project-test-cases');
  assert.deepEqual(JSON.parse(hit.content), {
    evidence_type: 'authorized_record_projection', evidence_permissions: ['testcase.view'], scope: 'selected application',
    rows_returned: 1, more_pages: true, row_subset: true, observed_at: '',
    rows: [{ id: 'case-1', title: 'Checkout verifies an expired card.' }]
  });
  assert.equal(result.results[0].summary.count, undefined);
});

test('read plan validation drops writes, unknown tools, malformed arguments and duplicates',()=>{
  const result=loop.normalizeCalls([
    {name:'hellotest_graph_resolve',arguments:{query:'STORY-12'}},
    {name:'hellotest_graph_resolve',arguments:{query:'STORY-12'}},
    {name:'hellotest_operation_execute',arguments:{plan_id:'plan-1'}},
    {name:'hellotest_graph_trace',arguments:{source:{kind:'requirement',ref_id:'story-1'}}},
    {name:'hellotest_graph_context',arguments:{seeds:[]}},
    {name:'unlisted_tool',arguments:{query:'anything'}}
  ],catalog);
  assert.equal(result.calls.length,1);
  assert.equal(result.calls[0].name,'hellotest_graph_resolve');
  assert.equal(result.rejected,4);
});

test('read loop runs in parallel rounds and charges continuation planning against the same budget',async()=>{
  const invoked=[];let active=0,maxActive=0;
  const result=await loop.run({intentClass:'traceability',maxCalls:5,deadlineAt:Date.now()+10_000,
    proposedCalls:[
      {name:'hellotest_graph_resolve',arguments:{query:'STORY-12'}},
      {name:'hellotest_graph_context',arguments:{seeds:[{kind:'requirement',ref_id:'story-12'}]}},
      {name:'hellotest_database_query',arguments:{entity:'test_cases'}}
    ],
    dispatch:async(name)=>{invoked.push(name);active++;maxActive=Math.max(maxActive,active);await new Promise(resolve=>setTimeout(resolve,5));active--;
      return name==='hellotest_graph_context'?{nodes:[{id:'src-story-12',source_id:'src-story-12'}],edges:[{id:'e1',source:'src-story-12',target:'src-tc-1',type:'TESTS',provenance_type:'DETERMINISTIC',evidence_ids:['K-proof']}],
        evidence:[{evidence_id:'K-proof',source_id:'src-tc-1',content:'The test verifies STORY-12.',citation:{id:'K-proof',source_id:'src-tc-1'}}]}:{nodes:[]};},
    continuePlan:async()=>({read_tools:[{name:'hellotest_graph_trace',arguments:{source:{kind:'requirement',ref_id:'story-12'},target:{kind:'test_case',ref_id:'tc-1'}}},
      {name:'hellotest_context_graph_list',arguments:{limit:5}}]})
  });
  assert.equal(maxActive,3,'independent reads execute concurrently');
  assert.equal(invoked.length,4,'one continuation model call consumes the fifth shared slot');
  assert.equal(result.tool_calls_used,4);
  assert.equal(result.planner_calls,1);
  assert.equal(result.calls.length,5);
  assert.deepEqual(result.source_ids,['src-tc-1','src-story-12']);
  assert.equal(result.evidence.length,1);
  assert.equal(result.relationships.length,1);
});

test('tool failure becomes a visible gap and does not fail the assistant turn',async()=>{
  const result=await loop.run({intentClass:'investigation',maxCalls:1,deadlineAt:Date.now()+1000,
    proposedCalls:[{name:'hellotest_graph_resolve',arguments:{query:'RUN-3'}}],
    dispatch:async()=>{throw Object.assign(new Error('hidden detail'),{code:'MCP_ACCESS_DENIED'});}});
  assert.equal(result.status,'failed');
  assert.deepEqual(result.gaps,['hellotest_graph_resolve did not return a verified read result.']);
  assert.ok(!JSON.stringify(result).includes('hidden detail'));
});
