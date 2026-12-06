const lifecycle = require("@hellotest/ai/services/generationLifecycle");
const { normalizeReferenceImages, imageUserContent, IMAGE_LIMITS } = require('@hellotest/platform/backend/src/utils/aiReferenceImages');
const dropdownCatalog = require('@hellotest/platform/backend/services/dropdownCatalog.service');
const { splitGenerationContext, generationRetrievalQuery } = require('@hellotest/platform/backend/src/utils/aiGenerationContext');
const { caseOutputSchema, validateNativeArtifactOutput, normalizeGeneratedCaseParameterValues } = require('@hellotest/platform/backend/src/utils/aiGenerationContracts');
const { formatAiBulletText } = require('@hellotest/platform/backend/src/utils/aiBulletText');
const { aiInstructionBlock } = require('@hellotest/platform/backend/src/utils/aiInstructionBlocks');
const { validateAuthoringIntent } = require('@hellotest/platform/backend/src/utils/aiAuthoringIntent');
const testCaseService = require("@hellotest/testing/backend/services/testCase.service");
const aiKnowledgeService = require("@hellotest/knowledge/backend/services/aiKnowledge.service");
const aiLlmSelectionService = require("@hellotest/integration/backend/services/aiLlmSelection.service");
const { normalizeStoredReferenceList } = require("@hellotest/platform/backend/src/utils/externalReferences");
const { createLlmProviderError } = require("@hellotest/platform/backend/src/utils/upstreamLlmError");
const { fetchLlmWithRetry } = require("@hellotest/platform/backend/src/utils/llmHttpClient");
const { getCompletionContent } = require("@hellotest/platform/backend/src/utils/llmResponse");
const { parseAiJson } = require("@hellotest/platform/backend/src/utils/aiJsonResponse");
const { isContextSizeRejection } = require("@hellotest/platform/backend/src/utils/llmContextFallback");
const { normalizeTestStepType } = require("@hellotest/platform/backend/src/utils/testStepAutomation");
const { storyAiSnapshot, text: boundedText, list: boundedList } = require("@hellotest/platform/backend/src/utils/aiArtifactContext");
const { createSprintCaseJourney } = require('./sprintCaseJourney');

const DEFAULT_CASE_LIMIT = 8;
const referenceEvidence = require('@hellotest/platform/backend/services/aiAttachmentAccess.service');
const attachmentEvidence = require('@hellotest/ai/services/attachmentEvidence');

const normalizeText = (value) => {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim();
  return normalized ? normalized : null;
};

const normalizeTextList = (values = []) => {
  const collection = Array.isArray(values) ? values : [values];
  return collection.map((value) => normalizeText(value)).filter(Boolean);
};

const uniqueById = (items = []) => Array.from(new Map(items.filter(Boolean).map((item) => [item.id, item])).values());
const normalizeAuthoringMode = (value) => String(value || "").trim().toLowerCase() === "gherkin" ? "gherkin" : "structured";
const assertStoryProject = (requirements, appType) => {
  if (requirements.some(story => story.project_id && appType.project_id && story.project_id !== appType.project_id)) {
    throw Object.assign(new Error('Selected Stories must belong to the application project.'), { statusCode: 403, code: 'AI_STORY_SCOPE_INVALID' });
  }
};

const normalizeImageAssets = images => normalizeReferenceImages(images, { max_images: 4 });

// Supporting evidence (Story files, workflow sources, API contracts) is trimmed to fit instead of being dropped whole: a long
// attachment must never cost the request its reviewed API contract.
const SUPPORTING_EVIDENCE_BYTES = 64 * 1024;
const jsonBytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
const fitSupportingEvidence = evidence => {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return undefined;
  if (jsonBytes(evidence) <= SUPPORTING_EVIDENCE_BYTES) return evidence;
  if (!Array.isArray(evidence.story_attachments)) return undefined;
  const files = evidence.story_attachments.map(file => ({ ...file }));
  for (let round = 0; round < 40 && jsonBytes({ ...evidence, story_attachments: files }) > SUPPORTING_EVIDENCE_BYTES; round++) {
    const largest = files.filter(file => typeof file.excerpt === 'string' && file.excerpt.length > 240).sort((a, b) => b.excerpt.length - a.excerpt.length)[0];
    if (!largest) break;
    largest.excerpt = `${largest.excerpt.slice(0, Math.floor(largest.excerpt.length * 0.6))}\n… [shortened to fit the request] …`;
    largest.excerpt_truncated = true;
  }
  const fitted = { ...evidence, story_attachments: files };
  return jsonBytes(fitted) <= SUPPORTING_EVIDENCE_BYTES ? fitted : undefined;
};
// Story images share the request's image allowance with the author's own images, which always win.
const normalizeStoryImages = (images, authored = []) => attachmentEvidence.fitOptionalImages(images, authored,
  { max: IMAGE_LIMITS.max_images, maxChars: IMAGE_LIMITS.max_total_chars }).map(image => ({ ...image, source: 'story_attachment' }));
