const {semanticIssues,providerFailureMessages,prerequisiteFailureMessages,retainedSubjectFailureMessages}=require("./automationStepBuildErrors");
const {navigationHttpStatus,navigationHttpFailureMessage}=require("../browser/automationBrowserBootstrapFailure");
const {browserTransportMessages}=require("../browser/automationBrowserTransportError");
const {unsupportedBrowserFlowMessage}=require("../browser/automationBrowserFlowPolicy");

const upstreamBrowserFailures = Object.freeze({
  AUTOMATION_UPSTREAM_ACTION_OUTCOME_UNCONFIRMED: 'The browser could not confirm the action outcome. Inspect the application before taking another action. Previously saved Plan sections remain available.',
  AUTOMATION_UPSTREAM_ACTION_REPLAY_STALLED: 'Playwright had already confirmed an action that the model proposed again. Review its retained result and the remaining manual work. Previously saved Plan sections remain available.',
  AUTOMATION_UPSTREAM_SELECTOR_RECOVERY_STALLED: 'The model kept using a rejected or stale native target. Review the current browser evidence and the intended control to continue.',
  AUTOMATION_UPSTREAM_READ_STALLED: 'Repeated browser reads returned the same evidence. Review the last observed page and the outstanding manual expectation.',
  AUTOMATION_UPSTREAM_AUTHORED_ACTION_UNCONFIRMED: 'The browser evidence did not establish the authored action. Review the intended target and the retained evidence for this section.',
  AUTOMATION_UPSTREAM_AUTHORED_INPUT_UNCONFIRMED: 'The browser evidence did not establish the authored input. Review the configured value and the retained action evidence for this section.'
});
const upstreamModelFailures = Object.freeze({
  AUTOMATION_UPSTREAM_MODEL_PROPOSAL_STALLED: 'The model repeatedly returned an invalid browser request after correction feedback. Review the unfinished manual step and its required data. Previously saved Plan sections remain available.',
  AUTOMATION_UPSTREAM_MODEL_PROPOSAL_EXHAUSTED: 'The model reached its decision allowance before finishing this section. Review the outstanding manual action and expected result. Previously saved Plan sections remain available.',
  AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE: 'The generated instructions still lack a check for an authored outcome. Review the highlighted expected result and preserve every required assertion.'
});
const stages = new Set(['context','save','browser_startup','browser','model']);
const recoveryActions = new Set(['inspect_application','review_retained_evidence','retry_build']);
const nativeFailureStatuses = new Set(['unconfirmed','not_attempted','read_failed']);
const safeStepIds = values => Array.isArray(values) ? values.filter(id=>typeof id==='string'&&id.length<=100).slice(0,500) : [];
function nativeFailureSummary(value) {
  if (!value || !/^browser_[a-z0-9_]{1,48}$/.test(value.tool || '') || !/^[a-z][a-z0-9_]{1,80}$/.test(value.kind || '')
    || !nativeFailureStatuses.has(value.status)) return {};
  return {native_tool_failure:{tool:value.tool,kind:value.kind,status:value.status}};
}

