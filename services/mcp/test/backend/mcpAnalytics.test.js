const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {createRequire}=require('node:module');
const file=require.resolve('../../backend/analytics'),local=createRequire(file);
function fixture({groups=[],vocabulary={status:['open','closed']},applicationProject='project-a'}={}){
 const calls=[],permissions=[],module={exports:{}};
 const select=async(sql,...values)=>{
  calls.push({sql,values});
  if(sql.startsWith('SELECT project_id FROM app_types'))return applicationProject?[{project_id:applicationProject}]:[];
  if(/GROUP BY/.test(sql))return groups;
  const dimension=['severity','priority','automation_status','execution_mode'].find(name=>sql.includes(`.${name})`))||'status';
  return (vocabulary[dimension]||[]).map(value=>({value}));
 };
 new Function('require','module','exports',fs.readFileSync(file,'utf8'))(id=>{
  if(id==='./readDatabase')return {all:select};
  if(id==='./auth')return {permit:async(actor,permission)=>permissions.push({project:actor.projectId,permission}),fail:(message,statusCode=400,code='MCP_INVALID_ARGUMENT')=>Object.assign(new Error(message),{statusCode,code,publicMessage:message})};
  return local(id);
 },module,module.exports);
 return {analytics:module.exports,calls,permissions};
}
const actor={projectId:'project-a',user:{id:'member'}};
const parse=args=>fixture().analytics.schema.parse(args);

test('the published schema is closed, bounded and defaults to a project-wide count',()=>{
 const {analytics}=fixture();
 assert.deepEqual(analytics.schema.parse({entity:'defects'}),{entity:'defects',measure:'count',group_by:[],filters:{},timeout_ms:8000});
 for(const bad of [{entity:'users'},{entity:'defects',group_by:['status','priority','severity']},{entity:'defects',sql:'SELECT 1'},{entity:'defects',days:1},{entity:'defects',days:31},{entity:'defects',group_by:['assignee']}])
  assert.equal(analytics.schema.safeParse(bad).success,false,JSON.stringify(bad));
});

test('a breakdown is permission-checked for the entity, read from the project projection and returned as cited evidence',async()=>{
 const {analytics,calls,permissions}=fixture({groups:[{label:'open',label_2:'high',count:3},{label:'closed',label_2:'low',count:2}],vocabulary:{status:['open','closed'],severity:['high','low']}});
 const result=await analytics.query(actor,parse({entity:'defects',group_by:['status','severity']}));
 assert.deepEqual(permissions,[{project:'project-a',permission:'feedback.view'}]);
 assert.equal(result.source,'authorized_aggregate_projection');
 assert.equal(result.gap,null);
 assert.equal(result.evidence.length,1);
 assert.equal(result.evidence[0].source_id,'live-project-project-a-aggregate-bugs');
 const fact=JSON.parse(result.evidence[0].content);
 assert.equal(fact.computed_fact,true);assert.equal(fact.total,5);assert.deepEqual(fact.group_dimensions,['status','severity']);
 assert.equal(result.summary.group_count,2);
 const grouped=calls.find(call=>/GROUP BY/.test(call.sql));
 assert.deepEqual(grouped.values,['project-a'],'the project comes from the verified credential, never from an argument');
 assert.match(grouped.sql,/feedback\.project_id = \?/);
});

test('a filter value the project does not use returns the valid values instead of a silent zero',async()=>{
 const {analytics}=fixture();
 const result=await analytics.query(actor,parse({entity:'defects',filters:{status:['fail']}}));
 assert.deepEqual(result.evidence,[]);
 assert.match(result.gap,/No status value matches "fail"/);
 assert.deepEqual(result.vocabulary.status,['open','closed']);
});

test('an application filter must belong to the credential project, and unsupported specifications fail before any read',async()=>{
 const foreign=fixture({applicationProject:'project-b'});
 await assert.rejects(foreign.analytics.query(actor,parse({entity:'defects',app_type_id:'app-b'})),{code:'MCP_GRAPH_SCOPE'});
 assert.ok(!foreign.calls.some(call=>/GROUP BY|DISTINCT/.test(call.sql)));
 const invalid=fixture();
 await assert.rejects(invalid.analytics.query(actor,parse({entity:'test_runs',group_by:['severity']})),{code:'MCP_INVALID_ARGUMENT',message:/cannot be grouped by severity/});
 assert.equal(invalid.calls.length,0);
 assert.deepEqual(invalid.permissions,[],'validation precedes any database work');
});

test('an oversized breakdown is declined with guidance rather than sampled',async()=>{
 const wide=Array.from({length:30},(_,index)=>({label:`2026-11-${String(index+1).padStart(2,'0')}`,label_2:'x',count:1}));
 const {analytics}=fixture({groups:[...wide,...wide.map(row=>({...row,label_2:'y'})),...wide.map(row=>({...row,label_2:'z'}))],vocabulary:{status:['x','y','z']}});
 const result=await analytics.query(actor,parse({entity:'test_results',group_by:['status'],days:30}));
 assert.deepEqual(result.evidence,[]);assert.match(result.gap,/too many groups/);
});