// Fails soft: an unreadable attachment must never stop generation, it only narrows the evidence.
const loadStoryAttachmentEvidence = async ({ requirements, projectId, userId, vision, signal, onProgress }) => {
  const loaded = await attachmentEvidence.loadAttachmentEvidence({ entityType: 'requirement', records: requirements, projectId, userId, vision, signal, onProgress });
  return { evidence: loaded.files.length ? { story_attachments: loaded.files, context_provenance: loaded.guidance } : undefined, images: loaded.images };
};

const buildRequirementReferenceMap = (requirements = []) =>
  uniqueById(requirements).map((requirement, index) => ({
    ...storyAiSnapshot(requirement, { textLimit: Math.max(500, Math.floor(5000 / Math.max(requirements.length, 1))), itemLimit: Math.max(120, Math.floor(1000 / Math.max(requirements.length, 1))), listLimit: requirements.length===1?8:4 }),
    ref: `R${index + 1}`
  }));

const extractJsonPayload = parseAiJson;

const normalizeSteps = (steps = []) => {
  if (!Array.isArray(steps)) {
    return [];
  }

  return steps
    .map((step, index) => ({
      step_order: Number.isFinite(Number(step?.step_order)) ? Number(step.step_order) : index + 1,
      step_type: normalizeTestStepType(step?.step_type || step?.stepType, "web"),
      ...(step?.phase === 'precondition' ? { phase: 'precondition' } : {}),
      action: normalizeText(step?.action),
      expected_result: normalizeText(step?.expected_result || step?.expectedResult),
      ...(step?.step_type === 'api' && step.api_request ? { api_request: step.api_request } : {})
    }))
    .filter((step) => step.action || step.expected_result)
    .map((step, index) => ({
      ...step,
      step_order: index + 1
    }));
};

const normalizeRequirementTitles = (item = {}) => {
  const raw = item?.requirement_titles || item?.requirementTitles || item?.requirements || [];

  if (Array.isArray(raw)) {
    return normalizeTextList(raw).map((value) => value.toLowerCase());
  }

  return normalizeTextList(String(raw).split(",")).map((value) => value.toLowerCase());
};

const resolveCaseRequirements = (item, requirements = []) => {
  const uniqueRequirements = uniqueById(requirements);
  const explicitIds = normalizeTextList(item?.requirement_ids || item?.requirementIds || []);
  const suppliedRefs = normalizeTextList(item?.requirement_refs || item?.requirementRefs || []).map(ref => ref.toUpperCase());
  const permittedIds = new Set(uniqueRequirements.map(requirement => requirement.id));
  if (explicitIds.some(id => !permittedIds.has(id))) {
    throw Object.assign(new Error('Generated Test Case refers to a Story outside the selected evidence.'), { statusCode: 502, code: 'AI_NATIVE_CONTRACT_INVALID' });
  }
  const referenceMap = new Map(buildRequirementReferenceMap(uniqueRequirements).map(requirement => [requirement.ref.toUpperCase(), requirement]));
  if (suppliedRefs.some(ref => !referenceMap.has(ref))) {
    throw Object.assign(new Error('Generated Test Case contains an unknown selected Story reference.'), { statusCode: 502, code: 'AI_NATIVE_CONTRACT_INVALID' });
  }
  if (!uniqueRequirements.length) return [];
  const resolvedById = uniqueRequirements.filter((requirement) => explicitIds.includes(requirement.id));

  if (resolvedById.length) {
    if (suppliedRefs.length) {
      const referencedIds = new Set(suppliedRefs.map(ref => referenceMap.get(ref).id));
      if (referencedIds.size !== resolvedById.length || resolvedById.some(requirement => !referencedIds.has(requirement.id))) {
        throw Object.assign(new Error('Generated Test Case contains conflicting Story identifiers and references.'), { statusCode: 502, code: 'AI_NATIVE_CONTRACT_INVALID' });
      }
    }
    return resolvedById;
  }

  const resolvedByRef = suppliedRefs
    .map((ref) => referenceMap.get(ref))
    .filter(Boolean)
    .map((match) => uniqueRequirements.find((requirement) => requirement.id === match.id))
    .filter(Boolean);

  if (resolvedByRef.length) {
    return uniqueById(resolvedByRef);
  }

  const titleMatches = normalizeRequirementTitles(item);
  const resolvedByTitle = uniqueRequirements.filter((requirement) => titleMatches.includes(String(requirement.title || "").trim().toLowerCase()));

  if (resolvedByTitle.length) {
    return resolvedByTitle;
  }

  if (uniqueRequirements.length === 1) {
    return [uniqueRequirements[0]];
  }

  return [];
};

