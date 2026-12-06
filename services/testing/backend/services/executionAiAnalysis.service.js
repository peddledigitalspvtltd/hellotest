const { aiInstructionBlock } = require('@hellotest/platform/backend/src/utils/aiInstructionBlocks');
const aiLlmSelectionService = require("@hellotest/integration/backend/services/aiLlmSelection.service");
const executionResultService = require("./executionResult.service");
const executionStepRuntimeService = require("@hellotest/platform/backend/src/domain/executionStepEvidence");
const { normalizeStoredReferenceList } = require("@hellotest/platform/backend/src/utils/externalReferences");
const { createLlmProviderError } = require("@hellotest/platform/backend/src/utils/upstreamLlmError");
const { fetchLlmWithRetry } = require("@hellotest/platform/backend/src/utils/llmHttpClient");
const { getCompletionContent } = require("@hellotest/platform/backend/src/utils/llmResponse");
const { boundedExecutionAiContext } = require("@hellotest/platform/backend/src/utils/executionAiContext");

const MAX_PROMPT_JSON_LENGTH = 18000;
const MAX_AI_RESPONSE_LENGTH = 12000;
const MAX_TEXT_PREVIEW_LENGTH = 1200;
const AI_ANALYSIS_TIMEOUT_MS = Math.max(
  5000,
  Number.parseInt(process.env.AI_ANALYSIS_TIMEOUT_MS || process.env.LLM_REQUEST_TIMEOUT_MS || "90000", 10) || 90000
);

const normalizeText = (value) => {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim();
  return normalized || null;
};

const truncateText = (value, maxLength = MAX_TEXT_PREVIEW_LENGTH) => {
  const normalized = normalizeText(value);

  if (!normalized) {
    return null;
  }

  return normalized.length > maxLength
    ? `${normalized.slice(0, Math.max(0, maxLength - 1))}...`
    : normalized;
};

const parseJsonValue = (value, fallback) => {
  if (value === null || value === undefined || value === "") {
    return fallback;
  }

  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }

  return value;
};

const simplifyApiDetail = (detail) => {
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) {
    return null;
  }

  return {
    request: detail.request
      ? {
          method: detail.request.method || null,
          url: detail.request.url || null
        }
      : null,
    response: detail.response
      ? {
          status: detail.response.status ?? null,
          status_text: detail.response.status_text || null,
          body_preview: truncateText(detail.response.body)
        }
      : null,
    assertions: Array.isArray(detail.assertions)
      ? detail.assertions.map((assertion) => ({
          kind: assertion?.kind || null,
          passed: Boolean(assertion?.passed),
          target: assertion?.target || null,
          expected: assertion?.expected || null,
          actual: assertion?.actual || null
        }))
      : [],
    captures: detail.captures && typeof detail.captures === "object" && !Array.isArray(detail.captures)
      ? detail.captures
      : {}
  };
};

const simplifyWebDetail = (detail) => {
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) {
    return null;
  }

  const consoleEntries = Array.isArray(detail.console)
    ? detail.console.slice(-8).map((entry) => ({
        type: entry?.type || null,
        text: truncateText(entry?.text, 500),
        location: entry?.location || null
      }))
    : [];
  const networkEntries = Array.isArray(detail.network)
    ? detail.network
        .filter((entry) => entry?.error || Number(entry?.status || 0) >= 400)
        .slice(-12)
        .map((entry) => ({
          method: entry?.method || null,
          url: truncateText(entry?.url, 500),
          status: entry?.status ?? null,
          resource_type: entry?.resource_type || null,
          error: truncateText(entry?.error, 500)
        }))
    : [];

  return {
    provider: detail.provider || null,
    url: detail.url || null,
    duration_ms: detail.duration_ms ?? null,
    console: consoleEntries,
    network_issues: networkEntries,
    captures: detail.captures && typeof detail.captures === "object" && !Array.isArray(detail.captures)
      ? detail.captures
      : {}
  };
};

