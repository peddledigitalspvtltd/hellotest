const db=require('@hellotest/platform/backend/src/db');
const obsDb=require('@hellotest/platform/backend/src/obsDb');
const {getOptionalEvidenceAccess}=require('@hellotest/platform/backend/services/optionalEvidenceAccess.service');
const executions=require('@hellotest/testing/backend/services/execution.service');
const {parseStructuredLogs}=require('@hellotest/platform/backend/src/domain/executionStepEvidence');
const {parseJsonValue}=require('@hellotest/platform/backend/src/utils/testStepAutomation');
const execution=require('@hellotest/knowledge/backend/services/knowledgeExecution.service');
const rules=require('./automationRepairRules');
const {repairProjection}=require('./automationRepairContext');
const {collectRepairEvidence}=require('./automationRepairEvidence');
const apiRepair=require('../lib/verification/automationApiRepair');
const permissions=['automation.code.view','automation.view','testcase.view','run.view','result.view'];
const reject=(message,status=409)=>{throw rules.fail(message,status);};
const executableStep=step=>step.step_type==='api' ? Boolean(apiRepair.executableRequest(step)) : step.step_type==='web'&&Boolean(step.automation_code);
const frozenRun=run=>({build:run.build,parameter_scope:run.parameter_scope_default,data_options:run.test_data_options,
  environment:run.test_environment_snapshot,configuration:run.test_configuration_snapshot,data:run.test_data_set_snapshot,
  hooks:run.execution_hooks,validation:run.repair_validation});
const failureFingerprint=(run,steps,caseSnapshot)=>rules.hash({run:frozenRun(run),case:caseSnapshot,steps,
  result_id:run.failure_result_id,error:run.failure_error,logs:run.failure_logs});
