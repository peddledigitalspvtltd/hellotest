const { tokenFor } = require('@hellotest/platform/backend/src/utils/parameterNames');
const { apiParameterBindingContext, apiCaptureContext } = require('./automationApiParameterContract');
const { authoredApiIntent } = require('./automationApiIntent');
const { normalizeApiRequest } = require('@hellotest/platform/backend/src/utils/testStepAutomation');

// Sections whose request contract was adopted from the reviewed source instead of being written by the model.
const adopted = new WeakSet();
const wasAdopted = update => adopted.has(update);

const invalid = (message, code = 'AUTOMATION_UPSTREAM_API_INVALID') =>
  Object.assign(new Error(message), { code, statusCode: 422, nonRetryable: true });

/** Generate one native HTTP contract inside a mixed plan without making a
 * request to the application. The same native normalizer is used for an API
 * plan built entirely from its authored specification. */
async function generateApiSection({ step, startUrl, brief, context, authoredFlow, configuredContract, privateScope, earlierCaptures = [],
  complete, parse, normalize, validate, redact, guard, onRetry = async () => {} }) {
  const expected = apiParameterBindingContext(step, Object.fromEntries(earlierCaptures.map(name => [name, ''])));
  const referenced = new Set([
    ...expected.action, ...expected.expected_result, ...Object.values(expected.api_request).flat(),
    ...(step.parameter_references || []).map(tokenFor)
  ]);
  const captureBindings = earlierCaptures.filter(name => referenced.has(tokenFor(name)));
  let feedback;

  // The accepted update for a proposal: exactly one native request for this section, valid, and free of private literals.
  const accept = async proposal => {
    privateScope.assertArguments(proposal);
    const build = await normalize(proposal, [step], captureBindings);
    const update = build?.updates?.[0];
    if (build?.updates?.length !== 1 || update?.step?.id !== step.id || update.step_type !== 'api' || !update.api_request || update.automation_code) {
      throw invalid('Return exactly one complete native API request for the current authored section.');
    }
    const issues = validate([{ ...step, step_type: 'api', automation_code: null, api_request: update.api_request }]);
    if (issues.length) throw invalid(issues.join(' '));
    privateScope.assertArguments(update.api_request);
    const request = JSON.stringify(update.api_request);
    if (redact(request) !== request) throw invalid('Use the exact scoped parameter reference for private request inputs.', 'AUTOMATION_PRIVATE_VALUE_IN_SOURCE');
    return { ...update, automation_code: null };
  };

  // A request an importer or a reviewer already completed (an endpoint with response assertions) is the contract. The model
  // would only rewrite it, and a rewrite can drift from the reviewed method, URL or assertions, so it is adopted as is and
  // checked by the same rules a model proposal must pass. Anything those rules reject falls back to the model with the reason.
  let reviewed;
  try { reviewed = normalizeApiRequest(step.api_request); } catch { reviewed = null; }
  if (reviewed?.url && reviewed.validations?.length) {
    await guard();
    try {
      const update = await accept({ summary: 'Adopted the reviewed API request contract.', steps: [{ step_id: step.id, step_type: 'api', api_request: reviewed }] });
      adopted.add(update);
      return update;
    } catch (error) {
      if ([401, 403].includes(error.statusCode) || error.name === 'AbortError' || ['BATCH_LEASE_LOST', 'BATCH_JOB_LEASE_LOST'].includes(error.code)) throw error;
      feedback = `The reviewed request contract was not adopted as written: ${redact(error.message)}`;
    }
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    await guard();
    let proposal;
    try {
      proposal = parse(await complete({ phase: 'upstream_api_source', step, prompt: JSON.stringify({
        task: 'Generate only this authored API section using its documented request and response assertions. Return the native automation JSON contract: {summary:"...",steps:[{step_id:"exact current id",step_type:"api",api_request:{...}}]}. Preserve the authored method, endpoint, scoped test inputs and every expected result. Use only a supplied request contract or the exact method and endpoint in the authored action. Keep earlier response captures symbolic and do not replace them with current or guessed IDs. API requests are run by Test Engine when the complete plan is executed.',
        current_section: step, authored_api_intent: authoredApiIntent(step), start_url: startUrl, brief, context, parameters: privateScope.parameterValues,
        private_parameter_tokens: privateScope.references, private_parameter_availability: privateScope.availability,
        prior_api_captures: apiCaptureContext(step, captureBindings),
        configured_contract: configuredContract, authored_flow: authoredFlow, feedback
      }) }));
    } catch (error) {
      const code = error instanceof SyntaxError ? 'AI_INVALID_JSON' : error.code;
      if (!['AI_INVALID_JSON', 'AI_OUTPUT_TRUNCATED'].includes(code)) throw error;
      if (attempt === 2) throw invalid('The API source model did not return complete request JSON after three proposals.', code);
      feedback = code === 'AI_OUTPUT_TRUNCATED'
        ? 'Return only the required API request and assertions in compact JSON. Omit commentary and optional metadata; keep the exact authored inputs and checks.'
        : 'Return valid JSON with exactly one authored API request.';
      await onRetry({attempt:attempt+1,code});
      continue;
    }
    try {
      return await accept(proposal);
    } catch (error) {
      if ([401,403].includes(error.statusCode) || error.name==='AbortError' || ['BATCH_LEASE_LOST','BATCH_JOB_LEASE_LOST'].includes(error.code)) throw error;
      if (attempt === 2) throw error;
      feedback = redact(error.message);
      await onRetry({attempt:attempt+1,code:error.code || 'AUTOMATION_UPSTREAM_API_INVALID'});
    }
  }
}

module.exports = { generateApiSection, wasAdopted };