// The screenshots recorded for failed steps, in step order, at most three. They are optional evidence: a model that cannot see
// images, or a screenshot that is not a supported raster, narrows the analysis and never fails it.
const FAILED_STEP = /\b(?:fail|failed|error|blocked|broken)\b/i;
const failureScreenshots = (steps, logs) => {
  const statuses = logs.stepStatuses || {}, evidence = logs.stepEvidence || {};
  const candidates = steps.filter(step => FAILED_STEP.test(String(statuses[step.snapshot_step_id] || "")) && typeof evidence[step.snapshot_step_id]?.dataUrl === "string").slice(0, 3)
    .map(step => ({ name: `Step ${step.step_order} (${statuses[step.snapshot_step_id]}) screenshot`, url: evidence[step.snapshot_step_id].dataUrl, step_id: step.snapshot_step_id }));
  const fitted = require("@hellotest/ai/services/attachmentEvidence").fitOptionalImages(candidates, [], { max: 3, maxChars: 600_000 });
  const byUrl = new Map(candidates.map(item => [item.url, item]));
  return fitted.map(image => ({ ...image, step_id: byUrl.get(image.url)?.step_id }));
};

const buildAnalysisInput = ({ execution, caseSnapshot, steps, result, logs, instruction, interactionMode, images = [] }) => {
  const stepStatuses = logs.stepStatuses || {};
  const stepNotes = logs.stepNotes || {};
  const stepApiDetails = logs.stepApiDetails || {};
  const stepWebDetails = logs.stepWebDetails || {};
  const stepCaptures = logs.stepCaptures || {};
  const stepEvidence = logs.stepEvidence || {};

  return {
    reviewer_request: {
      interaction_mode: interactionMode === "chat" ? "chat" : "agent",
      focus: truncateText(instruction, 1200)
    },
    execution: {
      id: execution.id,
      name: execution.name || null,
      status: execution.status || null,
      trigger: execution.trigger || null,
      started_at: execution.started_at || null,
      ended_at: execution.ended_at || null
    },
    test_case: {
      id: caseSnapshot.test_case_id,
      title: caseSnapshot.test_case_title,
      description: caseSnapshot.test_case_description || null,
      suite: caseSnapshot.suite_name || null,
      priority: caseSnapshot.priority ?? null,
      status: caseSnapshot.status || null,
      external_references: normalizeStoredReferenceList(caseSnapshot.external_references),
      parameter_values: parseJsonValue(caseSnapshot.parameter_values, {})
    },
    result: result
      ? {
          status: result.status,
          duration_ms: result.duration_ms ?? null,
          error: result.error || null,
          external_references: normalizeStoredReferenceList(result.external_references),
          defects: normalizeStoredReferenceList(result.defects),
          created_at: result.created_at || null
        }
      : null,
    ...(images.length ? { attached_images: { note: "Failed-step screenshots are attached in this order. Use them only where they show the failure; a step without one has no screenshot.",
      images: images.map((image, index) => ({ index, name: image.name, step_id: image.step_id })) } } : {}),
    steps: steps.map((step) => ({
      id: step.snapshot_step_id,
      step_order: step.step_order,
      step_type: step.step_type || null,
      action: step.action || null,
      expected_result: step.expected_result || null,
      group_name: step.group_name || null,
      status: stepStatuses[step.snapshot_step_id] || null,
      note: truncateText(stepNotes[step.snapshot_step_id]),
      has_evidence_image: Boolean(stepEvidence[step.snapshot_step_id]?.dataUrl),
      captures: stepCaptures[step.snapshot_step_id] || {},
      api_detail: simplifyApiDetail(stepApiDetails[step.snapshot_step_id]),
      web_detail: simplifyWebDetail(stepWebDetails[step.snapshot_step_id])
    }))
  };
};

const buildPrompt = (input) => {
  const serialized = JSON.stringify(boundedExecutionAiContext(input, MAX_PROMPT_JSON_LENGTH));

  return [
    aiInstructionBlock("ai.execution.analysis", "executionAiAnalysis.buildPrompt.1"),
    "",
    aiInstructionBlock("ai.execution.analysis", "executionAiAnalysis.buildPrompt.2"),
    "",
    aiInstructionBlock("ai.execution.analysis", "executionAiAnalysis.buildPrompt.6"),
    "",
    aiInstructionBlock("ai.execution.analysis", "executionAiAnalysis.buildPrompt.26"),
    serialized
  ].join("\n");
};

