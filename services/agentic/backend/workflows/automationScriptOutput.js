const { incompleteAutomation, verificationId, needsExecutionReview } = require('./automationResult');

const FORMAT = 'automation-scripts-v1';
const select = (source, keys) => Object.fromEntries(keys.filter(key=>Object.hasOwn(source || {},key)).map(key=>[key,source[key]]));
const stepIdentity = ['id','step_order','step_type','action','expected_result'];
const list = value => Array.isArray(value) ? value : [];

function projectIssue(issue) {
  if (!issue || typeof issue !== 'object') return issue;
  return {
    ...select(issue,['case_index','client_id','code','message','required_parameters','required_context','review_prior_actions','outcome_unknown','reconciliation_required']),
    ...(Array.isArray(issue.blocked_steps) ? {blocked_steps:issue.blocked_steps.map(step=>select(step,['step_id','step_order','reason','required_parameters','required_context']))} : {})
  };
}

function projectScript(draft) {
  if (!draft || typeof draft !== 'object') return draft;
  const incomplete = incompleteAutomation(draft);
  const completed = new Set(list(draft.completed_step_ids));
  const receipt = verificationId(draft);
  return {
    ...select(draft,['client_id','case_index','title','completion_status','completed_step_ids','completed_sections','total_sections','pending_step_ids']),
    steps:list(draft.steps).map(step=>({
      ...select(step,stepIdentity),
      ...(!incomplete || completed.has(step.id) ? select(step, ['automation_code','api_request']) : {})
    })),
    ...(draft.validation?.status ? {validation:{status:draft.validation.status}} : {}),
    ...(draft.executable?.code && !incomplete ? {executable:select(draft.executable,['filename','language','framework','code'])} : {}),
    verification_status:receipt ? 'verified' : 'unverified',
    ...(receipt ? {verification:{status:'passed',verification_id:receipt}} : {}),
    ...(needsExecutionReview(draft) ? {review_required:true} : {}),
    ...(draft.required_inputs ? {required_inputs:projectIssue(draft.required_inputs)} : {}),
    ...(Array.isArray(draft.blocked_steps) ? {blocked_steps:projectIssue(draft).blocked_steps} : {}),
    ...(draft.live_validation?.status === 'blocked' ? {live_validation:select(draft.live_validation,['status','reason','stopped_at_step_id','stopped_at_step_order'])} : {}),
    ...(draft.side_effects?.browser_effect_dispatched ? {side_effects:{browser_effect_dispatched:true}} : {})
  };
}

function projectRow(row) {
  if (!row || typeof row !== 'object') return row;
  return {
    ...select(row,['story_id','story_revision','case_index','client_id','title','saved_automation_case_id']),
    ...(row.story ? {story:select(row.story,['id','title'])} : {}),
    ...(row.manual_case ? {manual_case:select(row.manual_case,['id','display_id','title'])} : {}),
    ...(Object.hasOwn(row,'automation') ? {automation:Array.isArray(row.automation) ? row.automation.map(projectScript) : projectScript(row.automation)} : {}),
    ...(Object.hasOwn(row,'automation_input_required') ? {automation_input_required:Array.isArray(row.automation_input_required)
      ? row.automation_input_required.map(projectIssue) : projectIssue(row.automation_input_required)} : {}),
    ...(Array.isArray(row.automation_failures) ? {automation_failures:row.automation_failures.map(projectIssue)} : {}),
    ...(row.automation_failure ? {automation_failure:projectIssue(row.automation_failure)} : {})
  };
}

function projectAutomationScriptOutput(output) {
  if (output?.artifact_task !== 'automation-engineer' || output.format === FORMAT) return output;
  return {
    ...select(output,['artifact_task','generation_mode','publication_status','requires_human_review','processed','outcome',
      'failed_case_count','partial_case_count','input_required_count','library_publication','partial']),
    format:FORMAT,
    ...(output.verification?.status ? {verification:{status:output.verification.status}} : {}),
    data:Array.isArray(output.data) ? output.data.map(projectRow) : projectRow(output.data)
  };
}

module.exports = { projectAutomationScriptOutput };