const isValidGherkinDocument = (value) =>
  /^\s*Feature\s*:/im.test(String(value || ""))
  && /^\s*Scenario(?: Outline| Template)?\s*:/im.test(String(value || ""))
  && /^\s*(?:Given|When)\b/im.test(String(value || ""))
  && /^\s*Then\b/im.test(String(value || ""));

const countDraftSteps = (candidate) => candidate.authoring_mode === "gherkin"
  ? (String(candidate.gherkin_document || "").match(/^\s*(?:Given|When|Then|And|But|\*)(?:[ \t]+|$)/gim) || []).length
  : candidate.steps.length;

const normalizeCaseDraft = (item, index, {
  requirements = [],
  requireRequirementMapping = false,
  applicableDomain = null,
  acceptReferenceEvidence = false,
  authoringMode = "structured"
} = {}) => {
  const title = normalizeText(item?.title);

  if (!title) {
    throw Object.assign(new Error(`Generated test case ${index + 1} is missing a title`), { statusCode: 502 });
  }
  if (title.length > 255) throw Object.assign(new Error(`Generated test case ${index + 1} has a title longer than 255 characters`), { statusCode: 502 });
  // Revalidate edited previews before Library writes as well as provider output.
  // A save cannot turn an incomplete model proposal into a complete case.
  validateNativeArtifactOutput('ai.case_authoring.full_case', item);
  const description = normalizeText(item?.description);
  if (!description) throw Object.assign(new Error(`Generated test case ${index + 1} is missing a description`), { statusCode: 502, code: 'AI_NATIVE_CONTRACT_INVALID' });
  if (!item?.parameter_values || typeof item.parameter_values !== 'object' || Array.isArray(item.parameter_values)
      || Object.entries(item.parameter_values).some(([name, value]) => !name.trim() || /^@/.test(name) || typeof value !== 'string')) {
    throw Object.assign(new Error(`Generated test case ${index + 1} must include a parameter_values object with case-owned names and string data values`), { statusCode: 502, code: 'AI_NATIVE_CONTRACT_INVALID' });
  }

  const resolvedRequirements = resolveCaseRequirements(item, requirements);

  if (requireRequirementMapping && !resolvedRequirements.length) {
    throw Object.assign(new Error(`Generated test case ${index + 1} must be linked to at least one requirement`), { statusCode: 502 });
  }

  const steps = normalizeSteps(item?.steps);
  const resolvedAuthoringMode = normalizeAuthoringMode(authoringMode || item?.authoring_mode || item?.authoringMode);
  const gherkinDocument = resolvedAuthoringMode === "gherkin"
    ? normalizeText(item?.gherkin_document)
    : null;

  if (resolvedAuthoringMode === "gherkin" && !isValidGherkinDocument(gherkinDocument)) {
    throw Object.assign(new Error(`Generated test case ${index + 1} must include a Feature and at least one executable Scenario with a Then outcome`), { statusCode: 502 });
  }

  if (resolvedAuthoringMode === "structured" && (!steps.length || steps.length > 30 || steps.some(step => !step.action || !step.expected_result))) {
    throw Object.assign(new Error(`Generated test case ${index + 1} must include one to thirty executable steps with expected results`), { statusCode: 502 });
  }

  return {
    title,
    reference_attachment_ids: acceptReferenceEvidence ? referenceEvidence.referenceIds(item?.reference_attachment_ids) : [],
    description,
    priority: item.priority,
    test_case_type: normalizeText(item.test_case_type),
    applicable_domain: normalizeText(item?.applicable_domain || item?.applicableDomain || item?.domain) || applicableDomain,
    requirement_ids: resolvedRequirements.map((requirement) => requirement.id),
    requirement_titles: resolvedRequirements.map((requirement) => requirement.title),
    authoring_mode: resolvedAuthoringMode,
    gherkin_document: gherkinDocument,
    parameter_values: normalizeGeneratedCaseParameterValues(item),
    steps
  };
};