const requestChatCompletion = async ({ integration, prompt, images = [] }) => {
  const baseUrl = (integration.base_url || "https://api.openai.com/v1").replace(/\/$/, "");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AI_ANALYSIS_TIMEOUT_MS);

  try {
    const response = await fetchLlmWithRetry(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${integration.api_key}`
      },
      body: JSON.stringify({
        model: integration.model,

        messages: [
          {
            role: "system",
            content: aiInstructionBlock("ai.execution.analysis", "executionAiAnalysis.response.8")
          },
          {
            role: "user",
            content: images.length ? [{ type: "text", text: prompt }, ...images.map((image) => ({ type: "image_url", image_url: { url: image.url } }))] : prompt
          }
        ]
      }),
      signal: controller.signal
    }, { integration, timeoutMs: AI_ANALYSIS_TIMEOUT_MS, operation: "execution-analysis.generate", optionalImageUrls: new Set(images.map((image) => image.url)) });

    if (!response.ok) {
      const raw = await response.text();
      throw createLlmProviderError({ status: response.status, headers: response.headers, detail: raw });
    }

    const payload = await response.json();
    const messageContent = getCompletionContent(payload);

    if (!messageContent) {
      throw new Error("LLM response did not include analysis content");
    }

    return messageContent;
  } finally {
    clearTimeout(timeout);
  }
};

const resolveAnalysisStatus = (steps, logs, existingResult) => {
  if (existingResult?.status) {
    return existingResult.status;
  }

  const stepStatuses = logs.stepStatuses || {};

  if (!Object.keys(stepStatuses).length) {
    return "running";
  }

  return executionStepRuntimeService.deriveCaseStatusFromStepStatuses(
    steps.map((step) => step.snapshot_step_id),
    stepStatuses
  );
};

exports.analyzeExecutionCase = async ({ execution, testCaseId, requestedBy, instruction, interactionMode } = {}) => {
  try {
    const caseSnapshot = (execution?.case_snapshots || []).find((snapshot) => snapshot.test_case_id === testCaseId);

    if (!execution?.id || !execution?.app_type_id || !caseSnapshot) {
      return { recorded: false };
    }

    const steps = (execution.step_snapshots || [])
      .filter((step) => step.test_case_id === testCaseId)
      .sort((left, right) => left.step_order - right.step_order);
    const existingResult = await executionResultService.findLatestExecutionResult({
      execution_id: execution.id,
      test_case_id: testCaseId
    });
    const existingLogs = executionStepRuntimeService.parseStructuredLogs(existingResult?.logs || null);
    const integration = await aiLlmSelectionService.resolveLlmIntegrationForUsage({
      userId: requestedBy,
      usageKey: "ai.execution.analysis",
      projectId: execution.project_id,
      fallback: "project-scoped",
      allowMissing: true
    });

    if (!integration || !integration.is_active) {
      return { recorded: false };
    }

    const images = integration.config?.supports_vision === false ? [] : failureScreenshots(steps, existingLogs);
    const prompt = buildPrompt(buildAnalysisInput({
      execution,
      caseSnapshot,
      steps,
      result: existingResult,
      logs: existingLogs,
      instruction,
      interactionMode,
      images
    }));
    const content = truncateText(await requestChatCompletion({ integration, prompt, images }), MAX_AI_RESPONSE_LENGTH);

    if (!content) {
      return { recorded: false };
    }

	    const aiAnalysis = {
	      executionId: execution.id,
	      testCaseId,
	      generatedForStatus: normalizeText(existingResult?.status) || resolveAnalysisStatus(steps, existingLogs, existingResult),
	      response: content,
	      instruction: truncateText(instruction, 1200),
	      interactionMode: interactionMode === "chat" ? "chat" : "agent",
	      generatedAt: new Date().toISOString(),
	      integration: {
        id: integration.id,
        name: integration.name,
        model: integration.model || null
      }
    };
    const mergedLogs = {
      ...existingLogs,
      aiAnalysis
    };
    const result = await executionResultService.upsertExecutionResult({
      execution_id: execution.id,
      test_case_id: testCaseId,
      app_type_id: execution.app_type_id,
      status: resolveAnalysisStatus(steps, existingLogs, existingResult),
      duration_ms: existingResult?.duration_ms ?? null,
      error: existingResult?.error || null,
      logs: JSON.stringify(mergedLogs),
      external_references: existingResult ? undefined : normalizeStoredReferenceList(caseSnapshot.external_references),
      defects: existingResult ? undefined : [],
      executed_by: normalizeText(requestedBy) || existingResult?.executed_by || execution.assigned_to || null
    });

    return {
      recorded: true,
      execution_result_id: result.id,
      analysis: aiAnalysis
    };
  } catch {
    return { recorded: false };
  }
};
