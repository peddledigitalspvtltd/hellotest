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

const intentModes = new Set(['plan','reconcile','fidelity']);
const intentResolutions = new Set(['use_equivalent','decompose','explore','ask_user','blocked','fidelity']);
const clip = (value, length) => typeof value === 'string' ? value.replace(/\s+/g,' ').trim().slice(0, length) : '';
/** Routes tried or ranked when a control was not on the page: bounded plain text, no refs. */
const projectRoutes = routes => list(routes).slice(0, 3).map((route, index) => ({rank:Number.isSafeInteger(route?.rank) && route.rank >= 1 && route.rank <= 9 ? route.rank : index + 1,
  role:clip(route?.role, 40), name:clip(route?.name, 120), action:['expand','open'].includes(route?.action) ? route.action : 'open',
  ...(clip(route?.rationale, 240) ? {rationale:clip(route.rationale, 240)} : {})})).filter(route => route.name);
/** Agent decisions about wording, granularity and fidelity: bounded plain text, no refs, evidence or provider payloads. */
function projectIntentReview(items) {
  return list(items).slice(0, 60).flatMap(item => {
    if (!intentModes.has(item?.mode) || !intentResolutions.has(item.resolution)) return [];
    const questions = list(item.questions).slice(0, 3).map((question, index) => ({
      id: /^q[1-9]$/.test(question?.id) ? question.id : `q${index + 1}`, question: clip(question?.question, 300),
      options: list(question?.options).slice(0, 4).map(option => ({label:clip(option?.label, 80), value:clip(option?.value, 120)})).filter(option => option.label)
    })).filter(question => question.question);
    const equivalents = list(item.equivalents).slice(0, 4).map(match => ({authored_label:clip(match?.authored_label, 120), name:clip(match?.name, 120), role:clip(match?.role, 40),
      confidence:['high','medium','low'].includes(match?.confidence) ? match.confidence : 'low', rationale:clip(match?.rationale, 240)})).filter(match => match.authored_label && match.name);
    const substeps = list(item.substeps).slice(0, 6).map(step => clip(step, 240)).filter(Boolean);
    const alternatives = projectRoutes(item.alternatives);
    const gaps = list(item.gaps).slice(0, 4).map(gap => ({kind:clip(gap?.kind, 60), detail:clip(gap?.detail, 200)})).filter(gap => gap.kind && gap.detail);
    return [{...(Number.isSafeInteger(item.step_order) ? {step_order:item.step_order} : {}), mode:item.mode, resolution:item.resolution,
      ...(equivalents.length ? {equivalents} : {}), ...(substeps.length ? {substeps} : {}), ...(questions.length ? {questions} : {}), ...(alternatives.length ? {alternatives} : {}), ...(gaps.length ? {gaps} : {}),
      ...(clip(item.summary, 400) ? {summary:clip(item.summary, 400)} : {})}];
  });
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
    ...(draft.live_validation?.status === 'blocked' ? {live_validation:{...select(draft.live_validation,['status','reason','kind','stopped_at_step_id','stopped_at_step_order','observation_error_code','needs_decision','model_asserted','questions']),
      ...(projectRoutes(draft.live_validation.explored_routes).length ? {explored_routes:projectRoutes(draft.live_validation.explored_routes)} : {}),
      ...(list(draft.live_validation.completed_form_fields).length ? {completed_form_fields:list(draft.live_validation.completed_form_fields).filter(name => typeof name === 'string').map(name => clip(name, 80)).filter(Boolean).slice(0, 12)} : {})}} : {}),
    ...(draft.token_usage && typeof draft.token_usage === 'object' ? {token_usage:Object.fromEntries(['calls','prompt_tokens','completion_tokens','cached_tokens','total_tokens','budget','compactions','recoveries','used_ratio'].filter(key=>Number.isFinite(draft.token_usage[key]) && draft.token_usage[key] >= 0).map(key=>[key,draft.token_usage[key]]))} : {}),
    ...(Array.isArray(draft.intent_review) && draft.intent_review.length ? {intent_review:projectIntentReview(draft.intent_review)} : {}),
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
