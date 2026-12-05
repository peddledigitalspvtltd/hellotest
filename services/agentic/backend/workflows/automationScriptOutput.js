const { incompleteAutomation, verificationId, needsExecutionReview } = require('./automationResult');

const FORMAT = 'automation-scripts-v1';
const select = (source, keys) => Object.fromEntries(keys.filter(key=>Object.hasOwn(source || {},key)).map(key=>[key,source[key]]));
const stepIdentity = ['id','step_order','step_type','action','expected_result'];
const list = value => Array.isArray(value) ? value : [];
const groundingStates = new Set(['observed','entry_inspected','blocked','not_established']);
const verificationStates = new Set(['passed','failed','blocked','live_validation_blocked','receipt_mismatch','receipt_missing','not_requested','unsupported']);
const replayStatuses = new Set(['passed','failed','skipped','unknown','cancelled','timed_out']);
const replayDrivers = new Set(['native','playwright_test_cli']);
const actionOutcomes = new Set(['not_attempted','unknown','completed']);
const nonnegativeInteger = value => Number.isSafeInteger(value) && value >= 0;

function projectIssue(issue) {
  if (!issue || typeof issue !== 'object') return issue;
  return {
    ...select(issue,['case_index','client_id','code','message','required_parameters','required_context','review_prior_actions','outcome_unknown',
      'reconciliation_required','section_order','completed_sections','total_sections','operation_id','retryable']),
    ...(issue.resolution ? {resolution:select(issue.resolution,['cause','action','owner','retry'])} : {}),
    ...(Array.isArray(issue.validation_errors) ? {validation_errors:issue.validation_errors.slice(0,8)
      .map(error=>select(error,['path','keyword','required_property','issue','message']))} : {}),
    ...(Array.isArray(issue.validation_feedback) ? {validation_feedback:issue.validation_feedback.slice(0,8)
      .map(feedback=>select(feedback,['step_id','code','message']))} : {}),
    ...(Array.isArray(issue.blocked_steps) ? {blocked_steps:issue.blocked_steps.map(step=>select(step,['step_id','step_order','code','reason','required_parameters','required_context']))} : {})
  };
}

function projectVerification(draft, receipt) {
  const result = draft.verification;
  if (!result || incompleteAutomation(draft)) return undefined;
  const status = receipt ? 'passed' : result.status;
  if (!receipt && (!['failed','blocked'].includes(status) || draft.execution_evidence?.verification !== status)) return undefined;
  const summary = { status };
  if (receipt) summary.verification_id = receipt;
  if (replayStatuses.has(result.execution_status)) summary.execution_status = result.execution_status;
  if (replayDrivers.has(result.execution_driver)) summary.execution_driver = result.execution_driver;
  for (const key of ['completed_operations','assertion_count','repair_count']) {
    if (nonnegativeInteger(result[key])) summary[key] = result[key];
  }
  if (result.outcome_unknown === true) summary.outcome_unknown = true;
  const failure = result.failure;
  if (!receipt && typeof failure?.step_id === 'string' && nonnegativeInteger(failure.operation_index)
    && list(draft.steps).some(step => step?.id === failure.step_id)) {
    summary.failure = { step_id: failure.step_id, operation_index: failure.operation_index };
    if (actionOutcomes.has(failure.action_outcome)) summary.failure.action_outcome = failure.action_outcome;
  }
  return summary;
}

function projectScript(draft) {
  if (!draft || typeof draft !== 'object') return draft;
  const incomplete = incompleteAutomation(draft);
  const completed = new Set(list(draft.completed_step_ids));
  const receipt = verificationId(draft);
  const evidence = draft.execution_evidence;
  const verification = projectVerification(draft, receipt);
  return {
    ...select(draft,['client_id','case_index','title','completion_status','completed_step_ids','completed_sections','total_sections','pending_step_ids']),
    steps:list(draft.steps).map(step=>({
      ...select(step,stepIdentity),
      ...(!incomplete || completed.has(step.id) ? select(step, ['automation_code','api_request']) : {})
    })),
    ...(draft.validation?.status ? {validation:{status:draft.validation.status}} : {}),
    ...(draft.executable?.code && !incomplete ? {executable:select(draft.executable,['filename','language','framework','code'])} : {}),
    verification_status:receipt ? 'verified' : 'unverified',
    ...(verification ? {verification} : {}),
    ...(groundingStates.has(evidence?.grounding) && verificationStates.has(evidence?.verification)
      ? {execution_evidence:{grounding:evidence.grounding,verification:evidence.verification}} : {}),
    ...(needsExecutionReview(draft) ? {review_required:true} : {}),
    ...(draft.required_inputs ? {required_inputs:projectIssue(draft.required_inputs)} : {}),
    ...(Array.isArray(draft.blocked_steps) ? {blocked_steps:projectIssue(draft).blocked_steps} : {}),
    ...(draft.live_validation?.status === 'blocked' ? {live_validation:select(draft.live_validation,['status','reason','stopped_at_step_id','stopped_at_step_order','observation_error_code'])} : {}),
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
