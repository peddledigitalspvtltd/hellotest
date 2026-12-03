import type { Issue, TestCaseDefectLink } from "@hellotest/platform/frontend/src/types";
export type AutomationSourceProposal = {
  schema_version: 1; kind: "automation_source_proposal"; test_case_id: string; step_id: string; step_order: number;
  automation_code: string; proposed_source_sha256: string; automation_instructions?: import("../../automation/shared/automationInstructionMapping.mjs").AutomationInstructionMapping;
  generation_manifest: { source_sha256: string; [key: string]: unknown }; baseline_sha256: string; baseline_source_sha256: string;
  source_call_id: string; evidence_transaction_id: string; target_transaction_id: string;
  validation_status: "validated"; save_status: "not_saved"; verification_status: "unverified";
  side_effects: { browser_actions: 0; cases_saved: 0 }; warnings: string[];
};
export type AutomationSourceProposalInput = { test_case_id: string; step_id: string; source_call_id: string; evidence_transaction_id?: string; integration_id?: string };
import type { JiraIssueCreateMetadata, JiraBugCreateMetadata, JiraWorkflowStatusCatalog } from "@hellotest/integration/frontend/lib/jiraIssueContracts";
type IssuePayload = {
  user_id: string;
  title: string;
  message: string;
  steps_to_reproduce?: string;
  expected_result?: string;
  actual_result?: string;
  severity?: string;
  priority?: string;
  environment?: string;
  build?: string;
  jira_bug_key?: string;
  linked_test_run_id?: string; linked_execution_result_id?: string; linked_step_id?: string;
  linked_test_case_ids?: string[];
  linked_test_suite_ids?: string[];
  linked_module_ids?: string[];
  linked_requirement_ids?: string[];
  assignee_id?: string;
  root_cause?: string;
  qa_root_cause?: string;
  bug_type?: string;
  regression?: boolean;
  status?: string;
  labels?: string[];
  sprint?: string;
  fix_version?: string;
  release?: string;
  additional_fields?: Record<string, unknown>;
  expected_revision?: number;
};

import { requestAiPreview } from "@hellotest/platform/frontend/src/lib/aiHttpClient";
import type { TestDataOptions } from "@hellotest/platform/frontend/src/types";
import type { ExecutionCaseIdentity, ExecutionCaseLifecycleAction } from "./lib/executionCaseLifecycle";
import type { AiArtifactAssuranceInput, ApiRequestPreview, AiCaseAuthoringPreviewResponse, AiDesignImageInput, AiDesignPreviewResponse, AiStepRephraseResponse, AiTestDataGenerationPreviewResponse, AiTestCaseGenerationJob, AutomationBuildResponse, AutomationLearningCacheEntry, ObjectRepositoryImportEntry, ObjectRepositoryImportResult, ObjectRepositoryContext, Execution, ExecutionResult, ExecutionSchedule, ExecutionResultAttachment, KeyValueEntry, ReleaseReadinessExecutionEvidence, RecorderSessionResponse, SharedStepGroup, SharedStepMetrics, SmartExecutionPreviewResponse, TestConfiguration, TestCase, TestCaseImpactPreviewResponse, TestCaseModule, TestCaseVersionSnapshot, TestCaseVersionSummary, TestDataSet, TestDataSetMode, TestEnvironment, TestStep, TestSuite, ExecutionFailureClusterPreviewResponse, WorkspaceTransaction } from "@hellotest/platform/frontend/src/types";
import type { ExecutionStartResponse } from "./lib/executionStartSummary";
import { resolveServiceBase } from "@hellotest/platform/frontend/src/platform/lib/serviceEndpoints";
import { preparePairedBrowserBuild } from "./lib/pairedBrowserBuild";
import { startPairedRecording, finishPairedRecording, isPairedRecording } from "./lib/pairedRecorder";
import { startPairedLocalExecution } from "./lib/pairedLocalExecution";
import { cancelPairedLocalRun } from "@hellotest/automation/frontend/lib/localAgentPairing";
import type { ExecutionAiAnalysis } from "./lib/executionLogs";
import { API_BASE_URL, BatchQueueResponse, PagedResult, request, requestBlob, requestForm, toQueryString } from "@hellotest/platform/frontend/src/lib/httpClient";
import { waitForCasePreview, type CasePreviewJob } from "./lib/casePreviewJob";

type CasePreviewOptions<T> = { signal?: AbortSignal; requestId?: string; resume?: boolean; onProgress?: (job: CasePreviewJob<T>) => void };

export type RecorderCaseDataPatch = {
  expected_revision: number;
  parameter_values?: Record<string, string>;
  test_data_set_ids?: string[];
  test_data_options?: Pick<TestDataOptions, 'override_shared_sections' | 'parameter_overrides' | 'private_parameter_names'>;
};

type RecorderFinishResponse = AutomationBuildResponse & {
  case_data_saved?: true;
  recorder_session?: { id: string; action_count: number; network_count: number };
};

async function requestCasePreview<T extends object>(kind: "design" | "authoring", input: { app_type_id: string }, options: CasePreviewOptions<T> & { requestId: string }) {
  const signal = options.signal || new AbortController().signal;
  const route = "/test-cases/ai-preview-jobs";
  let reducedReason: string | null = null;
  const result = await waitForCasePreview(async () => {
    const job = await requestAiPreview<CasePreviewJob<T>>(route, {
      method: "POST", headers: { "Idempotency-Key": options.requestId }, signal, body: JSON.stringify({ ...input, kind })
    });
    if (job.context_reduced) reducedReason = job.context_reduction_reason || null;
    return job;
  }, () => request<CasePreviewJob<T>>(`${route}/${encodeURIComponent(options.requestId)}${toQueryString({ app_type_id: input.app_type_id })}`, {
    signal, cache: "no-store"
  }), { signal, resume: options.resume, onProgress: options.onProgress });
  return reducedReason ? { ...result, context_reduced: true, context_reduction_reason: reducedReason } : result;
}

type TestCaseImportSourceValue = "csv" | "junit_xml" | "testng_xml" | "postman_collection";

type TestCaseImportBatchInput = {
  row_offset?: number;
  row_numbers?: number[];
  file_name?: string;
  import_source: TestCaseImportSourceValue;
  rows: Array<Record<string, unknown>>;
};

type TestCaseImportValidationError = { file_name: string; row: number; message: string };

type TestCaseImportInput = {
  app_type_id: string;
  requirement_id?: string;
  import_source?: TestCaseImportSourceValue;
  rows?: Array<Record<string, unknown>>;
  batches?: TestCaseImportBatchInput[];
};

const MAX_IMPORT_REQUEST_BYTES = 4 * 1024 * 1024;

const MAX_IMPORT_ROWS_PER_BATCH = 250;

const splitRowsForImport = (rows: Array<Record<string, unknown>>) => {
  const chunks: Array<Array<Record<string, unknown>>> = [];
  let current: Array<Record<string, unknown>> = [];
  let currentBytes = 0;

  rows.forEach((row) => {
    const rowBytes = new TextEncoder().encode(JSON.stringify(row)).length + 2;
    if (rowBytes > MAX_IMPORT_REQUEST_BYTES) throw new Error("One import row exceeds 4 MB. Reduce embedded step/code content before importing.");
    const shouldStartNext =
      current.length > 0
      && (current.length >= MAX_IMPORT_ROWS_PER_BATCH || currentBytes + rowBytes > MAX_IMPORT_REQUEST_BYTES);

    if (shouldStartNext) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }

    current.push(row);
    currentBytes += rowBytes;
  });

  if (current.length) {
    chunks.push(current);
  }

  return chunks;
};

const splitTestCaseImportInput = (input: TestCaseImportInput) => {
  const payloads: TestCaseImportInput[] = [];

  if (input.batches?.length) {
    input.batches.forEach((batch) => {
      let rowIndex = 0;
      splitRowsForImport(batch.rows || []).forEach((rows, index) => {
        payloads.push({
          app_type_id: input.app_type_id,
          requirement_id: input.requirement_id,
          import_source: input.import_source,
          batches: [{
            file_name: index && !batch.row_numbers ? `${batch.file_name || "import"} part ${index + 1}` : batch.file_name,
            import_source: batch.import_source,
            row_offset: (batch.row_offset || 0) + rowIndex,
            row_numbers: batch.row_numbers?.slice(rowIndex, rowIndex + rows.length),
            rows
          }]
        });
        rowIndex += rows.length;
      });
    });
  } else if (input.rows?.length) {
    splitRowsForImport(input.rows).forEach((rows) => {
      payloads.push({
        app_type_id: input.app_type_id,
        requirement_id: input.requirement_id,
        import_source: input.import_source,
        rows
      });
    });
  }

  return payloads.length ? payloads : [input];
};

async function validateTestCaseImportPayloads(payloads: TestCaseImportInput[]) {
  const validationErrors: TestCaseImportValidationError[] = [];
  let validationFailures = 0;
  for (const payload of payloads) {
    const validation = await request<{ failed: number; errors: TestCaseImportValidationError[] }>("/test-cases/import/validate", {
      method: "POST", body: JSON.stringify(payload)
    });
    validationFailures += validation.failed;
    validationErrors.push(...validation.errors.slice(0, Math.max(0, 100 - validationErrors.length)));
  }
  if (validationFailures) throw Object.assign(new Error(`Correct ${validationFailures} invalid import row${validationFailures === 1 ? "" : "s"} before queuing.`), { import_validation_errors: validationErrors });
}