function buildFailureProgress(error, { modelStarted = false } = {}) {
  const code = typeof error?.code === 'string' ? error.code : null;
  const httpStatus = code === 'AUTOMATION_BROWSER_NAVIGATION_HTTP_ERROR' ? navigationHttpStatus(error.http_status) : null;
  let stage;
  if (Object.hasOwn(providerFailureMessages, code) || Object.hasOwn(upstreamModelFailures, code)) stage = 'model';
  else if (Object.hasOwn(prerequisiteFailureMessages, code)) stage = 'context';
  else if (Object.hasOwn(retainedSubjectFailureMessages, code)) stage = 'context';
  else if (['AUTOMATION_DEPENDENCY_MISSING','AUTOMATION_FLOW_PLAN_INVALID','AUTOMATION_FLOW_PLAN_CONTEXT_INVALID','AUTOMATION_FLOW_BRIEF_REQUIRED','AUTOMATION_LINKED_MANUAL_SOURCE_REQUIRED','AUTOMATION_REPAIR_PLAN_REQUIRED','AUTOMATION_MANUAL_ORDER_CONFLICT','AUTOMATION_MANUAL_COVERAGE_INCOMPLETE','AUTOMATION_GOAL_OBLIGATIONS_INVALID'].includes(code)) stage = 'context';
  else if (error?.automation_stage === 'save') stage = 'save';
  else if (code === 'AUTOMATION_BROWSER_STARTUP_FAILED') stage = 'browser_startup';
  else if (Object.hasOwn(upstreamBrowserFailures, code)) stage = 'browser';
  else if (stages.has(error?.failure_stage)) stage = error.failure_stage;
  else if (/^(?:AUTOMATION_BROWSER_|AUTOMATION_SEMANTIC_REVIEW_|BROWSER_)/.test(code || '') || ['AUTOMATION_BUILD_DEADLINE','AUTOMATION_MCP_CAPABILITY_MISSING'].includes(code) || !modelStarted) stage = 'browser';
  else stage = 'model';
  const phase = { context: 'automation.agent.blocked', save: 'automation.agent.save.failed', browser_startup: 'automation.agent.browser.startup.failed',
    browser: 'automation.agent.browser.failed', model: 'automation.llm.failed' }[stage];
  const issues=code?.startsWith('AUTOMATION_SEMANTIC_REVIEW_')?semanticIssues(error.details?.semantic_issues):[];
  const recoveryAction = recoveryActions.has(error?.recovery_action) ? error.recovery_action : null;
  const baseMessage = Object.hasOwn(upstreamBrowserFailures, code) ? upstreamBrowserFailures[code]
    : Object.hasOwn(upstreamModelFailures, code) ? upstreamModelFailures[code]
    : Object.hasOwn(providerFailureMessages, code) ? providerFailureMessages[code]
    : Object.hasOwn(browserTransportMessages, code) ? browserTransportMessages[code]
    : code === 'AUTOMATION_BROWSER_FLOW_UNSUPPORTED' ? unsupportedBrowserFlowMessage(error.unsupported_capability)
    : code === 'AUTOMATION_BUILD_DEADLINE' ? 'The automation build time allowance ended. No further browser action or instruction save was started. Previously saved Plan sections remain available; review the unfinished section before retrying.'
    : Object.hasOwn(prerequisiteFailureMessages, code) ? prerequisiteFailureMessages[code]
    : Object.hasOwn(retainedSubjectFailureMessages, code) ? retainedSubjectFailureMessages[code]
    : code === 'AUTOMATION_FLOW_PLAN_CONTEXT_INVALID' ? 'The manual-flow context or parameter references could not be prepared. Review the brief and configured parameters before retrying. Previously saved Plan sections remain available.'
    : stage === 'context' ? error.message
    : stage === 'browser_startup' ? 'The browser could not start before generation. No model request or test action was performed; check TestEngine and retry.'
      : stage === 'browser' ? httpStatus ? navigationHttpFailureMessage(httpStatus) : code?.startsWith('AUTOMATION_SEMANTIC_REVIEW_')
        ? 'The confirmed browser work could not establish every manual action and expected result. The unfinished section was not saved; review its instructions and browser evidence.'
        : code === 'AUTOMATION_BROWSER_SECTION_BLOCKED'
        ? 'This step has an observed prerequisite or expected-result mismatch. Review its Browser activity and manual expected result before retrying.'
        : code === 'AUTOMATION_BROWSER_CHECK_STALLED'
          ? 'The expected-result check is still unsatisfied after recovery. This step stopped repeating checks; review its Browser activity, prerequisites and expected result.'
        : code === 'AUTOMATION_BROWSER_ASSERTION_PROPOSAL_STALLED'
          ? 'The same unsupported assertion was proposed after correction feedback. This step stopped before another browser check; review the selected target and authored expected result.'
        : code === 'AUTOMATION_BROWSER_TARGET_PROPOSAL_STALLED'
          ? 'The same unobserved browser target was proposed after correction feedback. No browser action ran for the repeated proposal. Use a current observed target reference or scoped discovery before retrying. Previously saved Plan sections remain available.'
        : code === 'AUTOMATION_BROWSER_SNAPSHOT_READ_STALLED'
          ? 'The same unchanged page was requested after evidence feedback. This step stopped before another snapshot or model retry; review the remaining action, expected result or prerequisite.'
        : code === 'AUTOMATION_BROWSER_TOOL_BUDGET_EXHAUSTED'
        ? 'The browser tool budget was reached before this section completed. Review the last unsuccessful browser check; completed Plan sections remain saved.'
        : 'Browser inspection could not continue. Previously saved Plan sections were retained; review the browser failure before retrying.'
        : stage === 'save' ? 'This section could not be saved. Previously committed Plan sections remain available and current edits were preserved.'
          : 'Automation generation could not continue. Previously saved Plan sections remain available; review the reported issue before retrying.';
  const message = recoveryAction==='inspect_application'&&code!=='AUTOMATION_UPSTREAM_ACTION_OUTCOME_UNCONFIRMED'
    ? `${baseMessage} Inspect the application to establish the last action’s outcome before another live build.` : baseMessage;
  const savedStepIds=safeStepIds(error?.saved_step_ids),pendingStepIds=safeStepIds(error?.pending_step_ids);
  return { level: stage === 'context' ? 'warning' : 'error', phase, message,
    details: { error_code: code, failure_stage: stage, saved_sections: Number(error?.saved_sections) || 0,
      ...(savedStepIds.length?{saved_step_ids:savedStepIds}:{}),
      ...(pendingStepIds.length?{pending_step_ids:pendingStepIds}:{}),
      ...(Number.isSafeInteger(error?.total_sections)&&error.total_sections>0?{total_sections:error.total_sections}:{}),
      ...(recoveryAction?{recovery_action:recoveryAction}:{}),
      ...(typeof error?.effect_dispatched==='boolean'?{effect_dispatched:error.effect_dispatched}:{}),
      ...(typeof error?.outcome_unknown==='boolean'?{outcome_unknown:error.outcome_unknown}:{}),
      ...nativeFailureSummary(error?.native_tool_failure),
      ...(issues.length?{semantic_issues:issues}:{}),
      ...(issues.length&&error.details?.requirement==='independent_field_validation_predicate'?{requirement:error.details.requirement}:{}),
      ...(typeof error?.active_step_id==='string'&&error.active_step_id.length<=100?{active_step_id:error.active_step_id}:{}),
      ...(Array.isArray(error?.active_manual_step_ids)?{active_manual_step_ids:error.active_manual_step_ids.filter(id=>typeof id==='string'&&id.length<=100).slice(0,40)}:{}),
      ...(stage === 'context' ? { blocked_steps: error.blocked_steps } : {}),
      ...(error?.browser_code ? { browser_code: error.browser_code } : {}),
      ...(httpStatus ? { http_status: httpStatus } : {}),
      ...(['unknown', 'not_attempted', 'completed'].includes(error?.action_outcome) ? { action_outcome: error.action_outcome } : {}),
      ...(typeof error?.retry_safe === 'boolean' ? { retry_safe: error.retry_safe } : {}),
      ...(code === 'AUTOMATION_BROWSER_TOOL_BUDGET_EXHAUSTED' ? {
        ...(Number.isSafeInteger(error.details?.tool_calls) ? { tool_calls: error.details.tool_calls } : {}),
        ...(Number.isSafeInteger(error.details?.tool_call_limit) ? { tool_call_limit: error.details.tool_call_limit } : {}),
        ...(typeof error.details?.latest_browser_failure?.code === 'string' && /^[A-Z][A-Z0-9_]{1,99}$/.test(error.details.latest_browser_failure.code)
          ? { browser_code: error.details.latest_browser_failure.code } : {})
      } : {}),
      ...(error?.automatic_retry_exhausted ? { automatic_retry_exhausted: true } : {}) } };
}

module.exports = { buildFailureProgress };