const normalizeGeneratedCases = (payload, maxCases, requirements, authoringMode, sprintJourney) => {
  const applicableDomain = normalizeText(payload?.applicable_domain || payload?.applicableDomain || payload?.domain);
  const collection = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.testCases)
      ? payload.testCases
      : Array.isArray(payload?.test_cases)
        ? payload.test_cases
        : [];

  if (!collection.length) throw Object.assign(new Error('The model did not return a usable Test Case from the supplied evidence.'), { statusCode: 422, code: 'AI_TEST_CASE_EVIDENCE_REQUIRED' });

  const seen = new Set();
  return collection.slice(0, maxCases).map((item, index) => ({
    ...normalizeCaseDraft({ ...item, description: formatAiBulletText(item?.description) }, index, {
      requirements, requireRequirementMapping: requirements.length > 0, applicableDomain, authoringMode
    }),
    ...(sprintJourney ? { story_outcome: { evidence_ref: item.story_outcome.evidence_ref,
      source_excerpt: item.story_outcome.source_excerpt.trim() } } : {})
  })).filter(candidate => {
    const key = JSON.stringify([candidate.title.toLowerCase(), candidate.gherkin_document, candidate.steps, candidate.parameter_values]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const buildPrompt = ({ requirements, appType, maxCases, additionalContext, externalLinks, images, knowledge, authoringMode, testCaseTypes, supportingEvidence, sprintJourney }) => {
  const stories=buildRequirementReferenceMap(requirements);
  const available=Array.isArray(knowledge)?knowledge:Array.isArray(knowledge?.knowledge)?knowledge.knowledge:[];
  const nativeStories = new Map(stories.map(story => [story.id, story]));
  const sourceUpdated = new Map(requirements.map(story => [story.id, story.updated_at || story.created_at]));
  const seen = new Set();
  const items = available.filter(item => {
    const citation = item.metadata?.citation;
    const content = String(item.content || item.description || '').trim();
    const version = citation?.source_version || citation?.version_hash;
    if (citation?.source_kind && citation.source_ref_id && version) {
      const key = JSON.stringify([citation.source_kind, citation.source_ref_id, version, content]);
      if (seen.has(key)) return false;
      seen.add(key);
    }
    const story = citation?.source_kind === 'requirement' && nativeStories.get(citation.source_ref_id);
    const current = story && Date.parse(sourceUpdated.get(story.id));
    const indexed = Date.parse(item.metadata?.source_updated_at);
    return !story || !content || !Number.isFinite(current) || current !== indexed
      || ![story.description, story.specification_content, ...story.acceptance_criteria, ...story.gherkin_scenarios].some(text => text.includes(content));
  });
  const outputSchema = caseOutputSchema(authoringMode, { count: maxCases, refs: stories.map(item => item.ref), testCaseTypes });
  if (sprintJourney) {
    const caseSchema = outputSchema.properties.testCases.items;
    caseSchema.required.push('story_outcome');
    caseSchema.properties.story_outcome = sprintJourney.schema;
  }
  return JSON.stringify({
    application_contract:{output_schema:outputSchema,max_cases:maxCases,authoring_mode:authoringMode,
      step_guidance: sprintJourney?.stepGuidance ?? 'Use a separate step per observable action and expected result. Place required session, fixture, and starting-state checks first as phase precondition (or Background in Gherkin). Treat each missing fixture as required setup; never assume it exists or invent credentials.'},
    ...(sprintJourney ? { story_journey: sprintJourney.prompt } : {}),
    generation_request:splitGenerationContext(additionalContext),
    ...(supportingEvidence ? { supporting_evidence: supportingEvidence } : {}),
    application:{id:appType.id,name:appType.name,type:appType.type},
    stories,
    knowledge:items.slice(0,6).map(item=>({title:boundedText(item.title,180),content:boundedText(item.content||item.description,1200),
      ...(item.metadata?.citation?{citation:Object.fromEntries(['id','source_id','source_kind','source_ref_id','document_id','chunk_id','source_version','version_hash','chunk_hash'].filter(key=>item.metadata.citation[key]!=null).map(key=>[key,item.metadata.citation[key]]))}:{}),
      excerpt_truncated:String(item.content||item.description||'').length>1200})),
    knowledge_context:{available_count:available.length,provided_count:Math.min(6,items.length),omitted_count:Math.max(0,items.length-6),deduplicated_count:available.length-items.length,retrieval_status:knowledge?.retrieval?.status||null,limitations:knowledge?.retrieval?.gaps||[]},
    external_references:externalLinks.map(url=>({url,content_retrieved:false})),
    reference_images:images.map(image=>({name:image.name,...(image.source?{source:image.source}:{})}))
  });
};

const resolveIntegration = async (integration_id, { userId, projectId, usageKey } = {}) => {
  const integration = await aiLlmSelectionService.resolveLlmIntegrationForUsage({
    integrationId: integration_id,
    userId,
    projectId,
    usageKey,
    fallback: "project-then-global"
  });

  if (!integration) {
    throw new Error("No active LLM integration is configured");
  }

  if (integration.type !== "llm") {
    throw new Error("Selected integration is not an LLM integration");
  }

  if (!integration.is_active) {
    throw new Error("Selected LLM integration is inactive");
  }

  return integration;
};

// Workflow drafts have no model tools or domain writes. Use one allowance
// across relevance validation, generation, and the gateway's bounded repairs.
function caseDesignTransport(onEvent, signal) {
  if (typeof onEvent !== 'function') return fetchLlmWithRetry;
  const configured = require('@hellotest/platform/backend/src/utils/aiExecutionConfiguration').current()?.config?.agent_execution;
  const providerLimit = Math.min(150_000, Math.max(5_000, Number.parseInt(process.env.LLM_REQUEST_TIMEOUT_MS || '150000', 10) || 150_000));
  const timeout = Math.min(providerLimit, configured?.timeout_ms ?? 140_000);
  const attemptTimeout = timeout === 150_000 ? 75_000 : 65_000;
  const limit = configured?.max_model_calls ?? 4;
  const deadline = Date.now() + timeout;
  let dispatched = 0;
  const remainingBudget = () => {
    signal?.throwIfAborted();
    const remaining = deadline - Date.now();
    if (remaining < 1_000 || dispatched >= limit) throw Object.assign(
      new Error('Test Case design exhausted its model time or request allowance.'), {
        code: 'AI_BUDGET_EXCEEDED', dependency: 'llm-provider', statusCode: 504, retryable: false,
        publicMessage: 'Test Case design exhausted its model time or request allowance.'
      });
    return remaining;
  };
  return async (url, init, options) => {
    try {
      return await fetchLlmWithRetry(url, init, { ...options,
        bufferedProposal: true, idempotent: true, maxAttempts: Math.min(2, limit - dispatched),
        timeoutMs: remainingBudget(), attemptTimeoutMs: attemptTimeout, onTransportEvent: onEvent,
        beforeDispatch: () => { remainingBudget(); dispatched++; }
      });
    } catch (error) {
      error.model_execution = { model_calls: dispatched, max_model_calls: limit, deadline_ms: timeout };
      error.model_request_phase = options.operation === 'authoring.validate-request' ? 'authoring_validation' : 'draft_generation';
      throw error;
    }
  };
}

const requestChatCompletion = async ({ integration, content, fallbackContent, contextState, testCaseTypes, imageNames=[], imageOnly=false, authoringMode="structured", recovery=false, signal, fetchCompletion, sprintJourney }) => {
  const baseUrl = (integration.base_url || "https://api.openai.com/v1").replace(/\/+$/, "");
  const url = /\/chat\/completions$/i.test(baseUrl) ? baseUrl : `${baseUrl}/chat/completions`;
  const response = await fetchCompletion(url, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      ...(integration.api_key ? { Authorization: `Bearer ${integration.api_key}` } : {})
    },
    body: JSON.stringify({
      model: integration.model,

      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: [aiInstructionBlock("ai.test_case.design","legacy.reviewed"),aiInstructionBlock("ai.test_case.design",`format.${authoringMode}`),...(imageOnly?[aiInstructionBlock("ai.test_case.design","evidence.imageOnly")]:[]),...(recovery?[aiInstructionBlock("ai.test_case.design","recovery.images")]:[]),
            sprintJourney?.systemGuidance].filter(Boolean).join("\n\n")
        },
        {
          role: "user",
          content
        }
      ]
    })
  }, { integration, operation: "requirement-design.generate", featureKey: "ai.test_case.design", persistReferenceImages:true, referenceImageNames:imageNames, retainedImageUrls:contextState?.storyImageUrls, optionalImageUrls:contextState?.storyImageUrls,
    mcpContextHandled:contextState?.mcpContextHandled,
    onReferenceAttachments: items => { if (contextState) contextState.referenceAttachments = items; },
    nativeArtifactTestCaseTypes:testCaseTypes,
    validateNativeArtifact:sprintJourney && (candidate => sprintJourney.validate(sprintJourney.normalize(candidate))),
    contextRetrievalQuery:sprintJourney?.retrievalQuery || generationRetrievalQuery(content),
    contextFallbackContent: fallbackContent, contextFallbackInstructions: aiInstructionBlock("ai.test_case.design","recovery.context_size"), onContextFallback: () => { if (contextState) contextState.reduced = true; } });

  if (!response.ok) {
    const raw = await response.text();
    const retryAfter = Number(response.headers.get("retry-after"));
    throw createLlmProviderError({
      status: response.status,
      headers: response.headers,
      detail: raw,
      retryAfterMs: Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 60_000) : undefined
    });
  }

  const payload = await response.json();
  const messageContent = getCompletionContent(payload);

  if (!messageContent) {
    throw Object.assign(new Error('The model returned no Test Case content. Retry or select another configured model.'), { statusCode: 502, code: 'AI_TEST_CASE_RESPONSE_INVALID' });
  }

  return messageContent;
};