async function failureIsCurrent(projectId,base,{lock=false}={}) {
  if(!base.failure_source_hash)return true; // Earlier proposals still require all three fresh runner checks.
  const run=await db.prepare(`SELECT e.*,r.id AS failure_result_id,r.logs AS failure_logs,r.error AS failure_error FROM executions e JOIN execution_results r ON r.execution_id=e.id WHERE e.project_id=? AND e.id=? AND r.test_case_id=? AND r.id=? AND r.status='failed'${lock?' FOR SHARE OF e,r':''}`).get(projectId,base.execution_id,base.test_case_id,base.failure_result_id);
  if(!run)return false;
  const steps=await db.prepare(`SELECT * FROM execution_step_snapshots WHERE execution_id=? AND test_case_id=? ORDER BY step_order${lock?' FOR SHARE':''}`).all(base.execution_id,base.test_case_id);
  const snapshot=await db.prepare(`SELECT * FROM execution_case_snapshots WHERE execution_id=? AND test_case_id=?${lock?' FOR SHARE':''}`).get(base.execution_id,base.test_case_id);
  execution.assertActive();
  return failureFingerprint(run,steps,snapshot)===base.failure_source_hash;
}
async function assertFailureCurrent(projectId,base,options={lock:true}) {
  if(!await failureIsCurrent(projectId,base,options))reject('The recorded failure evidence or frozen test data changed during review. Generate a new repair proposal.');
}
async function source(projectId,caseId) {
  execution.assertActive();
  const test=await db.prepare('SELECT t.*,a.type AS app_type FROM test_cases t JOIN app_types a ON a.id=t.app_type_id WHERE a.project_id=? AND t.id=?').get(projectId,caseId);
  if(!test)reject('The Test Case is unavailable in this project.',404);
  const steps=await db.prepare('SELECT * FROM test_steps WHERE test_case_id=? ORDER BY step_order,id LIMIT 201').all(caseId);
  return {test,steps,hash:rules.hash([test,steps])};
}
async function prepare({projectId,appTypeId,user,input={}}) {
  execution.assertActive();
  const access=await getOptionalEvidenceAccess(user,projectId,permissions);
  const unavailable=detail=>({status:'needs_evidence',detail});
  if(permissions.some(code=>!access[code]))return unavailable('Automation, Test Case and Run evidence permissions are required for a typed repair.');
  if(typeof input.test_case_id!=='string'||!input.test_case_id)return unavailable('Select a Test Case and a failed Run to prepare a typed repair.');
  const current=await source(projectId,input.test_case_id);
  if(appTypeId&&current.test.app_type_id!==appTypeId)reject('The Test Case belongs to another application.',400);
  if(!['web','api','unified'].includes(current.test.app_type)||current.test.automated!=='yes'||!current.steps.length||current.steps.length>200||!current.steps.every(executableStep))return unavailable('Typed repair supports up to 200 executable Web and API sections. Manual or native mobile sections need their own authored repair.');
  const failed=await db.prepare(`SELECT e.*,r.id AS failure_result_id,r.logs AS failure_logs,r.error AS failure_error FROM executions e JOIN execution_results r ON r.execution_id=e.id WHERE e.project_id=? AND r.test_case_id=? AND r.status='failed' AND (?='' OR e.id=?) AND (?='' OR e.build=?) AND (?='' OR e.test_environment_id=?) ORDER BY r.created_at DESC,r.id DESC LIMIT 1`).get(projectId,input.test_case_id,input.execution_id||'',input.execution_id||'',input.build||'',input.build||'',input.environment_id||'',input.environment_id||'');
  if(!failed?.build||!failed.test_environment_id)return unavailable('A recorded failed Run with an exact build and environment is required.');
  const oldSteps=await db.prepare('SELECT * FROM execution_step_snapshots WHERE execution_id=? AND test_case_id=? ORDER BY step_order').all(failed.id,input.test_case_id);
  const intent=steps=>steps.map(step=>[step.step_order,step.action||'',step.expected_result||'',step.step_type||'']);
  if(rules.hash(intent(oldSteps))!==rules.hash(intent(current.steps)))return unavailable('The case behavior changed since the failed Run. Record a current failure before repairing the changed specification.');
  const sourceChanged=rules.hash(rules.specification(oldSteps))!==rules.hash(rules.specification(current.steps));
  const observed=parseStructuredLogs(failed.failure_logs);
  const statuses=observed.stepStatuses;
  const failedOrders=new Set(oldSteps.filter(step=>statuses[step.snapshot_step_id]==='failed').map(step=>step.step_order));
  const failedIds=current.steps.filter(step=>failedOrders.has(step.step_order)).map(step=>step.id);
  if(!failedIds.length)return unavailable('The failed Run has no recorded failed-step evidence.');
  const focus=current.steps.find(step=>failedIds.includes(step.id));
  const oldFocus=oldSteps.find(step=>step.step_order===focus.step_order);
  const apiBaseUrl=parseJsonValue(failed.test_environment_snapshot,{})?.base_url;
  const failureEvidence=collectRepairEvidence(observed,oldFocus,failed.failure_error,failed.failure_result_id);
  if(focus.step_type==='api'){
    if(rules.hash(rules.specification([oldFocus]))!==rules.hash(rules.specification([focus]))||!apiRepair.apiAssertionReceipt(oldFocus,observed,{failure:true,baseUrl:apiBaseUrl}))return unavailable('The API repair needs a matching frozen request and recorded HTTP assertion failure. Record the current request in a fresh Run.');
    if(apiRepair.authoredTargets(focus,apiBaseUrl).length!==1)return unavailable('Record one exact intended HTTP method and endpoint in the case-owned step. A URL repair stays on the pinned request origin and preserves request data and assertions.');
    const detail=observed.stepApiDetails[oldFocus.snapshot_step_id];
    failureEvidence.api={request_method:detail.request.method,response_status:detail.response.status,failed_assertion_kinds:detail.assertions.filter(item=>!item.passed).map(item=>item.kind)};
  }
  if(oldSteps.filter(step=>step.step_order<focus.step_order).some(step=>statuses[step.snapshot_step_id]!=='passed'))return unavailable('The recorded failure does not establish successful prerequisites before the failed section. Record a complete current Run before proposing a focused repair.');
  if(focus.reusable_group_id||['shared','reusable'].includes(focus.group_kind))return unavailable('The first recorded failure belongs to a Shared Section Group. Review that shared definition before repairing subsequent case-specific instructions.');
  if(Buffer.byteLength(JSON.stringify(current.steps))>100000)return unavailable('The automation specification exceeds the repair context budget. Split the Test Case before reviewing it.');
  const failureCase=await db.prepare('SELECT * FROM execution_case_snapshots WHERE execution_id=? AND test_case_id=?').get(failed.id,current.test.id);
  if(!failureCase)return unavailable('The failed Run is missing its frozen case and test data snapshot. Record a complete current Run before proposing a repair.');
  execution.assertActive();
  const base={test_case_id:current.test.id,app_type_id:current.test.app_type_id,title:current.test.title,source_hash:current.hash,steps:current.steps,failed_step_ids:[focus.id],execution_id:failed.id,build:failed.build,environment_id:failed.test_environment_id,...(apiBaseUrl?{api_base_url:apiBaseUrl}:{}),
    failure_result_id:failed.failure_result_id,failure_source_hash:failureFingerprint(failed,oldSteps,failureCase)};
  const projection=repairProjection({test:current.test,steps:current.steps,focus,base,failureEvidence,sourceChanged});
  if(!projection)return unavailable('The exact failed section and complete case intent exceed the repair context budget. Split the case or reduce oversized diagnostic/source content before requesting a repair; no incomplete specification was sent.');
  const triage=failureEvidence.triage;
  if(['timing','environment','expected_result'].includes(triage?.route))return {status:'triaged',detail:triage.next_action,triage,projection};
  return {status:'eligible',base,projection,triage};
}
async function save(projectId,user,sessionId,prepared,patch) {
  execution.assertActive();
  const triage=prepared.triage ? {triage:prepared.triage} : {};
  if(!patch||prepared.status!=='eligible')return {status:prepared.status==='triaged'?'triaged':'not_proposed',detail:prepared.detail||'The model did not propose a supported section repair.',...triage};
  return db.transaction(async()=>{
    await db.query("SET LOCAL statement_timeout='10s'");
    rules.validateStoredPatch(prepared.base,patch);
    const current=await source(projectId,prepared.base.test_case_id);
    if(current.hash!==prepared.base.source_hash)reject('The Test Case changed during the AI review. Review the current revision.');
    await assertFailureCurrent(projectId,prepared.base);
    execution.assertActive();
    await db.prepare('INSERT INTO ai_automation_repairs(id,project_id,test_case_id,session_id,base,patch,created_by) VALUES(?,?,?,?,?,?,?)').run(sessionId,projectId,prepared.base.test_case_id,sessionId,prepared.base,patch,user.id);
    execution.assertActive();
    return {id:sessionId,project_id:projectId,status:'proposal',patch,detail:'A typed proposal is saved. Runner verification and explicit review are required before applying.',...triage};
  })();
}
async function record(projectId,id,lock=false) {
  const row=await db.prepare(`SELECT * FROM ai_automation_repairs WHERE project_id=? AND id=?${lock?' FOR UPDATE':''}`).get(projectId,id);
  if(!row)reject('Repair proposal not found.',404);return row;
}
async function runEvidence(id,lock=false) {
  const run=await db.prepare('SELECT * FROM executions WHERE id=?').get(id);
  if(!run)return null;
  const cases=await db.prepare(`SELECT * FROM execution_case_snapshots WHERE execution_id=? ORDER BY test_case_id${lock?' FOR SHARE':''}`).all(id);
  const steps=await db.prepare(`SELECT * FROM execution_step_snapshots WHERE execution_id=? ORDER BY test_case_id,step_order${lock?' FOR SHARE':''}`).all(id);
  const fixed={...frozenRun(run),cases,steps};
  const jobs=await obsDb.prepare(`SELECT id,test_case_id,status,completed_at,payload,runtime_state FROM test_engine_jobs WHERE execution_id=? ORDER BY id LIMIT 51${lock?' FOR SHARE':''}`).all(id);
  return {hash:rules.hash(fixed),steps,jobs,status:run.status};
}
async function verification(row,lock=false) {
  if(!row.validation)return {status:'unverified',checks:[]};
  const receipts={};for(const phase of ['original','patched','negative'])receipts[phase]=await runEvidence(row.validation[phase].id,lock);
  return rules.evaluate(row.validation,receipts,row.patch.step_order,row.validation.oracle_order);
}
async function load(projectId,id) {
  const row=await record(projectId,id),current=await source(projectId,row.test_case_id),checked=await verification(row);
  const sourceCurrent=current.hash===row.base.source_hash;
  const failureCurrent=row.applied_at?null:await failureIsCurrent(projectId,row.base);
  const neighbors=await db.prepare(`SELECT id,title FROM test_cases WHERE app_type_id=? AND id<>? AND automated='yes' ORDER BY title,id LIMIT 201`).all(row.base.app_type_id,row.test_case_id);
  const dataSets=await db.prepare(`SELECT id,name FROM test_data_sets WHERE project_id=? AND (app_type_id=? OR app_type_id IS NULL) AND mode='key_value' ORDER BY name,id LIMIT 201`).all(projectId,row.base.app_type_id);
  return {id:row.id,status:row.applied_at?'applied':sourceCurrent&&failureCurrent?checked.status:'stale',patch:row.patch,source_current:sourceCurrent,failure_current:failureCurrent,build:row.base.build,environment_id:row.base.environment_id,
    validation:row.validation,verification:checked,neighbors:neighbors.slice(0,200),data_sets:dataSets.slice(0,200),inventory_truncated:neighbors.length>200||dataSets.length>200,
    verification_scope:{focused_step_id:row.patch.step_id,focused_step_order:row.patch.step_order,total_sections:row.base.steps.length,successor_sections:row.base.steps.filter(step=>step.step_order>row.patch.step_order).length,execution:row.base.steps.some(step=>step.step_type==='api')?'whole_case_frozen_runtime':'whole_case_fresh_browser'},
    assertions:row.base.steps.filter(step=>step.step_order>=row.patch.step_order&&rules.hasProtectedAssertion(step)).map(step=>({id:step.id,step_order:step.step_order,label:step.expected_result}))};
}
async function plan(projectId,id,user,input) {
  execution.assertActive();
  return db.transaction(async()=>{
    await db.query("SET LOCAL statement_timeout='10s'");
    const row=await record(projectId,id,true);
    rules.validateStoredPatch(row.base,row.patch);
    if(row.validation)return load(projectId,id);
    const current=await source(projectId,row.test_case_id);
    if(current.hash!==row.base.source_hash)reject('The authored Test Case changed. Generate a new proposal.');
    if(!Array.isArray(input.neighbor_ids)||input.neighbor_ids.some(id=>typeof id!=='string'))reject('Choose neighboring Test Cases.',400);
    const neighbors=[...new Set(input.neighbor_ids)];
    if(neighbors.length>5||neighbors.includes(row.test_case_id))reject('Choose up to five neighboring Test Cases, excluding the repaired case.',400);
    for(const neighbor of neighbors){const item=await source(projectId,neighbor);if(item.test.app_type_id!==row.base.app_type_id||item.test.automated!=='yes'||!item.steps.length||!item.steps.every(executableStep))reject('Neighbors must be executable Web or API Test Cases in the same application.',400);}
    const oracle=row.base.steps.find(step=>step.id===input.oracle_step_id&&rules.hasProtectedAssertion(step));
    if(!oracle||oracle.step_order<row.patch.step_order)reject('Choose an existing assertion in or after the repaired section.',400);
    if(typeof input.fixture_contract!=='string'||input.fixture_contract.trim().length<30||input.fixture_contract.length>2000)reject('Describe the isolated fixture/reset procedure and known-negative outcome (30–2000 characters).',400);
    const negative=await db.prepare("SELECT id FROM test_data_sets WHERE id=? AND project_id=? AND (app_type_id=? OR app_type_id IS NULL) AND mode='key_value'").get(input.negative_data_set_id,projectId,row.base.app_type_id);
    if(!negative)reject('Choose a project key/value data set that exercises a known-invalid outcome.',400);
    const original=await db.prepare('SELECT * FROM executions WHERE id=? AND project_id=?').get(row.base.execution_id,projectId);
    const originalCase=await db.prepare('SELECT * FROM execution_case_snapshots WHERE execution_id=? AND test_case_id=?').get(original?.id||'',row.test_case_id);
    await assertFailureCurrent(projectId,row.base);
    if(!originalCase||negative.id===originalCase.test_data_set_id||negative.id===original.test_data_set_id)reject('The negative fixture must differ from the original fixture.',400);
    if([originalCase.test_data_set_snapshot,original.test_data_set_snapshot].some(data=>data?.mode==='table'&&data.rows?.length>1))reject('Typed validation requires a single key/value fixture; table-driven attempts need separate repairs.',400);
    const originalSteps=await db.prepare('SELECT * FROM execution_step_snapshots WHERE execution_id=? AND test_case_id=? ORDER BY step_order FOR SHARE').all(original.id,row.test_case_id);
    if(originalSteps.length!==row.base.steps.length||new Set(originalSteps.map(step=>step.step_order)).size!==originalSteps.length||rules.hash(originalSteps.map(step=>step.step_order))!==rules.hash(row.base.steps.map(step=>step.step_order)))reject('The failed Run no longer has the complete ordered frozen section bindings. Generate a new repair proposal.');
    const originalSharedHash=rules.hash(rules.sharedBindings(originalSteps));
    const validation={oracle_order:oracle.step_order,fixture_contract:input.fixture_contract.trim(),created_by:user.id,created_at:new Date().toISOString()};
    const changedStep=row.base.steps.find(step=>step.id===row.patch.step_id);
    const stepPatch=rules.stepPatch(changedStep,row.patch);
    for(const phase of ['original','patched','negative']) {
      execution.assertActive();
      const caseIds=phase==='patched'?[row.test_case_id,...neighbors]:[row.test_case_id];
      const created=await executions.createExecution({project_id:projectId,app_type_id:row.base.app_type_id,test_case_ids:caseIds,test_environment_id:row.base.environment_id,test_configuration_id:original.test_configuration_id,test_data_set_id:phase==='negative'?negative.id:original.test_data_set_id,build:row.base.build,release_id:original.release_id,created_by:user.id,execution_mode:'manual',name:`Repair ${phase}: ${row.base.title}`.slice(0,255),source_idempotency_key:`repair:${id}:${phase}`});
      execution.assertActive();
      await db.prepare('UPDATE executions SET test_environment_snapshot=?,test_configuration_snapshot=?,test_data_set_snapshot=?,execution_hooks=?,repair_validation=?,parameter_scope_default=?,test_data_options=? WHERE id=?').run(original.test_environment_snapshot,original.test_configuration_snapshot,phase==='negative'?(await db.prepare('SELECT test_data_set_snapshot FROM executions WHERE id=?').get(created.id)).test_data_set_snapshot:original.test_data_set_snapshot,original.execution_hooks,{proposal_id:id,phase},original.parameter_scope_default||'t',original.test_data_options||{},created.id);
      const copied=['parameter_values','parameter_template_values','suite_parameter_values','suite_parameter_template_values','test_data_options','test_data_set_id','test_data_set_name','test_data_set_snapshot','data_set_source','execution_hooks'];
      await db.prepare(`UPDATE execution_case_snapshots SET ${copied.map(key=>`${key}=?`).join(',')} WHERE execution_id=? AND test_case_id=?`).run(...copied.map(key=>originalCase[key]),created.id,row.test_case_id);
      if(phase==='negative')await db.prepare(`UPDATE execution_case_snapshots SET test_data_set_id=?,test_data_set_snapshot=(SELECT test_data_set_snapshot FROM executions WHERE id=?),data_set_source='run' WHERE execution_id=? AND test_case_id=?`).run(negative.id,created.id,created.id,row.test_case_id);
      await db.prepare(`UPDATE execution_step_snapshots AS target SET shared_parameter_values=frozen.shared_parameter_values,shared_parameter_template_values=frozen.shared_parameter_template_values,shared_parameter_sensitive_names=frozen.shared_parameter_sensitive_names FROM execution_step_snapshots AS frozen WHERE target.execution_id=? AND target.test_case_id=? AND frozen.execution_id=? AND frozen.test_case_id=target.test_case_id AND frozen.step_order=target.step_order`).run(created.id,row.test_case_id,original.id);
      if(phase!=='original'){
        if(row.patch.kind==='replace_api_url')await db.prepare('UPDATE execution_step_snapshots SET api_request=? WHERE execution_id=? AND test_case_id=? AND step_order=?').run(stepPatch.api_request,created.id,row.test_case_id,row.patch.step_order);
        else await db.prepare('UPDATE execution_step_snapshots SET automation_code=? WHERE execution_id=? AND test_case_id=? AND step_order=?').run(stepPatch.automation_code,created.id,row.test_case_id,row.patch.step_order);
      }
      executions.invalidateExecutionCache(created.id);
      const evidence=await runEvidence(created.id);
      if(rules.hash(rules.sharedBindings(evidence.steps.filter(step=>step.test_case_id===row.test_case_id)))!==originalSharedHash)reject('The validation Run did not retain the failed Run\'s frozen per-section shared inputs.');
      if(rules.hash(rules.specification(evidence.steps.filter(step=>step.test_case_id===row.test_case_id)))!==rules.hash(rules.specification(row.base.steps.map(step=>phase!=='original'&&step.id===row.patch.step_id?{...step,...stepPatch}:step))))reject('The run snapshot differs from the pinned repair specification.');
      validation[phase]={id:created.id,case_ids:caseIds,hash:evidence.hash};
    }
    execution.assertActive();
    await db.prepare('UPDATE ai_automation_repairs SET validation=? WHERE id=?').run(validation,id);
    execution.assertActive();
    return load(projectId,id);
  })();
}
async function start(projectId,id,user,input) {
  execution.assertActive();
  const row=await record(projectId,id);
  rules.validateStoredPatch(row.base,row.patch);
  if(row.applied_at||!row.validation)reject('Prepare the repair validation before starting it.');
  if((await source(projectId,row.test_case_id)).hash!==row.base.source_hash)reject('The source Test Case changed.');
  const order=['original','patched','negative'],phase=input.phase,index=order.indexOf(phase);
  if(index<0)reject('Choose a validation phase.',400);
  const checked=await verification(row);
  if(checked.checks.slice(0,index).some(check=>check.status!=='passed'))reject('Complete the preceding validation checks first.');
  const item=row.validation[phase],evidence=await runEvidence(item.id);
  if(evidence?.hash!==item.hash)reject('The pinned validation run changed. Generate a new proposal.');
  if(evidence.status==='queued'){
    await assertFailureCurrent(projectId,row.base,{lock:false});
    const engine=await require('@hellotest/integration/backend/services/integration.service').getActiveIntegrationByTypeForProject('testengine',projectId);
    if(!engine)reject('Connect an active Test Engine in Integrations before starting validation.',400);
    execution.assertActive();
    executions.invalidateExecutionCache(item.id);await executions.startExecution(item.id,{initiated_by:user.id,execution_mode:'remote'});
  }
  return load(projectId,id);
}
async function apply(projectId,id,user) {
  execution.assertActive();
  return obsDb.transaction(async()=>db.transaction(async()=>{
    await db.query("SET LOCAL statement_timeout='8s'");
    await obsDb.query("SET LOCAL statement_timeout='8s'");
    const row=await record(projectId,id,true);
    if(row.applied_at)return {applied:true,id};
    rules.validateStoredPatch(row.base,row.patch);
    await db.prepare('SELECT id FROM test_cases WHERE id=? FOR UPDATE').get(row.test_case_id);
    await db.prepare('SELECT id FROM test_steps WHERE test_case_id=? FOR UPDATE').all(row.test_case_id);
    const current=await source(projectId,row.test_case_id);
    if(current.hash!==row.base.source_hash)reject('The authored Test Case changed. Review a new proposal.');
    await assertFailureCurrent(projectId,row.base);
    await db.prepare('SELECT id FROM executions WHERE id IN (?,?,?) FOR SHARE').all(...['original','patched','negative'].map(phase=>row.validation?.[phase]?.id||''));
    const checked=await verification(row,true);
    if(checked.status!=='verified')reject('Every pinned runner check must pass before applying a repair.');
    execution.assertActive();
    const step=current.steps.find(item=>item.id===row.patch.step_id);
    await require('@hellotest/testing/backend/services/testStep.service').updateTestStep(row.patch.step_id,rules.stepPatch(step,row.patch),{syncSharedGroup:false});
    await db.prepare('UPDATE test_cases SET updated_at=CURRENT_TIMESTAMP WHERE id=?').run(row.test_case_id);
    await db.prepare('UPDATE ai_automation_repairs SET verification=?,applied_at=CURRENT_TIMESTAMP,applied_by=? WHERE id=?').run(checked,user.id,id);
    execution.assertActive();
    return {applied:true,id,patch_hash:row.patch.hash,...(row.patch.kind==='replace_api_url'?{previous_url:row.patch.before}:{previous_code:row.patch.before})};
  })())();
}
module.exports={validatePatch:rules.patch,prepare,save,load,plan,start,apply,permissions,modelContract:require('./automationRepairContext').MODEL_CONTRACT};
