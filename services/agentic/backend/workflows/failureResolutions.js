const guide = (cause, action, owner, retry) => ({cause,action,owner,retry});

const automationActorResolutions = {
  AUTOMATION_UPSTREAM_MODEL_PROPOSAL_STALLED: guide('The model repeated a rejected browser proposal after receiving correction feedback.', 'Review the affected section and verify its expected result in the current application state.', 'Test Case owner', 'After reviewing the section and its verification check'),
  AUTOMATION_UPSTREAM_MODEL_PROPOSAL_EXHAUSTED: guide('The builder reached its proposal limit before completing the affected section.', 'Check the manual steps, required test data, and the expected result for the affected section.', 'Test Case owner', 'After clarifying the affected section'),
  AUTOMATION_UPSTREAM_SELECTOR_RECOVERY_STALLED: guide('The builder could not recover the target for the affected browser action.', 'Open the current application state and confirm the control and its containing section or dialog.', 'Test Case owner', 'After confirming the control is available'),
  AUTOMATION_UPSTREAM_READ_STALLED: guide('Repeated browser reads did not establish the expected result.', 'Check the exact application state and the verification condition for this section.', 'Test Case owner', 'After identifying a direct verification check'),
  AUTOMATION_UPSTREAM_ACTION_REPLAY_STALLED: guide('The model repeated a browser action that had already been confirmed.', 'Review the completed action and the remaining verification for this section before rebuilding.', 'Test Case owner', 'After reviewing the action receipt'),
  AUTOMATION_BROWSER_TOOL_BUDGET_EXHAUSTED: guide('The builder reached its browser operation limit before validating the affected section.', 'Review the section for missing navigation, test data, or a required verification condition.', 'Test Case owner', 'After clarifying the affected section')
};

const automationActorFeedback = {
  AI_INVALID_JSON: 'The model did not return a valid browser proposal. Review the selected model’s output configuration if this recurs.',
  AUTOMATION_UPSTREAM_BLOCKER_EVIDENCE_INVALID: 'Page searches did not establish the expected result. Check the result directly on the intended control or record and use that check to establish any mismatch.',
  AUTOMATION_UPSTREAM_AUTHORED_ACTION_TARGET_AMBIGUOUS: 'The application showed multiple controls matching the authored action. Identify the target within its dialog, form, or record.',
  AUTOMATION_UPSTREAM_AUTHORED_ACTION_TARGET_MISMATCH: 'The proposed target did not match the next authored action. Confirm the required control and the page or container where it appears.',
  AUTOMATION_UPSTREAM_AUTHORED_NAVIGATION_REQUIRED: 'The required destination has no confirmed navigation in this section. Check the exact destination and the condition that verifies arrival.',
  AUTOMATION_UPSTREAM_FORM_SCOPE_UNCONFIRMED: 'The form entries were confirmed, but their required container or retained state still needs verification.',
  AUTOMATION_UPSTREAM_FORM_TARGETS_UNCONFIRMED: 'The browser had not confirmed all intended form controls. Check which fields are currently visible and whether any depend on earlier entries.',
  AUTOMATION_UPSTREAM_OPTION_AVAILABILITY_OBSERVED: 'The expected option was observed inside its dropdown. Verify that the exact option is available in that control.',
  AUTOMATION_UPSTREAM_OUTCOME_CHECK_REQUIRED: 'The expected result still needs a direct check on the intended control, record, or page.',
  AUTOMATION_UPSTREAM_SELECTED_OPTION_LABEL_OBSERVED: 'The browser observed a selected option. Verify the selected display label within its dropdown.',
  AUTOMATION_UPSTREAM_SIGN_IN_ACTION_MISMATCH: 'The proposed sign-in action belongs in a different section. Review the separate form, credential entry, and submission steps.',
  AUTOMATION_UPSTREAM_SIGN_IN_BINDING_MISMATCH: 'The proposed credential entry did not match the observed sign-in field or its configured value. Review the identity and password bindings for this environment.',
  AUTOMATION_UPSTREAM_SIGN_IN_CREDENTIAL_CONFIRMED: 'The credential entry already has a browser receipt. Review its verification and any remaining credential entry.',
  AUTOMATION_UPSTREAM_SIGN_IN_PROOF_REQUIRED: 'The current sign-in form or a required credential entry still needs browser evidence.',
  AUTOMATION_UPSTREAM_TEXT_ALREADY_CONFIRMED: 'The browser confirmed the authored text values. Review the remaining fields and verification checks.',
  AUTOMATION_UPSTREAM_ACTION_ALREADY_CONFIRMED: 'The browser already confirmed this action. Review its receipt and verify the remaining expected result.',
  AUTOMATION_UPSTREAM_READ_REPEATED: 'The same browser read produced no new evidence. Verify the specific expected state on the intended control or record.',
  AUTOMATION_UPSTREAM_SELECTOR_CORRECTION_REQUIRED: 'The browser rejected the target before dispatch. Confirm the exact control in the current application state.',
  AUTOMATION_UPSTREAM_STALE_REFERENCE: 'The page changed before the browser could use the observed target. Check the control in the current application state.',
  AUTOMATION_UPSTREAM_TOOL_INVALID: 'The proposed browser operation did not meet the tool requirements and was rejected before dispatch.'
};

const automationActorStopCodes = Object.keys(automationActorResolutions);
const actorFeedbackMessage = code => typeof code === 'string' && Object.hasOwn(automationActorFeedback, code)
  ? automationActorFeedback[code] : undefined;