const requestGeneratedCases = async ({
  integration,
  requirements,
  appType,
  maxCases,
  additionalContext,
  externalLinks,
  images: authoredImages,
  storyImages = [],
  knowledge,
  authoringMode,
  testCaseTypes,
  supportingEvidence,
  contextState,
  signal,
  onProgress,
  fetchCompletion,
  sprintJourney
}) => {
  // Mockups and recording frames from the Story follow the author's own images, in the order the prompt lists them.
  const images = [...authoredImages, ...storyImages];
  if (contextState) contextState.storyImageUrls = new Set(storyImages.map(image => image.url));
  const prompt = buildPrompt({
    requirements,
    appType,
    maxCases,
    additionalContext,
    externalLinks,
    images,
    knowledge,
    authoringMode,
    testCaseTypes,
    supportingEvidence,
    sprintJourney,
    contextState,
    signal
  });

  const fallbackContent = buildPrompt({
    requirements: requirements.map(story => storyAiSnapshot(story, { textLimit: 600, itemLimit: 200, listLimit: 4 })),
    appType: { name: "Selected application", type: appType.type }, maxCases,
    additionalContext,
    externalLinks: [], images: [], knowledge: null, authoringMode, testCaseTypes, sprintJourney
  });
  try {
    await onProgress?.("specialist", "The configured model is drafting bounded Test Case proposals.");
    const content = images.length
      ? await requestChatCompletion({
          integration,
          imageNames:images.map(image=>image.name),
          imageOnly: authoredImages.length > 0 && !splitGenerationContext(additionalContext).user_request,
          fallbackContent,
          contextState, authoringMode, testCaseTypes, signal, fetchCompletion, sprintJourney,
          content: [
            { type: "text", text: prompt },
            ...images.map((image) => ({
              type: "image_url",
              image_url: {
                url: image.url, detail: "low"
              }
            }))
          ]
        })
      : await requestChatCompletion({ integration, content: prompt, fallbackContent, contextState, authoringMode, testCaseTypes, signal, fetchCompletion, sprintJourney });

    await onProgress?.("outcome", "Checking returned Test Cases against the native output contract.");
    const parsed = extractJsonPayload(content);
    validateNativeArtifactOutput('ai.test_case.design', parsed, { testCaseTypes });
    const normalized = sprintJourney ? sprintJourney.normalize(parsed) : parsed;
    await sprintJourney?.validate(normalized);
    return normalizeGeneratedCases(normalized, maxCases, requirements, authoringMode, sprintJourney);
  } catch (error) {
    const emptyNativeResult = error?.code === 'AI_NATIVE_CONTRACT_INVALID'
      && error.validation_errors?.length === 1 && error.validation_errors[0].path === ''
      && ['testCases', 'test_cases'].includes(error.validation_errors[0].field);
    if (error?.code === 'AI_TEST_CASE_EVIDENCE_REQUIRED' || emptyNativeResult) {
      const message = images.length
        ? 'The model did not return a usable Test Case from the supplied image evidence. Try a clearer screenshot or add the behavior and expected outcome to test. You can also select another vision-capable model.'
        : 'The model did not return a usable Test Case from the supplied evidence. Add the behavior and expected outcome to test, or select another configured model.';
      throw Object.assign(new Error(message), { statusCode: 422, code: 'AI_TEST_CASE_EVIDENCE_REQUIRED', publicMessage: message });
    }
    if (error?.code !== 'AI_INVALID_OUTPUT' && (error?.statusCode || error?.code)) throw error;
    const message = 'The model returned an invalid Test Case response. Retry or select another configured model; no Test Cases were saved.';
    throw Object.assign(new Error(message), { statusCode: 502, code: 'AI_TEST_CASE_RESPONSE_INVALID', publicMessage: message });
  }
};