export const testingApi = {
testCaseDefects: {
    list: (query?: { test_case_id?: string; issue_id?: string }) =>
      request<Array<{ test_case_id: string; issue_id: string; link_source: string; created_at?: string }>>(`/test-case-defects${toQueryString(query)}`),
    listIssues: (test_case_id: string) =>
      request<TestCaseDefectLink[]>(`/test-case-defects/${test_case_id}/issues`),
    replace: (test_case_id: string, issue_ids: string[]) =>
      request<{ updated: boolean; mapped: number }>("/test-case-defects/replace", {
        method: "PUT",
        body: JSON.stringify({ test_case_id, issue_ids })
      })
  },

issues: {
    importStatus: (id: string, projectId: string) => request<{ id: string; status: string; description?: string; metadata?: { progress_percent?: number; imported?: number } }>(`/feedback/imports/${encodeURIComponent(id)}${toQueryString({ project_id: projectId })}`),
    previewImport: (input: { project_id: string; rows: import("./lib/issueImport").IssueImportRow[] }) =>
      request<import("./lib/issueImport").IssueImportPreview>("/feedback/import-preview", { method: "POST", body: JSON.stringify(input) }),
    bulkImport: (input: { project_id: string; rows: import("./lib/issueImport").IssueImportRow[]; import_id: string }) =>
      request<BatchQueueResponse>("/feedback/bulk-import", { method: "POST", body: JSON.stringify(input) }),
    list: (query?: import("./lib/issueCatalog").IssueCatalogFilters & { page_size?: number; cursor?: string; projection?: "summary" | "detail" }, options?: { signal?: AbortSignal }) =>
      request<Issue[]>(`/feedback${toQueryString(query)}`, { signal: options?.signal }),
    listPage: (query?: import("./lib/issueCatalog").IssueCatalogFilters & { page_size?: number; cursor?: string; projection?: "summary" | "detail" }) =>
      request<PagedResult<Issue>>(`/feedback${toQueryString({ ...query, include_page: true })}`),
    catalogPage: (query: import("./lib/issueCatalog").IssueCatalogFilters & { page_size?: number; cursor?: string }, options?: { signal?: AbortSignal }) =>
      request<import("./lib/issueCatalog").IssueCatalogPage>(`/feedback${toQueryString({ ...query, include_page: true, include_total: false, projection: "summary" })}`, { signal: options?.signal }),
    metrics: (query: import("./lib/issueCatalog").IssueCatalogFilters, options?: { signal?: AbortSignal }) =>
      request<import("./lib/issueCatalog").IssueCatalogMetrics>(`/feedback/metrics${toQueryString(query)}`, { signal: options?.signal }),
    get: (id: string, query?: { project_id?: string }) =>
      request<Issue>(`/feedback/${id}${toQueryString(query)}`),
    history: (id: string) => request<import("@hellotest/platform/frontend/src/types").IssueHistoryEntry[]>(`/feedback/${id}/history`),
    createMetadata: (query?: { project_id?: string }) =>
      request<JiraBugCreateMetadata>(`/feedback/create-metadata${toQueryString(query)}`),
    editMetadata: (id: string, query?: { project_id?: string }) =>
      request<JiraBugCreateMetadata>(`/feedback/${id}/edit-metadata${toQueryString(query)}`),
    create: (input: IssuePayload) =>
      request<{ id: string; display_id?: string; status_warning?: { code: string; message: string; requested_status?: string | null; current_status?: string | null; issue_key?: string | null } }>("/feedback", { method: "POST", body: JSON.stringify(input) }),
    previewAiDraft: (input: {
      project_id: string;
      intent?: string;
      additional_context?: string;
      evidence?: string;
      external_links?: string[];
      reference_photos?: AiDesignImageInput[];
      linked_test_run_id?: string;
      linked_execution_result_id?: string;
      linked_test_case_ids?: string[];
      linked_test_suite_ids?: string[];
      linked_module_ids?: string[];
      linked_requirement_ids?: string[];
      integration_id?: string;
      prompt_guidance?: string;
    }) => request<import("@hellotest/platform/frontend/src/types").AiBugDraftPreview>("/feedback/ai-draft-preview", {
      method: "POST",
      body: JSON.stringify(input)
    }),
    previewAiImprove: (input: { reference_photos?: AiDesignImageInput[]; additional_context?:string; external_links?:string[]; project_id: string; issue_id?: string; intent?: string; evidence?: string; linked_test_case_ids?: string[]; integration_id?: string; prompt_guidance?: string }) =>
      request<import("@hellotest/platform/frontend/src/types").AiBugDraftPreview>("/feedback/ai-improve-preview", { method: "POST", body: JSON.stringify(input) }),
    previewAiTriage: (input: {
      project_id: string;
      issue_ids: string[];
      images?: AiDesignImageInput[];
      integration_id?: string;
      prompt_guidance?: string;
      smart_context?: { query?: string; source_ids?: string[]; source_kinds?: string[]; reviewed_context?: string };
    }) =>
      request<import("@hellotest/platform/frontend/src/types").AiBugTriagePreview>("/feedback/ai-triage-preview", {
        method: "POST",
        body: JSON.stringify(input)
      }),
    applyAiTriage: (id: string, input: { project_id: string; token: string; apply_corrections: boolean }) =>
      request<{ posted: boolean; comment_id: string; corrections_applied: boolean }>(`/feedback/${encodeURIComponent(id)}/ai-triage-apply`, {
        method: "POST",
        body: JSON.stringify(input)
      }),
    export: (input: { project_id: string; issue_ids: string[] }) =>
      request<{ bugs: Issue[]; exported: number }>("/feedback/export", {
        method: "POST",
        body: JSON.stringify(input)
      }),
    bulkDelete: (input: { project_id: string; issue_ids: string[] }) =>
      request<{
        requested: number;
        deleted: number;
        deleted_ids: string[];
        failed: number;
        failures: Array<{ issue_id: string; display_id: string; code: string; message: string }>;
      }>("/feedback/bulk-delete", {
        method: "DELETE",
        body: JSON.stringify(input)
      }),
    update: (id: string, input: Partial<IssuePayload>) =>
      request<{ updated: boolean }>(`/feedback/${id}`, { method: "PUT", body: JSON.stringify(input) }),
    delete: (id: string) => request<{ deleted: boolean }>(`/feedback/${id}`, { method: "DELETE" })
  },

executionResultAttachments: {
    list: (resultId: string) => request<ExecutionResultAttachment[]>(`/execution-results/${encodeURIComponent(resultId)}/attachments`),
    upload: (resultId: string, file: File, options: { stepId?: string; expectedRevision?: number } = {}) => {
      const form = new FormData();
      if (options.stepId) form.append("step_id", options.stepId);
      if (options.expectedRevision !== undefined) form.append("expected_revision", String(options.expectedRevision));
      form.append("file", file, file.name);
      return requestForm<{ attachment: ExecutionResultAttachment; revision: number; evidence?: import("./lib/executionLogs").ExecutionStepEvidence }>(`/execution-results/${encodeURIComponent(resultId)}/attachments`, form);
    },
    delete: (resultId: string, attachmentId: string) => request<{ deleted: boolean; id: string; revision: number }>(`/execution-results/${encodeURIComponent(resultId)}/attachments/${encodeURIComponent(attachmentId)}`, { method: "DELETE" })
  },
testCaseModules: {
    list: (query?: { app_type_id?: string; project_id?: string; projection?: "summary" | "detail" }, options?: { signal?: AbortSignal }) =>
      request<TestCaseModule[]>(`/test-case-modules${toQueryString(query)}`, { signal: options?.signal }),
    get: (id: string) =>
      request<TestCaseModule>(`/test-case-modules/${id}`),
    listCases: (id: string, query?: import("./lib/testCaseCatalog").TestCaseCatalogFilters & { page_size?: number; cursor?: string; projection?: "summary" | "detail" }) =>
      request<PagedResult<TestCase>>(`/test-case-modules/${id}/test-cases${toQueryString({ ...query, include_page: true })}`),
    create: (input: { app_type_id: string; name: string; description?: string; test_case_ids?: string[]; requirement_ids?: string[] }) =>
      request<{ id: string }>("/test-case-modules", { method: "POST", body: JSON.stringify(input) }),
    update: (id: string, input: Partial<{ name: string; description: string; test_case_ids: string[]; requirement_ids: string[] }>) =>
      request<{ updated: boolean }>(`/test-case-modules/${id}`, { method: "PUT", body: JSON.stringify(input) }),
    assignCases: (id: string, test_case_ids: string[], append = true) =>
      request<{ updated: boolean; assigned: number }>(`/test-case-modules/${id}/test-cases`, {
        method: "PUT",
        body: JSON.stringify({ test_case_ids, append })
      }),
    removeCases: (id: string, test_case_ids: string[]) =>
      request<{ updated: boolean; removed: number; retained_test_case_ids?: string[]; message?: string }>(`/test-case-modules/${id}/test-cases`, {
        method: "DELETE",
        body: JSON.stringify({ test_case_ids })
      }),
    delete: (id: string) => request<{ deleted: boolean }>(`/test-case-modules/${id}`, { method: "DELETE" })
  },
testSuites: {
    get: (id: string) => request<TestSuite & {explicit_test_case_ids: string[]; module_ids: string[]; module_membership: "snapshot" | "live"; resolved_case_count: number}>(`/test-suites/${encodeURIComponent(id)}`),
    list: (query?: { app_type_id?: string; project_id?: string; projection?: "picker" | "summary"; case_search?: string; module_id?: string; requirement_id?: string; label?: string; shared_step_group_id?: string }, options?: { signal?: AbortSignal }) =>
      request<TestSuite[]>(`/test-suites${toQueryString(query)}`, { signal: options?.signal }),
    create: (input: { app_type_id: string; name: string; description?: string; labels?: string[]; parameter_values?: Record<string, string>; test_data_options?: TestDataOptions; test_data_set_id?: string | null; test_case_ids?: string[]; module_ids?: string[]; module_membership?: "snapshot" | "live"; parallel_enabled?: boolean; parallel_count?: number }) =>
      request<{ id: string }>("/test-suites", { method: "POST", body: JSON.stringify(input) }),
    update: (id: string, input: Partial<{ name: string; description: string; labels: string[]; parameter_values: Record<string, string>; test_data_options: TestDataOptions; test_data_set_id: string | null; test_case_ids: string[]; module_ids: string[]; module_membership: "snapshot" | "live"; parallel_enabled: boolean; parallel_count: number; expected_revision: number }>) =>
      request<{ updated: boolean; revision: number }>(`/test-suites/${id}`, { method: "PUT", body: JSON.stringify(input) }),
    assignTestCases: (id: string, test_case_ids: string[], expected_revision?: number, append = true) =>
      request<{ updated: boolean; assigned: number; revision: number }>(`/test-suites/${id}/assign-test-cases`, {
        method: "PUT",
        body: JSON.stringify({ test_case_ids, expected_revision, append })
      }),
    delete: (id: string) => request<{ deleted: boolean }>(`/test-suites/${id}`, { method: "DELETE" })
  },
testCases: {
    reviewSummary: (query: { project_id?: string; app_type_id?: string }, options?: { signal?: AbortSignal }) =>
      request<{ pending: number; overall_pending: number }>(`/test-cases/review-summary${toQueryString(query)}`, { signal: options?.signal }),
    metrics: (query?: import("./lib/testCaseCatalog").TestCaseCatalogFilters & { app_type_id?: string; project_id?: string }) =>
      request<import("./lib/testCaseCatalog").TestCaseCatalogMetrics>(`/test-cases/metrics${toQueryString(query)}`),
    list: (query?: { project_id?: string; suite_id?: string; requirement_id?: string; module_id?: string; unassigned_module?: boolean; status?: string; app_type_id?: string; page_size?: number; limit?: number; cursor?: string; projection?: "summary" | "detail" }, options?: { signal?: AbortSignal }) =>
      request<TestCase[]>(`/test-cases${toQueryString(query)}`, { signal: options?.signal }),
    listPage: (query?: import("./lib/testCaseCatalog").TestCasePickerFilters & { projection?: "summary" | "detail" | "picker" }, options?: { signal?: AbortSignal }) =>
      request<PagedResult<TestCase>>(`/test-cases${toQueryString({ ...query, include_page: true })}`, { signal: options?.signal }),
    listPicker: (query?: import("./lib/testCaseCatalog").TestCasePickerFilters, options?: { signal?: AbortSignal }) =>
      request<PagedResult<TestCase>>(`/test-cases${toQueryString({ page_size: 25, ...query, projection: "picker", include_page: true, include_total: false })}`, { signal: options?.signal }),
    resolveRequirementCases: (input: { app_type_id: string; requirement_ids: string[] }) =>
      request<TestCase[]>("/test-cases/resolve-requirements", { method: "POST", body: JSON.stringify(input) }),
    previewReproduction: (input: { project_id: string; test_case_ids: string[] }, options?: { signal?: AbortSignal }) =>
      request<{ steps_to_reproduce: string; expected_result: string }>("/test-cases/reproduction-preview", { method: "POST", body: JSON.stringify(input), signal: options?.signal }),
    get: (id: string, query?: { project_id?: string; include_execution?: boolean }, options?: { signal?: AbortSignal }) =>
      request<TestCase>(`/test-cases/${id}${toQueryString(query)}`, { signal: options?.signal }),
    getCreateReceipt: (requestId: string, appTypeId: string) =>
      request<{ receipt: { id: string; display_id?: string } | null }>(`/test-cases/create-receipts/${encodeURIComponent(requestId)}${toQueryString({ app_type_id: appTypeId })}`),
    create: ({ request_id, ...input }: { request_id?: string; ai_generation_source?: "interactive"; app_type_id?: string; source_issue_id?: string; suite_id?: string; suite_ids?: string[]; module_id?: string; title: string; description?: string; external_references?: string[]; labels?: string[]; parameter_values?: Record<string, string>; automated?: "yes" | "no"; automation_status?: "not_automated" | "ready" | "incomplete"; automation_case_type?: TestCase["automation_case_type"]; automation_start_url?: string | null; manual_test_case_id?: string | null; manual_test_case_ids?: string[]; execution_hooks?: TestCase["execution_hooks"]; authoring_mode?: "structured" | "gherkin"; test_case_type?: TestCase["test_case_type"]; gherkin_document?: string | null; test_data_set_ids?: string[]; test_data_options?: TestDataOptions; priority?: number; status?: string; requirement_id?: string; requirement_ids?: string[]; author_id?: string; reviewer_id?: string | null; review_status?: TestCase["review_status"]; ai_quality_score?: number | null; steps?: Array<{ step_order?: number; action?: string; expected_result?: string; step_type?: TestStep["step_type"]; automation_code?: string; api_request?: TestStep["api_request"]; group_id?: string; group_name?: string; group_kind?: "local" | "reusable"; reusable_group_id?: string }> }) =>
      request<{ id: string; display_id?: string; idempotent_replay?: boolean }>("/test-cases", { method: "POST", body: JSON.stringify(input), headers: request_id ? { "Idempotency-Key": request_id } : undefined }),
    previewImpact: (id: string, input: AiArtifactAssuranceInput) =>
      request<TestCaseImpactPreviewResponse>(`/test-cases/${id}/ai-impact-preview`, {
        method: "POST",
        body: JSON.stringify(input)
      }),
    previewCaseAuthoring: (input: {
      app_type_id: string;
      requirement_id?: string;
      authoring_mode?: "structured" | "gherkin";
      integration_id?: string;
      additional_context?: string;
      external_links?: string[];
      images?: AiDesignImageInput[];
      test_case?: {
        title?: string;
        description?: string;
        priority?:number;
        test_case_type?:string;
        authoring_mode?: "structured" | "gherkin";
        gherkin_document?: string | null;
        parameter_values?: Record<string, string>;
        steps?: Array<{
          step_order?: number;
          step_type?: TestStep["step_type"];
          action?: string | null;
          expected_result?: string | null;
        }>;
      };
    }, options?: CasePreviewOptions<AiCaseAuthoringPreviewResponse>) =>
      options?.requestId ? requestCasePreview<AiCaseAuthoringPreviewResponse>("authoring", input, { ...options, requestId: options.requestId }) : requestAiPreview<AiCaseAuthoringPreviewResponse>("/test-cases/ai-authoring-preview", {
        method: "POST",
        signal: options?.signal,
        body: JSON.stringify(input)
      }),
    rephraseStep: (input: {
      app_type_id: string;
      ai_feature?: "ai.case_authoring.step_rephrase" | "ai.automation.step_rephrase";
      requirement_id?: string;
      integration_id?: string;
      additional_context?: string;
      test_case?: {
        title?: string;
        description?: string;
        parameter_values?: Record<string, string>;
      };
      step: {
        step_order?: number;
        step_type?: TestStep["step_type"];
        action?: string | null;
        expected_result?: string | null;
      };
    }) =>
      request<AiStepRephraseResponse>("/test-cases/ai-step-rephrase", {
        method: "POST",
        body: JSON.stringify(input)
      }),
    previewDesignedCases: (input: { app_type_id: string; requirement_ids: string[]; integration_id?: string; max_cases?: number; authoring_mode?: "structured" | "gherkin"; additional_context?: string; external_links?: string[]; images?: AiDesignImageInput[] }, options?: CasePreviewOptions<AiDesignPreviewResponse>) =>
      options?.requestId ? requestCasePreview<AiDesignPreviewResponse>("design", input, { ...options, requestId: options.requestId }) : requestAiPreview<AiDesignPreviewResponse>("/test-cases/design-test-cases-preview", {
        method: "POST",
        signal: options?.signal,
        body: JSON.stringify(input)
      }),
    acceptDesignedCases: ({ request_id, ...input }: { request_id?: string; app_type_id: string; requirement_ids: string[]; status?: string; cases: Array<{ title: string; reference_attachment_ids?: string[]; description?: string | null; priority?: number; test_case_type?: string; requirement_ids?: string[]; authoring_mode?: "structured" | "gherkin"; gherkin_document?: string | null; parameter_values?: Record<string, string>; steps?: Array<{ step_order?: number; phase?: "precondition" | "action"; step_type?: TestStep["step_type"]; action?: string | null; expected_result?: string | null }> }> }) =>
      request<{ accepted: number; created: Array<{ id: string; title: string; step_count: number; requirement_ids: string[]; pending_reference_attachment_ids?:string[] }> }>("/test-cases/design-test-cases-accept", {
        method: "POST",
        body: JSON.stringify(input),
        headers: request_id ? { "Idempotency-Key": request_id } : undefined
      }),
    listGenerationJobs: (query: { app_type_id: string; status?: string }) =>
      request<AiTestCaseGenerationJob[]>(`/test-cases/ai-generation-jobs${toQueryString(query)}`),
    createGenerationJob: (input: {
      app_type_id: string;
      requirement_ids: string[];
      integration_id?: string;
      max_cases_per_requirement?: number;
      parallel_requirement_limit?: number;
      additional_context?: string;
      external_links?: string[];
      images?: AiDesignImageInput[];
      authoring_mode?: "structured" | "gherkin";
    }) =>
      requestAiPreview<{ id: string }>("/test-cases/ai-generation-jobs", {
        method: "POST",
        body: JSON.stringify(input)
      }),
    acceptGeneratedCase: (id: string) =>
      request<{ accepted: boolean }>(`/test-cases/${id}/accept-generated`, {
        method: "POST"
      }),
    rejectGeneratedCase: (id: string) =>
      request<{ deleted: boolean }>(`/test-cases/${id}/reject-generated`, {
        method: "DELETE"
      }),
    validateBulkImport: (input: TestCaseImportInput) => validateTestCaseImportPayloads(splitTestCaseImportInput(input)),
    bulkImport: async (input: TestCaseImportInput) => {
      const payloads = splitTestCaseImportInput(input);
      await validateTestCaseImportPayloads(payloads);

      const responses: BatchQueueResponse[] = [];
      for (const [index, payload] of payloads.entries()) {
        try {
          responses.push(await request<BatchQueueResponse>("/test-cases/import", { method: "POST", body: JSON.stringify(payload) }));
        } catch (error) {
          if (!responses.length) throw error;
          throw Object.assign(new Error(`${responses.length} batch process${responses.length === 1 ? "" : "es"} queued. Remaining batches could not be queued: ${error instanceof Error ? error.message : "request failed"}. Track accepted batches in TestOps: ${responses.map(response => response.transaction_id).join(", ")}`), {
            remaining_payloads: payloads.slice(index), queued_transaction_ids: responses.map(response => response.transaction_id)
          });
        }
      }
      return { ...responses[0], transaction_ids: responses.map(response => response.transaction_id),
        job_ids: responses.map(response => response.job_id).filter(Boolean) as string[], split_count: responses.length };

    },
    exportCases: (input: { app_type_id: string; test_case_ids?: string[] }) =>
      request<BatchQueueResponse>("/test-cases/export", {
        method: "POST",
        body: JSON.stringify(input)
      }),
    learningCache: (query?: { project_id?: string; app_type_id?: string; limit?: number; offset?: number }, options?: { signal?: AbortSignal }) =>
      request<AutomationLearningCacheEntry[]>(`/test-cases/automation/learning-cache${toQueryString(query)}`, { signal: options?.signal }),
    repositoryContext: (query?: { project_id?: string; app_type_id?: string; limit?: number }) =>
      request<ObjectRepositoryContext>(`/test-cases/automation/repository-context${toQueryString(query)}`),
    exportLearningCacheCsv: (query: { app_type_id: string }) =>
      requestBlob(`/test-cases/automation/learning-cache/export.csv${toQueryString(query)}`),
    importLearningCacheEntries: async (input: {
      app_type_id: string;
      import_source?: string;
      entries: ObjectRepositoryImportEntry[];
    }) =>
      request<ObjectRepositoryImportResult>("/test-cases/automation/learning-cache/import", {
        method: "POST",
        body: JSON.stringify(input)
      }),
    extractLearningCacheFields: (input: {
      app_type_id?: string;
      screen_name: string;
      page_url?: string;
      dom_structure?: string;
      screenshot_url?: string;
      business_meaning?: string;
      candidate_fields?: unknown[];
      integration_id?: string;
    }) =>
      request<{
        screen_summary?: string | null;
        intended_flows: string[];
        fields: Array<{
          name: string;
          tag: string;
          role: string;
          locator: string;
          locatorKind: string;
          dom: string;
          fallbackLocators: Array<{ locator: string; strategy: string; confidenceScore: number }>;
          description?: string | null;
          businessMeaning?: string | null;
          usageKeywords?: string[];
        }>;
        ai_used: boolean;
        fallback_used: boolean;
        fallback_reason?: string | null;
      }>("/test-cases/automation/learning-cache/extract-fields", {
        method: "POST",
        body: JSON.stringify(input)
      }),
    createLearningCacheEntry: (input: Partial<{
      project_id: string;
      app_type_id: string;
      page_url: string;
      page_key: string;
      locator_intent: string;
      locator: string;
      locator_kind: string;
      confidence: number;
      source: string;
      screen_name: string;
      object_name: string;
      object_role: string;
      target_criteria: string[];
      dom_structure: string;
      screenshot_url: string;
      fallback_strategy: string;
      screen_dom_compressed: string;
      screen_screenshot_url: string;
      metadata: Record<string, unknown>;
    }>) =>
      request<AutomationLearningCacheEntry>("/test-cases/automation/learning-cache", {
        method: "POST",
        body: JSON.stringify(input)
      }),
    updateLearningCacheEntry: (id: string, input: Partial<{
      page_url: string;
      page_key: string;
      locator_intent: string;
      locator: string;
      locator_kind: string;
      confidence: number;
      source: string;
      screen_name: string;
      object_name: string;
      object_role: string;
      target_criteria: string[];
      dom_structure: string;
      dom_path: string;
      screenshot_url: string;
      screenshot_path: string;
      fallback_strategy: string;
      platform: string;
      url_pattern_type: string;
      url_pattern_value: string;
      screen_fingerprint: string;
      accessibility_tree: string;
      fallback_locators: Array<Record<string, unknown>>;
      description: string;
      business_meaning: string;
      usage_keywords: string[];
      stability_score: number;
      last_validated_at: string;
      validation_history: Array<Record<string, unknown>>;
      ancestor_dom: string;
      ancestor_screenshot_url: string;
      element_screenshot_url: string;
      metadata: Record<string, unknown>;
    }>) =>
      request<AutomationLearningCacheEntry>(`/test-cases/automation/learning-cache/${id}`, {
        method: "PUT",
        body: JSON.stringify(input)
      }),
    improveLearningCacheEntry: (id: string, input?: { integration_id?: string; guidance?: string }) =>
      request<{
        entry: AutomationLearningCacheEntry;
        suggestion: { locator?: string; strategy?: string; confidence?: number; reason?: string };
        fallback_used: boolean;
        fallback_reason?: string | null;
        generation_mode?: "deterministic" | "llm";
        generated_at?: string;
        request_id?: string;
        requires_human_review?: boolean;
        provenance?: { provider?: string; model?: string | null; evidence?: string[]; confidence?: number };
      }>(`/test-cases/automation/learning-cache/${id}/ai-improve`, {
        method: "POST",
        body: JSON.stringify(input || {})
      }),
    applyLearningCacheImprovement: (id: string, input: { confirmed: true; locator: string; strategy: string; expected_locator: string; confidence?: number; request_id?: string }) =>
      request<{ entry: AutomationLearningCacheEntry; applied: boolean }>(`/test-cases/automation/learning-cache/${id}/ai-improve/apply`, {
        method: "PUT",
        body: JSON.stringify(input)
      }),
    learningCacheUsage: (id: string, options?: { signal?: AbortSignal }) =>
      request<Array<{ id: string; display_id?: string | null; title: string; automated?: "yes" | "no" | null }>>(`/test-cases/automation/learning-cache/${encodeURIComponent(id)}/usage`, options),
    learningCacheScreenUsage: (screenName: string, query: { app_type_id?: string; project_id?: string }) =>
      request<Array<{ id: string; display_id?: string | null; title: string; automated?: "yes" | "no" | null }>>(`/test-cases/automation/learning-cache/screens/${encodeURIComponent(screenName)}/usage${toQueryString(query)}`),
    deleteLearningCacheEntry: (id: string, confirmed = false) =>
      request<{ deleted: boolean; requires_confirmation: boolean; usage: Array<{ id: string; display_id?: string | null; title: string; automated?: "yes" | "no" | null }>; invalidated_cases: Array<{ id: string; title: string }> }>(`/test-cases/automation/learning-cache/${id}${toQueryString(confirmed ? { confirm: "true" } : undefined)}`, { method: "DELETE" }),
    deleteLearningCacheScreen: (screenName: string, query: { app_type_id?: string; project_id?: string; confirm?: string }) =>
      request<{ deleted: boolean; requires_confirmation: boolean; usage: Array<{ id: string; display_id?: string | null; title: string; automated?: "yes" | "no" | null }>; invalidated_cases: Array<{ id: string; title: string }> }>(`/test-cases/automation/learning-cache/screens/${encodeURIComponent(screenName)}${toQueryString(query)}`, { method: "DELETE" }),
    renameLearningCacheScreen: (screenName: string, input: { app_type_id?: string; project_id?: string; new_name: string }) =>
      request<{ renamed: boolean; screen_name: string; updated_fields: number; updated_step_references: number }>(`/test-cases/automation/learning-cache/screens/${encodeURIComponent(screenName)}`, {
        method: "PUT",
        body: JSON.stringify({ ...input, screen_name: input.new_name })
      }),
    automationParameterPlan: (id:string,input?:{test_suite_id?:string;test_environment_id?:string;test_configuration_id?:string;test_data_set_id?:string;parameter_values?:Record<string,string>}) =>
      request<{test_case_id:string;test_suite_id?:string|null;parameter_values:Record<string,string>;parameter_references:string[];private_parameter_references:string[];missing_parameter_references:string[];empty_parameter_references?:string[];deferred_parameter_references:string[];parameter_plan_key:string}>(`/test-cases/${encodeURIComponent(id)}/automation/parameter-plan`,{method:"POST",body:JSON.stringify(input||{})}),
    buildAutomation: async (id: string, input?: { browser_location?: "local" | "remote"; agent_context?: import("@hellotest/platform/frontend/src/types").AutomationAgentContextOptions; ai_feature?: "ai.automation.keyword_generation" | "ai.automation.review" | "ai.automation.gap_analysis" | "ai.execution.network_to_api_steps" | "ai.agentic.automation-engineer"; allow_browser_actions?: boolean; verification_mode?: "generate_only" | "verify" | "verify_repair"; verification_driver?: "native" | "playwright_test_cli"; browser_driver?: "mcp"; integration_id?: string; start_url?: string; additional_context?: string; test_suite_id?: string; test_environment_id?: string; test_configuration_id?: string; test_data_set_id?: string; parameter_values?: Record<string,string>; parameter_plan_key?: string; captured_actions?: unknown[]; captured_network?: unknown[] }) =>
      request<AutomationBuildResponse>(`/test-cases/${id}/automation/build`, {
        method: "POST",
        body: JSON.stringify(await preparePairedBrowserBuild({ ...input, test_case_id: id }, (path, payload) => request(path, { method: "POST", body: JSON.stringify(payload) })))
      }),
    automationBuildStatus: (transactionId: string,query?:{events_offset?:number;events_limit?:number}) =>
      request<WorkspaceTransaction & {events?: import("@hellotest/platform/frontend/src/types").WorkspaceTransactionEvent[];events_has_more?:boolean;events_next_offset?:number;events_total?:number}>(`/test-cases/automation/jobs/${encodeURIComponent(transactionId)}${toQueryString(query)}`),
    cancelAutomationBuild: (transactionId: string) =>
      request<{transaction_id:string;status:string;cancelled:boolean}>(`/test-cases/automation/jobs/${encodeURIComponent(transactionId)}/cancel`, { method: "POST", body: JSON.stringify({}) }),
    proposeAutomationSectionSource: (transactionId: string, input: AutomationSourceProposalInput, signal?: AbortSignal) =>
      request<AutomationSourceProposal>(`/test-cases/automation/jobs/${encodeURIComponent(transactionId)}/source-proposal`, { method: "POST", body: JSON.stringify(input), signal }, 180000),
    automationAgentActivity: (query:{app_type_id:string;test_case_id?:string}) =>
      request<(WorkspaceTransaction & {events?: import("@hellotest/platform/frontend/src/types").WorkspaceTransactionEvent[];events_has_more?:boolean;events_next_offset?:number;events_total?:number}) | null>(`/test-cases/automation/agent-activity${toQueryString(query)}`),
    automationAgentActivities: (query:{app_type_id:string;test_case_id?:string;limit?:number;cursor?:string}) =>
      request<{items:Array<Pick<WorkspaceTransaction,"id"|"project_id"|"app_type_id"|"status"|"description"|"created_at"> & {cancelled?:boolean}>;next_cursor:string|null}>(`/test-cases/automation/agent-activities${toQueryString(query)}`),
    automationAgentScreenshot: (transactionId:string,artifactId:string) =>
      request<{id:string;mime_type:string;data_url:string}>(`/test-cases/automation/jobs/${encodeURIComponent(transactionId)}/screenshots/${encodeURIComponent(artifactId)}`),
    automationAgentPreview: (transactionId:string,artifactId:string,signal?:AbortSignal) =>
      request<Record<string,unknown>>(`/test-cases/automation/jobs/${encodeURIComponent(transactionId)}/previews/${encodeURIComponent(artifactId)}`, {signal}),
    automationAgentEvidence: (transactionId:string,artifactId:string,signal?:AbortSignal) =>
      request<Record<string,unknown>>(`/test-cases/automation/jobs/${encodeURIComponent(transactionId)}/evidence/${encodeURIComponent(artifactId)}`, {signal}),
    automationAgentBuildData: (transactionId:string,artifactId:string,signal?:AbortSignal) =>
      request<Record<string,unknown>>(`/test-cases/automation/jobs/${encodeURIComponent(transactionId)}/build-data/${encodeURIComponent(artifactId)}`, {signal}),
    queueAutomationGenerator: async (id: string, input?: { browser_location?: "local" | "remote"; agent_context?: import("@hellotest/platform/frontend/src/types").AutomationAgentContextOptions; ai_feature?: "ai.automation.keyword_generation" | "ai.automation.review" | "ai.automation.gap_analysis" | "ai.execution.network_to_api_steps" | "ai.agentic.automation-engineer"; allow_browser_actions?: boolean; verification_mode?: "generate_only" | "verify" | "verify_repair"; verification_driver?: "native" | "playwright_test_cli"; browser_driver?: "mcp"; scheduled_at?: string; integration_id?: string; start_url?: string; additional_context?: string; test_suite_id?: string; test_environment_id?: string; test_configuration_id?: string; test_data_set_id?: string; parameter_values?: Record<string,string>; parameter_plan_key?: string; ai_requested?: boolean }) =>
      request<BatchQueueResponse>(`/test-cases/${id}/automation/generator-jobs`, {
        method: "POST",
        body: JSON.stringify(await preparePairedBrowserBuild({ ...input, test_case_id: id }, (path, payload) => request(path, { method: "POST", body: JSON.stringify(payload) })))
      }),
    buildAutomationBatch: async (input: { browser_location?: "local" | "remote"; ai_feature?: "ai.automation.keyword_generation" | "ai.automation.review" | "ai.automation.gap_analysis" | "ai.execution.network_to_api_steps" | "ai.agentic.automation-engineer"; agent_context?: import("@hellotest/platform/frontend/src/types").AutomationAgentContextOptions; allow_browser_actions?: boolean; verification_mode?: "generate_only" | "verify" | "verify_repair"; verification_driver?: "native" | "playwright_test_cli"; browser_driver?: "mcp"; scheduled_at?: string; app_type_id: string; test_case_ids?: string[]; integration_id?: string; start_url?: string; additional_context?: string; test_suite_id?: string; test_environment_id?: string; test_configuration_id?: string; test_data_set_id?: string; test_suite_ids_by_case?: Record<string,string|null>; parameter_values_by_case?: Record<string,Record<string,string>>; parameter_plan_keys_by_case?: Record<string,string>; failure_threshold?: number; ai_requested?: boolean }) =>
      request<BatchQueueResponse>("/test-cases/automation/build-batch", {
        method: "POST",
        body: JSON.stringify(await preparePairedBrowserBuild(input, (path, payload) => request(path, { method: "POST", body: JSON.stringify(payload) })))
      }),
    startRecorderSession: (id: string, input?: { start_url?: string; recorder_mode?: "local" | "remote"; recorder_target?: "web" | "mobile"; engine_base_url?: string; recorder_public_base_url?: string; reuse_existing?: boolean; test_suite_id?: string; test_environment_id?: string; test_configuration_id?: string; test_data_set_id?: string; target_step_id?: string }) =>
      input?.recorder_mode === "local" && input?.recorder_target !== "mobile"
        ? startPairedRecording(() => request(`/test-cases/${id}/automation/recorder-session`, { method: "POST", body: JSON.stringify({ ...input, local_transport: "paired-agent" }) }),
          prepared => request(`/test-cases/${id}/automation/recorder-session/${encodeURIComponent(prepared.transaction_id || "")}/start-rejected`, { method: "POST", body: JSON.stringify({ paired_recording_id: prepared.paired_recording_id }) }))
        : request<RecorderSessionResponse>(`/test-cases/${id}/automation/recorder-session`, { method: "POST", body: JSON.stringify(input || {}) }),
    finishRecorderSession: (id: string, sessionId: string, input?: { transaction_id?: string; integration_id?: string; additional_context?: string; recorder_mode?: "local" | "remote"; recorder_target?: "web" | "mobile"; engine_base_url?: string; test_environment_id?: string; test_configuration_id?: string; test_data_set_id?: string; target_step_id?: string; included_action_indices?: number[]; excluded_action_indices?: number[]; parameter_bindings?: Array<{ source_action_index: number; parameter_reference: string }>; case_data?: RecorderCaseDataPatch }) =>
      isPairedRecording(sessionId)
        ? finishPairedRecording(sessionId, capture => request<RecorderFinishResponse>(`/test-cases/${id}/automation/recorder-session/${sessionId}/finish`, { method: "POST", body: JSON.stringify({ ...input, ...capture }) }), { discard: input?.included_action_indices?.length === 0 })
        : request<RecorderFinishResponse>(`/test-cases/${id}/automation/recorder-session/${sessionId}/finish`, { method: "POST", body: JSON.stringify(input || {}) }),
    update: (id: string, input: Partial<{ app_type_id: string; suite_id: string; suite_ids: string[]; title: string; description: string; external_references: string[]; labels: string[]; parameter_values: Record<string, string>; automated: "yes" | "no"; automation_status: "not_automated" | "ready" | "incomplete"; automation_case_type: TestCase["automation_case_type"]; manual_test_case_id: string | null; manual_test_case_ids: string[]; execution_hooks: TestCase["execution_hooks"]; authoring_mode: "structured" | "gherkin"; test_case_type: TestCase["test_case_type"]; gherkin_document: string | null; test_data_set_ids: string[]; test_data_options: TestDataOptions; priority: number; status: string; requirement_id: string; requirement_ids: string[]; author_id: string; reviewer_id: string | null; review_status: TestCase["review_status"]; review_history: TestCase["review_history"]; ai_quality_score: number | null; expected_revision: number; steps: Array<{ id?: string; test_case_id?: string; step_order?: number; action?: string | null; expected_result?: string | null; step_type?: TestStep["step_type"]; automation_code?: string | null; api_request?: TestStep["api_request"]; group_id?: string | null; group_name?: string | null; group_kind?: "local" | "reusable" | null; reusable_group_id?: string | null }> }>) =>
      request<{ updated: boolean; revision: number }>(`/test-cases/${id}`, { method: "PUT", body: JSON.stringify(input) }),
    review: (id: string, input: { review_status: "accepted" | "changes_requested"; comment?: string; expected_updated_at?: string; expected_revision?: number }) =>
      request<{ updated: boolean; review: NonNullable<TestCase["review_history"]>[number] }>(`/test-cases/${id}/review`, {
        method: "POST",
        body: JSON.stringify(input)
      }),
    listVersions: (id: string) =>
      request<{ current_revision: number; retained_limit: number; versions: TestCaseVersionSummary[] }>(`/test-cases/${id}/versions`),
    getVersion: (id: string, revision: number) =>
      request<TestCaseVersionSnapshot>(`/test-cases/${id}/versions/${revision}`),
    restoreVersion: (id: string, revision: number, expectedRevision?: number) =>
      request<{ restored: boolean; restored_from_revision: number; revision: number }>(`/test-cases/${id}/versions/${revision}/restore`, {
        method: "POST",
        body: JSON.stringify({ expected_revision: expectedRevision })
      }),
    deleteAutomationCases: (input: {project_id:string;app_type_id:string;test_case_ids:string[]}) =>
      request<{deleted:true;deleted_count:number;deleted_ids:string[];unlinked_manual_case_ids:string[];retained_run_count:number;retained_result_count:number;operation_id:string;idempotent_replay?:boolean}>("/test-cases/automation/bulk-delete",{method:"POST",body:JSON.stringify(input)}),
    delete: (id: string) => request<{ deleted: boolean }>(`/test-cases/${id}`, { method: "DELETE" })
  },
suiteTestCases: {
    list: (query?: { suite_id?: string; test_case_id?: string }) =>
      request<Array<{ suite_id: string; test_case_id: string; sort_order: number }>>(`/suite-test-cases${toQueryString(query)}`),
    reorder: (suite_id: string, test_case_ids: string[], expected_revision?: number) =>
      request<{ reordered: boolean; revision: number }>(`/suite-test-cases/reorder`, {
        method: "PUT",
        body: JSON.stringify({ suite_id, test_case_ids, expected_revision })
      })
  },
testSteps: {
    list: (query?: { test_case_id?: string; test_case_ids?: string }, options?: { signal?: AbortSignal }) =>
      request<TestStep[]>(`/test-steps${toQueryString(query)}`, { signal: options?.signal }),
    runApiRequest: (input: { api_request: TestStep["api_request"] }) =>
      request<ApiRequestPreview>("/test-steps/run-api-request", {
        method: "POST",
        body: JSON.stringify(input)
      }),
    create: (input: { test_case_id: string; step_order: number; action?: string; expected_result?: string; step_type?: TestStep["step_type"]; automation_code?: string; api_request?: TestStep["api_request"]; group_id?: string; group_name?: string; group_kind?: "local" | "reusable"; reusable_group_id?: string }) =>
      request<{ id: string; automation_status?: TestCase["automation_status"]; case_revision?: number }>("/test-steps", { method: "POST", body: JSON.stringify(input) }),
    createMany: (input: {
      test_case_id: string;
      insertion_index: number;
      steps: Array<{ action?: string; expected_result?: string; step_type?: TestStep["step_type"]; automation_code?: string; api_request?: TestStep["api_request"]; group_id?: string; group_name?: string; group_kind?: "local" | "reusable"; reusable_group_id?: string }>;
    }) => request<{ ids: string[]; created: number; automation_status?: TestCase["automation_status"]; case_revision?: number }>("/test-steps/bulk", { method: "POST", body: JSON.stringify(input) }),
    deleteMany: (input: { test_case_id: string; step_ids: string[] }) =>
      request<{ deleted: number; automation_status?: TestCase["automation_status"]; case_revision?: number }>("/test-steps/bulk-delete", { method: "POST", body: JSON.stringify(input) }),
    update: (id: string, input: Partial<{ test_case_id: string; step_order: number; action: string; expected_result: string; step_type: TestStep["step_type"] | null; automation_code: string; api_request: TestStep["api_request"]; group_id: string | null; group_name: string | null; group_kind: "local" | "reusable" | null; reusable_group_id: string | null }>) =>
      request<{ updated: boolean; saved_step?: TestStep; automation_status?: TestCase["automation_status"]; case_revision?: number }>(`/test-steps/${id}`, { method: "PUT", body: JSON.stringify(input) }),
    reorder: (test_case_id: string, step_ids: string[]) =>
      request<{ reordered: boolean }>(`/test-steps/reorder`, {
        method: "PUT",
        body: JSON.stringify({ test_case_id, step_ids })
      }),
    duplicate: (input: { test_case_id: string; source_test_case_id?: string; as_standalone?: boolean; step_ids: string[]; insert_after_step_id?: string }) =>
      request<{ duplicated: boolean; automation_status?: TestCase["automation_status"]; case_revision?: number }>("/test-steps/duplicate", {
        method: "POST",
        body: JSON.stringify(input)
      }),
    group: (input: { test_case_id: string; step_ids: string[]; name: string; kind?: "local" | "reusable"; group_id?: string; reusable_group_id?: string; create_shared_group?: boolean }) =>
      request<{ grouped: boolean; group_id: string }>("/test-steps/group", {
        method: "POST",
        body: JSON.stringify(input)
      }),
    ungroup: (input: { test_case_id: string; group_id: string }) =>
      request<{ updated: boolean }>("/test-steps/ungroup", {
        method: "POST",
        body: JSON.stringify(input)
      }),
    insertSharedGroup: (input: { test_case_id: string; shared_step_group_id: string; insert_after_step_id?: string }) =>
      request<{ inserted: boolean; automation_status?: TestCase["automation_status"]; case_revision?: number }>("/test-steps/insert-shared-group", {
        method: "POST",
        body: JSON.stringify(input)
      }),
    delete: (id: string) => request<{ deleted: boolean; automation_status?: TestCase["automation_status"]; case_revision?: number }>(`/test-steps/${id}`, { method: "DELETE" })
  },
sharedStepGroups: {
    metrics: (query: { app_type_id: string }, options?: { signal?: AbortSignal }) =>
      request<SharedStepMetrics>(`/shared-step-groups/metrics${toQueryString(query)}`, { signal: options?.signal }),
    list: (query?: { app_type_id?: string; project_id?: string }, options?: { signal?: AbortSignal }) =>
      request<SharedStepGroup[]>(`/shared-step-groups${toQueryString(query)}`, { signal: options?.signal }),
    get: (id: string) =>
      request<SharedStepGroup>(`/shared-step-groups/${id}`),
    create: (input: { app_type_id: string; name: string; description?: string; authoring_mode?: "structured" | "gherkin"; gherkin_document?: string; parameter_values?: Record<string, string>; test_data_set_id?: string | null; test_data_row_index?: number; steps?: Array<{ step_order?: number; action?: string; expected_result?: string; step_type?: TestStep["step_type"]; automation_code?: string; api_request?: TestStep["api_request"] }> }) =>
      request<{ id: string }>("/shared-step-groups", { method: "POST", body: JSON.stringify(input) }),
    update: (id: string, input: Partial<{ app_type_id: string; name: string; description: string; authoring_mode: "structured" | "gherkin"; gherkin_document: string; parameter_values: Record<string, string>; test_data_set_id: string | null; test_data_row_index: number; steps: Array<{ step_order?: number; action?: string; expected_result?: string; step_type?: TestStep["step_type"]; automation_code?: string; api_request?: TestStep["api_request"] }> }>) =>
      request<SharedStepGroup>(`/shared-step-groups/${id}`, { method: "PUT", body: JSON.stringify(input) }),
    delete: (id: string) => request<{ deleted: boolean }>(`/shared-step-groups/${id}`, { method: "DELETE" })
  },
testEnvironments: {
    list: (query?: { project_id?: string; app_type_id?: string }) =>
      request<TestEnvironment[]>(`/test-environments${toQueryString(query)}`),
    create: (input: { project_id: string; app_type_id?: string; name: string; description?: string; base_url?: string; variables?: KeyValueEntry[] }) =>
      request<{ id: string }>("/test-environments", { method: "POST", body: JSON.stringify(input) }),
    update: (id: string, input: Partial<{ project_id: string; app_type_id: string; name: string; description: string; base_url: string; variables: KeyValueEntry[] }>) =>
      request<TestEnvironment>(`/test-environments/${id}`, { method: "PUT", body: JSON.stringify(input) }),
    delete: (id: string) => request<{ deleted: boolean }>(`/test-environments/${id}`, { method: "DELETE" })
  },
testConfigurations: {
    list: (query?: { project_id?: string; app_type_id?: string }) =>
      request<TestConfiguration[]>(`/test-configurations${toQueryString(query)}`),
    create: (input: { project_id: string; app_type_id?: string; name: string; description?: string; browser?: string; mobile_os?: string; platform_version?: string; targets?: TestConfiguration["targets"]; variables?: KeyValueEntry[] }) =>
      request<{ id: string }>("/test-configurations", { method: "POST", body: JSON.stringify(input) }),
    update: (id: string, input: Partial<{ project_id: string; app_type_id: string; name: string; description: string; browser: string; mobile_os: string; platform_version: string; targets: TestConfiguration["targets"]; variables: KeyValueEntry[] }>) =>
      request<TestConfiguration>(`/test-configurations/${id}`, { method: "PUT", body: JSON.stringify(input) }),
    delete: (id: string) => request<{ deleted: boolean }>(`/test-configurations/${id}`, { method: "DELETE" })
  },
testDataSets: {
    list: (query?: { project_id?: string; app_type_id?: string }, options?: { signal?: AbortSignal }) =>
      request<TestDataSet[]>(`/test-data-sets${toQueryString(query)}`, { signal: options?.signal }),
    create: (input: { project_id: string; app_type_id?: string; name: string; description?: string; mode: TestDataSetMode; columns?: string[]; rows?: Array<Record<string, string>> }) =>
      request<{ id: string }>("/test-data-sets", { method: "POST", body: JSON.stringify(input) }),
    update: (id: string, input: Partial<{ project_id: string; app_type_id: string; name: string; description: string; mode: TestDataSetMode; columns: string[]; rows: Array<Record<string, string>> }>) =>
      request<TestDataSet>(`/test-data-sets/${id}`, { method: "PUT", body: JSON.stringify(input) }),
    previewAiData: (input: { project_id: string; app_type_id?: string; prompt: string; field_context?: string; sample_count?: number; single_value?: boolean; prompt_instruction?: string; integration_id?: string; additional_context?: string }) =>
      request<AiTestDataGenerationPreviewResponse>("/test-data-sets/ai-generate-preview", { method: "POST", body: JSON.stringify(input) }),
    delete: (id: string) => request<{ deleted: boolean }>(`/test-data-sets/${id}`, { method: "DELETE" })
  },
executions: {
    planRevisions: (input: { project_id: string; app_type_id: string; test_case_ids: string[]; execution_mode: "local" | "remote" }, signal?: AbortSignal) =>
      request<{ case_revisions: Array<{ test_case_id: string; revision: number; content_hash: string }> }>("/executions/plan-revisions", { method: "POST", body: JSON.stringify(input), signal }),
    parameterPlan: (input: { suite_context_id?: string; data_scope?: "suite" | "run"; parameter_values?: Record<string, string>; project_id: string; app_type_id: string; execution_id?: string; suite_ids?: string[]; test_case_ids?: string[]; test_environment_id?: string; test_configuration_id?: string; test_data_options?: TestDataOptions; test_data_set_id?: string }) =>
      request<{ shared_group_kinds?: Array<"steps" | "sections">; expected_instance_count: number; case_count: number; suite_count: number; suite_ids: string[]; data_set_validation?: import("@hellotest/platform/frontend/src/types").DataSetValidation | null; parameter_bindings?: Array<{ name: string; source: string }>; parameters: Array<{ name: string; token: string; scope: "t" | "s" | "r"; case_count: number }> }>("/executions/parameter-plan", { method: "POST", body: JSON.stringify(input) }),
    list: (query?: { project_id?: string; app_type_id?: string; status?: string; test_case_id?: string; page_size?: number }, options?: { signal?: AbortSignal }) =>
      request<Execution[]>(`/executions${toQueryString(query)}`, { signal: options?.signal }),
    history: (query: { project_id: string; app_type_id?: string; requirement_id?: string; test_case_id?: string; page_size?: number }, options?: { signal?: AbortSignal }) =>
      request<import("@hellotest/platform/frontend/src/types").TraceabilityRunHistoryItem[]>(`/executions/history${toQueryString(query)}`, { signal: options?.signal }),
    get: (id: string) =>
      request<Execution>(`/executions/${id}`),
    previewFailureClusters: (id: string, input: { project_id: string; scope?: string; integration_id?: string }) =>
      request<ExecutionFailureClusterPreviewResponse>(`/executions/${id}/ai-failure-clusters`, {
        method: "POST",
        body: JSON.stringify(input)
      }, 70000),
    previewSmartPlan: (input: { images?: AiDesignImageInput[]; project_id: string; app_type_id: string; integration_id?: string; release?: string; sprint?: string; release_id?: string; iteration_id?: string; build?: string; scope_description?: string; additional_context?: string; prompt_guidance?: string; impacted_requirement_ids?: string[]; test_environment_id?: string; test_configuration_id?: string; test_data_options?: TestDataOptions; test_data_set_id?: string }) =>
      request<SmartExecutionPreviewResponse>("/executions/smart-plan-preview", { method: "POST", body: JSON.stringify(input) }),
    create: async (input: { suite_context_id?: string; expected_case_revisions?: Array<{ test_case_id: string; revision: number; content_hash: string }>; project_id: string; app_type_id?: string; suite_ids?: string[]; test_case_ids?: string[]; test_environment_id?: string; test_configuration_id?: string; test_data_options?: TestDataOptions; test_data_set_id?: string; execution_hooks?: Array<Record<string, unknown>>; parallel_enabled?: boolean; parallel_count?: number; execution_mode?: "manual" | "remote" | "local"; engine_base_url?: string; assigned_to?: string; assigned_to_ids?: string[]; release?: string; sprint?: string; release_id?: string; iteration_id?: string; build?: string; name?: string; start_date?: string; end_date?: string; scope_source?: "smart-run"; smart_plan?: { acceptance_token: string; request_id: string; input_fingerprint: string; selected_test_case_ids: string[] }; created_by: string }, options?: { idempotencyKey?: string }): Promise<{ id: string; transaction_id?: string; audit_status?: "completed" | "acceptance-recorded"; started?: boolean; dispatch_notice?: string }> =>
      (input.execution_mode === "local" ? startPairedLocalExecution("/executions/local-run", input, (path, payload) => request(path, { method: "POST", body: JSON.stringify(payload) }), resolveServiceBase("/executions/local-run", API_BASE_URL)) : request<{ id: string; transaction_id?: string; audit_status?: "completed" | "acceptance-recorded"; started?: boolean; dispatch_notice?: string }>("/executions", { method: "POST", body: JSON.stringify(input), ...(options?.idempotencyKey ? { headers: { "Idempotency-Key": options.idempotencyKey } } : {}) })),
    createLocalRun: (input: { suite_context_id?: string; expected_case_revisions?: Array<{ test_case_id: string; revision: number; content_hash: string }>; project_id: string; app_type_id: string; test_case_ids: string[]; test_environment_id?: string; test_configuration_id?: string; test_data_options?: TestDataOptions; test_data_set_id?: string; execution_hooks?: Array<Record<string, unknown>>; assigned_to?: string; assigned_to_ids?: string[]; release?: string; sprint?: string; release_id?: string; iteration_id?: string; build?: string; name?: string; start_date?: string; end_date?: string; created_by: string; engine_base_url?: string }) =>
      startPairedLocalExecution("/executions/local-run", input, (path, payload) => request(path, { method: "POST", body: JSON.stringify(payload) }), resolveServiceBase("/executions/local-run", API_BASE_URL)),
    update: (id: string, input: { name?: string; start_date?: string | null; end_date?: string | null; suite_ids?: string[]; test_case_ids?: string[]; test_environment_id?: string | null; test_configuration_id?: string | null; test_data_options?: TestDataOptions; test_data_set_id?: string | null; execution_mode?: "manual" | "remote" | "local"; parallel_enabled?: boolean; parallel_count?: number; assigned_to?: string; assigned_to_ids?: string[]; release?: string; sprint?: string; release_id?: string; iteration_id?: string; build?: string; expected_revision?: number }) =>
      request<{ updated: boolean; revision: number }>(`/executions/${id}`, { method: "PUT", body: JSON.stringify(input) }),
    runApiStep: (executionId: string, testCaseId: string, stepId: string, input?: { data_set_iteration_index?: number }) =>
      request<{
        execution_id: string;
        test_case_id: string;
        step_id: string;
        step_status: "passed" | "failed" | null;
        case_status: ExecutionResult["status"];
        execution_status: Execution["status"];
        note: string;
        detail: import("./lib/executionLogs").ExecutionStepApiDetail | null;
        captures?: Record<string, string>;
        execution_result_id: string;
        queued_for_engine?: boolean;
        job_id?: string;
        engine_run_id?: string;
        transaction_id?: string;
        active_web_engine?: "playwright" | "selenium" | string;
        live_view_url?: string | null;
      }>(`/executions/${executionId}/cases/${testCaseId}/steps/${stepId}/run`, {
        method: "POST",
        body: JSON.stringify(input || {})
      }),
    analyzeCase: (executionId: string, testCaseId: string, input?: { instruction?: string; interaction_mode?: "chat" | "agent" }) =>
      request<{ recorded: boolean; execution_result_id?: string; analysis?: ExecutionAiAnalysis }>(
        `/executions/${executionId}/cases/${testCaseId}/ai-analysis`,
        { method: "POST", body: JSON.stringify(input || {}) }
      ),
    updateCaseAssignment: (executionId: string, testCaseId: string, input: { assigned_to?: string; expected_revision?: number }) =>
      request<{ updated: boolean; revision: number }>(`/executions/${executionId}/cases/${testCaseId}/assignment`, { method: "PUT", body: JSON.stringify(input) }),
    updateScopeAssignment: (executionId: string, level: "suites" | "modules" | "cases", scopeId: string, input: { assigned_to_ids?: string[]; assigned_to?: string; expected_revision?: number }) =>
      request<{ updated: boolean; revision: number }>(`/executions/${executionId}/${level}/${scopeId}/assignment`, { method: "PUT", body: JSON.stringify(input) }),
    rerun: (id: string, input: { failed_only?: boolean; created_by: string; name?: string }) =>
      request<{ id: string }>(`/executions/${id}/rerun`, { method: "POST", body: JSON.stringify(input) }),
    start: (id: string, input?: { execution_mode?: "local" | "remote"; engine_base_url?: string; expected_revision?: number }) =>
      (input?.execution_mode === "local" ? startPairedLocalExecution(`/executions/${id}/local-dispatch`, input, (path, payload) => request(path, { method: "POST", body: JSON.stringify(payload) }), resolveServiceBase("/executions/local-run", API_BASE_URL)) : request<ExecutionStartResponse>(`/executions/${id}/start`, { method: "POST", body: JSON.stringify(input || {}) })),
    downloadReportHtml: (id: string) => requestBlob(`/executions/${id}/report.html`),
    downloadReportPdf: (id: string) => requestBlob(`/executions/${id}/report.pdf`),
    downloadCaseReportPdf: (executionId: string, testCaseId: string) =>
      requestBlob(`/executions/${executionId}/cases/${testCaseId}/report.pdf`),
    shareReport: (id: string, input: { recipients: string[] }) =>
      request<{ sent: boolean; recipients: number }>(`/executions/${id}/share-report`, {
        method: "POST",
        body: JSON.stringify(input)
      }),
    shareCaseReport: (executionId: string, testCaseId: string, input: { recipients: string[] }) =>
      request<{ sent: boolean; recipients: number }>(`/executions/${executionId}/cases/${testCaseId}/share-report`, {
        method: "POST",
        body: JSON.stringify(input)
      }),
    complete: async (id: string, input: { status: "completed" | "failed" | "blocked" | "partially_completed" | "aborted"; expected_revision?: number }) =>
      {
        const result = await request<{ completed: boolean; revision: number; status: Execution["status"]; counts?: { passed: number; failed: number; blocked: number; running: number; paused?: number; skipped?: number; aborted?: number; not_run: number; total: number } }>(`/executions/${id}/complete`, { method: "POST", body: JSON.stringify(input) });
        if (input.status === "aborted") {
          let paired = false;
          try { paired = sessionStorage.getItem("hellotest.paired-local-execution:" + id) === "1"; } catch { /* The agent also polls persisted cancellation. */ }
          if (paired) void cancelPairedLocalRun(id).catch(() => undefined);
        }
        return result;
      },
    delete: (id: string) => request<{ deleted: boolean }>(`/executions/${id}`, { method: "DELETE" })
  },
executionSchedules: {
    list: (query?: { project_id?: string; app_type_id?: string; is_active?: boolean }) =>
      request<ExecutionSchedule[]>(`/execution-schedules${toQueryString(query)}`),
    get: (id: string) =>
      request<ExecutionSchedule>(`/execution-schedules/${id}`),
    create: (input: { project_id: string; app_type_id?: string; name?: string; cadence?: string; next_run_at?: string; suite_ids?: string[]; test_case_ids?: string[]; test_environment_id?: string; test_configuration_id?: string; test_data_options?: TestDataOptions; test_data_set_id?: string; release?: string; sprint?: string; build?: string; assigned_to?: string; assigned_to_ids?: string[]; created_by: string }) =>
      request<{ id: string }>("/execution-schedules", { method: "POST", body: JSON.stringify(input) }),
    update: (id: string, input: { project_id?: string; app_type_id?: string; name?: string; cadence?: string; next_run_at?: string; suite_ids?: string[]; test_case_ids?: string[]; test_environment_id?: string; test_configuration_id?: string; test_data_options?: TestDataOptions; test_data_set_id?: string; release?: string; sprint?: string; build?: string; assigned_to?: string; assigned_to_ids?: string[] }) =>
      request<ExecutionSchedule>(`/execution-schedules/${id}`, { method: "PUT", body: JSON.stringify(input) }),
    run: (id: string) =>
      request<{ id: string }>(`/execution-schedules/${id}/run`, { method: "POST" }),
    delete: (id: string) => request<{ deleted: boolean }>(`/execution-schedules/${id}`, { method: "DELETE" })
  },
executionResults: {
    get: (id: string) => request<ExecutionResult>(`/execution-results/${encodeURIComponent(id)}`),
    ensure: (input: ExecutionCaseIdentity) => request<ExecutionResult>("/execution-results/ensure", { method: "POST", body: JSON.stringify(input) }),
    transition: (input: ExecutionCaseIdentity & { action: ExecutionCaseLifecycleAction; expected_revision?: number; expected_result_id?: string }) =>
      request<ExecutionResult>("/execution-results/lifecycle", { method: "POST", body: JSON.stringify(input) }),
    list: (query?: { project_id?: string; execution_id?: string; test_case_id?: string; suite_id?: string; app_type_id?: string; run_limit?: number; limit?: number; projection?: "summary" | "detail" }, options?: { signal?: AbortSignal }) =>
      request<Array<ExecutionResult & { execution_status?: Execution["status"] }>>(`/execution-results${toQueryString(query)}`, { signal: options?.signal }),
    releaseReadiness: (query: { project_id: string; release?: string; sprint?: string; release_id?: string; iteration_id?: string; run_limit?: number; result_limit?: number }) =>
      request<ReleaseReadinessExecutionEvidence>(`/execution-results/release-readiness${toQueryString(query)}`),
    create: (input: { execution_id: string; test_case_id: string; app_type_id: string; status: ExecutionResult["status"]; duration_ms?: number; error?: string; logs?: string; test_data_set_id?: string; test_data_set_name?: string; data_set_iteration_index?: number; data_set_iteration_key?: string; data_set_row_snapshot?: Record<string, string>; external_references?: string[]; defects?: string[]; executed_by?: string }) =>
      request<{ id: string; revision: number }>("/execution-results", { method: "POST", body: JSON.stringify(input) }),
    update: (id: string, input: Partial<{ status: ExecutionResult["status"]; duration_ms: number; error: string; logs: string; external_references: string[]; defects: string[]; expected_revision: number }>) =>
      request<{ updated: boolean; revision: number; case_defects: string[]; defects: string[] }>(`/execution-results/${id}`, { method: "PUT", body: JSON.stringify(input) }),
    linkStepDefects: (id: string, input: { step_id: string; defect_ids: string[]; expected_revision?: number }) =>
      request<{ updated: boolean; revision: number; defects: string[]; step_defects: Record<string, string[]> }>(`/execution-results/${id}/defect-links`, { method: "PUT", body: JSON.stringify(input) }),
    delete: (id: string) => request<{ deleted: boolean }>(`/execution-results/${id}`, { method: "DELETE" })
  }
};