const resolutions = {
  ...automationActorResolutions,
  AUTOMATION_BUILD_INCOMPLETE: guide('The builder could not produce runnable source for every authored step.', 'Review the affected section and its inputs before rebuilding the case.', 'Test Case owner', 'After correcting the case inputs'),
  AUTOMATION_UPSTREAM_BUILD_INCOMPLETE: guide('The browser and generator did not complete every authored section.', 'Review the recorded section, application state and expected result. Supply any missing fixture or state.', 'Test Case owner', 'After confirming the application state'),
  AUTOMATION_UPSTREAM_ACTION_OUTCOME_UNCONFIRMED: guide('The browser did not return a conclusive acknowledgement for an action.', 'Inspect the application for any change and reconcile the original operation before resubmitting it.', 'Environment owner', 'Reconciliation required'),
  AUTOMATION_BROWSER_ENGINE_UNAVAILABLE: guide('The browser runner could not open a TestEngine session.', 'Check the TestEngine integration and confirm that a browser worker is online.', 'TestEngine administrator', 'After restoring the connection'),
  AUTOMATION_BROWSER_ENTRY_TIMEOUT: guide('The browser runner or Start URL did not respond during the connectivity check.', 'Check TestEngine health and verify that its browser can reach the application.', 'TestEngine administrator', 'After restoring connectivity'),
  AUTOMATION_BROWSER_NAVIGATION_HTTP_ERROR: guide('The application returned an HTTP error at its Start URL.', 'Confirm the environment URL and access rules from the TestEngine network.', 'Environment owner', 'After restoring the application'),
  AUTOMATION_BROWSER_ENTRY_UNAVAILABLE: guide('The browser could not open the application Start URL.', 'Check app availability, DNS and TLS from the TestEngine network.', 'Environment owner', 'After restoring connectivity'),
  AUTOMATION_VERIFICATION_OUTCOME_UNKNOWN: guide('TestEngine did not confirm the result of a verification run.', 'Inspect the recorded verification and check application state before repeating its steps.', 'Environment owner', 'Reconciliation required'),
  AUTOMATION_DEPENDENCY_MISSING: guide('An authored action needs a value or environment fixture.', 'Provide the listed input through the selected Test Environment, Test Data Set or case parameters.', 'Test Case owner', 'After providing the input'),
  AUTOMATION_UPSTREAM_SOURCE_INVALID: guide('A generated section failed executable source validation.', 'Use the section diagnostics to check the selector, assertion or parameter binding.', 'Automation owner', 'After correcting the failing section'),
  AUTOMATION_UPSTREAM_SOURCE_CHANGED: guide('Generated source changed a confirmed browser action.', 'Review the section source against its native action receipt.', 'Automation owner', 'After checking prior actions and correcting source'),
  AUTOMATION_UPSTREAM_AUTHORED_ACTION_UNCONFIRMED: guide('The authored action has no successful browser receipt in this section.', 'Review the named action, current page and availability of the required control.', 'Test Case owner', 'After confirming the target and application state'),
  AUTOMATION_START_URL_REQUIRED: guide('The browser build has no application Start URL.', 'Choose a Test Environment with a base URL or enter a Start URL on the node.', 'Workflow author', 'After adding a Start URL'),
  AUTOMATION_START_URL_INVALID: guide('The Start URL could not be used for browser automation.', 'Use a complete HTTP or HTTPS Start URL without credentials.', 'Workflow author', 'After updating the URL'),
  AUTOMATION_ENVIRONMENT_UNAVAILABLE: guide('The selected Test Environment is unavailable.', 'Choose an environment in this workflow project and application.', 'Workflow author', 'After selecting an environment'),
  AUTOMATION_MANUAL_CASE_REQUIRED: guide('The node has no manual Test Case to build from.', 'Select a saved manual Test Case or supply manual_test_case_id in the trigger input.', 'Workflow author', 'After selecting the case'),
  AUTOMATION_MANUAL_CASE_UNAVAILABLE: guide('The manual Test Case is unavailable in the selected application.', 'Select a case in the workflow application or update the workflow scope.', 'Workflow author', 'After selecting a case in scope'),
  AI_INPUT_BUDGET_EXCEEDED: guide('The model request exceeds its input budget.', 'Shorten supplementary guidance or split the source case into smaller cases.', 'Workflow author', 'After reducing the input'),
  LLM_REQUEST_TOO_LARGE: guide('The provider rejected this case’s request size.', 'Shorten supplementary context or choose a model that supports the required input.', 'Workflow author', 'After reducing the input'),
  LLM_RATE_LIMIT_REQUEST_TOO_LARGE: guide('This case’s request exceeds the provider token limit for a single request.', 'Shorten supplementary context or choose a model that supports the required input.', 'Workflow author', 'After reducing the input'),
  LLM_CONTEXT_LIMIT: guide('This case exceeds the selected model’s context window.', 'Shorten supplementary context or choose a model with a larger context window.', 'Workflow author', 'After reducing the input'),
  LLM_PROVIDER_UNAVAILABLE: guide('The model provider did not complete the request.', 'Check the integration status and provider capacity.', 'Model integration administrator', 'After the provider recovers'),
  NODE_EXECUTION_FAILED: guide('The node stopped before returning a complete result.', 'Review the node input, recorded activity and operation history to identify the failing dependency.', 'Workflow author', 'After reviewing the operation history')
};

function failureResolution(classification, code, outcomeUnknown, effectDispatched = false) {
  const resolution = resolutions[classification] || resolutions[code];
  if (!resolution) return undefined;
  const retry = outcomeUnknown ? 'Reconciliation required' : effectDispatched ? 'After checking prior actions and resetting the test data' : resolution.retry;
  return {...resolution,retry};
}

module.exports = { failureResolution, automationActorStopCodes, actorFeedbackMessage };