const normalizeAcceptedCases = (cases = [], requirements = []) => {
  if (!Array.isArray(cases) || !cases.length) {
    throw new Error("At least one generated test case is required");
  }

  return cases.map((item, index) => normalizeCaseDraft(item, index, {
    requirements,
    acceptReferenceEvidence:true,
    requireRequirementMapping: requirements.length > 0,
    authoringMode: item?.authoring_mode || item?.authoringMode
  }));
};

exports.previewRequirementsTestCases = lifecycle.withLifecycle("case-design", async ({
  onProgress,
  requirements,
  appType,
  integration_id,
  user_id,
  max_cases,
  additional_context,
  supporting_evidence,
  story_evidence_images,
  read_story_attachments = true,
  external_links,
  images,
  authoring_mode,
  evidence_scope,
  sprint_story_journey,
  sprint_input_catalog,
  onModelTransport,
  signal
}) => {
  if (signal?.aborted) throw Object.assign(new Error("Workflow cancelled."), { statusCode: 499, publicMessage: "Workflow cancelled." });
  const fetchCompletion = caseDesignTransport(onModelTransport, signal);
  const scopedRequirements = uniqueById(requirements);
  assertStoryProject(scopedRequirements, appType);

  if (scopedRequirements.length > 10) throw Object.assign(new Error("Preview Test Cases for at most ten Stories at a time."), { statusCode: 400 });
  if (Number(max_cases) > 10) throw Object.assign(new Error("Generate at most ten Test Cases per preview; use smaller batches for additional coverage."), { statusCode: 400 });

  const maxCases = Number.isFinite(Number(max_cases))
    ? Math.max(1, Math.min(Math.round(Number(max_cases)), 10))
    : DEFAULT_CASE_LIMIT;
  if (String(additional_context || '').length > 18000) throw Object.assign(new Error('Shorten generation instructions to 18,000 characters before generating Test Cases.'), { statusCode: 422, code: 'AI_INPUT_BUDGET_EXCEEDED' });
  const additionalContext = boundedText(additional_context, 18000);
  const externalLinks = boundedList(external_links, 10, 500);
  const normalizedImages = normalizeImageAssets(images);
  // Only internal workflow callers supply this pre-scoped document. Its budget stays independent from the user's authoring
  // instructions, and an oversized document is trimmed rather than dropped.
  let supportingEvidence = fitSupportingEvidence(supporting_evidence);
  const authoringMode = normalizeAuthoringMode(authoring_mode);
  const sprintJourney = sprint_story_journey === true && scopedRequirements.length === 1
    ? createSprintCaseJourney(buildRequirementReferenceMap(scopedRequirements)[0], maxCases, authoringMode, sprint_input_catalog) : null;
  await onProgress("context", "Preparing scoped Stories, reviewed inputs and active Case types.");
  const typeField = await dropdownCatalog.getField('test_cases.types');
  const testCaseTypes = typeField.options.filter(option=>option.active!==false).map(option=>option.value);
  await onProgress("guardrails", "Checking authoring intent and configured provider boundaries.");
  const integration = await resolveIntegration(integration_id, {
    userId: user_id,
    projectId: appType.project_id || scopedRequirements[0]?.project_id,
    usageKey: "ai.test_case.design"
  });
  // The files attached to the Story: read once, compressed into one bundle, and shown to the model with a manifest of every
  // file so it can use what is relevant and ignore the rest. Callers that already hydrated them pass `read_story_attachments: false`.
  let storyImages = normalizeStoryImages(story_evidence_images, normalizedImages);
  if (read_story_attachments && supporting_evidence === undefined && user_id) {
    const loaded = await loadStoryAttachmentEvidence({ requirements: scopedRequirements, projectId: appType.project_id || scopedRequirements[0]?.project_id,
      userId: user_id, vision: integration.config?.supports_vision !== false, signal, onProgress });
    supportingEvidence = fitSupportingEvidence(loaded.evidence);
    storyImages = normalizeStoryImages(loaded.images, normalizedImages);
  }
  await validateAuthoringIntent({ featureKey: 'ai.test_case.design', integration, additionalContext,
    requirements: scopedRequirements, images: normalizedImages, externalLinks,
    fetchCompletion: (url, init, options) => fetchCompletion(url, { ...init, signal }, options) });
  // A screenshot has no textual retrieval query. An empty query otherwise
  // adds unrelated project knowledge to a request grounded only in that image.
  const storyQuery = scopedRequirements.map(story => storyAiSnapshot(story)).map(story => [story.title, story.description, ...(story.acceptance_criteria || [])].filter(Boolean).join('\n')).join('\n');
  const knowledgeQuery = sprintJourney ? storyQuery : splitGenerationContext(additionalContext).user_request || storyQuery;
  const knowledge = knowledgeQuery ? await aiKnowledgeService.buildKnowledgeContextPackage(appType.project_id || scopedRequirements[0]?.project_id, {
    feature_key:'ai.test_case.design',
    app_type_id: appType.id,
    query: knowledgeQuery,
    module_name: appType.module_name || null,
    feature_name: appType.feature_name || null,
    evidence_scope,
    signal,
    user: user_id ? { id: user_id } : undefined
  }) : { knowledge: [] };

  const contextState = { reduced: false, mcpContextHandled:knowledge?.retrieval?.context_transport==='mcp'?{evidence_count:knowledge.knowledge.filter(item=>item.metadata?.citation?.source_id).length,status:knowledge.retrieval.status==='UNAVAILABLE'?'unavailable':undefined}:undefined };
  const generatedCases = await requestGeneratedCases({
    integration,
    requirements: scopedRequirements,
    appType,
    maxCases,
    additionalContext,
    externalLinks,
    images: normalizedImages,
    storyImages,
    knowledge,
    authoringMode,
    testCaseTypes,
    supportingEvidence,
    contextState,
    signal,
    onProgress,
    fetchCompletion,
    sprintJourney
  });
  await onProgress("evaluation", "Validating Case mappings, configured types, steps and parameters.");
  for (const candidate of generatedCases) {
    if (!testCaseTypes.includes(candidate.test_case_type)) throw Object.assign(new Error('Generated Test Case uses an unavailable type configured by the administrator.'),{statusCode:502,code:'AI_NATIVE_CONTRACT_INVALID'});
  }

  return {
    integration: {
      id: integration.id,
      name: integration.name,
      type: integration.type,
      model: integration.model
    },
    requirements: scopedRequirements.map((requirement) => ({
      id: requirement.id,
      title: requirement.title
    })),
    app_type: {
      id: appType.id,
      name: appType.name
    },
    context_reduced: contextState.reduced,
    context_reduction_reason: contextState.reduced ? "The provider rejected the full context size. Drafts used bounded Story excerpts and user guidance; review them against the full acceptance criteria and omitted evidence." : null,
    processing: lifecycle.processing({ status: "completed", stage: "review", profile: "case-design", outputCount: generatedCases.length }),
    generated: generatedCases.length,
    cases: generatedCases.map((candidate, index) => ({
      ...candidate,
      reference_attachment_ids: (contextState.referenceAttachments || []).map(item => item.id),
      client_id: `draft-${index + 1}`,
      step_count: countDraftSteps(candidate),
      parameter_count: Object.keys(candidate.parameter_values).length
    }))
  };
});

