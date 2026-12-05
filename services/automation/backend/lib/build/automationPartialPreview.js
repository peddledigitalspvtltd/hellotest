const incompleteCodes = new Set([
  'AUTOMATION_BUILD_INCOMPLETE',
  'AUTOMATION_BUILD_DEADLINE',
  'AUTOMATION_UPSTREAM_BUILD_INCOMPLETE',
  'AUTOMATION_UPSTREAM_SOURCE_INVALID',
  'AUTOMATION_UPSTREAM_SOURCE_CHANGED',
  'AUTOMATION_UPSTREAM_AUTHORED_INPUT_REQUIRED',
  'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE',
  'AUTOMATION_UPSTREAM_MODEL_PROPOSAL_EXHAUSTED',
  'AUTOMATION_UPSTREAM_MODEL_PROPOSAL_STALLED',
  'AUTOMATION_UPSTREAM_SELECTOR_RECOVERY_STALLED',
  'AUTOMATION_UPSTREAM_READ_STALLED',
  'AUTOMATION_UPSTREAM_AUTHORED_ACTION_UNCONFIRMED',
  'AUTOMATION_UPSTREAM_AUTHORED_INPUT_UNCONFIRMED',
  'AUTOMATION_UPSTREAM_ACTION_REPLAY_STALLED',
  'AUTOMATION_UNGROUNDED_API_TARGET',
  'AUTOMATION_API_RESPONSE_UNGROUNDED',
  'AUTOMATION_BROWSER_TOOL_BUDGET_EXHAUSTED',
  'AI_INVALID_JSON'
]);

const incompleteReasons = {
  AUTOMATION_BUILD_DEADLINE: 'The build reached its deadline before this step could be validated.',
  AUTOMATION_BROWSER_TOOL_BUDGET_EXHAUSTED: 'The browser observation limit was reached before this step could be validated.',
  AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE: 'The generated instructions do not cover the full expected result for this step.',
  AUTOMATION_UPSTREAM_READ_STALLED: 'Repeated browser reads did not establish the expected result for this step.',
  AUTOMATION_UPSTREAM_MODEL_PROPOSAL_STALLED: 'The model repeated an invalid browser action or check after receiving correction feedback.',
  AUTOMATION_UPSTREAM_ACTION_REPLAY_STALLED: 'The model kept proposing an action that the browser had already confirmed.'
};

function partialPreview({ steps, updates, error, projectText }) {
  if (error.outcome_unknown || error.action_outcome === 'unknown' || error.name === 'AbortError'
    || [401, 403, 409].includes(Number(error.statusCode)) || ['save', 'permission'].includes(error.failure_stage)) return null;
  const activeIndex = steps.findIndex(step => step.id === error.active_step_id);
  const dependency = error.code === 'AUTOMATION_DEPENDENCY_MISSING';
  const modelTimeout = error.failure_stage === 'model' && error.dependency === 'llm-provider'
    && ['DEPENDENCY_TIMEOUT', 'DEADLINE_EXCEEDED'].includes(error.code);
  const incomplete = incompleteCodes.has(error.code) || modelTimeout;
  if (!dependency && (!incomplete || !updates.length)) return null;

  // Only host-validated updates enter here. Keep their identity tied to the
  // authored order and prevent an unfinished case from looking executable.
  const indexed = new Map(updates.map(update => [update.step.id, update]));
  const completedStepIds = steps.filter(step => indexed.has(step.id)).map(step => step.id);
  if (completedStepIds.length !== updates.length || completedStepIds.length >= steps.length) return null;
  const pendingSteps = steps.filter(step => !indexed.has(step.id));
  const pendingIds = new Set(pendingSteps.map(step => step.id));
  const safeText = (value, max) => typeof value === 'string' ? String(projectText(value)).slice(0, max) : '';
  const safeList = values => Array.isArray(values) ? values.slice(0, 20).map(value => safeText(value, 240)).filter(Boolean) : [];
  const blockedSteps = (Array.isArray(error.blocked_steps) ? error.blocked_steps : []).slice(0, 25)
    .filter(item => pendingIds.has(item?.step_id)).map(item => ({
      step_id: item.step_id,
      step_order: steps.find(step => step.id === item.step_id).step_order,
      ...(incomplete ? { code: error.code } : {}),
      dependency_type: ['parameter', 'runtime_fixture', 'application', 'contract'].includes(item.dependency_type)
        ? item.dependency_type : 'contract',
      reason: safeText(item.reason, 500) || 'This section needs additional evidence before it can be completed.',
      required_context: safeList(item.required_context),
      required_parameters: safeList(item.required_parameters)
    }));
  if (!blockedSteps.length) {
    const active = steps[activeIndex];
    const firstBlocked = pendingIds.has(active?.id) ? active : pendingSteps[0];
    blockedSteps.push({
      step_id: firstBlocked.id,
      step_order: firstBlocked.step_order,
      ...(incomplete ? { code: error.code } : {}),
      dependency_type: 'contract',
      reason: modelTimeout ? 'The model timed out while preparing this section. The completed sections remain available for review.'
        : safeText(error.publicMessage, 500) || incompleteReasons[error.code] || 'The remaining instructions could not be validated within this build.',
      required_context: [],
      required_parameters: []
    });
  }

  const completionStatus = completedStepIds.length ? 'partial' : 'blocked';
  const outputSteps = steps.map(step => {
    const update = indexed.get(step.id);
    return {
      ...step,
      automation_code: update?.automation_code ?? null,
      automation_instructions: update?.automation_instructions ?? null,
      api_request: update?.api_request ?? null
    };
  });
  return {
    steps: outputSteps,
    completion_status: completionStatus,
    completed_step_ids: completedStepIds,
    completed_sections: completedStepIds.length,
    total_sections: steps.length,
    pending_step_ids: [...pendingIds],
    blocked_steps: blockedSteps,
    summary: completionStatus === 'partial'
      ? `Validated ${completedStepIds.length} of ${steps.length} authored sections. Review the remaining sections before running the test.`
      : 'This test needs the listed inputs or application evidence before executable instructions can be validated.',
    validation: { status: completionStatus },
    verification_status: 'unverified',
    generation_mode: 'llm',
    side_effects: {
      cases_saved: 0,
      browser_effect_dispatched: error.effect_dispatched === true,
      ...(Number.isSafeInteger(error.browser_actions) ? { browser_actions: error.browser_actions } : {})
    }
  };
}

module.exports = { partialPreview };
