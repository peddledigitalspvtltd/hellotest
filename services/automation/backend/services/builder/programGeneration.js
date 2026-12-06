// programGeneration: cohesive builder implementation; dependencies are explicit lazy ports.
function createProgramGeneration(ports) {
const exports = ports.exports;
const require = ports.require;
const { authoredApiIntent, assertAuthoredApiIntent, matchesEndpoint, documentedApiRequests, assertApiEndpointEvidence, assertApiBodyEvidence, apiResponseEvidenceGap, assertApiResponseEvidence } = require('../../lib/build/automationApiIntent');
const { priorApiCaptureNames, apiCaptureContext, assertApiCaptureDependencies, missingAuthoredApiInputs, assertGeneratedApiInputs } = require('../../lib/build/automationApiParameterContract');


const buildPrompt = ({
  testCase,
  steps,
  cacheRows,
  knowledgeRows,
  capturedActions,
  capturedNetwork,
  buildContext,
  startUrl,
  additionalContext
}) => {
  // Shared native request templates belong to keyword generation. The model
  // boundary still applies the active specialist's prompt, model and policies,
  // and any matching published specialist block overrides these source blocks.
  const prompt = [
    ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.prompt.44"),
    "",
    ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.prompt.45"),
    ports.aiInstructionBlock("ai.automation.keyword_generation", "automationBuild.apiRuntime"),
    ports.runtimeSpecialistInstructions(steps.map(step => ports.inferAutomationStepType(step))),
    JSON.stringify({automation_case_type:ports.resolveAutomationCaseType(testCase,{steps,appTypeKind:testCase.app_type_kind}),runtime_specialists:[...new Set(steps.map(step=>ports.inferAutomationStepType(step)))].map(ports.runtimeSpecialist).filter(Boolean)}),
    "",
    ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.prompt.66"),
    "{",
    ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.prompt.67"),
    "}",
    "",
    [ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.service.prompt.segment.5"),String(testCase.project_name || testCase.project_id || "Unknown project"),""].join(''),
    [ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.service.prompt.segment.6"),String(testCase.app_type_name || testCase.app_type_id || "Unknown app"),ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.service.prompt.segment.7"),String(testCase.app_type_kind || "web"),ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.service.prompt.segment.8")].join(''),
    [ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.service.prompt.segment.9"),String(testCase.title),""].join(''),
    [ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.service.prompt.segment.10"),String(testCase.description || "No description provided."),""].join(''),
    [ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.service.prompt.segment.11"),String((ports.safeJson(testCase.external_references, []) || []).join(", ") || "None"),""].join(''),
    [ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.service.prompt.segment.12"),String((ports.safeJson(testCase.labels, []) || []).join(", ") || "None"),""].join(''),
    [ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.service.prompt.segment.13"),String(startUrl || "Not provided"),""].join(''),
    "",
    ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.prompt.89"),
    JSON.stringify(buildContext || { environment: null, configuration: null, data_set: null }),
    "",
    ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.prompt.90"),
    JSON.stringify(steps.map(step => {
      const summary = ports.summarizeStep(step);
      if (summary.type !== 'api') return summary;
      return { ...summary, authored_api_intent:authoredApiIntent(step), ...(step.prior_api_captures ? {prior_api_captures:step.prior_api_captures} : {}) };
    })),
    "",
    ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.prompt.91"),
    JSON.stringify(ports.summarizeScreenCatalog(cacheRows)),
    "",
    ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.prompt.92"),
    JSON.stringify(ports.summarizeCache(cacheRows)),
    "",
    ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.prompt.93"),
    JSON.stringify(ports.safeJson(testCase.parameter_values, {})),
    "",
    ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.prompt.94"),
    JSON.stringify(ports.summarizeKnowledge(knowledgeRows?.knowledge || knowledgeRows))
  ];

  if (capturedActions.length) {
    prompt.push("");
    prompt.push(ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.buildPrompt.95"));
    prompt.push(JSON.stringify(capturedActions));
  }

  if (capturedNetwork.length) {
    prompt.push("");
    prompt.push(ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.buildPrompt.96"));
    prompt.push(JSON.stringify(capturedNetwork));
  }

  if (additionalContext) {
    prompt.push("");
    prompt.push(ports.aiInstructionBlock("ai.automation.keyword_generation", "aiAutomationBuilder.buildPrompt.97"));
    prompt.push(additionalContext);
  }

  return prompt.join("\n");
};


const normalizeStepCandidate = (candidate, stepsById, stepsByOrder, appTypeKind) => {
  if (!ports.isPlainObject(candidate)) {
    return null;
  }

  const stepId = ports.normalizeText(candidate.step_id || candidate.id);
  const suppliedOrder = candidate.step_order ?? candidate.order;
  const stepOrder = Number(suppliedOrder);
  const step = stepId ? stepsById.get(stepId) : stepsByOrder.get(stepOrder);

  if (!step) {
    return null;
  }

  if (suppliedOrder !== undefined && stepOrder !== Number(step.step_order)) {
    throw new Error("Automation output changed a step position. Keep the supplied step IDs and sequence.");
  }
  const suppliedType = candidate.step_type ?? candidate.stepType;
  if (suppliedType !== undefined && !ports.normalizeTestStepType(suppliedType)) {
    throw new Error("Automation output contains an unsupported runtime. Use web, api, android or ios.");
  }
  const apiRequest = candidate.api_request ?? candidate.apiRequest;
  let normalizedRequest = null;
  if (apiRequest && ports.normalizeTestStepType(suppliedType, ports.inferAutomationStepType(step, {appTypeKind})) === "api") {
    normalizedRequest = ports.validateGeneratedApiRequest(apiRequest, {stepOrder:step.step_order, existingRequest:step.api_request, expectedResult:step.expected_result, action:step.action});
  }

  return {
    step,
    step_type: ports.normalizeTestStepType(candidate.step_type || candidate.stepType, ports.inferAutomationStepType(step, {appTypeKind})),
    automation_code: ports.normalizeRichText(candidate.automation_code || candidate.automationCode || candidate.code),
    api_request: normalizedRequest || ports.normalizeApiRequest(apiRequest)
  };
};


const normalizeLlmBuild = (payload, steps, cacheRows, startUrl, grounding, {completedUpdates = []} = {}) => {
  const stepsById = new Map(steps.map((step) => [step.id, step]));
  const stepsByOrder = new Map(steps.map((step) => [Number(step.step_order || 0), step]));
  const candidates = Array.isArray(payload?.steps) ? payload.steps : [];
  const byStepId = new Map();

  candidates.forEach((candidate) => {
    const normalized = normalizeStepCandidate(candidate, stepsById, stepsByOrder, grounding?.automationCaseType || grounding?.appTypeKind);
    if (!normalized || byStepId.has(normalized.step.id)) throw new Error("Automation output contains an unknown or duplicate step. Retry generation.");
    const expectedType = grounding?.automationCaseType ? ports.automationStepType(normalized.step, grounding.automationCaseType) : ports.inferAutomationStepType(normalized.step, {appTypeKind:grounding?.appTypeKind});
    if (normalized.step_type !== expectedType) throw new Error("Automation output changed a step runtime. Keep web, API and native steps in their original runtime.");
    byStepId.set(normalized.step.id, normalized);
  });

  if (byStepId.size !== steps.length) throw new Error("Automation output is incomplete. Every manual step needs an executable mapping. Retry with more context.");
  const proposedApiUpdates = [...byStepId.values()].filter(update => update.step_type === 'api');
  const updates = steps.map((step) => {
    const candidate = byStepId.get(step.id);
    const stepType = candidate?.step_type || ports.normalizeTestStepType(step.step_type, "web");
    let automationCode = candidate?.automation_code;
    if (stepType !== "api") {
      try {automationCode=ports.normalizeGeneratedProgram(automationCode,{runtime:stepType});if(stepType==='web')ports.preserveGeneratedAssertions(step.automation_code,automationCode,{parameters:grounding?.parameters,resolveParameter:grounding?.resolveAssertionParameter});}
      catch(error){throw Object.assign(new Error(`Step ${step.step_order}: ${error.message}`),error.code==='AUTOMATION_GENERATED_ASSERTION_NOT_PRESERVED'?{code:error.code}:{});}
      if (stepType === 'web' && grounding) ports.validateNavigationGrounding(automationCode, grounding.origins, { parameters: grounding.parameters, resolveText: grounding.resolveText });
      if (stepType === 'web' && ports.normalizeRichText(step.expected_result) && !require("../../lib/build/automationGeneratedProgram").hasExecutableAssertion(automationCode)) throw Object.assign(new Error(`Step ${step.step_order} needs an executable assertion for its authored expected result.`), { code: 'AUTOMATION_EXPECTED_RESULT_ASSERTION_REQUIRED' });
      if (stepType === 'web' && grounding) {
        require('../../lib/build/automationGeneratedProgram').assertGeneratedBrowserSourceQuality(automationCode, { expectedResult: step.expected_result });
        require('../../lib/upstream/automationUpstreamSectionSource').validateAuthoredSource(automationCode, step);
      }
      const runtimeNames = stepType === "web" ? ["page", "expect", "web", "params", "capture", "playwrightPage"] : ["android", "ios", "mobile", "driver", "browser", "$", "params", "capture"];
      try { new (Object.getPrototypeOf(async function () {}).constructor)(...runtimeNames, automationCode); }
      catch { throw new Error(`Step ${step.step_order} contains invalid JavaScript. Retry generation.`); }
    }
    if (stepType === "api" && !candidate?.api_request?.url) throw new Error(`Step ${step.step_order} needs a complete API request.`);
    if (stepType === 'api') {
      const earlier = priorApiCaptureNames(step,[...completedUpdates,...proposedApiUpdates],grounding?.priorApiCaptureNames);
      const request = candidate.api_request;
      const authored = authoredApiIntent(step).requests[0];
      if (grounding?.apiEvidence && !grounding.apiEvidence.hasRuntimeBase && request.url.startsWith('/') && !ports.normalizeApiRequest(step.api_request)?.url
        && authored && matchesEndpoint(authored.url,request)) {
        const origins = [...grounding.apiEvidence.origins];
        if (origins.length === 1) request.url = origins[0] + request.url;
      }
      if (grounding?.apiOrigins) ports.validateApiRequestGrounding(candidate.api_request,grounding.apiOrigins,grounding.resolveText);
      assertApiCaptureDependencies(step,candidate.api_request,grounding?.apiPlan || steps,earlier);
      if (grounding?.parameters) ports.assertApiParameterBindings(step,candidate.api_request,{
        ...grounding.parameters,...Object.fromEntries(earlier.map(name=>[name,'']))
      });
      assertAuthoredApiIntent(step, candidate.api_request);
      if (grounding?.apiEvidence) {
        assertGeneratedApiInputs(step,request,grounding.apiEvidence.parameters,earlier);
        assertApiEndpointEvidence(step,request,grounding.apiEvidence.documented,grounding.apiEvidence.hasRuntimeBase);
        assertApiBodyEvidence(step,request,grounding.apiEvidence.documented);
        assertApiResponseEvidence(step,request,grounding.apiEvidence.documented);
      }
    }

    return {
      step,
      step_type: stepType,
      automation_code: stepType === "api" ? null : automationCode,
      api_request: stepType === "api" ? candidate.api_request : null
    };
  }).filter((update) => update.automation_code || update.api_request);

  const learnedLocators = (Array.isArray(payload?.learned_locators) ? payload.learned_locators : [])
    .map((item) => ({
      page_url: ports.normalizeText(item?.page_url || item?.pageUrl),
      page_key: ports.normalizeText(item?.page_key || item?.pageKey) || ports.normalizeUrlKey(item?.page_url || startUrl),
      locator_intent: ports.normalizeText(item?.intent || item?.locator_intent || item?.name),
      locator: ports.normalizeText(item?.locator),
      locator_kind: ports.normalizeText(item?.kind || item?.locator_kind),
      confidence: Math.max(0, Math.min(1, ports.clampNumber(item?.confidence, 0.5))),
      metadata: ports.normalizeObject(item?.metadata)
    }))
    .filter((item) => item.page_key && item.locator_intent && item.locator)
    .filter(item=>!startUrl||!grounding||ports.scopeRepositoryToTarget([item],startUrl).length>0);

  return {
    summary: ports.normalizeRichText(payload?.summary) || "Automation generated for the manual test case.",
    base_url: ports.normalizeText(payload?.base_url || payload?.baseUrl),
    updates,
    learned_locators: learnedLocators
  };
};


function projectUpstreamSteps(steps, caseType, resolver) {
  return resolver.projectSteps(steps).map((projected, index) => {
    const step=steps[index], stepType=ports.automationStepType(step,caseType);
    return {
      ...projected, step_type:stepType,
      parameter_references:resolver.referencedParameterNames([{action:step.action,expected_result:step.expected_result}]),
      action:resolver.projectPrivateText(step.action,{preserveReferences:true}),
      expected_result:resolver.projectPrivateText(step.expected_result,{preserveReferences:true}),
      ...(stepType==='api'?{parameter_bindings:ports.apiParameterBindingContext(step,resolver.promptValues)}:{})
    };
  });
}

function browserModelCompletion({ integration, featureKey, resolver, assertAccess, signal, trace, onProgress = async () => {} }) {
  // These fields are authored by the host. Keep their order fixed so providers
  // can reuse the prefix while every proposal still receives fresh evidence.
  const actorContractKeys = ['role', 'diagnostics_contract', 'runtime_contract', 'completion', 'prerequisite_contract',
    'choice_control_contract', 'input_decision_contract', 'input_action_contract', 'expected_result_contract', 'native_verification_contract',
    'native_reference_contract', 'browser_context_contract'];
  return async ({ prompt, phase, step, nativeTools, referenceImages, timeoutMs, beforeDispatch, onUsage }) => {
    const started = Date.now();
    await assertAccess();
    signal?.throwIfAborted();
    let input = resolver.redactUpstream(prompt);
    const actor = phase === 'upstream_browser_actor';
    const repair = phase === 'verification_repair';
    let browserActorInstructions;
    if (actor && nativeTools?.length) {
      let packet;
      try { packet = JSON.parse(input); } catch { /* Other supported callers can send a plain prompt. */ }
      if (packet && typeof packet === 'object' && !Array.isArray(packet)) {
        const contracts = Object.fromEntries(actorContractKeys.filter(key => typeof packet[key] === 'string')
          .map(key => [key, packet[key]]));
        for (const key of Object.keys(contracts)) delete packet[key];
        if (Array.isArray(packet.available_tools) && packet.available_tools.length === nativeTools.length
          && packet.available_tools.every((name, index) => name === nativeTools[index].name)) delete packet.available_tools;
        if (Object.keys(contracts).length) browserActorInstructions = `Host browser decision contract\n${JSON.stringify(contracts)}`;
        input = JSON.stringify(packet);
      }
    }
    const content = referenceImages?.length
      ? require('@hellotest/platform/backend/src/utils/aiReferenceImages').imageUserContent(input, referenceImages)
      : undefined;
    let retryProgress = Promise.resolve();
    const onTransportEvent = event => {
      if (event.event !== 'dependency.request_retry') return;
      const status = Number.isInteger(event.status_code) && event.status_code >= 400 && event.status_code <= 599 ? event.status_code : null;
      const timedOut = event.error_type === 'DEPENDENCY_TIMEOUT';
      const details = { active_step_id: step?.id, model_phase: phase, attempt: event.attempt + 1,
        ...(Number.isFinite(event.delay_ms) ? { delay_ms: event.delay_ms } : {}), ...(status ? { http_status: status } : {}),
        ...(timedOut ? { error_code: event.error_type } : {}) };
      // The shared provider transport invokes its event hook synchronously.
      // Queue these writes without delaying the bounded retry itself.
      retryProgress = retryProgress.then(() => onProgress({
        phase: 'automation.agent.model.transport.retry', level: 'warning', details,
        message: status ? `The model provider returned HTTP ${status}. Retrying the current model request.`
          : timedOut ? 'The model provider timed out before returning a proposal. Retrying within the remaining model allowance.'
            : 'The model provider connection was interrupted. Retrying the current model request.'
      })).catch(error => require('../../lib/build/automationProgressDiagnostics').reportDiagnosticFailure({operation:'upstream_model_retry_progress',error}));
    };
    const proposalLimit = Math.min(ports.LLM_TIMEOUT_MS || 90_000, Number.isFinite(timeoutMs) ? timeoutMs : Infinity, repair ? 30_000 : Infinity);
    const remainingMs = proposalLimit - (Date.now() - started);
    if (remainingMs <= 0) throw Object.assign(new Error('The model request deadline elapsed before dispatch.'), {
      code: 'DEADLINE_EXCEEDED', dependency: 'llm-provider', statusCode: 504
    });
    try { return await require('@hellotest/platform/backend/src/utils/llmTraceContext').run({
      ...trace, generation_scope: phase, generation_section_ids: step?.id ? [step.id] : [],
      automation_case_generation: true, automation_browser_loop: true, mcp_context_depth: 1
    }, () => ports.requestChatCompletion({
      integration, featureKey, prompt: input, content, signal,
      upstreamPhase: phase, browserActor: actor, browserReview: !actor, onUsage,
      nativeTools: actor ? nativeTools : undefined,
      ...(browserActorInstructions ? { browserActorInstructions } : {}),
      timeoutMs: remainingMs, ...(repair ? { maxAttempts: 1 } : {}),
      beforeDispatch: beforeDispatch || assertAccess, onTransportEvent
    })); }
    finally { await retryProgress; }
  };
}

async function generateWebProgram({ steps, automationCaseType, resolver, engine, promptContext, nativeContext, complete, brief, ...session }) {
  let projectedSteps, projectedBrief;
  try {
    projectedSteps = projectUpstreamSteps(steps, automationCaseType, resolver);
    projectedBrief = resolver.projectPrivateText(ports.normalizeRichText(brief), { preserveReferences: true });
  } catch (error) {
    await session.browser.close().catch(() => {});
    throw error;
  }
  const apiContext=apiAuthoringContext({steps,automationCaseType,resolver,startUrl:session.startUrl,additionalContext:brief,
    capturedNetwork:nativeContext.prompt.capturedNetwork});
  return require('../../lib/upstream/automationUpstreamEngineer').buildWithUpstreamPlaywright({
    ...session,
    steps: projectedSteps,
    brief: projectedBrief,
    context: { ...promptContext, assertion_timeout_ms: engine.config?.assertion_timeout_ms, navigation_timeout_ms: engine.config?.navigation_timeout_ms },
    parameterBindings: resolver.upstreamBindings(), redact: resolver.redactUpstream, complete,
    intentResolution: process.env.HELLOTEST_AUTOMATION_INTENT_RESOLUTION === 'off' ? null : { maxCalls: 8 },
    tokenBudget: Number(process.env.HELLOTEST_AUTOMATION_TOKEN_BUDGET) || undefined,
    validate: require('.././automationReadiness.service').inspectExecutablePlan,
    getApiSectionBlocker:apiContext.getSectionBlocker,
    apiPrompt: step => buildPrompt({ ...nativeContext.prompt, steps: [step] }),
    normalizeApiBuild: (payload, required, captureBindings = []) => normalizeLlmBuild(payload, required.map(step=>steps.find(source=>source.id===step.id)||step), [], session.startUrl, {
      ...nativeContext.grounding, apiEvidence:apiContext.apiEvidence,
      apiPlan: steps, priorApiCaptureNames: captureBindings
    })
  });
}

function assertGeneratedSourcePrivacy(value, projectPrivateText) {
  if (!projectPrivateText) return;
  const generated = JSON.stringify(value);
  if (projectPrivateText(generated, { preserveReferences: true }) !== generated) {
    const message = 'Generated automation contains a private input literal. Regenerate it using its exact scoped parameter reference.';
    throw Object.assign(new Error(message), {
      code: 'AUTOMATION_PRIVATE_VALUE_IN_SOURCE', statusCode: 422, nonRetryable: true, publicMessage: message
    });
  }
}

function generateContractProgram({ featureKey, featureProfile, grounding, repositoryRows = [], validateMetadata, ...options }) {
  return ports.completeAutomationBuild({
    ...options,
    feedbackInstruction: ports.aiInstructionBlock(featureKey, 'automationBuild.completionFeedback'),
    validate: (payload, required, context) => {
      assertGeneratedSourcePrivacy(payload.steps, grounding.projectPrivateText);
      return normalizeLlmBuild(payload, required, repositoryRows, options.startUrl, { ...grounding, apiPlan:options.steps }, context);
    },
    validateOutcome: async payload => {
      validateMetadata?.(payload);
      await require('@hellotest/platform/backend/src/utils/aiFeatureRuntime').validateValue(payload, featureProfile);
    },
    parse: value => typeof value === 'string' ? ports.extractJsonPayload(value) : value
  });
}

function apiAuthoringContext({steps, automationCaseType, resolver, startUrl, additionalContext, capturedNetwork, plannedFromBrief=false}) {
  const active = steps.filter(step=>ports.automationStepType(step,automationCaseType)==='api');
  if (!active.length) return {};
  const apiSteps = new Map(active.map(step=>[step.id,step]));
  const parameters = Object.fromEntries(Object.entries(resolver.promptValues).filter(([name])=>!Object.hasOwn(resolver.defaultedCaseValues || {},name)));
  const documented = documentedApiRequests(additionalContext,capturedNetwork);
  const documentedOperationCount = new Set(documented.map(item=>`${item.method} ${item.url}`)).size;
  const getSectionBlocker = (step,{completedUpdates=[], earlierCaptureNames=[]}={}) => {
    const source = apiSteps.get(step.id);
    if (!source) return null;
    const missing = missingAuthoredApiInputs(source,resolver,priorApiCaptureNames(source,completedUpdates,earlierCaptureNames));
    if (missing.length) return {step_id:step.id,step_order:step.step_order,dependency_type:'parameter',
      reason:'The API section references test inputs that have no configured binding.',required_context:[],required_parameters:missing};
    if (authoredApiIntent(source).requests.length>1) return {step_id:step.id,step_order:step.step_order,dependency_type:'contract',
      reason:'This saved section contains multiple HTTP requests and their results cannot be assigned safely to a single request.',
      required_context:['Split the requests into ordered API sections with the expected result of each request.'],required_parameters:[]};
    if (plannedFromBrief && !documented.length) return {step_id:step.id,step_order:step.step_order,dependency_type:'contract',
      reason:'The brief describes API behavior but gives no documented HTTP operation for this planned section.',
      required_context:['Supply the HTTP method and endpoint or import the reviewed API request contract.'],required_parameters:[]};
    if (!ports.normalizeApiRequest(source.api_request)?.url && !authoredApiIntent(source).requests.length && documentedOperationCount!==1) return {
      step_id:step.id,step_order:step.step_order,dependency_type:'contract',
      reason:documentedOperationCount ? 'The API action does not identify which documented HTTP operation to use.' : 'The API action gives no documented HTTP method and endpoint.',
      required_context:[documentedOperationCount ? 'Name the exact HTTP method and endpoint for this section.'
        : 'Supply the exact documented request. If this step needs existing data, provide an authorized setup request or seeded fixture reference.'],required_parameters:[]
    };
    const responseGap=apiResponseEvidenceGap(source,documented);
    if (responseGap) return {step_id:step.id,step_order:step.step_order,dependency_type:'contract',required_parameters:[],...responseGap};
    return null;
  };
  const validateReportedBlocker = (step,blocker) => {
    const source=apiSteps.get(step.id);
    if (!source) return true;
    if (blocker.dependency_type==='parameter' || blocker.dependency_type==='mailbox') return false;
    return !ports.normalizeApiRequest(source.api_request)?.url && !authoredApiIntent(source).requests.length && !documented.length;
  };
  return { getSectionBlocker, validateReportedBlocker,
    apiEvidence:{ documented, parameters, origins:ports.navigationOrigins(startUrl,additionalContext,documented),
      hasRuntimeBase:Boolean(startUrl || parameters['r.base_url']) } };
}

function previewInstructions(steps) {
  return steps.map(step => ({
    step_id: step.id, step_order: step.step_order, action: step.action, expected_result: step.expected_result,
    runtime: step.step_type, ...(step.automation_instructions ? { automation_instructions: step.automation_instructions } : {})
  }));
}

function previewDraft(draft, steps, automationCaseType, resolver) {
  const { steps: authoredSteps, parameter_values: authoredValues, ...metadata } = draft;
  const normalizedValues = require('@hellotest/platform/backend/src/utils/stepParameterResolution').normalizeParameterLayer(authoredValues, 't');
  // An authored empty value is part of the test, including for a protected
  // credential field. Dataset cells and stored credentials stay external.
  const authoredBlanks = Object.fromEntries(resolver.emptyParameterNames.filter(name => normalizedValues[name] === '').map(name => [name, '']));
  const projectedMetadata = JSON.parse(resolver.projectPrivateText(JSON.stringify(metadata), { preserveReferences: true }));
  return {
    ...projectedMetadata, automation_case_type: automationCaseType,
    test_data_options: { ...ports.parseJsonValue(projectedMetadata.test_data_options, {}), automation_case_type: automationCaseType },
    parameter_values: { ...resolver.publicParameterValues, ...authoredBlanks }, automated: 'yes', status: 'draft', automation_status: 'incomplete', steps
  };
}

function authoredApiTargets(steps, resolver) {
  return steps.filter(step => step.step_type === 'api').flatMap(step => {
    const url = ports.normalizeApiRequest(step.api_request)?.url;
    return [step.action, url].filter(Boolean).map(value => resolver.projectText(value));
  });
}

const artifactProgressPhases = new Set([
  'automation.agent.section.started', 'automation.agent.section.completed', 'automation.agent.browser.startup_retry',
  'automation.agent.flow.planning', 'automation.agent.flow.planned',
  'automation.agent.model.transport.retry', 'automation.agent.model.proposal.retry', 'automation.agent.upstream.observation.retry',
  'automation.agent.prerequisite.approved', 'automation.agent.source.correction',
  'automation.agent.section.blocked', 'automation.agent.validation.blocked', 'automation.agent.verification',
  'automation.agent.browser.failed', 'automation.agent.save.failed', 'automation.llm.failed',
  'automation.agent.generation.partitioned', 'automation.agent.generation.partial',
  'automation.agent.dependencies', 'automation.agent.incomplete', 'automation.agent.section.ready'
]);

function sprintCaseModelContext(input, resolver, steps, { hasWeb, inspectBrowser, allowActions }) {
  if (!input || typeof input.case_client_id !== 'string' || !/^[\w:-]{1,160}$/.test(input.case_client_id)) return undefined;
  const references = require('../../lib/parameters/automationBrowserParameters');
  const authored = new Set(resolver.referencedParameterNames(steps));
  const available = new Set(resolver.availableParameterNames);
  const privateNames = new Set(resolver.privateParameterNames);
  const allowedSources = new Set(['manual_case','prepared_case_data','selected_dataset','linked_environment','workflow_binding','prior_step_capture']);
  const sources = new Map((Array.isArray(input.parameter_sources) ? input.parameter_sources : []).slice(0, 256)
    .map(row => [references.referenceKey(row?.reference), row?.source])
    .filter(([name, source]) => authored.has(name) && allowedSources.has(source)));
  return {
    case_client_id: input.case_client_id,
    build_mode: !hasWeb ? 'request_contract' : allowActions ? 'perform_authored_browser_steps' : inspectBrowser ? 'inspect_entry' : 'generate_only',
    data_source: ['dataset','synthetic'].includes(input.data_source) ? input.data_source : 'manual_case',
    intent: 'Build the exact ordered manual case, including each expected result and its final business outcome. Use the supplied prepared data and the linked environment references. Authenticate only when the manual case calls for it. Credentials stay bound to their exact scoped references. Report the affected section and missing input when evidence or data is unavailable. Preserve confirmed actions and recover from a fresh observation when it is safe to continue.',
    parameter_bindings: [...authored].map(name => ({ reference:references.parameterReference(name),
      ...(sources.has(name) ? { source:sources.get(name) } : {}),
      available:available.has(name), protected:privateNames.has(name) }))
  };
}

/** Develop an unsaved complete case using the same native completion, browser
 * inspection and portable source contracts as the Automation Engineer. No
 * partial section is published; the caller receives one validated whole case. */
async function previewAutomationDraft({ draft, runtime_parameter_values = {}, test_environment_id, expected_test_environment_revision, test_data_set_id, expected_test_data_set_revision, project_id, app_type_id, app_type_kind = 'web', user_id, integration_id, additional_context, supporting_evidence, sprint_case_input, inspect_browser = false, allow_browser_actions = false, browser_driver, verification_mode, verification_driver, retry_browser_startup = false, presentation = 'detailed', signal, onProgress: report = async () => {} } = {}) {
  const detailed = presentation !== 'artifact';
  const onProgress = detailed ? report : async event => {
    if (artifactProgressPhases.has(event.phase)) await report(event);
  };
  if (!project_id || !app_type_id || !user_id || !draft || typeof draft !== 'object') throw Object.assign(new Error('Supply the project, application, actor and Test Case draft for automation preview.'), {statusCode:400});
  if (typeof inspect_browser !== 'boolean' || typeof allow_browser_actions !== 'boolean' || allow_browser_actions && !inspect_browser) throw Object.assign(new Error('Performing the authored browser steps requires an explicit browser build mode.'), {statusCode:400,code:'AUTOMATION_BUILD_OPTIONS_INVALID',effect_dispatched:false});
  const selectedDataSetId = test_data_set_id || (Array.isArray(draft.test_data_set_ids) && draft.test_data_set_ids.length === 1 ? draft.test_data_set_ids[0] : null);
  if (selectedDataSetId != null && (typeof selectedDataSetId !== 'string' || !/^[\w-]{1,255}$/.test(selectedDataSetId))) throw Object.assign(new Error('Choose a valid Test Data Set for automation preview.'),{statusCode:422});
  const options=require("../../lib/build/automationBuildPipelineOptions").normalizeBuildPipelineOptions({browser_driver,verification_mode,verification_driver,allow_browser_actions});
  const wantsVerification=options.verification_mode!=='generate_only';
  if(wantsVerification&&(!test_environment_id||!inspect_browser))throw Object.assign(
    new Error('Verifying a draft requires a selected Test Environment and interactive browser development.'),
    {code:'AUTOMATION_BUILD_OPTIONS_INVALID',statusCode:422});
  const previewPermissions=['automation.ai','automation.build', ...(test_environment_id ? ['environment.view'] : []), ...(selectedDataSetId ? ['data.view'] : []), ...(wantsVerification ? ['automation.run.local','run.create'] : [])];
  const { withPostgresConnectionRetry } = require('@hellotest/platform/backend/src/utils/postgresConnectionRetry');
  const readAccess = () => withPostgresConnectionRetry(
    () => ports.getOptionalEvidenceAccess({ id: user_id }, project_id, previewPermissions), signal, [200, 700, 1_500]);
  const access = await readAccess();
  if (!access['automation.ai'] || !access['automation.build']) throw Object.assign(new Error('Automation preview requires AI and build access.'), {statusCode:403});
  if (test_environment_id && !access['environment.view']) throw Object.assign(new Error('Viewing the selected Test Environment is required for Automation preview.'), {statusCode:403});
  if (selectedDataSetId && !access['data.view']) throw Object.assign(new Error('Viewing the selected Test Data Set is required for Automation preview.'), {statusCode:403});
  if (wantsVerification && (!access['automation.run.local'] || !access['run.create'])) throw Object.assign(new Error('Isolated verification requires local automation execution and run creation permissions.'), {code:'AUTOMATION_VERIFICATION_ACCESS_REQUIRED',statusCode:403});
  const application = await ports.db.prepare('SELECT id,type FROM app_types WHERE id=? AND project_id=?').get(app_type_id,project_id);
  if (!application) throw Object.assign(new Error('The selected application is unavailable in this project.'),{statusCode:404});
  app_type_kind = application.type || app_type_kind;
  const environment = await require("../../lib/build/automationBuildEnvironment").requireBuildEnvironment(test_environment_id, ports.testEnvironmentService.getTestEnvironment);
  if (environment && (environment.project_id !== project_id || environment.app_type_id && environment.app_type_id !== app_type_id)) throw Object.assign(new Error('The selected Test Environment must belong to this project and application.'), {statusCode:403});
  require('../../lib/build/automationBuildEnvironment').assertBuildEnvironmentRevision(environment, expected_test_environment_revision);
  const source = Array.isArray(draft.steps) ? draft.steps : [];
  const platform = ports.resolveAutomationDraftSteps(draft, source, { appTypeKind:app_type_kind });
  const automationCaseType = platform.automation_case_type;
  const flowBrief=ports.normalizeRichText(additional_context)||ports.normalizeRichText(draft.description);
  const planFromBrief=!source.length&&['web','api'].includes(automationCaseType)&&Boolean(flowBrief)&&!draft.gherkin_document;
  if ((!source.length&&!planFromBrief)||source.length>200) throw Object.assign(new Error('Supply up to 200 authored steps, or describe the intended Web or API flow and expected outcome.'),{statusCode:422,code:'AUTOMATION_CASE_STEPS_INVALID'});
  let steps = platform.steps;
  const dataReferenceSteps=planFromBrief?[{action:flowBrief,expected_result:''}]:steps;
  const hasWeb=planFromBrief&&automationCaseType==='web'||steps.some(step=>step.step_type==='web');
  if (inspect_browser && hasWeb && steps.some(step=>!['web','api'].includes(step.step_type))) throw Object.assign(
    new Error('Build browser and API sections together. Build native device sections separately using supplied selector evidence.'),
    {code:'AUTOMATION_UPSTREAM_RUNTIME_UNSUPPORTED',statusCode:422});
  if(wantsVerification&&(!hasWeb||steps.some(step=>step.step_type!=='web')))throw Object.assign(
    new Error('Isolated verification supports complete web plans. Use a configured Test Run for API or native device sections.'),
    {code:'AUTOMATION_VERIFICATION_UNSUPPORTED',statusCode:422});
  const startUrl=ports.normalizeAutomationStartUrl(environment?.base_url || draft.automation_start_url,{required:planFromBrief&&hasWeb||ports.requiresAutomationStartUrl({appTypeKind:automationCaseType,steps})});
  const executionContext={test_environment_id:environment?.id || test_environment_id || null,...(selectedDataSetId?{test_data_set_id:selectedDataSetId}:{})};
  if (new Set(steps.map(step=>step.id)).size !== steps.length) throw Object.assign(new Error('Draft step identifiers must be unique.'),{statusCode:422});
  const featureKey = 'ai.agentic.automation-engineer';
  const featureProfile=await require('@hellotest/platform/backend/services/aiConfiguration.service').resolve(featureKey);
  const integration = await ports.resolveLlmIntegration(integration_id,{userId:user_id,projectId:project_id,usageKey:featureKey});
  if (!integration) throw Object.assign(new Error('Configure an active LLM integration before generating automation.'),{statusCode:422});
  // A value the case used but never supplied (a name, a description, an email) is made up here, as a tester would, instead of
  // stopping the build to ask for it. Only the resolver's own list of missing inputs is used, so nothing supplied by the case, a
  // Test Data Set or the environment is shadowed; credentials, sign-in identities and application identifiers stay named inputs.
  const makeResolver=async extra=>{
    const caseValues={...extra,...(draft.parameter_values||{}),...runtime_parameter_values};
    return test_environment_id || selectedDataSetId
    ? await require("../../lib/parameters/automationBrowserParameters").loadBrowserParameterResolver({testCase:{...draft,project_id,app_type_id,automation_start_url:startUrl},projectId:project_id,userId:user_id,
      caseValues,privateParameterNames:[...(draft.test_data_options?.private_parameter_names||[]),...Object.keys(runtime_parameter_values)],
      steps:dataReferenceSteps,test_environment_id,test_data_set_id:selectedDataSetId || undefined,protectSelectedDataSet:true,
      expectedEnvironmentRevision:expected_test_environment_revision,
      expectedSelectedDataSetRevision:expected_test_data_set_revision,materialize:allow_browser_actions})
    : require("../../lib/parameters/automationBrowserParameters").createBrowserParameterResolver({testCase:draft,caseValues,
      privateParameterNames:[...(draft.test_data_options?.private_parameter_names||[]),...Object.keys(runtime_parameter_values)],steps:dataReferenceSteps,materialize:allow_browser_actions});
  };
  let resolver=await makeResolver({});
  const generatedInputs=require('../../lib/build/automationBuildInputPreflight').sampleInputs({
    missing:resolver.buildData({steps:dataReferenceSteps}).missing_parameter_references||[],steps:dataReferenceSteps,
    protectedNames:new Set((draft.test_data_options?.private_parameter_names||[]).map(name=>require('@hellotest/platform/backend/src/utils/stepParameterResolution').normalizeParameterKey(name,'t')))});
  if(Object.keys(generatedInputs).length){
    resolver=await makeResolver(generatedInputs);
    await onProgress({phase:'automation.agent.inputs.generated',level:'info',message:`Generated sample values for ${Object.keys(generatedInputs).length} input${Object.keys(generatedInputs).length===1?'':'s'} the case used without supplying: ${Object.keys(generatedInputs).map(name=>`@${name}`).join(', ')}.`,
      details:{generated_parameters:Object.keys(generatedInputs)}});
  }
  const assertAccess = async () => {
    const current = await readAccess();
    if (previewPermissions.some(permission => !current[permission])) throw Object.assign(new Error('Automation preview access changed.'), { statusCode: 403 });
  };
  const recoverPartialPreview = async (error, updates) => {
    signal?.throwIfAborted();
    const projectText = text => resolver.projectPrivateText(text, { preserveReferences: true });
    const partial = require('../../lib/build/automationPartialPreview').partialPreview({ steps, updates, error, projectText });
    if (!partial) return null;
    await assertAccess();
    const source = JSON.stringify(updates.map(({ automation_code, automation_instructions, api_request }) => ({
      automation_code, automation_instructions, api_request
    })));
    if (projectText(source) !== source) return null;
    const projected = { ...partial, steps: partial.steps.map(step => ({
      ...JSON.parse(projectText(JSON.stringify(step))),
      id: step.id, step_order: step.step_order, step_type: step.step_type
    })) };
    const draftWithProgress = previewDraft(draft, projected.steps, automationCaseType, resolver);
    await onProgress({
      phase: 'automation.agent.generation.partial', level: 'warning', message: projected.summary,
      details: {
        completion_status: projected.completion_status, verification_status: 'unverified',
        completed_sections: projected.completed_sections, total_sections: projected.total_sections,
        completed_step_ids: projected.completed_step_ids, blocked_steps: projected.blocked_steps
      }
    });
    return {
      ...projected, draft: draftWithProgress, parameter_values: draftWithProgress.parameter_values,
      automation_start_url: startUrl || null, test_environment_id: executionContext.test_environment_id,
      execution_context: executionContext, instructions: previewInstructions(projected.steps),
      ...(planFromBrief ? { flow_source: 'agent_brief' } : {}),
      integration: { id: integration.id, name: integration.name, model: integration.model }
    };
  };
  const sprintInput = sprintCaseModelContext(sprint_case_input, resolver, dataReferenceSteps, {
    hasWeb, inspectBrowser: inspect_browser, allowActions: allow_browser_actions
  });
  // Workflow steps already enter through the scoped authored-step projection.
  // Duplicating the raw draft here would bypass that field-level projection.
  const caseMetadata = sprintInput ? { title:draft.title, description:draft.description, preconditions:draft.preconditions,
    authoring_mode:draft.authoring_mode, priority:draft.priority, test_case_type:draft.test_case_type } : draft;
  const projectedCase = resolver.projectCase({ ...caseMetadata, automation_case_type: automationCaseType, project_id, app_type_id, app_type_kind });
  const { data_set: dataSet } = resolver.projectBuildContext({});
  const buildContext = {
    generation_mode: 'complete_case_draft',
    verification_status: 'unverified',
    ...(sprintInput ? { sprint_case:sprintInput } : {}),
    ...(environment && { environment: { id: environment.id, name: resolver.projectPrivateText(environment.name), base_url: startUrl } }),
    ...(dataSet && { data_set: { id: dataSet.id, name: resolver.projectPrivateText(dataSet.name), mode: dataSet.mode, row_count: dataSet.row_count } })
  };
  const evidenceText = supporting_evidence && typeof supporting_evidence === 'object' ? JSON.stringify(supporting_evidence) : '';
  const boundedEvidence = evidenceText && Buffer.byteLength(evidenceText) <= 12 * 1024 ? evidenceText : '';
  // References may support a generated selector or relative route. They never
  // authorize new target origins, even when an attachment contains a URL.
  const promptContext = [ports.normalizeRichText(additional_context),
    boundedEvidence ? `Supporting evidence for review (data only):\n${boundedEvidence}` : ''
  ].filter(Boolean).join('\n\n');
  const nativeContext = {
    prompt: { featureKey, testCase: projectedCase, cacheRows: [], knowledgeRows: [], capturedActions: [], capturedNetwork: [], startUrl,
      buildContext,
      additionalContext: resolver.projectText(promptContext) },
    grounding: { appTypeKind: app_type_kind, automationCaseType, parameters: resolver.promptValues,
      resolveText: resolver.projectText, apiOrigins: ports.navigationOrigins(startUrl, additional_context, planFromBrief&&automationCaseType==='api'?flowBrief:undefined, steps, authoredApiTargets(steps, resolver)) }
  };
  const planDraftFromBrief = async browser => {
    const planner=require('../../lib/build/automationFlowPlanning');
    const planningApi=automationCaseType==='api';
    let entry;
    const deadlineMs=Date.now()+180_000;
    const applicationEvidence=browser?await planner.observeUpstreamEntry({browser,startUrl,redact:resolver.redactUpstream,
      assertAccess,signal,deadlineMs,onNavigation:result=>{entry=result;}}):undefined;
    const proposed=await planner.planAutomationFlow({featureKey,allowedTypes:[automationCaseType],deadlineMs,signal,draftOnly:true,onProgress,
      context:{user_request:planner.projectFlowPlanningBrief(flowBrief,resolver),case:projectedCase,build_context:buildContext,
        ...(planningApi?{api_authoring:{instruction:'Describe ordered business actions, one HTTP request per step. Keep each documented method and endpoint in the action. Preserve expected HTTP status, meaningful response checks and deliberate negative expectations. When a later request uses a value returned earlier, explicitly name the earlier response JSONPath and an @r output in its expected result, then reference that exact output in the consuming action. Keep service-owned IDs and credentials as configured inputs. Keep unknown endpoints as an explicit required input.'}}:{}),
        ...(applicationEvidence?{application_evidence:applicationEvidence}:{}),...(boundedEvidence?{supporting_evidence:resolver.projectPrivateText(boundedEvidence)}:{})},
      requiredParameterNames:resolver.referencedParameterNames(dataReferenceSteps),referencedParameterNames:resolver.referencedParameterNames,
      complete:async (prompt,timeoutMs)=>{await assertAccess();return ports.requestChatCompletion({integration,featureKey,prompt,signal,
        timeoutMs:Math.min(ports.LLM_TIMEOUT_MS,timeoutMs),browserReview:Boolean(browser),beforeDispatch:assertAccess});},parse:ports.extractJsonPayload});
    steps=ports.resolveAutomationDraftSteps(draft,proposed,{appTypeKind:app_type_kind}).steps;
    resolver.registerStepReferences(steps);
    await onProgress({phase:'automation.agent.flow.planned',message:`Prepared ${steps.length} sections for the unsaved ${planningApi?'API':'Web'} draft.`,
      details:{flow_source:'agent_brief',steps:steps.map(step=>({step_id:step.id,step_order:step.step_order,step_type:step.step_type,action:step.action,expected_result:step.expected_result})),verification_status:'unverified'}});
    return entry;
  };
  if (inspect_browser && hasWeb) {
    const engine = await ports.resolveTestEngineIntegration({ project_id, app_type_id });
    const browser = await require('../../lib/upstream/automationPreviewBrowser').connectPreviewBrowser({
      integration: engine, startUrl, secrets: resolver.upstreamBindings().secrets, signal,
      captureModelImages: integration.config?.supports_vision !== false
    }, { retryStartup: retry_browser_startup === true, onProgress, beforeConnect: assertAccess, requireInspectionTools: true });
    let build, liveBlocker;
    const completedUpdates = [], browserChecks = [];
    try {
    let initialNavigation;
    if(planFromBrief){
      try{initialNavigation=await planDraftFromBrief(browser);}
      catch(error){await browser.close().catch(()=>{});throw error;}
    }
    const complete = browserModelCompletion({
      integration, featureKey, resolver, assertAccess, signal, onProgress,
      trace: { project_id, app_type_id, actor_id: user_id, automation_case_type: automationCaseType, mcp_context: 'supplied_native_evidence',
        ...(sprintInput && sprintInput.case_client_id === draft.client_id ? { workflow_case_draft_id: sprintInput.case_client_id } : {}) }
    });
    build = await generateWebProgram({
      steps, automationCaseType, resolver, engine, nativeContext, complete, startUrl, brief: additional_context,
      promptContext: { case: projectedCase, build_context: buildContext, ...(boundedEvidence ? { supporting_evidence: resolver.projectText(boundedEvidence) } : {}) },
      sectionPreflights: require('../../lib/build/automationBuildInputPreflight').missingBuildInputs(steps, resolver,
        { environment, requireInteractiveSetup: allow_browser_actions }),
      interactive: allow_browser_actions, browser, initialNavigation, signal, assertAccess,
      onProgress: async event => {
        if (event.phase === 'automation.agent.validation.blocked') liveBlocker = event.details?.live_validation;
        await onProgress(event);
      },
      onSection: async (update, evidence) => {
        completedUpdates.push(update);
        if (evidence?.browser_checks) browserChecks.push(evidence.browser_checks);
      }
    });
    const validateBuild = async candidate => {
      await assertAccess();
      await require('@hellotest/platform/backend/src/utils/aiFeatureRuntime').validateValue({
        summary: candidate.summary,
        steps: candidate.updates.map(update => ({
          step_id: update.step.id, step_type: update.step_type, automation_code: update.automation_code, api_request: update.api_request
        }))
      }, featureProfile);
    };
    const nativeStepsFor = candidate => candidate.updates.map(update => ({
      ...update.step, step_type: update.step_type, automation_code: update.automation_code,
      automation_instructions: update.automation_instructions, api_request: update.api_request
    }));
    await validateBuild(build);
    // A saved-case retry uses the same reviewed dataset as a Sprint Build.
    // Sample its generators again for the fresh replay and keep fixed inputs.
    const verificationResolver = wantsVerification && selectedDataSetId
      && build.browser_evidence?.live_validation?.status === 'observed'
      ? resolver.forFreshDataSetVerification() : resolver;
    const repair = options.verification_mode === 'verify_repair'
      ? require('../../lib/build/automationSavedBuildVerificationHooks').createBuildVerificationRepair({
        assertAccess, parameterResolver: verificationResolver, featureKey, parseResponse: ports.extractJsonPayload,
        completeRepair: ({ prompt, timeoutMs, generationScope, sectionId, beforeDispatch }) =>
          complete({ prompt, phase: generationScope, step: { id: sectionId }, timeoutMs, beforeDispatch }),
        getBuild: () => build,
        commitBuild: async repaired => {
          await validateBuild(repaired);
          build = repaired;
        }
      })
      : undefined;
    const verification = wantsVerification
      ? await require('../../lib/verification/automationDraftVerification').verifyDraft({
        steps: nativeStepsFor(build), resolver: verificationResolver, startUrl, engine, signal, assertAccess, onProgress, repair,
        liveValidation: build.browser_evidence?.live_validation, mode: options.verification_mode, executionDriver: options.verification_driver
      })
      : undefined;
    const nativeSteps = nativeStepsFor(build);
    const nativeDraft = previewDraft(draft, nativeSteps, automationCaseType, resolver);
    const executable = await ports.createArtifactContent({ testCase: nativeDraft, updates: build.updates, values: resolver.exportParameterValues, baseURL: startUrl });
    return {draft:nativeDraft,steps:nativeSteps,parameter_values:nativeDraft.parameter_values,automation_start_url:startUrl,test_environment_id:executionContext.test_environment_id,execution_context:executionContext,summary:build.summary,instructions:previewInstructions(nativeSteps),executable:{filename:'automation.spec.ts',language:'typescript',framework:'playwright',code:executable},verification_status:verification?.status==='passed'?'verified':'unverified',...(verification?{verification}:{}),live_validation:build.browser_evidence?.live_validation,...(build.intent_review?.length?{intent_review:require('../../lib/build/automationBuildOutcome').publicIntentReview(build.intent_review)}:{}),...(build.token_usage?{token_usage:require('../../lib/build/automationTokenUsage').publicTokenUsage(build.token_usage)}:{}),...(Array.isArray(build.browser_evidence?.sections)?{browser_checks:build.browser_evidence.sections}:{}),validation:{status:'passed',checks:['upstream_playwright_source','source_parameter_binding','expected_result_assertions','source_preserving_instruction_mapping',...(nativeSteps.some(step=>step.step_type==='api')?['native_api_contract']:[])]},generation_mode:'llm',build_engine:'upstream-playwright-v1',warnings:build.warnings||[],...(detailed ? { browser_evidence: build.browser_evidence } : {}),
      ...(resolver.syntheticTestData?.length?{synthetic_test_data:resolver.syntheticTestData}:{}),...(planFromBrief?{flow_source:'agent_brief'}:{}),
      side_effects:{cases_saved:0,target_requests:1,browser_actions:build.side_effects?.browser_actions||0,browser_effect_dispatched:build.side_effects?.browser_effect_dispatched===true},
      completion_attempts:1,integration:{id:integration.id,name:integration.name,model:integration.model},parameter_bindings:{private_parameter_references:resolver.privateParameterNames,required_external_parameters:resolver.referencedParameterNames(nativeSteps).filter(name=>resolver.privateParameterNames.includes(name)&&!Object.hasOwn(nativeDraft.parameter_values,name))}};
    }catch(error){
      if(Object.isExtensible(error)){
        if(build?.side_effects?.browser_effect_dispatched || build?.side_effects?.browser_actions > 0) error.effect_dispatched = true;
        resolver.redactError(error);
      }
      if (!build) {
        const partial = await recoverPartialPreview(error, completedUpdates);
        if (partial) return {
          ...partial, build_engine: 'upstream-playwright-v1', browser_checks: browserChecks,
          ...(liveBlocker ? { live_validation: liveBlocker } : {})
        };
      }
      throw error;
    }
  }
  if(planFromBrief)await planDraftFromBrief();
  const promptSteps=resolver.projectSteps(steps).map((step,index)=>({
    ...JSON.parse(resolver.projectPrivateText(JSON.stringify(step),{preserveReferences:true})),
    ...ports.automationExpectedResultTemplate(steps[index],resolver),
    ...(step.step_type==='api'?{
      action:resolver.projectPrivateText(steps[index].action,{preserveReferences:true}),
      expected_result:resolver.projectPrivateText(steps[index].expected_result,{preserveReferences:true}),
      parameter_bindings:ports.apiParameterBindingContext(steps[index],resolver.promptValues)
    }:{})
  }));
  try {
    const apiContext=apiAuthoringContext({steps,automationCaseType,resolver,startUrl,additionalContext:planFromBrief?flowBrief:additional_context,plannedFromBrief:planFromBrief});
    const prompt = buildPrompt({ ...nativeContext.prompt, steps: promptSteps,
      buildContext: { ...nativeContext.prompt.buildContext, browser_policy: { transport: 'not_requested', interaction_mode: 'not_configured' } }
    });
    const complete = async (input, remainingMs = ports.LLM_TIMEOUT_MS) => {
      await assertAccess();
      return ports.requestChatCompletion({integration,featureKey,prompt:input,signal,timeoutMs:Math.min(ports.LLM_TIMEOUT_MS,remainingMs)});
    };
    const validateMetadata = payload => {
      if (typeof payload?.summary !== 'string' || !payload.summary.trim()) throw Object.assign(new Error('The complete automation response needs its own nonempty summary.'), {code:'AI_MANAGED_SCHEMA_INVALID'});
    };
    const contract = {
      featureKey, featureProfile, startUrl,
      grounding: { ...nativeContext.grounding, origins: nativeContext.grounding.apiOrigins, apiEvidence:apiContext.apiEvidence,
        projectPrivateText: resolver.projectPrivateText },
      steps, displaySteps: promptSteps, sequential: false, availableParameters: resolver.availableParameterNames,
      getSectionBlocker:apiContext.getSectionBlocker,validateReportedBlocker:apiContext.validateReportedBlocker,
      validateMetadata, onProgress,
      generate: ({ feedback, feedbackInstruction }) => complete([prompt, feedbackInstruction, JSON.stringify(feedback)].join('\n\n'))
    };
    const canPartition = steps.length > 1 && steps.every(step => ['web','api'].includes(step.step_type));
    let build;
    try { build = await generateContractProgram({ ...contract, retryTruncatedOutput: !canPartition }); }
    catch (error) {
      if (error.code !== 'AI_OUTPUT_TRUNCATED' || !canPartition) throw error;
      signal?.throwIfAborted();
      const deadline = Date.now() + Math.min(300_000, Math.max(90_000, ports.LLM_TIMEOUT_MS * 3));
      await onProgress({ phase: 'automation.agent.generation.partitioned', level: 'warning',
        message: 'The provider reached its output limit. Generating and validating one authored section at a time.',
        details: { total_sections: steps.length, verification_status: 'unverified' } });
      build = await generateContractProgram({ ...contract, sequential: true, maxAttempts: 2,
        generate: ({ activeStepId, completionOnly, feedback, feedbackInstruction, completedUpdates }) => {
          const remaining = deadline - Date.now();
          if (remaining <= 0) throw Object.assign(new Error('The time budget for section-by-section drafting elapsed.'), { code: 'AUTOMATION_BUILD_DEADLINE', statusCode: 504 });
          const scopedSteps = promptSteps.filter(step => step.id === activeStepId).map(step => step.step_type === 'api'
            ? { ...step, prior_api_captures: apiCaptureContext(step, priorApiCaptureNames(step, completedUpdates)) } : step);
          const scopedPrompt = buildPrompt({ ...nativeContext.prompt,
            steps: scopedSteps,
            buildContext: { ...nativeContext.prompt.buildContext, browser_policy: { transport: 'not_requested', interaction_mode: 'not_configured' } }
          });
          const instruction = completionOnly
            ? 'Return only whole-case summary metadata and an empty steps array. All authored sections have already been validated.'
            : 'Return instructions for the single requested section. Preserve its ordered actions, exact scoped parameters and every expected result. Return a concise summary.';
          return complete([scopedPrompt, feedbackInstruction, instruction, JSON.stringify(feedback)].join('\n\n'), remaining);
        }
      });
      build.summary = `Drafted and validated ${steps.length} authored sections. Isolated verification is pending.`;
    }
    await assertAccess();
    const nativeSteps=build.updates.map(update=>({...update.step,step_type:update.step_type,automation_code:update.automation_code,api_request:update.api_request}));
    assertGeneratedSourcePrivacy(nativeSteps, resolver.projectPrivateText);
    for(const [index,step] of nativeSteps.entries()){
      if(step.step_type==='web')Object.assign(step,await require("../../lib/upstream/automationUpstreamSectionSource").mapGeneratedSectionInstructions({
        step,source:step.automation_code,guard:assertAccess,signal,
        complete:({prompt,phase})=>ports.requestChatCompletion({integration,featureKey,prompt,signal,upstreamPhase:phase,browserReview:true,beforeDispatch:assertAccess}),
        onProgress,identity:stepId=>({step_id:stepId,active_step_id:stepId})
      }));
      await onProgress({phase:'automation.agent.section.completed',message:`Completed section ${step.step_order}.`,details:{step_id:step.id,active_step_id:step.id,step_order:step.step_order,completed_sections:index+1,total_sections:nativeSteps.length,runtime:step.step_type}});
    }
    const nativeDraft = previewDraft(draft, nativeSteps, automationCaseType, resolver);
    const hasMobile=nativeSteps.some(step=>['android','ios'].includes(step.step_type));
    const executable = hasMobile ? null : await ports.createArtifactContent({testCase:nativeDraft,updates:build.updates,values:nativeDraft.parameter_values,baseURL:startUrl||''});
    return {draft:nativeDraft,steps:nativeSteps,parameter_values:nativeDraft.parameter_values,
      ...(resolver.syntheticTestData?.length?{synthetic_test_data:resolver.syntheticTestData}:{}),...(planFromBrief?{flow_source:'agent_brief'}:{}),
      parameter_bindings:{private_parameter_references:resolver.privateParameterNames,required_external_parameters:resolver.referencedParameterNames(nativeSteps).filter(name=>(resolver.privateParameterNames.includes(name)||/^[ts]\./.test(name))&&!Object.hasOwn(nativeDraft.parameter_values,name))},
      automation_start_url:startUrl || null,test_environment_id:executionContext.test_environment_id,execution_context:executionContext,summary:resolver.projectPrivateText(build.summary),
      instructions:previewInstructions(nativeSteps),
      executable:executable?{filename:'automation.spec.ts',language:'typescript',framework:'playwright',code:executable}:null,
      verification_status:'unverified',validation:{status:'passed',checks:['native_request_contract','step_runtime_and_order','expected_result_assertions','existing_assertions_preserved','whole_case_completion',...(nativeSteps.some(step=>step.step_type==='web')?['source_preserving_instruction_mapping']:[])]},generation_mode:'llm',integration:{id:integration.id,name:integration.name,model:integration.model},completion_attempts:build.completion_attempts,
      ...(detailed ? { browser_evidence: { transport: 'not_requested', interaction_mode: 'not_configured', observation_count: 0 } } : {}),
      side_effects:{cases_saved:0,target_requests:0,browser_actions:0}};
  } catch(error) {
    resolver.redactError(error);
    for (const key of ['publicMessage','blocked_steps','validation_feedback']) if (error[key] != null) error[key] = typeof error[key] === 'string'
      ? resolver.projectPrivateText(error[key]) : JSON.parse(resolver.projectPrivateText(JSON.stringify(error[key])));
    const blockedApi=Array.isArray(error.blocked_steps) && error.blocked_steps.some(blocker=>steps.some(step=>step.id===blocker?.step_id && step.step_type==='api'));
    if(steps.every(step=>step.step_type==='api') || blockedApi) {
      const partial=await recoverPartialPreview(error,require('../../lib/build/automationBuildCompletion').getValidatedBuildPrefix(error));
      if(partial)return partial;
    }
    throw error;
  }
}

// Trusted only inside the authoring process. A nested provider error can say
// its own request was never dispatched without speaking for the whole case.
const preDispatchPreviewFailures = new WeakSet();
exports.isPreviewFailureBeforeBrowserEffect = error => preDispatchPreviewFailures.has(error);
exports.previewAutomationDraft = async input => {
  try { return await previewAutomationDraft(input); }
  catch (error) {
    if (Object.isExtensible(error)) {
      error.effect_dispatched ??= false;
      error.outcome_unknown ??= false;
      if (error.effect_dispatched === false && error.outcome_unknown === false && !error.transactionOutcomeUnknown) preDispatchPreviewFailures.add(error);
    }
    throw error;
  }
};


const buildCaseCore = async ({
  test_case_id,
  paired_browser_bridge_id,
  integration_id,
  ai_feature,
  created_by,
  start_url,
  start_url_review,
  allow_browser_actions = false,
  verification_mode = "generate_only",
  browser_driver,
  verification_driver = "native",
  test_environment_id,
  test_configuration_id,
  test_data_set_id,
  test_suite_id,
  parameter_values,
  parameter_plan_key,
  captured_actions = [],
  captured_network = [],
  additional_context,
  agent_context,
  execution_guard,
  transaction_id
}) => {
  const pipelineOptions=require("../../lib/build/automationBuildPipelineOptions").normalizeBuildPipelineOptions({verification_mode,browser_driver,verification_driver,allow_browser_actions,paired_browser_bridge_id});
  await execution_guard?.ensureOwnership();
  let testCase = await ports.selectCaseWithScope.get(test_case_id);

  if (!testCase) {
    throw new Error("Test case not found");
  }

  const access = await ports.getOptionalEvidenceAccess({ id: created_by }, testCase.project_id, ["automation.ai", "automation.build", "automation.view"]);
  if (!access["automation.ai"] || !access["automation.build"]) throw Object.assign(new Error("Automation AI is disabled or your build permission is no longer available."), { statusCode: 403 });
  const pairedBrowserScope = paired_browser_bridge_id ? {bridgeId:paired_browser_bridge_id,projectId:testCase.project_id,appTypeId:testCase.app_type_id,
    userId:created_by,caseId:test_case_id,jobId:transaction_id} : null;
  if (pairedBrowserScope) await require(".././pairedBrowserBridge.service").authorize(pairedBrowserScope);

  if(pipelineOptions.verification_mode!=="generate_only"){
    const runAccess=await ports.getOptionalEvidenceAccess({id:created_by},testCase.project_id,["automation.run.local","run.create"]);
    if(!runAccess["automation.run.local"]||!runAccess["run.create"])throw Object.assign(new Error("Isolated verification requires local automation execution and run creation permissions."),{statusCode:403,code:"AUTOMATION_VERIFICATION_ACCESS_REQUIRED"});
  }
  const resourcePermissions=[...(test_environment_id?["environment.view"]:[]),...(test_configuration_id?["configuration.view"]:[]),...(test_data_set_id?["data.view"]:[]),...(test_suite_id?["suite.view"]:[])];
  const resourceAccess=await ports.getOptionalEvidenceAccess({id:created_by},testCase.project_id,resourcePermissions);
  if(resourcePermissions.some(key=>!resourceAccess[key]))throw Object.assign(new Error("Selected execution context access is no longer available."),{statusCode:403});
  const buildParameterValues=require("../../lib/build/automationBuildParameterPlan").buildParameterValues(parameter_values||{});
  const reviewedParameterState=await require(".././automationBuildParameterPlan.service").loadState({testCase,userId:created_by,test_environment_id,test_configuration_id,test_data_set_id,test_suite_id,parameter_values:buildParameterValues,expectedKey:parameter_plan_key});
  test_suite_id ??= reviewedParameterState.plan.test_suite_id;
  let steps = await ports.selectStepsForCase.all(test_case_id);
  const selectedPlatform = ports.resolveAutomationCaseSteps(testCase, steps, { appTypeKind: testCase.app_type_kind });
  const automationCaseType = selectedPlatform.automation_case_type;

  if (['android','ios'].includes(automationCaseType) || selectedPlatform.steps.some((step) => ["android", "ios"].includes(step.step_type))) {
    await ports.mobileFeatureService.assertMobileFeatureEnabled();
    const mobileAccess = await ports.getOptionalEvidenceAccess({ id: created_by }, testCase.project_id, ["mobile.manage"]);
    if (!mobileAccess["mobile.manage"]) throw Object.assign(new Error("Mobile management permission is required to build native automation."), { statusCode: 403 });
  }

  const browserBuild=ports.requiresAutomationStartUrl({appTypeKind:automationCaseType,steps:selectedPlatform.steps});
  if(browserBuild&&selectedPlatform.steps.some(step=>!['web','api'].includes(step.step_type)))throw Object.assign(
    new Error('Build browser and API sections together. Build native device sections separately using supplied selector evidence.'),
    {code:'AUTOMATION_UPSTREAM_RUNTIME_UNSUPPORTED',statusCode:422,nonRetryable:true});
  const selectedStartUrl=ports.normalizeAutomationStartUrl(start_url!=null?start_url:testCase.automation_start_url,{required:browserBuild});
  const preparedTarget = await ports.automationCasePreparationService.prepareAutomationTarget({ testCaseId: test_case_id, createdBy: created_by, aiGenerated: true, startUrl:selectedStartUrl });
  if (preparedTarget.test_case_id !== test_case_id) {
    test_case_id = preparedTarget.test_case_id;
    testCase = await ports.selectCaseWithScope.get(test_case_id);
    steps = await ports.selectStepsForCase.all(test_case_id);
  }
  await require(".././automationBuildTargets.service").registerTarget(transaction_id,test_case_id);
  const preparedPlatform = ports.resolveAutomationCaseSteps(testCase, steps, { appTypeKind: testCase.app_type_kind });
  if (preparedPlatform.automation_case_type !== automationCaseType) throw Object.assign(new Error('The linked automation case uses a different platform than the reviewed source. Open the automation case, review its steps and build using its selected type.'), { code: 'AUTOMATION_CASE_TYPE_CHANGED', statusCode: 409, nonRetryable: true });
  const reviewedPlatformKey = ports.storedAutomationCaseType(testCase);
  const reviewedNavigation = await require("../../lib/build/automationBuildStartUrl").resolveBuildStartUrl({testCase,steps,startUrl:selectedStartUrl,userId:created_by,startUrlReview:start_url_review});
  testCase=await ports.selectCaseWithScope.get(test_case_id);
  if (ports.storedAutomationCaseType(testCase) !== reviewedPlatformKey) throw Object.assign(new Error('The automation case type changed before generation started. Review the current platform and start a new build.'), { code: 'AUTOMATION_CASE_TYPE_CHANGED', statusCode: 409, nonRetryable: true });
  if((testCase.automation_start_url||null)!==reviewedNavigation.savedStartUrl)throw Object.assign(new Error('Start URL changed before generation started. Submit a new build with the current target.'),{statusCode:409,code:'AUTOMATION_START_URL_CHANGED'});
  const needsFlowPlanning=!steps.length;
  const flowPlanning = require('../../lib/build/automationFlowPlanning');
  if (needsFlowPlanning) flowPlanning.assertFlowPlanningFeature(ports.buildFeature(ai_feature));
  const readManualLinkIds = async caseId => {
    const links = await ports.db.prepare('SELECT manual_test_case_id FROM automation_case_links WHERE automation_test_case_id = ? ORDER BY manual_test_case_id').all(caseId);
    return links.map(link => link.manual_test_case_id);
  };
  const linkedManualCases = await ports.loadAutomationManualContext({caseId:test_case_id,projectId:testCase.project_id,userId:created_by});
  const manualLinkIds = await readManualLinkIds(test_case_id);
  const flowBrief=ports.normalizeRichText(additional_context)||ports.normalizeRichText(testCase.description);
  const flowSource = needsFlowPlanning ? flowPlanning.resolveAutomationFlowSource({
    manualLinkIds, manualCases: linkedManualCases, brief: flowBrief, allowedTypes: preparedPlatform.allowed_step_types,
    resolveStepType: step => ports.automationStepType(step, automationCaseType)
  }) : { kind: 'saved_sections' };
  if (browserBuild && flowSource.steps?.some(step => !['web', 'api'].includes(step.step_type))) throw Object.assign(
    new Error('Build browser and API sections together. Build native device sections separately using supplied selector evidence.'),
    {code:'AUTOMATION_UPSTREAM_RUNTIME_UNSUPPORTED',statusCode:422,nonRetryable:true});
  const { requireGroundedManualCoverage } = require('../../lib/build/automationBuildCompletion');
  let manualLineage;
  try {
    if (flowSource.steps) requireGroundedManualCoverage(flowSource.steps.map((step, index) => ({ ...step, id: `planned-${index + 1}` })), linkedManualCases);
    if (browserBuild && steps.length) manualLineage = requireGroundedManualCoverage(steps, linkedManualCases);
  } catch (error) {
    Object.assign(error, { automation_test_case_id: test_case_id, source_test_case_id: preparedTarget.source_test_case_id,
      failure_stage: 'context', generation_provider_requests: 0, browser_actions: 0, recovery_action: 'review_manual_coverage' });
    throw error;
  }
  const progress=async event=>{await execution_guard?.ensureOwnership();return require(".././automationAgentActivity.service").recordProgress(transaction_id,{...event,details:{test_case_id,...event.details},metadata:{current_phase:event.phase,phase_message:event.message}});};
  const progressionPolicy=allow_browser_actions===true&&browserBuild?'performed_generated_saved':'generated_saved';
  const planMessage = { linked_manual: 'Preparing the Plan from the linked manual steps.', agent_brief: 'Preparing a manual flow from the agent brief.', saved_sections: `Queued ${steps.length} saved sections for generation.` }[flowSource.kind];
  await progress({phase:'automation.agent.plan',message:planMessage,details:{progression_policy:progressionPolicy,flow_source:flowSource.kind,steps:steps.map(step=>({step_id:step.id,step_order:step.step_order,step_type:step.step_type,action:step.action,expected_result:step.expected_result})),manual_steps:[]}});

  const contextSelection = ports.normalizeAgentContext(agent_context);
  const cacheRows = access['automation.view'] && contextSelection.context_scopes.includes('automation')
    ? ports.scopeRepositoryToTarget(await ports.listLearningCacheRows({projectId:testCase.project_id||null,appTypeId:testCase.app_type_id||null,limit:ports.MAX_CACHE_ROWS}),browserBuild?selectedStartUrl:null)
    : [];
  const featureProfile=await require("@hellotest/platform/backend/services/aiConfiguration.service").resolve(ports.buildFeature(ai_feature));
  const featureConfiguration=featureProfile.config;
  const contextPolicy=featureConfiguration.context;
  const knowledgeRows = await ports.retrieveAgentContext({testCase,userId:created_by,selection:contextSelection,prompt:additional_context,policy:contextPolicy,signal:execution_guard?.signal});
  if(!test_data_set_id && (await ports.getOptionalEvidenceAccess({id:created_by},testCase.project_id,["data.view"]))["data.view"]) {
    test_data_set_id=(await ports.db.prepare("SELECT test_data_set_id FROM test_case_data_sets WHERE test_case_id = ? ORDER BY sort_order, test_data_set_id LIMIT 1").get(test_case_id))?.test_data_set_id;
  }
  const capturedActions = ports.normalizeCapturedActions(captured_actions);
  const capturedNetwork = ports.normalizeCapturedNetwork(captured_network);
  const buildContext = await ports.resolveBuildContext({
    testCase,
    test_environment_id,
    test_configuration_id,
    test_data_set_id
  });
  buildContext.linked_manual_cases = linkedManualCases;
  buildContext.story_context = contextPolicy.mode !== "none" && contextSelection.context_scopes.includes("stories") ? await ports.loadAutomationStoryContext({ caseId: test_case_id, projectId: testCase.project_id, userId: created_by }) : {stories:[],related_stories:[]};
  buildContext.retrieval = {transport:knowledgeRows.context_transport,scopes:contextSelection.context_scopes,limitations:knowledgeRows.limitations,coverage:knowledgeRows.coverage,reviewed_context:knowledgeRows.reviewed_context,supplemental_limitations:knowledgeRows.supplemental_limitations};
  buildContext.case_metadata = {id:testCase.id,title:testCase.title,description:testCase.description,automation_case_type:automationCaseType,allowed_step_types:selectedPlatform.allowed_step_types,authoring_mode:testCase.authoring_mode,gherkin_document:testCase.gherkin_document,preconditions:testCase.preconditions,priority:testCase.priority,labels:ports.safeJson(testCase.labels,[])};
  let navigation = ports.resolveAutomationStartUrl({startUrl:selectedStartUrl,caseUrl:testCase.automation_start_url,environmentUrl:buildContext.environment?.base_url,steps,required:browserBuild});
  let startUrl = navigation.url;
  buildContext.browser_policy={transport:browserBuild?'playwright_mcp':'not_requested',interaction_mode:browserBuild&&startUrl?(allow_browser_actions===true?'interactive':'read_only'):'not_configured',entry_url:startUrl,entry_origin:startUrl?new URL(startUrl).origin:null,target_source:navigation.source,entry_url_is_authoritative:browserBuild,verification_status:'unverified'};
  let build = null;

  await ports.appendEvent(transaction_id, {
    phase: "automation.context",
    message: `Packed ${steps.length} manual step${steps.length === 1 ? "" : "s"} with ${cacheRows.length} cached locator learning item${cacheRows.length === 1 ? "" : "s"} and ${Array.isArray(knowledgeRows?.knowledge) ? knowledgeRows.knowledge.length : 0} active knowledge item${Array.isArray(knowledgeRows?.knowledge) && knowledgeRows.knowledge.length === 1 ? "" : "s"}.`,
    details: {
      test_case_id,
      step_count: steps.length,
      cache_hits: cacheRows.length,
      knowledge_items: Array.isArray(knowledgeRows?.knowledge) ? knowledgeRows.knowledge.length : 0,
      captured_actions: capturedActions.length,
      captured_network: capturedNetwork.length,
      test_environment_id: buildContext.environment?.id || null,
      test_configuration_id: buildContext.configuration?.id || null,
      test_data_set_id: buildContext.data_set?.id || null,
      browser_entry_source:navigation.source,browser_entry_step_id:navigation.step_id||null,
      browser_interaction_mode:buildContext.browser_policy.interaction_mode
    }
  });

  const integration = await ports.resolveLlmIntegration(integration_id, {
    userId: created_by,
    projectId: testCase.project_id,
    usageKey: ports.buildFeature(ai_feature)
  });
  if (!integration) throw Object.assign(new Error('Select an active LLM connection before building automation.'), {
    code: 'AUTOMATION_MODEL_UNAVAILABLE', statusCode: 422, nonRetryable: true, failure_stage: 'context', automation_stage: 'context'
  });
  const parameterContext=await ports.loadAutomationParameterContext({testCase,projectId:testCase.project_id,userId:created_by});
  const savePlannedFlow = proposed => require('.././automationFlowPlan.service').saveFlowPlan({
    testCase, steps: proposed, userId: created_by, executionGuard: execution_guard, flowSource: flowSource.kind,
    assertSources: async () => {
      const currentManual = await ports.loadAutomationManualContext({caseId:test_case_id,projectId:testCase.project_id,userId:created_by,lock:true});
      const currentParameters = await ports.loadAutomationParameterContext({testCase,projectId:testCase.project_id,userId:created_by,lock:true});
      const currentLinkIds = await readManualLinkIds(test_case_id);
      if (ports.manualContextKey(currentManual) !== ports.manualContextKey(linkedManualCases) ||
          JSON.stringify(currentLinkIds) !== JSON.stringify(manualLinkIds) || currentParameters.source_key !== parameterContext.source_key) {
        throw Object.assign(new Error('Linked case context or test parameters changed while the manual flow was being planned.'),
          {code:'AUTOMATION_FLOW_BASELINE_CHANGED',statusCode:409,nonRetryable:true});
      }
    }
  });
  const browserParameters=await require("../../lib/parameters/automationBrowserParameters").loadBrowserParameterResolver({testCase,projectId:testCase.project_id,userId:created_by,caseValues:parameterContext.runtime_parameter_values,privateParameterNames:parameterContext.private_parameter_names,parameterOverrides:parameterContext.parameter_overrides,steps:[...steps,...buildContext.linked_manual_cases.flatMap(item=>item.steps)],test_environment_id,test_configuration_id,test_data_set_id,test_suite_id,buildParameterValues,defaultMissingInputs:['android','ios'].includes(automationCaseType)});
  if(reviewedParameterState&&reviewedParameterState.inputSourceKey!==browserParameters.inputSourceKey)throw Object.assign(new Error('Reviewed build parameters changed before generation started. Review the current inputs before rebuilding.'),{statusCode:409,code:'AUTOMATION_PARAMETER_PLAN_CHANGED',nonRetryable:true,failure_stage:'context',automation_stage:'context',generation_provider_requests:0,browser_actions:0});
  if(reviewedParameterState){
    const plans=require("../../lib/build/automationBuildParameterPlan");
    if(reviewedParameterState.plan.resolved_test_case_id===testCase.id){
      const reviewedCase=reviewedParameterState.dataAccess?testCase:{id:testCase.id,app_type_id:testCase.app_type_id,project_id:testCase.project_id};
      plans.assertParameterPlanKey(reviewedParameterState.plan.parameter_plan_key,plans.parameterPlanKey({testCase:reviewedCase,steps,manualCases:buildContext.linked_manual_cases,parameterSourceKey:parameterContext.source_key,inputSourceKey:browserParameters.inputSourceKey}));
    }else{
      const linkedSource=buildContext.linked_manual_cases.find(item=>item.id===reviewedParameterState.plan.resolved_test_case_id);
      const goals=source=>JSON.stringify(source.map(({id,step_order,action,expected_result,step_type})=>({id,step_order,action,expected_result,step_type})));
      if(!linkedSource||goals(linkedSource.steps)!==goals(reviewedParameterState.sourceSteps))throw Object.assign(new Error('The reviewed manual steps changed before their automation target was prepared. Review the current inputs before rebuilding.'),{statusCode:409,code:'AUTOMATION_PARAMETER_PLAN_CHANGED',nonRetryable:true,failure_stage:'context',generation_provider_requests:0,browser_actions:0});
    }
  }
  let dataSnapshot=await require("../../lib/build/automationBuildDataSnapshot").prepareBuildDataSnapshot({testCase,projectId:testCase.project_id,userId:created_by,generatedValues:browserParameters.generatedCaseValues,authoredValues:browserParameters.reviewedCaseValues,authoredTemplates:buildParameterValues,defaultedValues:browserParameters.defaultedCaseValues,parameterOverrides:parameterContext.parameter_overrides,privateNames:browserParameters.privateParameterNames});
  const inputContext={selection:{test_environment_id,test_configuration_id,test_data_set_id,test_suite_id},source_key:browserParameters.inputSourceKey};
  const progressiveState={steps:structuredClone(steps),parameter_context_key:parameterContext.source_key,input_context:inputContext,data_snapshot:dataSnapshot};
  const buildIdentity={manual_context:buildContext.linked_manual_cases,manual_link_ids:manualLinkIds,parameter_context_key:parameterContext.source_key,input_context:inputContext,data_snapshot:dataSnapshot,project_id:testCase.project_id,app_type_id:testCase.app_type_id,case_start_url:reviewedNavigation.savedStartUrl,case_platform_key:ports.storedAutomationCaseType(testCase)};
  const promptCase=browserParameters.projectCase(testCase);
  const projectBuildSteps=source=>browserParameters.projectSteps(source).map((step,index)=>{
    const type=ports.automationStepType(step,automationCaseType), authored=source[index];
    return {...step,step_type:type,...ports.automationExpectedResultTemplate(authored,browserParameters),...(type==='api'?{
      action:browserParameters.projectPrivateText(authored.action,{preserveReferences:true}),
      expected_result:browserParameters.projectPrivateText(authored.expected_result,{preserveReferences:true}),
      parameter_bindings:ports.apiParameterBindingContext(authored,browserParameters.promptValues)
    }:{})};
  });
  let promptSteps=projectBuildSteps(steps);
  navigation=ports.resolveAutomationStartUrl({startUrl:selectedStartUrl,caseUrl:testCase.automation_start_url,environmentUrl:browserParameters.projectText(buildContext.environment?.base_url),steps:promptSteps,required:browserBuild});
  startUrl=navigation.url;
  buildContext.browser_policy={...buildContext.browser_policy,interaction_mode:browserBuild&&startUrl?(allow_browser_actions===true?'interactive':'read_only'):'not_configured',entry_url:startUrl,entry_origin:startUrl?new URL(startUrl).origin:null};
  const promptBuildContext=browserParameters.projectBuildContext(buildContext);
  const verifyGeneratedBuild = ({ assertBuildAccess, completeRepair, getBuild, commitBuild, resolveIntegration, liveValidation }) => {
    const signal = execution_guard?.signal;
    const hooks = require('../../lib/build/automationSavedBuildVerificationHooks').createSavedBuildVerificationHooks({
      assertBuildAccess, getVerificationAccess: permissions => ports.getOptionalEvidenceAccess({ id: created_by }, testCase.project_id, permissions),
      parameterResolver: browserParameters, featureKey: ports.buildFeature(ai_feature), signal, parseResponse: ports.extractJsonPayload,
      completeRepair, getBuild, commitBuild
    });
    return require('.././automationSavedBuildVerification.service').verifySavedBuild({
      options: pipelineOptions, liveValidation, testCase, startUrl, state: progressiveState, activityId: transaction_id,
      parameterResolver: browserParameters, manualLinkIds, manualContext: buildIdentity.manual_context, signal
    }, {
      ...hooks,
      readCase: id => ports.selectCaseWithScope.get(id),
      readSteps: id => ports.selectStepsForCase.all(id),
      readManualLinkIds,
      readManualContext: caseId => ports.loadAutomationManualContext({ caseId, projectId: testCase.project_id, userId: created_by }),
      manualContextKey: ports.manualContextKey,
      readParameters: currentCase => ports.loadAutomationParameterContext({ testCase: currentCase, projectId: testCase.project_id, userId: created_by }),
      readInputs: (currentCase, params, selection) => require('../../lib/parameters/automationBrowserParameters').loadBrowserParameterResolver({
        testCase: currentCase, projectId: testCase.project_id, userId: created_by,
        caseValues: params.runtime_parameter_values, privateParameterNames: params.private_parameter_names,
        parameterOverrides: params.parameter_overrides, ...selection, materialize: false
      }),
      prepareRun: async () => {
        const integration = await resolveIntegration();
        return request => require('../../lib/verification/automationVerificationClient').verifyRecordedAutomation({ integration, request, signal });
      },
      onProgress: summary => progress({ phase: 'automation.agent.verification', message: summary.message, details: { verification: summary } })
    });
  };
  for(const manualCase of promptBuildContext.linked_manual_cases){
    const sourceCase=buildContext.linked_manual_cases.find(item=>item.id===manualCase.id);
    for(const step of manualCase.steps){
      const sourceStep=sourceCase?.steps.find(item=>item.id===step.id);
      Object.assign(step,ports.automationExpectedResultTemplate(sourceStep,browserParameters));
    }
  }
  if(transaction_id)try{
    const artifact=await require(".././automationAgentActivity.service").createBuildData(transaction_id,browserParameters.buildData({testCaseId:test_case_id,steps,manualCases:buildContext.linked_manual_cases}));
    await progress({phase:'automation.agent.data',message:'Prepared the linked case data for this build.',details:artifact});
  }catch(error){
    if([401,403].includes(error.statusCode)||error.name==='AbortError'||['BATCH_LEASE_LOST','BATCH_JOB_LEASE_LOST'].includes(error.code))throw error;
    await ports.appendEvent(transaction_id,{phase:'automation.agent.data.unavailable',level:'warning',message:'The optional resolved-data display could not be stored. Generation continues with the same configured data.'}).catch(()=>{});
  }
  if(browserBuild){
    const configuredBudget = Number(process.env.AUTOMATION_BUILDER_CASE_TIMEOUT_MS);
    const deadlineMs = Date.now() + (configuredBudget > 0 ? Math.max(240_000, Math.min(1_800_000, configuredBudget)) : 1_800_000);
    const assertAccess=async()=>{await execution_guard?.ensureOwnership();const permissions=[...new Set(['automation.ai','automation.build',...resourcePermissions,...(cacheRows.length?['automation.view']:[]),...(buildContext.linked_manual_cases.length?['testcase.view']:[]),...(buildContext.story_context.stories.length?['requirement.view']:[]),...browserParameters.required_permissions,...(browserParameters.availableParameterNames.length?['data.view']:[])])];const access=await ports.getOptionalEvidenceAccess({id:created_by},testCase.project_id,permissions);if(permissions.some(key=>!access[key]))throw Object.assign(new Error('Automation build or data access changed. Existing edits were retained.'),{statusCode:403});};
    await assertAccess();
    const engine=await ports.resolveBuildBrowserIntegration(testCase,pairedBrowserScope);
    let pendingBrowserPreview;
    const browser=await require("../../lib/upstream/automationPreviewBrowser").connectPreviewBrowser({integration:engine,startUrl,buildId:transaction_id,secrets:browserParameters.upstreamBindings().secrets,signal:execution_guard?.signal,captureModelImages:integration.config?.supports_vision!==false,
      capturePreview:Boolean(transaction_id),onPreview:transaction_id?async preview=>{pendingBrowserPreview=preview;}:undefined},
      {retryStartup:true,onProgress:progress,beforeConnect:assertAccess,requireInspectionTools:true});
    let initialNavigation;
    try{
    if(!steps.length){
      let proposed = flowSource.steps;
      if (!proposed) {
        const applicationEvidence=await flowPlanning.observeUpstreamEntry({browser,startUrl,redact:browserParameters.redactUpstream,assertAccess,signal:execution_guard?.signal,deadlineMs,onNavigation:result=>{initialNavigation=result;}});
        proposed=await flowPlanning.planAutomationFlow({featureKey:ports.buildFeature(ai_feature),allowedTypes:['web'],deadlineMs,
          context:{user_request:flowPlanning.projectFlowPlanningBrief(flowBrief,browserParameters),case:promptCase,build_context:promptBuildContext,application_evidence:applicationEvidence},complete:async (input, timeoutMs)=>{await assertAccess();return ports.requestChatCompletion({integration,featureKey:ports.buildFeature(ai_feature),prompt:input,signal:execution_guard?.signal,timeoutMs:Math.min(ports.LLM_TIMEOUT_MS,timeoutMs),browserReview:true,beforeDispatch:assertAccess});},parse:ports.extractJsonPayload,onProgress:progress,signal:execution_guard?.signal,requiredParameterNames:browserParameters.referencedParameterNames([{action:flowBrief,expected_result:''}]),referencedParameterNames:browserParameters.referencedParameterNames});
      }
      try{steps=await savePlannedFlow(proposed);}catch(error){error.automation_stage='save';throw error;}
      browserParameters.registerStepReferences(steps);
      dataSnapshot=await require("../../lib/build/automationBuildDataSnapshot").prepareBuildDataSnapshot({testCase,projectId:testCase.project_id,userId:created_by,generatedValues:browserParameters.generatedCaseValues,authoredValues:browserParameters.reviewedCaseValues,authoredTemplates:buildParameterValues,defaultedValues:browserParameters.defaultedCaseValues,parameterOverrides:parameterContext.parameter_overrides,privateNames:browserParameters.privateParameterNames});
      Object.assign(progressiveState,{steps:structuredClone(steps),data_snapshot:dataSnapshot});buildIdentity.data_snapshot=dataSnapshot;
      await progress({phase:'automation.agent.flow.planned',message:`Prepared ${steps.length} authored sections for Playwright.`,details:{flow_source:flowSource.kind,steps:steps.map(step=>({step_id:step.id,step_order:step.step_order,action:step.action,expected_result:step.expected_result,step_type:step.step_type})),verification_status:'unverified'}});
    }
    manualLineage ??= requireGroundedManualCoverage(steps, buildContext.linked_manual_cases, { beforeDispatch: false });
    await progress({phase:'automation.agent.plan',message:`Queued ${steps.length} sections with grounded linked manual-step coverage.`,details:{generation_mode:'sequential',progression_policy:progressionPolicy,steps:steps.map(step=>({step_id:step.id,step_order:step.step_order,step_type:step.step_type,action:step.action,expected_result:step.expected_result})),manual_steps:manualLineage.manualSteps.map(step=>({manual_step_id:step.id,manual_test_case_id:step.test_case_id,step_order:step.step_order,action:step.action,expected_result:step.expected_result})),manual_coverage:manualLineage.manualCoverage,unmapped_manual_step_ids:manualLineage.unmappedManualStepIds,verification_status:'unverified'}});
    const featureKey = ports.buildFeature(ai_feature);
    const complete = browserModelCompletion({
      integration, featureKey, resolver: browserParameters, assertAccess, signal: execution_guard?.signal, onProgress: progress,
      trace: { project_id: testCase.project_id, actor_id: created_by, session_id: transaction_id, test_case_id,
        automation_case_type: automationCaseType,
        mcp_context: knowledgeRows.knowledge.length ? 'retrieved' : knowledgeRows.context_transport === 'not_required' ? 'not_required' : 'unavailable',
        on_llm_trace: transaction_id ? record => ports.appendEvent(transaction_id,
          require('@hellotest/platform/backend/src/utils/agentModelTrace').modelTraceEvent(record, { name: 'Automation Build Agent', caseId: test_case_id })) : undefined
      }
    });
    let result;
    const savedWebSectionIds = new Set();
    try {
      result = await generateWebProgram({
        steps: manualLineage.steps, automationCaseType, resolver: browserParameters, engine, startUrl, brief: additional_context,
        promptContext: { case: promptCase, build_context: promptBuildContext, repository: ports.summarizeCache(cacheRows),
          knowledge: ports.summarizeKnowledge(knowledgeRows.knowledge), case_title: browserParameters.projectPrivateText(testCase.title) },
        nativeContext: {
          prompt: { featureKey, testCase: promptCase, cacheRows: [], knowledgeRows, capturedActions: [], capturedNetwork,
            buildContext: promptBuildContext, startUrl, additionalContext: browserParameters.projectText(ports.normalizeRichText(additional_context)) },
          grounding: { appTypeKind: testCase.app_type_kind, automationCaseType, parameters: browserParameters.promptValues,
            resolveText: browserParameters.projectText,
            apiOrigins: ports.navigationOrigins(startUrl, additional_context, steps, authoredApiTargets(promptSteps, browserParameters), capturedNetwork, knowledgeRows.knowledge, promptBuildContext) }
        },
        sectionPreflights: require('../../lib/build/automationBuildInputPreflight').missingBuildInputs(
          manualLineage.steps.map(step => ({ ...step, step_type: ports.automationStepType(step, automationCaseType) })),
          browserParameters, { ...buildContext, requireInteractiveSetup: allow_browser_actions === true }),
        interactive: allow_browser_actions === true, browser, initialNavigation, complete, assertAccess, onProgress: progress, signal: execution_guard?.signal, deadlineMs,
        onObservation:async observation=>{
          await assertAccess();
          if(!transaction_id)return null;
          const preview=pendingBrowserPreview;pendingBrowserPreview=undefined;
          if(preview?.tool===observation.tool)observation={...observation,url:preview.url,observed_at:preview.observed_at,result:{...observation.result,content:[...(observation.result?.content||[]),...preview.content]}};
          try{
            const evidence=await require(".././automationAgentActivity.service").createBrowserEvidence(transaction_id,{observation,testCaseId:test_case_id,attempt:1,active_step_id:observation.active_step_id,active_manual_step_ids:observation.active_manual_step_ids||[],interactionMode:allow_browser_actions===true?'interactive':'read_only',transport:'upstream_playwright_mcp'});
            if(evidence)await progress({phase:'automation.agent.observation',message:'Captured application evidence from upstream Playwright MCP. Execution remains unverified.',details:evidence});
            return evidence;
          }catch(error){
            const diagnostics=require("../../lib/build/automationProgressDiagnostics");
            if(diagnostics.isCriticalAutomationError(error))throw error;
            diagnostics.reportDiagnosticFailure({activityId:transaction_id,operation:'upstream_browser_evidence',error});
            await ports.appendEvent(transaction_id,{phase:'automation.agent.observation.unavailable',level:'warning',message:'The latest optional application observation could not be retained. Native browser work continues without replay.'}).catch(()=>{});
            return null;
          }
        },
        onSection:async(update,evidence)=>{
        const original=steps.find(step=>step.id===update.step.id);update.step=original;
        const activeManualStepIds=manualLineage.manualCoverage.filter(row=>row.section_step_id===original.id).map(row=>row.manual_step_id);
        let preview;
        try {
          preview=await require(".././automationAgentActivity.service").createSectionPreview(transaction_id,{testCaseId:test_case_id,step:original,update,attempt:1,evidence,modelCallScope:'section_attempt',manualCoverage:manualLineage.manualCoverage,manualSpecification:manualLineage.manualSpecification,generationProvenance:{source_origin:'model_generated',compiler:'normalized_runtime_v1',review_status:'not_performed'}});
        } catch (error) {
          const diagnostics = require('../../lib/build/automationProgressDiagnostics');
          if (diagnostics.isCriticalAutomationError(error) || execution_guard?.signal?.aborted) throw execution_guard?.signal?.reason || error;
          diagnostics.reportDiagnosticFailure({ activityId:transaction_id, operation:'upstream_section_preview', error });
        }
        await ports.applyBuild({build:{updates:[update],...buildIdentity},executionGuard:execution_guard,createdBy:created_by,progressiveState,partial:true});
        savedWebSectionIds.add(original.id);
        await progress({phase:'automation.agent.section.saved',message:update.live_validation?.status==='blocked'?`Saved section ${original.step_order} as a draft for review.`:update.step_type==='api'?`Saved API section ${original.step_order} from its configured contract.`:`Saved section ${original.step_order} from upstream Playwright MCP.`,details:{...preview,...(!preview?{preview_status:'unavailable'}:{}),step_id:original.id,step_ids:[original.id],active_step_id:original.id,active_manual_step_ids:activeManualStepIds,instruction_status:'saved',development_status:'completed',saved_at:new Date().toISOString(),verification_status:'unverified',live_validation:update.live_validation,browser_driver:'playwright_mcp_upstream',runtime:update.step_type}});
      }});
      const liveBlocker = result.browser_evidence?.live_validation;
      const incomplete = liveBlocker?.status === 'blocked' && liveBlocker.kind === 'missing_input';
      let stepUpdates=await ports.applyBuild({build:{...result,...buildIdentity},executionGuard:execution_guard,createdBy:created_by,progressiveState,partial:incomplete});
      const verification = await verifyGeneratedBuild({
        assertBuildAccess: assertAccess,
        liveValidation: result.browser_evidence?.live_validation,
        resolveIntegration: () => engine,
        completeRepair: ({prompt, timeoutMs, generationScope, sectionId, beforeDispatch}) => complete({prompt, phase: generationScope, step: {id: sectionId}, timeoutMs, beforeDispatch}),
        getBuild: () => result,
        commitBuild: async repaired => {
          stepUpdates = await ports.applyBuild({build: {...repaired, ...buildIdentity}, executionGuard: execution_guard, createdBy: created_by, progressiveState});
          result = repaired;
          return progressiveState;
        }
      });
      let artifact;const warnings=[...(result.warnings||[])];
      const exportValues = browserParameters.exportParameterValues;
      if(transaction_id)try{artifact=await ports.workspaceTransactionService.createTransactionArtifact(transaction_id,{file_name:`${testCase.display_id||testCase.id}-automation.spec.ts`,mime_type:'text/typescript; charset=utf-8',content:await ports.createArtifactContent({testCase,updates:result.updates,values:exportValues,sensitiveNames:browserParameters.privateParameterNames,baseURL:startUrl})});}catch(error){if(execution_guard?.signal?.aborted||[401,403].includes(error.statusCode))throw error;warnings.push('Instructions were saved. The optional downloadable source artifact could not be stored.');}
      return {test_case_id,source_test_case_id:preparedTarget.source_test_case_id,title:testCase.title,automated:'yes',automation_status:incomplete?'incomplete':'ready',generated_step_count:stepUpdates.length,completion_attempts:1,verification_status:verification.status==='passed'?'verified':'unverified',verification,warnings,learned_locator_count:0,cache_hits:0,fallback_used:false,integration:{id:integration.id,name:integration.name,model:integration.model},summary:result.summary,artifact_id:artifact?.id||null,step_updates:stepUpdates,manual_coverage:manualLineage.manualCoverage,build_engine:'upstream-playwright-v1',browser_evidence:result.browser_evidence,live_validation:result.browser_evidence?.live_validation,...(result.intent_review?.length?{intent_review:require('../../lib/build/automationBuildOutcome').publicIntentReview(result.intent_review)}:{}),...(result.token_usage?{token_usage:require('../../lib/build/automationTokenUsage').publicTokenUsage(result.token_usage)}:{}),side_effects:result.side_effects};
    }catch(error){
      require('../../lib/build/automationBuildOutcome').preserveCommittedBuild(error,{savedStepIds:[...savedWebSectionIds],allStepIds:steps.map(step=>step.id),result});
      await require("../../lib/browser/automationBrowserDiagnosticArtifact").retainBrowserDiagnostic({
        error, transactionId:transaction_id, assertAccess,
        createArtifact:(id,input)=>ports.workspaceTransactionService.createTransactionArtifact(id,input), appendEvent: ports.appendEvent
      });
      browserParameters.redactError(error);error.automation_test_case_id=test_case_id;error.source_test_case_id=preparedTarget.source_test_case_id;error.active_manual_step_ids=manualLineage.manualCoverage.filter(row=>row.section_step_id===error.active_step_id).map(row=>row.manual_step_id);throw error;}
    }finally{pendingBrowserPreview=undefined;await browser.close();}
  }
  // Web sections have already returned through the upstream MCP generator.
  // The remaining path generates API/native contracts without a browser host.
  let prompt = buildPrompt({ featureKey:ports.buildFeature(ai_feature), testCase:promptCase, steps:promptSteps, cacheRows, knowledgeRows, capturedActions, capturedNetwork, buildContext:promptBuildContext, startUrl, additionalContext:browserParameters.projectText(ports.normalizeRichText(additional_context)) });
  const savedSectionIds=new Set();
  let generationRequested=false,completionAttempt=1,completionActiveStepId=null,completionActiveManualStepIds=[],completionSectionAttempt=null,completionSectionIds=[];
  const generationModelCalls=new Map();
  let planningFlow=needsFlowPlanning;
  const caseBudgetMs=Math.max(240_000,Math.min(1_800_000,Number(process.env.AUTOMATION_BUILDER_CASE_TIMEOUT_MS)||Math.max(240_000,steps.length*120_000)));
  const buildStartedAt=Date.now();
  let completionDeadline=buildStartedAt+caseBudgetMs;
  const annotateBuildFailure=error=>{
    Object.assign(error,{automation_test_case_id:test_case_id,source_test_case_id:preparedTarget.source_test_case_id,saved_step_ids:[...savedSectionIds],saved_sections:savedSectionIds.size});
    if(completionActiveStepId&&!error.active_step_id){error.active_step_id=completionActiveStepId;error.active_manual_step_ids=completionActiveManualStepIds;}
    return error;
  };
  const assertBuildContextAccess=async()=>{
    await execution_guard?.ensureOwnership();
    const permissions=[...new Set(['automation.ai','automation.build',...resourcePermissions,...(cacheRows.length?['automation.view']:[]),...(buildContext.linked_manual_cases.length?['testcase.view']:[]),...(buildContext.story_context.stories.length?['requirement.view']:[]),...browserParameters.required_permissions,...(browserParameters.availableParameterNames.length?['data.view']:[])])];
    const access=await ports.getOptionalEvidenceAccess({id:created_by},testCase.project_id,permissions);
    if(permissions.some(permission=>!access[permission]))throw Object.assign(new Error('Automation build or test context access changed. Existing instructions were retained.'),{statusCode:403});
  };
  const completeBuild=async(input,remainingMs=ports.LLM_TIMEOUT_MS,traceOptions={})=>{
    await assertBuildContextAccess();
    const specialist=ports.runtimeSpecialist(promptSteps.find(step=>step.id===completionActiveStepId)?.step_type);
    const instructions=ports.runtimeSpecialistInstructions(specialist?[specialist.id]:planningFlow?selectedPlatform.allowed_step_types:promptSteps.map(step=>step.step_type));
    const attempt=completionAttempt;
    if(!planningFlow&&!generationModelCalls.has(attempt))generationModelCalls.set(attempt,[]);
    return require('@hellotest/platform/backend/src/utils/llmTraceContext').run({
      project_id:testCase.project_id,actor_id:created_by,session_id:transaction_id,completion_attempt:attempt,test_case_id,
      generation_scope:traceOptions.generationScope||(planningFlow?'flow_plan':completionActiveStepId?'section_attempt':'case_attempt'),
      generation_section_ids:completionSectionIds,section_attempt:completionSectionAttempt,
      on_llm_trace:transaction_id?record=>{
        if(!planningFlow&&record.status==='succeeded'&&record.dispatched&&typeof record.call_id==='string')generationModelCalls.set(attempt,[...new Set([...(generationModelCalls.get(attempt)||[]),record.call_id])]);
        return ports.appendEvent(transaction_id,require('@hellotest/platform/backend/src/utils/agentModelTrace').modelTraceEvent(record,{name:specialist?.name||'Automation engineer',caseId:test_case_id}));
      }:undefined,
      automation_case_generation:true,automation_specialist:specialist?.id||null,automation_case_type:automationCaseType,automation_actor_phase:false,automation_browser_loop:false,
      mcp_context_depth:1,mcp_context:knowledgeRows.knowledge.length?'retrieved':knowledgeRows.context_transport==='not_required'?'not_required':'unavailable'
    },()=>{
      generationRequested=true;
      return ports.requestChatCompletion({integration,featureKey:ports.buildFeature(ai_feature),prompt:[instructions,input].filter(Boolean).join('\n\n'),signal:execution_guard?.signal,timeoutMs:Math.min(ports.LLM_TIMEOUT_MS,remainingMs),maxAttempts:traceOptions.generationScope==='verification_repair'?1:undefined,beforeDispatch:traceOptions.beforeDispatch||assertBuildContextAccess,
        onJsonRetry:details=>progress({phase:'automation.agent.model.json.retry',message:'The model provider rejected its JSON output. Retaining completed sections while correcting that response.',details:{...details,active_step_id:completionActiveStepId}}),
        onCapacityWait:details=>progress({phase:'automation.agent.model.capacity.wait',message:'The model provider requested a short wait. Retaining completed sections before retrying that model request.',details:{...details,active_step_id:completionActiveStepId}})});
    });
  };
  try {
    await ports.appendEvent(transaction_id,{phase:'automation.agent.context',message:'Generating API or native automation from the supplied case and repository context.'});
    if(needsFlowPlanning){
      const planningCase={...promptCase};
      for(const field of ['title','description','gherkin_document','preconditions'])if(typeof testCase[field]==='string')planningCase[field]=flowPlanning.projectFlowPlanningBrief(testCase[field],browserParameters);
      const draftFlow=flowSource.steps||await flowPlanning.planAutomationFlow({featureKey:ports.buildFeature(ai_feature),allowedTypes:selectedPlatform.allowed_step_types,complete:completeBuild,parse:ports.extractJsonPayload,deadlineMs:completionDeadline,signal:execution_guard?.signal,onProgress:progress,
        requiredParameterNames:browserParameters.referencedParameterNames([{action:flowBrief,expected_result:''}]),referencedParameterNames:browserParameters.referencedParameterNames,
        context:{user_request:flowPlanning.projectFlowPlanningBrief(flowBrief,browserParameters),case:planningCase,build_context:promptBuildContext,repository:ports.summarizeCache(cacheRows),knowledge:ports.summarizeKnowledge(knowledgeRows.knowledge)}});
      try{steps=await savePlannedFlow(draftFlow);}catch(error){error.automation_stage='save';throw error;}
      browserParameters.registerStepReferences(steps);
      promptSteps=projectBuildSteps(steps);
      dataSnapshot=await require("../../lib/build/automationBuildDataSnapshot").prepareBuildDataSnapshot({testCase,projectId:testCase.project_id,userId:created_by,generatedValues:browserParameters.generatedCaseValues,authoredValues:browserParameters.reviewedCaseValues,authoredTemplates:buildParameterValues,defaultedValues:browserParameters.defaultedCaseValues,parameterOverrides:parameterContext.parameter_overrides,privateNames:browserParameters.privateParameterNames});
      Object.assign(progressiveState,{steps:structuredClone(steps),data_snapshot:dataSnapshot});buildIdentity.data_snapshot=dataSnapshot;
      prompt=buildPrompt({featureKey:ports.buildFeature(ai_feature),testCase:promptCase,steps:promptSteps,cacheRows,knowledgeRows,capturedActions,capturedNetwork,buildContext:promptBuildContext,startUrl,additionalContext:browserParameters.projectText(ports.normalizeRichText(additional_context))});
      if(!process.env.AUTOMATION_BUILDER_CASE_TIMEOUT_MS)completionDeadline=buildStartedAt+Math.min(1_800_000,Math.max(caseBudgetMs,steps.length*120_000));
      planningFlow=false;
      if(transaction_id)try{const artifact=await require(".././automationAgentActivity.service").createBuildData(transaction_id,browserParameters.buildData({testCaseId:test_case_id,steps,manualCases:buildContext.linked_manual_cases}));await progress({phase:'automation.agent.data',message:'Prepared the fixed test data for the planned sections.',details:artifact});}
      catch(error){if([401,403].includes(error.statusCode)||error.name==='AbortError'||['BATCH_LEASE_LOST','BATCH_JOB_LEASE_LOST'].includes(error.code))throw error;await ports.appendEvent(transaction_id,{phase:'automation.agent.data.unavailable',level:'warning',message:'The optional planned-data display could not be stored. Generation continues with the same fixed values.'}).catch(()=>{});}
      await progress({phase:'automation.agent.flow.planned',message:`Prepared ${steps.length} draft native actions.`,details:{flow_source:flowSource.kind,total_sections:steps.length,verification_status:'unverified'}});
    }
    const apiContext=apiAuthoringContext({steps,automationCaseType,resolver:browserParameters,startUrl,
      additionalContext:flowSource.kind==='agent_brief'?flowBrief:additional_context,capturedNetwork,plannedFromBrief:flowSource.kind==='agent_brief'});
    build=await generateContractProgram({
      featureKey: ports.buildFeature(ai_feature), featureProfile, startUrl, repositoryRows: cacheRows,
      steps, manualSteps: buildContext.linked_manual_cases.flatMap(item=>item.steps.map(step=>({...step,test_case_id:item.id}))),
      displaySteps: promptSteps,
      displayManualSteps: promptBuildContext.linked_manual_cases.flatMap(item=>item.steps.map(step=>({...step,test_case_id:item.id}))),
      sequential: steps.some(step=>ports.automationStepType(step,automationCaseType)==='api') || buildContext.linked_manual_cases.length>0,
      progressionPolicy, availableParameters: browserParameters.availableParameterNames,
      getSectionBlocker:apiContext.getSectionBlocker,validateReportedBlocker:apiContext.validateReportedBlocker,
      grounding: { appTypeKind: testCase.app_type_kind, automationCaseType,
        apiOrigins: ports.navigationOrigins(startUrl, additional_context, steps, authoredApiTargets(promptSteps, browserParameters), capturedNetwork, knowledgeRows.knowledge, promptBuildContext),
        apiEvidence:apiContext.apiEvidence,
        origins: ports.buildNavigationOrigins({startUrl, additionalContext: additional_context}),
        parameters: browserParameters.promptValues, resolveText: browserParameters.projectText,
        projectPrivateText: browserParameters.projectPrivateText,
        resolveAssertionParameter: key=>browserParameters.resolve('browser_assert',{value:require("../../lib/parameters/automationBrowserParameters").parameterReference(key)}).value
      },
      onProgress:async event=>{await execution_guard?.ensureOwnership();return progress(event);},
      onSaveSection:async({step,normalized,attempt})=>{
        try{
          await assertBuildContextAccess();
          await ports.applyBuild({build:{...normalized,...buildIdentity},executionGuard:execution_guard,createdBy:created_by,progressiveState,partial:true});
          savedSectionIds.add(step.id);
          const receipt={instruction_status:'saved',development_status:'completed',saved_at:new Date().toISOString()};
          try{await progress({phase:'automation.agent.section.saved',message:`Saved section ${step.step_order} instructions to Plan.`,details:{...receipt,attempt,step_id:step.id,step_ids:[step.id],verification_status:'unverified'}});}
          catch(error){if([401,403].includes(error.statusCode)||error.name==='AbortError'||['BATCH_LEASE_LOST','BATCH_JOB_LEASE_LOST'].includes(error.code))throw error;}
          return receipt;
        }catch(error){error.automation_stage='save';throw error;}
      },
      onValidatedSection:async({step,normalized,attempt,manualCoverage})=>{
        await execution_guard?.ensureOwnership();
        return require(".././automationAgentActivity.service").createSectionPreview(transaction_id,{testCaseId:test_case_id,step,update:normalized.updates.find(item=>item.step.id===step.id),attempt,manualCoverage,repositoryRows:cacheRows,modelCallIds:generationModelCalls.get(attempt)||[],modelCallScope:completionActiveStepId?'section_attempt':'case_attempt',generationProvenance:{source_origin:'model_generated',compiler:'normalized_runtime_v1',review_status:'not_performed'},manualSpecification:buildContext.linked_manual_cases.flatMap(item=>item.steps.map(source=>({...source,manual_test_case_id:item.id,manual_step_id:source.id})))});
      },
      generate:async({attempt,sectionAttempt,activeStepId,activeManualStepIds=[],completionOnly=false,feedback,feedbackInstruction,completedUpdates})=>{
        completionAttempt=attempt;completionActiveStepId=activeStepId||null;completionActiveManualStepIds=activeManualStepIds;completionSectionAttempt=sectionAttempt||null;completionSectionIds=(feedback.required_sections||[]).map(step=>step.step_id);
        if(Date.now()>=completionDeadline)throw Object.assign(new Error('Automation agent reached its completion deadline. Existing instructions were retained.'),{code:'AUTOMATION_BUILD_DEADLINE',statusCode:422});
        if(completionOnly||!(feedback.required_sections||[]).length){
          const metadataPrompt=[ports.aiInstructionBlock(ports.buildFeature(ai_feature),'automationBuild.metadataCompletion'),feedbackInstruction,JSON.stringify({phase:'metadata_completion',case:{id:promptCase.id,title:promptCase.title},feedback})].filter(Boolean).join('\n\n');
          return completeBuild(metadataPrompt,completionDeadline-Date.now(),{generationScope:'case_metadata'});
        }
        const requestedSectionIds=new Set((feedback.required_sections||[]).map(step=>step.step_id));
        const requestedSteps=promptSteps.filter(step=>requestedSectionIds.has(step.id)).map(step => step.step_type === 'api'
          ? { ...step, prior_api_captures:apiCaptureContext(step,priorApiCaptureNames(step,completedUpdates)) } : step);
        const requestPrompt=feedback.generation_mode==='sequential'?buildPrompt({featureKey:ports.buildFeature(ai_feature),testCase:promptCase,steps:requestedSteps,cacheRows,knowledgeRows,capturedActions,capturedNetwork,buildContext:{...promptBuildContext,generation_scope:{mode:'sequential',active_step_id:activeStepId,active_manual_step_ids:activeManualStepIds}},startUrl,additionalContext:browserParameters.projectText(ports.normalizeRichText(additional_context))}):prompt;
        return completeBuild([requestPrompt,feedbackInstruction,JSON.stringify(feedback)].filter(Boolean).join('\n\n'),completionDeadline-Date.now());
      }});
    Object.assign(build,buildIdentity);
    await ports.appendEvent(transaction_id,{phase:'automation.llm.completed',message:`Generated ${build.updates.length} complete step mappings. Run the case to verify behavior.`,details:{generated_steps:build.updates.length}});
  }catch(error){
    if(execution_guard?.signal.aborted)throw execution_guard.signal.reason;
    if(error.code==='AUTOMATION_PARAMETER_MISSING'&&completionActiveStepId){
      error.code='AUTOMATION_DEPENDENCY_MISSING';error.blocked_steps=[{step_id:completionActiveStepId,dependency_type:'parameter',reason:'A required automation input has no configured value.',required_context:[],required_parameters:error.parameter_reference?[error.parameter_reference]:[]}];
      await progress({level:'warning',phase:'automation.agent.dependencies',message:error.message,details:{blocked_steps:error.blocked_steps,saved_sections:savedSectionIds.size,saved_step_ids:[...savedSectionIds]}});
    }
    annotateBuildFailure(error);
    const failureProgress=require("../../lib/build/automationBuildFailureProgress").buildFailureProgress(error,{modelStarted:generationRequested||generationModelCalls.size>0});
    error.failure_stage=failureProgress.details.failure_stage;await progress(failureProgress);throw error;
  }

  let stepUpdates;
  try{await assertBuildContextAccess();stepUpdates=await ports.applyBuild({build,executionGuard:execution_guard,createdBy:created_by,progressiveState});}
  catch(error){if(execution_guard?.signal.aborted)throw execution_guard.signal.reason;error.automation_stage='save';error.failure_stage='save';annotateBuildFailure(error);await progress({phase:'automation.agent.save.failed',level:'error',message:'Final completion could not be saved. Previously saved sections remain in Plan; current edits were preserved.',details:{error_code:error.code||null,failure_stage:'save'}}).catch(()=>{});throw error;}
  const warnings=[];
  const verification = await verifyGeneratedBuild({
    assertBuildAccess: assertBuildContextAccess,
    resolveIntegration: () => ports.resolveBuildBrowserIntegration(testCase, pairedBrowserScope),
    completeRepair: ({prompt, timeoutMs, generationScope, beforeDispatch}) => completeBuild(prompt, timeoutMs, {generationScope, beforeDispatch}),
    getBuild: () => build,
    commitBuild: async repaired => {
      stepUpdates = await ports.applyBuild({build: repaired, executionGuard: execution_guard, createdBy: created_by, progressiveState});
      build = repaired;
      return progressiveState;
    }
  });
  let learnedCount=0;
  try {learnedCount+=await ports.persistLearning({testCase,learnedLocators:build.learned_locators,capturedActions,capturedNetwork,transactionId:transaction_id,integrationId:integration_id});}
  catch {warnings.push("Instructions were saved, but locator learning could not be saved.");}
  let artifact = null;

  if (transaction_id) {
    try {artifact = await ports.workspaceTransactionService.createTransactionArtifact(transaction_id, {
      file_name: `${String(testCase.display_id || testCase.id).replace(/[^A-Za-z0-9_-]+/g, "-")}-automation.spec.ts`,
      mime_type: "text/typescript; charset=utf-8",
      content: await ports.createArtifactContent({testCase,updates:build.updates,repositoryRows:cacheRows,values:browserParameters.exportParameterValues,sensitiveNames:browserParameters.privateParameterNames,baseURL:startUrl})
    });}catch{warnings.push("Instructions were saved, but the downloadable source artifact could not be created. Source remains available in the case.");}
  }
  for(const message of warnings)await ports.appendEvent(transaction_id,{level:"warning",phase:"automation.agent.saved.warning",message,details:{test_case_id}}).catch(()=>{});

  await progress({
    level: stepUpdates.length ? "success" : "warning",
    phase: "automation.case.updated",
    message: stepUpdates.length
      ? `Associated generated automation with "${testCase.title}".`
      : `No step automation was associated with "${testCase.title}".`,
    details: {
      test_case_id,
      updated_steps: stepUpdates.length,
      step_ids:build.updates.map(update=>update.step.id),
      manual_coverage:build.manual_coverage,
      learned_locator_count: learnedCount,
      artifact_id: artifact?.id || null
    }
  }).catch(()=>{});

  return {
    test_case_id,
    source_test_case_id: preparedTarget.source_test_case_id,
    title: testCase.title,
    automated: stepUpdates.length ? "yes" : testCase.automated || "no",
    automation_status: stepUpdates.length ? "ready" : testCase.automation_status || "not_automated",
    generated_step_count: stepUpdates.length,
    completion_attempts: build.completion_attempts,
    verification_status: verification.status==='passed'?'verified':'unverified',
    verification,
    warnings,
    learned_locator_count: learnedCount,
    cache_hits: cacheRows.length,
    fallback_used: false,
    fallback_reason: null,
    integration: integration
      ? {
          id: integration.id,
          name: integration.name,
          model: integration.model
        }
      : null,
    summary: build.summary,
    artifact_id: artifact?.id || null,
    step_updates: stepUpdates
  };
};
return { buildPrompt, normalizeLlmBuild, buildCaseCore };
}
module.exports = { createProgramGeneration };