exports.previewRequirementTestCases = async ({
  onProgress,
  requirement,
  appType,
  integration_id,
  user_id,
  max_cases,
  additional_context,
  external_links,
  images,
  authoring_mode
}) => {
  const preview = await exports.previewRequirementsTestCases({
    onProgress,
    requirements: [requirement],
    appType,
    integration_id,
    user_id,
    max_cases,
    additional_context,
    external_links,
    images,
    authoring_mode
  });

  return {
    ...preview,
    requirement: {
      id: requirement.id,
      title: requirement.title
    }
  };
};

exports.acceptGeneratedTestCases = async ({
  requirements,
  appType,
  status = "draft",
  cases = [],
  source_request_key,
  source_request_fingerprint,
  created_by
}) => {
  const scopedRequirements = uniqueById(requirements);
  assertStoryProject(scopedRequirements, appType);
  const acceptedCases = normalizeAcceptedCases(cases, scopedRequirements);
  // Validate every supplied source before creating any case. Model-produced
  // IDs never confer access or cross the project boundary.
  for (const candidate of acceptedCases) await referenceEvidence.verifyReferences({ userId:created_by, projectId:appType.project_id, ids:candidate.reference_attachment_ids });
  const created = [];

  for (const [index, candidate] of acceptedCases.entries()) {
    const candidateRequirements = scopedRequirements.filter((requirement) => candidate.requirement_ids.includes(requirement.id));
    const externalReferences = [
      ...new Set(candidateRequirements.flatMap((requirement) => normalizeStoredReferenceList(requirement.external_references)))
    ];
    const response = await testCaseService.createTestCase({
      app_type_id: appType.id,
      title: candidate.title,
      description: candidate.description || undefined,
      external_references: externalReferences,
      priority: candidate.priority,
      test_case_type: candidate.test_case_type,
      status,
      requirement_ids: candidate.requirement_ids,
      authoring_mode: candidate.authoring_mode,
      gherkin_document: candidate.gherkin_document,
      parameter_values: candidate.parameter_values,
      steps: candidate.steps,
      ...(source_request_key ? { source_idempotency_key: `${source_request_key}:${index}`, source_request_fingerprint } : {}),
      // Accepting a generated draft into the library is separate from its
      // formal review. The person saving it owns that review by default.
      ai_generation_source: "interactive",
      ai_generation_review_status: "pending",
      reviewer_id: created_by,
      review_status: "pending",
      created_by
    });

    const evidence = [], pendingEvidence = [];
    for (const id of candidate.reference_attachment_ids) {
      try { evidence.push(...await referenceEvidence.retainReferences({ userId:created_by, projectId:appType.project_id, entityId:response.id, ids:[id] })); }
      catch { pendingEvidence.push(id); }
    }
    created.push({
      id: response.id,
      attachment_ids: evidence.map(item => item.id),
      pending_reference_attachment_ids:pendingEvidence,
      title: candidate.title,
      step_count: countDraftSteps(candidate),
      requirement_ids: candidate.requirement_ids
    });
  }

  return {
    accepted: created.length,
    created
  };
};

exports.acceptRequirementTestCases = async ({
  requirement,
  appType,
  status = "draft",
  cases = [],
  created_by
}) => {
  return exports.acceptGeneratedTestCases({
    requirements: [requirement],
    appType,
    status,
    created_by,
    cases: cases.map((candidate) => ({
      ...candidate,
      requirement_ids: [requirement.id]
    }))
  });
};

exports.generateRequirementTestCases = async ({
  requirement,
  appType,
  integration_id,
  user_id,
  max_cases,
  status = "draft",
  additional_context,
  external_links,
  images,
  authoring_mode
}) => {
  const preview = await exports.previewRequirementTestCases({
    requirement,
    appType,
    integration_id,
    user_id,
    max_cases,
    additional_context,
    external_links,
    images,
    authoring_mode
  });

  const accepted = await exports.acceptRequirementTestCases({
    requirement,
    appType,
    status,
    created_by: user_id,
    cases: preview.cases
  });

  return {
    integration: preview.integration,
    generated: accepted.accepted,
    created: accepted.created
  };
};

exports._promptBuilders={buildPrompt};
