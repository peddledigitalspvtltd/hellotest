import { buildAutomationGherkin } from "@hellotest/automation/frontend/lib/automationGherkin";
import { AutomationSourceSections, automationSectionSource } from "@hellotest/automation/frontend/components/AutomationSourceSections";
import { SharedAutomationSectionsEditor, type SharedAutomationSectionChange } from "@hellotest/automation/frontend/components/SharedAutomationSectionsEditor";
import { GherkinEditor } from "../components/GherkinEditor";
import { collectRepositoryPages } from "@hellotest/automation/frontend/lib/repositoryEntries";
import { downloadParameterCsvTemplate } from "../lib/executionParameterContext";
import { Fragment, FormEvent, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "@hellotest/platform/frontend/src/auth/AuthContext";
import { AddIcon, CopyIcon, CollapseExpandIcon, LayersIcon, OpenIcon, SelectionToggleIcon, SparkIcon, TrashIcon } from "@hellotest/platform/frontend/src/platform/components/AppIcons";
import { CatalogActionMenu } from "@hellotest/platform/frontend/src/shared/components/CatalogActionMenu";
import { CatalogSelectionControls } from "@hellotest/platform/frontend/src/shared/components/CatalogSelectionControls";
import { CatalogSearchFilter } from "@hellotest/platform/frontend/src/shared/components/CatalogSearchFilter";
import { CatalogViewToggle } from "@hellotest/platform/frontend/src/shared/components/CatalogViewToggle";
import { AuthoringDataSetPanel } from "@hellotest/platform/frontend/src/platform/components/AuthoringDataSetPanel";
import { TestDataSetPickerDialog } from "../components/TestDataSetPickerDialog";
import { DataTable, type DataTableColumn } from "@hellotest/platform/frontend/src/shared/components/DataTable";
import { DisplayIdBadge } from "@hellotest/platform/frontend/src/shared/components/DisplayIdBadge";
import { EntityIdBadge } from "@hellotest/platform/frontend/src/shared/components/EntityIdBadge";
import { FormField } from "@hellotest/platform/frontend/src/shared/components/FormField";
import { InfoTooltip } from "@hellotest/platform/frontend/src/shared/components/InfoTooltip";
import { LinkedTestCaseModal } from "../components/LinkedTestCaseModal";
import { QualityMetricStrip } from "@hellotest/dashboard/frontend/components/QualityMetricStrip";
import { sharedStepMetricCards } from "../lib/sharedStepMetrics";
import { PageHeader } from "@hellotest/platform/frontend/src/shared/components/PageHeader";
import { Panel } from "@hellotest/platform/frontend/src/shared/components/Panel";
import { RichTextContent, RichTextEditor, richTextToPlainText } from "@hellotest/platform/frontend/src/platform/components/RichTextEditor";
import { SharedStepGherkinEditor } from "../components/SharedStepGherkinEditor";
import { StepParameterDialog } from "../components/StepParameterDialog";
import { StepParameterizedText } from "../components/StepParameterizedText";
import {
  StepAutomationDialog,
  StandardStepIcon,
  StepTypePickerButton
} from "@hellotest/automation/frontend/components/StepAutomationEditor";
import { SharedStepsIcon as SharedStepsIconGraphic } from "../components/SharedStepsIcon";
import { StatusBadge } from "@hellotest/platform/frontend/src/shared/components/StatusBadge";
import { TileCardLinkIcon, TileCardMetric, TileCardProgress } from "@hellotest/platform/frontend/src/shared/components/TileCardPrimitives";
import { TileBrowserPane } from "@hellotest/platform/frontend/src/shared/components/TileBrowserPane";
import { TileCardSkeletonGrid } from "@hellotest/platform/frontend/src/shared/components/TileCardSkeletonGrid";
import { ToastMessage } from "@hellotest/platform/frontend/src/shared/components/ToastMessage";
import { VisualTestBuilder } from "@hellotest/automation/frontend/components/VisualTestBuilder";
import { WorkspaceBackButton, WorkspaceMasterDetail } from "@hellotest/platform/frontend/src/platform/components/WorkspaceMasterDetail";
import { useDeleteConfirmation } from "@hellotest/platform/frontend/src/shared/components/DeleteConfirmationDialog";
import { useCurrentAppType, useCurrentProject } from "@hellotest/platform/frontend/src/platform/hooks/useCurrentProject";
import { useCapabilityAccess } from "@hellotest/platform/frontend/src/platform/hooks/useCapabilityAccess";
import { useDomainMetadata } from "@hellotest/platform/frontend/src/platform/hooks/useDomainMetadata";
import { useWorkspaceResource } from "@hellotest/platform/frontend/src/platform/hooks/useWorkspaceData";
import { api } from "@hellotest/platform/frontend/src/lib/api";
import { formatAuditTimestamp, resolveAuditUserLabel } from "@hellotest/platform/frontend/src/shared/lib/auditDisplay";
import { asArray } from "@hellotest/platform/frontend/src/shared/lib/collectionGuards";
import { readDefaultCatalogViewMode } from "@hellotest/platform/frontend/src/shared/lib/viewPreferences";
import { composeSharedStepGherkin, mergeGherkinStepMetadata, normalizeGherkinParameterReferences, parseSharedStepGherkin, sharedStepGherkinToStructuredSteps, structuredStepsToSharedGherkin, syncSharedStepGherkin } from "../lib/gherkin";
import { removeSharedStepGroupFromCache, upsertSharedStepGroupInCache } from "../lib/sharedStepGroupCache";
import { findByRoutableId, getRoutableId } from "@hellotest/platform/frontend/src/shared/lib/urlSelection";
import {
  normalizeStepType
} from "@hellotest/automation/frontend/lib/stepAutomation";
import { buildDataSetParameterValues, collectSensitiveDataSetParameterNames, collectStepParameters, excludeSensitiveStepParameterValues, filterStepParameterValues, normalizeStepParameterValues, type StepParameterDefinition } from "@hellotest/platform/frontend/src/shared/lib/stepParameters";
import { isPrivateParameterName } from "@hellotest/platform/frontend/src/shared/lib/parameterPrivacy";
import { buildDataSetPayload, buildEmptyDataSetDraft, DataSetForm, ResourceModalShell, type DataSetDraft } from "./TestEnvironmentPage";
import type { AutomationLearningCacheEntry, SharedStepGroup, TestCase, TestDataSet, TestStep, User } from "@hellotest/platform/frontend/src/types";

type SharedGroupDraftStep = {
  id: string;
  action: string;
  expected_result: string;
  step_type: SharedStepGroup["steps"][number]["step_type"];
  automation_code: string;
  api_request: SharedStepGroup["steps"][number]["api_request"];
};

type CopiedSharedGroupStep = SharedGroupDraftStep;

type SharedGroupDraft = {
  name: string;
  description: string;
  authoring_mode: "structured" | "gherkin";
  gherkin_document: string;
  test_data_set_id: string | null;
  test_data_row_index: number;
  steps: SharedGroupDraftStep[];
};

type SharedGroupStepInput = Pick<SharedGroupDraftStep, "action" | "expected_result" | "step_type" | "automation_code" | "api_request">;

const sharedSectionInput = (input: SharedAutomationSectionChange): SharedGroupStepInput => ({
  action: input.action || "",
  expected_result: input.expected_result || "",
  step_type: normalizeStepType(input.step_type),
  automation_code: input.automation_code || "",
  api_request: input.api_request || null
});

type SharedGroupStepActionMenuAction = {
  label: string;
  description?: string;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  tone?: "default" | "danger" | "primary";
};

const EMPTY_GROUP_DRAFT: SharedGroupDraft = {
  name: "",
  description: "",
  authoring_mode: "structured",
  gherkin_document: "",
  test_data_set_id: null,
  test_data_row_index: 0,
  steps: []
};

const EMPTY_SHARED_GROUP_STEP_INPUT: SharedGroupStepInput = {
  action: "",
  expected_result: "",
  step_type: "web",
  automation_code: "",
  api_request: null
};

const createDraftStepId = () =>
  globalThis.crypto?.randomUUID?.() || `shared-step-${Date.now()}-${Math.random().toString(16).slice(2)}`;

const createEmptyDraftStep = (): SharedGroupDraftStep => ({
  id: createDraftStepId(),
  action: "",
  expected_result: "",
  step_type: "web",
  automation_code: "",
  api_request: null
});

const cloneSharedGroupStep = (
  step: Pick<SharedGroupDraftStep, "action" | "expected_result" | "step_type" | "automation_code" | "api_request">
): SharedGroupDraftStep => ({
  id: createDraftStepId(),
  action: step.action,
  expected_result: step.expected_result,
  step_type: normalizeStepType(step.step_type),
  automation_code: step.automation_code || "",
  api_request: step.api_request ? structuredClone(step.api_request) : null
});

const draftFromGroup = (group: SharedStepGroup, automation = false): SharedGroupDraft => {
  const draft: SharedGroupDraft = {
  name: group.name,
  description: group.description || "",
  authoring_mode: group.authoring_mode === "gherkin" ? "gherkin" : "structured",
  gherkin_document: composeSharedStepGherkin(parseSharedStepGherkin(group.gherkin_document || structuredStepsToSharedGherkin(asArray(group.steps)))),
  test_data_set_id: group.test_data_set_id || null,
  test_data_row_index: group.test_data_row_index || 0,
  steps: asArray(group.steps).map((step) => ({
    id: step.id || createDraftStepId(),
    action: step.action || "",
    expected_result: step.expected_result || "",
    step_type: normalizeStepType(step.step_type),
    automation_code: step.automation_code || "",
    api_request: step.api_request ? structuredClone(step.api_request) : null
  }))
  };
  if (automation && draft.authoring_mode === "gherkin") {
    draft.steps = mergeGherkinStepMetadata(sharedStepGherkinToStructuredSteps(draft.gherkin_document, { normalizeParameters: true }), draft.steps, createEmptyDraftStep);
    draft.authoring_mode = "structured";
  }
  return draft;
};

const normalizeGroupSteps = (steps: SharedGroupDraftStep[]) =>
  steps
    .map((step, index) => ({
      id: step.id,
      step_order: index + 1,
      action: step.action.trim(),
      expected_result: step.expected_result.trim(),
      step_type: normalizeStepType(step.step_type),
      automation_code: step.automation_code || "",
      api_request: step.api_request || null
    }))
    .filter((step) => step.action || step.expected_result || step.automation_code || step.api_request);

const sharedStepDateFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric"
});

const formatSharedStepDate = (value?: string) => {
  if (!value) {
    return "Recently updated";
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : sharedStepDateFormatter.format(parsed);
};

export function SharedStepsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const isAutomationLibrary = searchParams.get("view") === "automation";
  const groupLabel = isAutomationLibrary ? "Shared Section Group" : "Shared Step Group";
  const groupPlural = `${groupLabel}s`;
  const groupCopy = (copy: string) => isAutomationLibrary ? copy.replace(/Shared Step Group/g, "Shared Section Group") : copy;
  const queryClient = useQueryClient();
  const { session } = useAuth();
  const [projectId] = useCurrentProject();
  const [appTypeId, setAppTypeId] = useCurrentAppType(projectId);
  const { can } = useCapabilityAccess(projectId);
  const [instructionStepId, setInstructionStepId] = useState("");
  const [automationSectionView, setAutomationSectionView] = useState<"instructions" | "source" | "gherkin">("instructions");
  const canEditSectionInstructions = isAutomationLibrary && can("automation.build") && can("automation.code.view");
  const canViewSectionCode = can("automation.code.view");
  const canManageSharedStepGroups = can("shared_step.manage");
  const canUseSharedStepAi = canManageSharedStepGroups && can("testcase.ai");
  const canViewTestCases = can("testcase.view");
  const canViewRunHistory = can("result.view") && can("run.view");
  const canViewDefects = can("feedback.view");
  const canViewAppTypes = can("app_type.view");
  const canViewTestData = can("data.view");
  const canLinkTestData = canViewTestData && canManageSharedStepGroups;
  const canCreateAndLinkTestData = canLinkTestData && can("data.manage");
  const domainMetadataQuery = useDomainMetadata();
  const dataSetModeOptions = domainMetadataQuery.data?.test_data_sets?.modes?.length
    ? domainMetadataQuery.data.test_data_sets.modes
    : [{ value: "table", label: "Table" }, { value: "key_value", label: "Key/value" }];
  const defaultDataSetMode = (domainMetadataQuery.data?.test_data_sets?.default_mode || "table") as TestDataSet["mode"];
  const { confirmDelete, confirmationDialog } = useDeleteConfirmation();
  const [selectedGroupId, setSelectedGroupId] = useState("");
  const [selectedGroupIds, setSelectedGroupIds] = useState<string[]>([]);
  const [isCreating, setIsCreating] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [catalogViewMode, setCatalogViewMode] = useState<"tile" | "list">(() => readDefaultCatalogViewMode());
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"success" | "error">("success");
  const [expandedWorkspaceSections, setExpandedWorkspaceSections] = useState({
    details: true,
    steps: true,
    dataSets: true
  });
  const sectionObjects = useQuery({ queryKey: ["automation-learning-cache", "shared-sections", projectId, appTypeId], queryFn: ({ signal }) => collectRepositoryPages<AutomationLearningCacheEntry>(page => api.testCases.learningCache({ app_type_id: appTypeId, ...page }, { signal }), { signal }), enabled: Boolean(isAutomationLibrary && canViewSectionCode && appTypeId && can("automation.view")) });
  const [groupDraft, setGroupDraft] = useState<SharedGroupDraft>(EMPTY_GROUP_DRAFT);
  const [stepInsertIndex, setStepInsertIndex] = useState<number | null>(null);
  const [newStepDraft, setNewStepDraft] = useState<SharedGroupStepInput>(EMPTY_SHARED_GROUP_STEP_INPUT);
  const [expandedStepIds, setExpandedStepIds] = useState<string[]>([]);
  const [linkedPreviewCaseId, setLinkedPreviewCaseId] = useState("");
  const [selectedStepIds, setSelectedStepIds] = useState<string[]>([]);
  const [copiedSteps, setCopiedSteps] = useState<CopiedSharedGroupStep[]>([]);
  const [cutStepIds, setCutStepIds] = useState<string[]>([]);
  const [isParameterDialogOpen, setIsParameterDialogOpen] = useState(false);
  const [sharedParameterValues, setSharedParameterValues] = useState<Record<string, string>>({});
  const [isDataSetLinkerOpen, setIsDataSetLinkerOpen] = useState(false);
  const [isDataSetCreatorOpen, setIsDataSetCreatorOpen] = useState(false);
  const [dataSetSearch, setDataSetSearch] = useState("");
  const [dataSetLinkDraftId, setDataSetLinkDraftId] = useState("");
  const [newDataSetDraft, setNewDataSetDraft] = useState<DataSetDraft>(() => buildEmptyDataSetDraft());
  const dataSetScopeRef = useRef("");
  dataSetScopeRef.current = `${projectId}/${appTypeId}/${isCreating ? "new" : selectedGroupId}`;
  const [isUsageDialogOpen, setIsUsageDialogOpen] = useState(false);
  const [isImprovingSteps, setIsImprovingSteps] = useState(false);
  const [isVisualBuilderActive, setIsVisualBuilderActive] = useState(false);
  const closingWorkspaceRef = useRef(false);

  useEffect(() => {
    setInstructionStepId("");
    setAutomationSectionView("instructions");
  }, [appTypeId, selectedGroupId, isAutomationLibrary]);

  useEffect(() => {
    if (!canEditSectionInstructions || !canManageSharedStepGroups) setInstructionStepId("");
    if (!canViewSectionCode) setAutomationSectionView(current => current === "source" ? "instructions" : current);
  }, [canEditSectionInstructions, canManageSharedStepGroups, canViewSectionCode]);

  const projectsQuery = useQuery({
    queryKey: ["projects", "workspace-scopes", JSON.stringify([session?.user.id, session?.user.role, session?.user.role_id, session?.user.status, session?.user.permissions, session?.user.workspace_permissions, session?.user.project_permissions])],
    queryFn: ({ signal }) => api.metadata.workspaceScopes({ signal }),
    select: (data) => data.projects,
    enabled: can("workspace.view")
  });
  const appTypesQuery = useWorkspaceResource(
    ["app-types", projectId], signal => api.appTypes.list({ project_id: projectId }, { signal }),
    canViewAppTypes, Boolean(projectId)
  );
  const sharedGroupsQuery = useWorkspaceResource(
    ["shared-step-groups", appTypeId], signal => api.sharedStepGroups.list({ app_type_id: appTypeId }, { signal }),
    can("shared_step.view"), Boolean(appTypeId)
  );
  const requirementsQuery = useWorkspaceResource(
    ["shared-steps-requirements", projectId], signal => api.requirements.list({ project_id: projectId }, { signal }),
    can("requirement.view"), Boolean(projectId && linkedPreviewCaseId)
  );
  const testCasesQuery = useWorkspaceResource(
    ["shared-steps-test-cases", appTypeId], signal => api.testCases.list({ app_type_id: appTypeId }, { signal }),
    canViewTestCases, Boolean(appTypeId && linkedPreviewCaseId)
  );
  const metricsQuery = useQuery({
    queryKey: ["shared-step-groups", "metrics", appTypeId, canViewTestCases, canViewRunHistory, canViewDefects, session?.user.id],
    queryFn: ({ signal }) => api.sharedStepGroups.metrics({ app_type_id: appTypeId }, { signal }),
    enabled: Boolean(appTypeId) && can("shared_step.view") && canViewTestCases,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false
  });
  const suitesQuery = useWorkspaceResource(
    ["shared-steps-test-suites", appTypeId], signal => api.testSuites.list({ app_type_id: appTypeId }, { signal }),
    can("suite.view"), Boolean(appTypeId && linkedPreviewCaseId)
  );
  const usersQuery = useWorkspaceResource(
    ["users", projectId], signal => api.users.list({ signal }), can("user.view"), true
  );
  const testDataSetsQuery = useWorkspaceResource(
    ["test-data-sets", projectId, appTypeId],
    signal => api.testDataSets.list({ project_id: projectId, app_type_id: appTypeId || undefined }, { signal }),
    canViewTestData, Boolean(projectId && appTypeId && (selectedGroupId || isCreating))
  );

  const createSharedGroup = useMutation({ mutationFn: api.sharedStepGroups.create });
  const updateSharedGroup = useMutation({
    mutationFn: ({ id, input }: { id: string; input: Parameters<typeof api.sharedStepGroups.update>[1] }) =>
      api.sharedStepGroups.update(id, input)
  });
  const deleteSharedGroup = useMutation({ mutationFn: api.sharedStepGroups.delete });
  const createTestDataSet = useMutation({ mutationFn: api.testDataSets.create });

  const projects = asArray(projectsQuery.data);
  const appTypes = asArray(appTypesQuery.data);
  const sharedGroups = asArray(sharedGroupsQuery.data);
  const requirements = asArray(requirementsQuery.data);
  const testCases = asArray(testCasesQuery.data);
  const metrics = canViewTestCases && can("shared_step.view") ? metricsQuery.data : undefined;
  const metricUnavailable = !canViewTestCases ? "Test case access is required." : metricsQuery.isError ? "Metrics could not be loaded. Refresh to retry." : "Metrics are loading.";
  const suites = asArray(suitesQuery.data);
  const users = asArray<User>(usersQuery.data);
  const testDataSets = asArray<TestDataSet>(testDataSetsQuery.data);
  const userById = useMemo(
    () =>
      users.reduce<Record<string, User>>((accumulator, user) => {
        accumulator[user.id] = user;
        return accumulator;
      }, {}),
    [users]
  );

  const resetStepComposer = () => {
    setStepInsertIndex(null);
    setNewStepDraft(EMPTY_SHARED_GROUP_STEP_INPUT);
  };

  useEffect(() => {
    if (!canViewAppTypes || appTypesQuery.isPending || appTypesQuery.isError) {
      return;
    }

    const scopedAppTypes = projectId
      ? appTypes.filter((appType) => String(appType.project_id) === String(projectId))
      : appTypes;

    if (projectId && appTypes.length && !scopedAppTypes.length) {
      return;
    }

    if (!scopedAppTypes.length) {
      setAppTypeId("");
      return;
    }

    if (!scopedAppTypes.some((appType) => appType.id === appTypeId)) {
      setAppTypeId(scopedAppTypes[0].id);
    }
  }, [appTypeId, appTypes, appTypesQuery.isPending, appTypesQuery.isError, canViewAppTypes, projectId, setAppTypeId]);

  useEffect(() => {
    setSelectedGroupId("");
    setSelectedGroupIds([]);
    setIsCreating(false);
    setInstructionStepId("");
    setGroupDraft(EMPTY_GROUP_DRAFT);
    setExpandedStepIds([]);
    setSelectedStepIds([]);
    setCutStepIds([]);
    setSharedParameterValues({});
    setIsParameterDialogOpen(false);
    setIsUsageDialogOpen(false);
    setIsVisualBuilderActive(false);
    resetStepComposer();
  }, [appTypeId]);

  useEffect(() => {
    const nextStepIds = groupDraft.steps.map((step) => step.id);

    setExpandedStepIds((current) => {
      const nextExpandedIds = current.filter((id) => nextStepIds.includes(id));
      return nextExpandedIds.length === current.length ? current : nextExpandedIds;
    });
  }, [groupDraft.steps]);

  useEffect(() => {
    const validStepIds = new Set(groupDraft.steps.map((step) => step.id));
    setSelectedStepIds((current) => current.filter((id) => validStepIds.has(id)));
    setCutStepIds((current) => current.filter((id) => validStepIds.has(id)));
  }, [groupDraft.steps]);

  useEffect(() => {
    setSharedParameterValues({});
    setIsParameterDialogOpen(false);
    setIsUsageDialogOpen(false);
    setIsVisualBuilderActive(false);
    setIsDataSetLinkerOpen(false);
    setIsDataSetCreatorOpen(false);
    setDataSetSearch("");
    setDataSetLinkDraftId("");
    setNewDataSetDraft(buildEmptyDataSetDraft(defaultDataSetMode));
  }, [appTypeId, isCreating, selectedGroupId]);

  useEffect(() => {
    setExpandedWorkspaceSections({
      details: true,
      steps: true,
      dataSets: true
    });
  }, [isCreating, selectedGroupId]);

  const selectedGroup = useMemo(
    () => sharedGroups.find((group) => group.id === selectedGroupId) || null,
    [selectedGroupId, sharedGroups]
  );
  const linkedDataSet = canViewTestData && groupDraft.test_data_set_id
    ? testDataSets.find((dataSet) => dataSet.id === groupDraft.test_data_set_id)
      || (selectedGroup?.test_data_set?.id === groupDraft.test_data_set_id ? selectedGroup.test_data_set : null)
    : null;
  const linkedDataRow = linkedDataSet?.mode === "table"
    ? { ...linkedDataSet, rows: linkedDataSet.rows.slice(groupDraft.test_data_row_index, groupDraft.test_data_row_index + 1) }
    : linkedDataSet;
  const linkedDataParameterValues = buildDataSetParameterValues(linkedDataRow);
  const sensitiveDataParameterNames = [...new Set([
    ...collectSensitiveDataSetParameterNames(linkedDataRow),
    ...(selectedGroup?.parameter_sensitive_names || []),
    ...Object.keys(sharedParameterValues).filter(isPrivateParameterName)
  ])];
  const resolvedSharedParameterValues = excludeSensitiveStepParameterValues(
    { ...sharedParameterValues, ...linkedDataParameterValues }, sensitiveDataParameterNames
  );

  const structuredSharedSteps = useMemo<SharedGroupDraftStep[]>(() => {
    if (stepInsertIndex === null || (!richTextToPlainText(newStepDraft.action).trim() && !richTextToPlainText(newStepDraft.expected_result).trim())) {
      return groupDraft.steps;
    }
    const steps = [...groupDraft.steps];
    steps.splice(Math.max(0, Math.min(stepInsertIndex, steps.length)), 0, {
      ...createEmptyDraftStep(),
      ...newStepDraft
    });
    return steps;
  }, [groupDraft.steps, newStepDraft, stepInsertIndex]);

  const authoredSharedSteps = useMemo<SharedGroupDraftStep[]>(() => {
    if (groupDraft.authoring_mode !== "gherkin") return structuredSharedSteps;
    return mergeGherkinStepMetadata(sharedStepGherkinToStructuredSteps(groupDraft.gherkin_document, { normalizeParameters: true }), groupDraft.steps, createEmptyDraftStep);
  }, [groupDraft.authoring_mode, groupDraft.gherkin_document, groupDraft.steps, structuredSharedSteps]);

  const automationSections = useMemo<TestStep[]>(() => authoredSharedSteps.map((step, index) => ({
    ...step,
    test_case_id: selectedGroupId || "shared-section-group-draft",
    step_order: index + 1,
    automation_code: canViewSectionCode ? step.automation_code : null,
    api_request: canViewSectionCode ? step.api_request : null
  })), [authoredSharedSteps, selectedGroupId, canViewSectionCode]);

  const visualSharedSteps = useMemo<TestStep[]>(
    () =>
      authoredSharedSteps.map((step, index) => ({
        id: step.id,
        test_case_id: selectedGroupId || "shared-step-group-draft",
        step_order: index + 1,
        action: step.action || null,
        expected_result: step.expected_result || null,
        step_type: normalizeStepType(step.step_type),
        automation_code: null,
        api_request: null,
        group_id: null,
        group_name: groupDraft.name || null,
        group_kind: "reusable",
        reusable_group_id: selectedGroupId || null
      })),
    [authoredSharedSteps, groupDraft.name, selectedGroupId]
  );

  useEffect(() => {
    if (!sharedGroupsQuery.isFetched || sharedGroupsQuery.isError || sharedGroupsQuery.isLoading || sharedGroupsQuery.isFetching) {
      return;
    }

    const requestedGroupId = searchParams.get("group");
    if (closingWorkspaceRef.current && requestedGroupId) return;
    if (!requestedGroupId) closingWorkspaceRef.current = false;
    const requestedGroup = findByRoutableId(sharedGroups, requestedGroupId);

    if (requestedGroup) {
      if (selectedGroupId !== requestedGroup.id) {
        setSelectedGroupId(requestedGroup.id);
        setIsCreating(false);
      }
      return;
    }

    if (requestedGroupId) {
      if (selectedGroupId === requestedGroupId) {
        return;
      }

      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete("group");
        return next;
      }, { replace: true });
    }
  }, [searchParams, selectedGroupId, setSearchParams, sharedGroups, sharedGroupsQuery.isFetched, sharedGroupsQuery.isError, sharedGroupsQuery.isFetching, sharedGroupsQuery.isLoading]);

  useEffect(() => {
    if (searchParams.get("usage") !== "1" || !selectedGroup) return;
    setIsUsageDialogOpen(true);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("usage");
      return next;
    }, { replace: true });
  }, [searchParams, selectedGroup, setSearchParams]);

  const detectedSharedParameters = useMemo<StepParameterDefinition[]>(
    () =>
      collectStepParameters(
        [...authoredSharedSteps.map((step) => {
          return {
            id: step.id,
            action: groupDraft.authoring_mode === "gherkin" ? normalizeGherkinParameterReferences(step.action) : step.action,
            expected_result: groupDraft.authoring_mode === "gherkin" ? normalizeGherkinParameterReferences(step.expected_result) : step.expected_result,
            automation_code: step.automation_code,
            api_request: step.api_request
          };
        }), ...(groupDraft.authoring_mode === "gherkin" ? [{
          id: "shared-group-gherkin",
          action: normalizeGherkinParameterReferences(groupDraft.gherkin_document.split("\n").filter((line) => !/^\s*(?:@|#)/.test(line)).join("\n")),
          expected_result: "",
          automation_code: "",
          api_request: null
        }] : [])]
      ),
    [authoredSharedSteps, groupDraft.authoring_mode, groupDraft.gherkin_document]
  );

  useEffect(() => {
    setSharedParameterValues((current) => {
      const next = filterStepParameterValues(current, detectedSharedParameters);
      const currentKeys = Object.keys(current);
      const nextKeys = Object.keys(next);

      if (
        currentKeys.length === nextKeys.length
        && currentKeys.every((key) => current[key] === next[key])
      ) {
        return current;
      }

      return next;
    });
  }, [detectedSharedParameters]);

  useEffect(() => {
    if (!sharedGroupsQuery.isFetched || sharedGroupsQuery.isError) return;
    const validGroupIds = new Set(sharedGroups.map((group) => group.id));
    setSelectedGroupIds((current) => current.filter((groupId) => validGroupIds.has(groupId)));
  }, [sharedGroups, sharedGroupsQuery.isFetched, sharedGroupsQuery.isError]);

  useEffect(() => {
    if (isCreating) {
      return;
    }

    if (!selectedGroupId) {
      setGroupDraft(EMPTY_GROUP_DRAFT);
      resetStepComposer();
      return;
    }

    if (selectedGroup) {
      setGroupDraft(draftFromGroup(selectedGroup, isAutomationLibrary));
      setSharedParameterValues(normalizeStepParameterValues(selectedGroup.parameter_values || {}));
      resetStepComposer();
      return;
    }

    if (!sharedGroupsQuery.isFetched || sharedGroupsQuery.isError || sharedGroupsQuery.isLoading || sharedGroupsQuery.isFetching) {
      return;
    }

    setSelectedGroupId("");
    setGroupDraft(EMPTY_GROUP_DRAFT);
    resetStepComposer();
  }, [isCreating, selectedGroup, selectedGroupId, isAutomationLibrary, sharedGroupsQuery.isFetched, sharedGroupsQuery.isError, sharedGroupsQuery.isFetching, sharedGroupsQuery.isLoading]);

  const filteredGroups = useMemo(() => {
    const search = deferredSearchTerm.trim().toLowerCase();

    return sharedGroups.filter((group) => {
      if (!search) {
        return true;
      }

      return [
        group.display_id || "",
        group.id,
        group.name,
        richTextToPlainText(group.description || ""),
        ...asArray(group.steps).map((step) => `${richTextToPlainText(step.action || "")} ${richTextToPlainText(step.expected_result || "")}`)
      ]
        .join(" ")
        .toLowerCase()
        .includes(search);
    });
  }, [deferredSearchTerm, sharedGroups]);
  const visibleGroupIds = useMemo(() => filteredGroups.map((group) => group.id), [filteredGroups]);
  const selectedVisibleGroupIds = useMemo(
    () => selectedGroupIds.filter((groupId) => visibleGroupIds.includes(groupId)),
    [selectedGroupIds, visibleGroupIds]
  );
  const historyBySharedGroupId = useMemo(() => Object.fromEntries(
    (metrics?.groups || []).map(group => [group.id, group.history || []])
  ), [metrics]);
  const measuredGroupById = useMemo(() => new Map((metrics?.groups || []).map(group => [group.id, group])), [metrics]);

  const selectedProject = projects.find((project) => String(project.id) === String(projectId)) || null;
  const selectedAppType = appTypes.find((appType) => appType.id === appTypeId) || null;
  const syncSharedGroupSearchParams = (groupId?: string | null) => {
    const currentGroupId = searchParams.get("group") || "";
    const targetGroupId = groupId || "";

    if (currentGroupId === targetGroupId) {
      return;
    }

    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (targetGroupId) {
        next.set("group", targetGroupId);
      } else {
        next.delete("group");
      }
      return next;
    }, { replace: true });
  };

  const openSharedGroupWorkspace = (groupId: string) => {
    const targetGroup = sharedGroups.find((group) => group.id === groupId) || null;

    closingWorkspaceRef.current = false;
    syncSharedGroupSearchParams(getRoutableId(targetGroup) || groupId);
    setSelectedGroupId(groupId);
    setIsCreating(false);
    setSelectedStepIds([]);
    setCutStepIds([]);
    resetStepComposer();
  };
  const openSharedGroupUsage = (groupId: string) => {
    openSharedGroupWorkspace(groupId);
    setIsUsageDialogOpen(true);
  };
  const handleDeleteSharedGroupItem = async (group: SharedStepGroup) => {
    if (!canManageSharedStepGroups) {
      showError(new Error("Permission required: shared_step.manage"), groupCopy("Unable to delete Shared Step Group"));
      return;
    }
    if (!(await confirmDelete({ message: `Delete ${groupLabel} "${group.name}"? Linked test cases will keep their steps as local groups.` }))) {
      return;
    }

    try {
      await deleteSharedGroup.mutateAsync(group.id);
      removeSharedStepGroupFromCache(queryClient, appTypeId, group.id);
      setSelectedGroupIds((current) => current.filter((groupId) => groupId !== group.id));

      if (selectedGroupId === group.id) {
        syncSharedGroupSearchParams(null);
        setSelectedGroupId("");
        setGroupDraft(EMPTY_GROUP_DRAFT);
        setIsUsageDialogOpen(false);
        resetStepComposer();
      }

      showSuccess(groupCopy("Shared Step Group deleted. Linked test cases kept their steps as local groups."));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["shared-step-groups"] }),
        queryClient.invalidateQueries({ queryKey: ["shared-step-groups", appTypeId] })
      ]);
    } catch (error) {
      showError(error, groupCopy("Unable to delete Shared Step Group"));
    }
  };
  const sharedGroupListColumns = useMemo<Array<DataTableColumn<SharedStepGroup>>>(() => [
    {
      key: "select",
      label: "",
      canToggle: false,
      headerRender: () => (
        <label className="data-table-header-checkbox" onClick={(event) => event.stopPropagation()}>
          <input
            aria-label={groupCopy("Select all filtered Shared Step Groups")}
            checked={Boolean(visibleGroupIds.length) && selectedVisibleGroupIds.length === visibleGroupIds.length}
            onChange={(event) =>
              setSelectedGroupIds((current) =>
                event.target.checked
                  ? [...new Set([...current, ...visibleGroupIds])]
                  : current.filter((groupId) => !visibleGroupIds.includes(groupId))
              )
            }
            type="checkbox"
          />
        </label>
      ),
      render: (group) => (
        <div onClick={(event) => event.stopPropagation()}>
          <input
            checked={selectedGroupIds.includes(group.id)}
            onChange={(event) => {
              setSelectedGroupIds((current) =>
                event.target.checked ? [...new Set([...current, group.id])] : current.filter((groupId) => groupId !== group.id)
              );
            }}
            type="checkbox"
          />
        </div>
      )
    },
    {
      key: "id",
      label: "ID",
      sortValue: (group) => group.display_id || group.id,
      render: (group) => <EntityIdBadge icon={<SharedStepsIconGraphic size={16} />} value={group.display_id || group.id} />
    },
    {
      key: "group",
      label: "Group",
      canToggle: false,
      render: (group) => <strong>{group.name}</strong>
    },
    {
      key: "description",
      label: "Description",
      defaultVisible: false,
      render: (group) => richTextToPlainText(group.description) || groupCopy("Reusable Shared Step Group")
    },
    {
      key: "preview",
      label: "Preview",
      defaultVisible: false,
      render: (group) => richTextToPlainText(group.steps[0]?.action || group.steps[0]?.expected_result || "") || "No step preview yet"
    },
    {
      key: "steps",
      label: "Steps",
      render: (group) => group.step_count || group.steps.length
    },
    {
      key: "usedInCases",
      label: "Used in cases",
      render: (group) => canViewTestCases ? group.usage_count || 0 : "Unavailable"
    },
    {
      key: "runs",
      label: "Runs",
      render: (group) => measuredGroupById.get(group.id)?.run_count ?? "Unavailable"
    },
    {
      key: "updated",
      label: "Updated",
      render: (group) => formatSharedStepDate(group.updated_at)
    },
    {
      key: "createdBy",
      label: "Created by",
      defaultVisible: false,
      render: (group) => resolveAuditUserLabel(group.created_by, userById)
    },
    {
      key: "createdAt",
      label: "Created at",
      defaultVisible: false,
      render: (group) => formatAuditTimestamp(group.created_at)
    },
    {
      key: "updatedBy",
      label: "Last updated by",
      defaultVisible: false,
      render: (group) => resolveAuditUserLabel(group.updated_by || group.created_by, userById)
    },
    {
      key: "updatedAt",
      label: "Last updated at",
      defaultVisible: false,
      render: (group) => formatAuditTimestamp(group.updated_at || group.created_at)
    },
    {
      key: "scope",
      label: "Scope",
      defaultVisible: false,
      render: () => selectedAppType?.name || "App type"
    }
  ], [
    measuredGroupById,
    canViewTestCases,
    selectedAppType?.name,
    selectedGroupIds,
    userById
  ]);
  const linkedPreviewCase = useMemo(
    () => testCases.find((testCase) => testCase.id === linkedPreviewCaseId) || null,
    [linkedPreviewCaseId, testCases]
  );

  const showSuccess = (text: string) => {
    setMessageTone("success");
    setMessage(text);
  };

  const showError = (error: unknown, fallback: string) => {
    setMessageTone("error");
    setMessage(error instanceof Error ? error.message : fallback);
  };

  const refreshGroups = async (options: { preserveSelectedGroupId?: string } = {}) => {
    const preserveSelectedGroupId = options.preserveSelectedGroupId;
    if (preserveSelectedGroupId) {
      const refreshScope = dataSetScopeRef.current;
      await queryClient.invalidateQueries({ queryKey: ["shared-step-groups", appTypeId] });
      await queryClient.invalidateQueries({ queryKey: ["shared-step-groups"] });
      if (dataSetScopeRef.current === refreshScope) setSelectedGroupId(preserveSelectedGroupId);
      return;
    }

    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["shared-step-groups"] }),
      queryClient.invalidateQueries({ queryKey: ["shared-step-groups", appTypeId] })
    ]);
  };

  const beginCreateGroup = () => {
    if (!canManageSharedStepGroups) {
      showError(new Error("Permission required: shared_step.manage"), groupCopy("Unable to create Shared Step Group"));
      return;
    }
    syncSharedGroupSearchParams(null);
    setIsCreating(true);
    setSelectedGroupId("");
    setGroupDraft({
      ...EMPTY_GROUP_DRAFT,
      steps: [createEmptyDraftStep()]
    });
    setExpandedStepIds([]);
    setSelectedStepIds([]);
    setCutStepIds([]);
    resetStepComposer();
  };

  const closeWorkspace = () => {
    closingWorkspaceRef.current = true;
    syncSharedGroupSearchParams(null);
    setSelectedGroupId("");
    setIsCreating(false);
    setInstructionStepId("");
    setGroupDraft(EMPTY_GROUP_DRAFT);
    setExpandedStepIds([]);
    setSelectedStepIds([]);
    setCutStepIds([]);
    resetStepComposer();
  };

  const updateDraftStep = (stepId: string, input: Partial<SharedGroupDraftStep>) => {
    setGroupDraft((current) => ({
      ...current,
      steps: current.steps.map((step) => (step.id === stepId ? { ...step, ...input } : step))
    }));
  };

  const activateStepInsert = (index: number) => {
    setStepInsertIndex(index);
    setNewStepDraft(EMPTY_SHARED_GROUP_STEP_INPUT);
  };

  const insertDraftStepAt = (index: number, stepInput: SharedGroupStepInput) => {
    const nextStep: SharedGroupDraftStep = {
      id: createDraftStepId(),
      action: stepInput.action.trim(),
      expected_result: stepInput.expected_result.trim(),
      step_type: normalizeStepType(stepInput.step_type),
      automation_code: stepInput.automation_code || "",
      api_request: stepInput.api_request || null
    };

    setGroupDraft((current) => {
      const nextSteps = [...current.steps];
      const boundedIndex = Math.max(0, Math.min(index, nextSteps.length));
      nextSteps.splice(boundedIndex, 0, nextStep);

      return {
        ...current,
        steps: nextSteps
      };
    });
  };

  const handleInsertStep = () => {
    if (stepInsertIndex === null) {
      return;
    }

    const nextAction = newStepDraft.action.trim();
    const nextExpectedResult = newStepDraft.expected_result.trim();

    if (!nextAction && !nextExpectedResult) {
      return;
    }

    insertDraftStepAt(stepInsertIndex, {
      action: nextAction,
      expected_result: nextExpectedResult,
      step_type: "web",
      automation_code: "",
      api_request: null
    });
    resetStepComposer();
  };

  const moveDraftStep = (stepId: string, direction: "up" | "down") => {
    setGroupDraft((current) => {
      const currentIndex = current.steps.findIndex((step) => step.id === stepId);
      const nextIndex = direction === "up" ? currentIndex - 1 : currentIndex + 1;

      if (currentIndex === -1 || nextIndex < 0 || nextIndex >= current.steps.length) {
        return current;
      }

      const nextSteps = [...current.steps];
      const [movedStep] = nextSteps.splice(currentIndex, 1);
      nextSteps.splice(nextIndex, 0, movedStep);

      return {
        ...current,
        steps: nextSteps
      };
    });
  };

  const toggleDraftStepExpanded = (stepId: string) => {
    setExpandedStepIds((current) =>
      current.includes(stepId)
        ? current.filter((id) => id !== stepId)
        : [...current, stepId]
    );
  };

  const toggleDraftStepSelected = (stepId: string, checked: boolean) => {
    setSelectedStepIds((current) => (checked ? Array.from(new Set([...current, stepId])) : current.filter((id) => id !== stepId)));
  };

  const copyDraftSteps = (stepIds: string[]) => {
    const stepsToCopy = groupDraft.steps
      .filter((step) => stepIds.includes(step.id))
      .map((step) => ({
        action: step.action,
        expected_result: step.expected_result,
        step_type: step.step_type,
        automation_code: step.automation_code,
        api_request: step.api_request,
        id: step.id
      }));

    if (!stepsToCopy.length) {
      return;
    }

    setCopiedSteps(stepsToCopy);
    setCutStepIds([]);
  };

  const cutDraftSteps = (stepIds: string[]) => {
    const stepsToCut = groupDraft.steps
      .filter((step) => stepIds.includes(step.id))
      .map((step) => ({
        action: step.action,
        expected_result: step.expected_result,
        step_type: step.step_type,
        automation_code: step.automation_code,
        api_request: step.api_request,
        id: step.id
      }));

    if (!stepsToCut.length) {
      return;
    }

    setCopiedSteps(stepsToCut);
    setCutStepIds(stepIds);
  };

  const pasteDraftStepsAt = (index: number) => {
    if (!copiedSteps.length) {
      return;
    }

    setGroupDraft((current) => {
      const filteredSteps = cutStepIds.length ? current.steps.filter((step) => !cutStepIds.includes(step.id)) : current.steps;
      const removedBeforeInsertion = current.steps.slice(0, index).filter(step => cutStepIds.includes(step.id)).length;
      const insertIndex = Math.max(0, Math.min(index - removedBeforeInsertion, filteredSteps.length));
      const nextSteps = [...filteredSteps];
      nextSteps.splice(insertIndex, 0, ...copiedSteps.map(step => cutStepIds.includes(step.id) ? structuredClone(step) : cloneSharedGroupStep(step)));

      return {
        ...current,
        steps: nextSteps
      };
    });

    if (cutStepIds.length) {
      setSelectedStepIds((current) => current.filter((id) => !cutStepIds.includes(id)));
      setCutStepIds([]);
    }
  };

  const deleteDraftSteps = (stepIds: string[]) => {
    if (!stepIds.length) {
      return;
    }


    setGroupDraft((current) => ({
      ...current,
      steps: current.steps.filter((step) => !stepIds.includes(step.id))
    }));
    setSelectedStepIds((current) => current.filter((id) => !stepIds.includes(id)));
    setCutStepIds((current) => current.filter((id) => !stepIds.includes(id)));
  };

  const duplicateDraftSteps = (stepIds: string[]) => {
    if (!stepIds.length) return;
    const selected = groupDraft.steps.filter((step) => stepIds.includes(step.id));
    if (!selected.length) return;
    const lastSelectedIndex = Math.max(...selected.map((step) => groupDraft.steps.findIndex((candidate) => candidate.id === step.id)));
    const copies = selected.map(cloneSharedGroupStep);
    const nextSteps = [...groupDraft.steps];
    nextSteps.splice(lastSelectedIndex + 1, 0, ...copies);
    setGroupDraft((current) => ({ ...current, steps: nextSteps }));
    setSelectedStepIds(copies.map((step) => step.id));
  };

  const handleChangeDraftStepType = (stepId: string, nextType: SharedGroupDraftStep["step_type"]) => {
    if (!nextType) {
      return;
    }

    updateDraftStep(stepId, {
      step_type: normalizeStepType(nextType)
    });
  };

  const selectSharedGroupAuthoringMode = (authoringMode: "structured" | "gherkin") => {
    if (authoringMode === groupDraft.authoring_mode) return;

    setIsVisualBuilderActive(false);
    setSelectedStepIds([]);
    setGroupDraft((current) => {
      if (authoringMode === "gherkin") {
        return {
          ...current,
          authoring_mode: "gherkin",
          steps: structuredSharedSteps,
          gherkin_document: syncSharedStepGherkin(current.gherkin_document, structuredSharedSteps)
        };
      }

      const steps = mergeGherkinStepMetadata(sharedStepGherkinToStructuredSteps(current.gherkin_document, { normalizeParameters: true }), current.steps, createEmptyDraftStep);
      return { ...current, authoring_mode: "structured", steps };
    });
    resetStepComposer();
  };

  const openDataSetCreator = () => {
    setNewDataSetDraft(buildEmptyDataSetDraft(defaultDataSetMode));
    setIsDataSetCreatorOpen(true);
  };

  const openDataSetPicker = () => {
    setDataSetLinkDraftId(groupDraft.test_data_set_id || "");
    setDataSetSearch("");
    setIsDataSetLinkerOpen(true);
  };

  const handleCreateAndLinkDataSet = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canCreateAndLinkTestData || !projectId) return;
    const scope = dataSetScopeRef.current;
    try {
      const { payload, didSanitizeInvalidChars } = buildDataSetPayload(projectId, appTypeId || undefined, newDataSetDraft);
      if (!payload.name) throw new Error("Provide a data set name.");
      if (payload.mode === "table" && payload.rows.length !== 1) throw new Error(groupCopy("Shared Step Group data sets require exactly one data row."));
      const created = await createTestDataSet.mutateAsync(payload);
      if (dataSetScopeRef.current !== scope) return;
      setGroupDraft((current) => ({ ...current, test_data_set_id: created.id, test_data_row_index: 0 }));
      setIsDataSetCreatorOpen(false);
      setNewDataSetDraft(buildEmptyDataSetDraft(defaultDataSetMode));
      await queryClient.invalidateQueries({ queryKey: ["test-data-sets", projectId, appTypeId] });
      if (dataSetScopeRef.current !== scope) return;
      showSuccess(didSanitizeInvalidChars
        ? groupCopy("Data set created and selected. Invalid characters were removed automatically. Save the Shared Step Group to keep the link.")
        : groupCopy("Data set selected. Save the Shared Step Group to keep the link. Every linked test case inherits this row."));
    } catch (error) {
      if (dataSetScopeRef.current === scope) showError(error, "Unable to create data set");
    }
  };

  const handleSaveGroup = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();

    if (!canManageSharedStepGroups) {
      showError(new Error("Permission required: shared_step.manage"), groupCopy("Unable to save Shared Step Group"));
      return;
    }

    if (!appTypeId) {
      showError(new Error(groupCopy("Select an app type before saving a Shared Step Group.")), groupCopy("Unable to save Shared Step Group"));
      return;
    }

    const steps = canViewSectionCode ? normalizeGroupSteps(authoredSharedSteps)
      : authoredSharedSteps.map((step, index) => ({ id: step.id, step_order: index + 1, action: step.action.trim(), expected_result: step.expected_result.trim(), step_type: normalizeStepType(step.step_type) }));
    const parameterValues = filterStepParameterValues(normalizeStepParameterValues(sharedParameterValues), detectedSharedParameters);
    const gherkinDocument = groupDraft.authoring_mode === "gherkin"
      ? composeSharedStepGherkin(parseSharedStepGherkin(groupDraft.gherkin_document))
      : syncSharedStepGherkin(groupDraft.gherkin_document, steps);
    let savedGroupId = selectedGroup?.id || "";

    try {
      if (isCreating) {
        const response = await createSharedGroup.mutateAsync({
          app_type_id: appTypeId,
          name: groupDraft.name.trim(),
          description: groupDraft.description.trim() || undefined,
          authoring_mode: groupDraft.authoring_mode,
          gherkin_document: gherkinDocument,
          parameter_values: parameterValues,
          ...(canViewTestData ? { test_data_set_id: groupDraft.test_data_set_id, test_data_row_index: groupDraft.test_data_row_index } : {}),
          steps
        });
        const createdGroup = await api.sharedStepGroups.get(response.id);

        upsertSharedStepGroupInCache(queryClient, appTypeId, createdGroup);

        savedGroupId = createdGroup.id;
        syncSharedGroupSearchParams(getRoutableId(createdGroup) || createdGroup.id);
        setSelectedGroupId(createdGroup.id);
        setIsCreating(false);
        setGroupDraft(draftFromGroup(createdGroup, isAutomationLibrary));
        showSuccess(groupCopy("Shared Step Group created."));
      } else if (selectedGroup) {
        await updateSharedGroup.mutateAsync({
          id: selectedGroup.id,
          input: {
            app_type_id: appTypeId,
            name: groupDraft.name.trim(),
            description: groupDraft.description.trim(),
            authoring_mode: groupDraft.authoring_mode,
            gherkin_document: gherkinDocument,
            parameter_values: parameterValues,
            ...(canViewTestData ? { test_data_set_id: groupDraft.test_data_set_id, test_data_row_index: groupDraft.test_data_row_index } : {}),
            steps
          }
        });
        const refreshedGroup = await api.sharedStepGroups.get(selectedGroup.id);

        upsertSharedStepGroupInCache(queryClient, appTypeId, refreshedGroup);
        savedGroupId = refreshedGroup.id;
        syncSharedGroupSearchParams(getRoutableId(refreshedGroup) || refreshedGroup.id);
        setSelectedGroupId(refreshedGroup.id);
        setGroupDraft(draftFromGroup(refreshedGroup, isAutomationLibrary));

        showSuccess(
          selectedGroup.usage_count
            ? `${groupLabel} updated. ${selectedGroup.usage_count} linked test case${selectedGroup.usage_count === 1 ? "" : "s"} refreshed.`
            : groupCopy("Shared Step Group updated.")
        );
      }

      await refreshGroups({ preserveSelectedGroupId: savedGroupId });
    } catch (error) {
      showError(error, groupCopy("Unable to save Shared Step Group"));
    }
  };

  const handleDeleteGroup = async () => {
    if (!canManageSharedStepGroups) {
      showError(new Error("Permission required: shared_step.manage"), groupCopy("Unable to delete Shared Step Group"));
      return;
    }
    if (!selectedGroup) {
      return;
    }

    if (!(await confirmDelete({ message: `Delete ${groupLabel} "${selectedGroup.name}"? Linked test cases will keep their steps as local groups.` }))) {
      return;
    }

    try {
      await deleteSharedGroup.mutateAsync(selectedGroup.id);
      removeSharedStepGroupFromCache(queryClient, appTypeId, selectedGroup.id);
      syncSharedGroupSearchParams(null);
      setSelectedGroupId("");
      setGroupDraft(EMPTY_GROUP_DRAFT);
      resetStepComposer();
      showSuccess(groupCopy("Shared Step Group deleted. Linked test cases kept their steps as local groups."));
      await refreshGroups();
    } catch (error) {
      showError(error, groupCopy("Unable to delete Shared Step Group"));
    }
  };

  const handleDeleteSelectedGroups = async () => {
    if (!canManageSharedStepGroups) {
      showError(new Error("Permission required: shared_step.manage"), groupCopy("Unable to delete selected Shared Step Groups"));
      return;
    }
    const groupsToDelete = sharedGroups.filter((group) => selectedVisibleGroupIds.includes(group.id));

    if (!groupsToDelete.length) {
      showError(new Error(groupCopy("Select one or more visible Shared Step Groups to delete.")), groupCopy("Unable to delete selected Shared Step Groups"));
      return;
    }

    if (!(await confirmDelete({ message: `Delete ${groupsToDelete.length} ${groupLabel}${groupsToDelete.length === 1 ? "" : "s"}? Linked test cases will keep their steps as local groups.` }))) {
      return;
    }

    try {
      const results = await Promise.allSettled(groupsToDelete.map((group) => deleteSharedGroup.mutateAsync(group.id)));
      const deletedIds = groupsToDelete
        .filter((_, index) => results[index]?.status === "fulfilled")
        .map((group) => group.id);

      deletedIds.forEach((groupId) => removeSharedStepGroupFromCache(queryClient, appTypeId, groupId));

      setSelectedGroupIds((current) => current.filter((groupId) => !deletedIds.includes(groupId)));

      if (selectedGroupId && deletedIds.includes(selectedGroupId)) {
        syncSharedGroupSearchParams(null);
        setSelectedGroupId("");
        setGroupDraft(EMPTY_GROUP_DRAFT);
        resetStepComposer();
      }

      await refreshGroups();
      showSuccess(
        deletedIds.length
          ? `${deletedIds.length} ${groupLabel}${deletedIds.length === 1 ? "" : "s"} deleted.`
          : groupCopy("No Shared Step Groups were deleted.")
      );
    } catch (error) {
      showError(error, groupCopy("Unable to delete selected Shared Step Groups"));
    }
  };

  const coverageMeta = {
    total: sharedGroups.length,
    totalSteps: sharedGroups.reduce((count, group) => count + (group.step_count || asArray(group.steps).length), 0),
    usedInCases: metrics?.reused_case_count ?? "Unavailable"
  };
  const sharedStepPreview = richTextToPlainText(authoredSharedSteps[0]?.action || authoredSharedSteps[0]?.expected_result || "");
  const sharedStepSectionSummary = sharedStepPreview
    ? `Starts with: ${sharedStepPreview}`
    : isAutomationLibrary ? "Add a named section and its executable instructions." : "No steps yet. Add at least one step so this group is useful across cases.";
  const openTestCaseWorkspace = (testCaseId: string) => {
    setIsUsageDialogOpen(false);
    setLinkedPreviewCaseId(testCaseId);
  };
  const allStepsSelected = Boolean(groupDraft.steps.length) && selectedStepIds.length === groupDraft.steps.length;
  const isSharedGroupWorkspaceOpen = isCreating || Boolean(selectedGroupId);
  const sharedEditorActions: SharedGroupStepActionMenuAction[] = [
    {
      label: isCreating ? groupCopy("Create Shared Step Group") : "Save changes",
      description: isCreating ? "Create this reusable group with its current steps." : "Save the group metadata, parameters, and all step changes together.",
      icon: <SharedGroupStepSaveIcon />,
      onClick: () => void handleSaveGroup(),
      disabled: !canManageSharedStepGroups || !groupDraft.name.trim() || createSharedGroup.isPending || updateSharedGroup.isPending,
      tone: "primary"
    },
    {
      label: "Expand all steps",
      description: "Open every step editor in this group.",
      icon: <SharedGroupStepExpandAllIcon />,
      onClick: () => setExpandedStepIds(groupDraft.steps.map((step) => step.id)),
      disabled: !groupDraft.steps.length
    },
    {
      label: "Collapse all steps",
      description: "Close every step editor in this group.",
      icon: <SharedGroupStepCollapseAllIcon />,
      onClick: () => setExpandedStepIds([]),
      disabled: !expandedStepIds.length
    },
    {
      label: "Copy selected steps",
      description: "Place the selected steps in the clipboard.",
      icon: <SharedGroupStepCopyIcon />,
      onClick: () => copyDraftSteps(selectedStepIds),
      disabled: !selectedStepIds.length
    },
    {
      label: "Duplicate selected steps",
      description: "Create a bulk copy directly after the selected steps.",
      icon: <SharedGroupStepCopyIcon />,
      onClick: () => duplicateDraftSteps(selectedStepIds),
      disabled: !selectedStepIds.length
    },
    {
      label: "Cut selected steps",
      description: "Move the selected steps after you paste them somewhere else.",
      icon: <SharedGroupStepCutIcon />,
      onClick: () => cutDraftSteps(selectedStepIds),
      disabled: !selectedStepIds.length
    },
    {
      label: "Paste at end",
      description: groupCopy("Insert the clipboard steps after the current Shared Step Group's steps."),
      icon: <SharedGroupStepPasteIcon />,
      onClick: () => pasteDraftStepsAt(groupDraft.steps.length),
      disabled: !copiedSteps.length
    },
    {
      label: "Delete selected steps",
      description: "Remove the selected steps from this group.",
      icon: <SharedGroupStepDeleteIcon />,
      onClick: () => deleteDraftSteps(selectedStepIds),
      disabled: !selectedStepIds.length,
      tone: "danger"
    },
    {
      label: "Clear step selection",
      description: "Reset the current multi-step selection without changing any steps.",
      icon: <SelectionToggleIcon checked={false} />,
      onClick: () => setSelectedStepIds([]),
      disabled: !selectedStepIds.length
    }
  ];

  const improveSharedGroupSteps = async (stepIds = selectedStepIds) => {
    if (!canUseSharedStepAi || !appTypeId || !groupDraft.steps.length || isImprovingSteps) return;
    const selected = new Set(stepIds);
    const scope = dataSetScopeRef.current;
    const targetSteps = selected.size ? groupDraft.steps.filter((step) => selected.has(step.id)) : groupDraft.steps;

    setIsImprovingSteps(true);
    try {
      const improvedById = new Map<string, SharedGroupDraftStep>();
      for (const [index, step] of targetSteps.entries()) {
        const response = await api.testCases.rephraseStep({
          app_type_id: appTypeId,
          additional_context: [
            isAutomationLibrary ? "Improve only this reusable automation section name and expected result. Preserve all parameter references and authored intent; do not add or remove execution requirements. Instructions, platform, requests and checks remain unchanged." : "Improve this reusable Shared Step Group step. Keep related steps consistent, preserve @t parameters, remove ambiguity and needless repetition, and keep the result focused on manual action and expected-result authoring."
          ].filter(Boolean).join("\n\n"),
          test_case: {
            title: groupDraft.name || groupCopy("Shared Step Group"),
            description: groupDraft.description,
            parameter_values: resolvedSharedParameterValues
          },
          step: {
            step_order: groupDraft.steps.findIndex((candidate) => candidate.id === step.id) + 1 || index + 1,
            step_type: step.step_type,
            action: step.action,
            expected_result: step.expected_result
          }
        });
        if (dataSetScopeRef.current !== scope) return;
        improvedById.set(step.id, {
          ...step,
          action: response.step.action || step.action,
          expected_result: response.step.expected_result || step.expected_result,
          step_type: step.step_type,
          automation_code: step.automation_code,
          api_request: step.api_request
        });
      }
      setGroupDraft((current) => ({
        ...current,
        steps: current.steps.map((step) => {
          const improved = improvedById.get(step.id);
          const original = targetSteps.find(item => item.id === step.id);
          return improved && original && step.action === original.action && step.expected_result === original.expected_result
            ? { ...step, action: improved.action, expected_result: improved.expected_result } : step;
        })
      }));
      setExpandedStepIds((current) => [...new Set([...current, ...targetSteps.map((step) => step.id)])]);
      showSuccess(`${targetSteps.length} step${targetSteps.length === 1 ? "" : "s"} improved in the draft. Review the changes, then save the group.`);
    } catch (error) {
      showError(error, groupCopy("Unable to improve Shared Step Group steps"));
    } finally {
      setIsImprovingSteps(false);
    }
  };

  return (
    <div className={`page-content page-content--library-full${isAutomationLibrary ? " page-content--automation" : ""}`}>
      {confirmationDialog}
      {instructionStepId && groupDraft.steps.some(step => step.id === instructionStepId) ? <StepAutomationDialog title="Shared Section instructions" subtitle="Edit the reusable section draft; Save Section Group publishes it to linked authoring copies." step={{ ...groupDraft.steps.find(step => step.id === instructionStepId)!, step_order: groupDraft.steps.findIndex(step => step.id === instructionStepId) + 1 }} objectRepository={asArray<AutomationLearningCacheEntry>(sectionObjects.data)} availableParameters={detectedSharedParameters} parameterValues={resolvedSharedParameterValues} onClose={() => setInstructionStepId("")} onSave={input => { setGroupDraft(current => ({ ...current, steps: current.steps.map(step => step.id === instructionStepId ? { ...step, ...input } : step) })); setInstructionStepId(""); }} /> : null}

      <PageHeader
        className={isSharedGroupWorkspaceOpen ? "page-header--workspace-context" : ""}
        eyebrow={isAutomationLibrary ? "Automation assets" : "Test Authoring"}
        title={groupCopy("Shared Step Groups")}
        description={isAutomationLibrary ? "Build reusable automation sections with executable instructions, source, behavior and shared parameter defaults." : "Curate reusable Structured or Gherkin step blocks once, preserve linked parameters, and apply consistent behavior across every connected Test Case."}
        meta={[
          { label: "Groups", value: coverageMeta.total },
          { label: "Reusable steps", value: coverageMeta.totalSteps },
          { label: "Cases Reusing Shared Steps", value: coverageMeta.usedInCases }
        ]}
      />

      {!isSharedGroupWorkspaceOpen ? <QualityMetricStrip ariaLabel="Shared Step metrics" metrics={sharedStepMetricCards(metrics, metricUnavailable).map(metric => metric.label === 'Shared Failure Clusters' && metrics?.failure_cluster_count ? {
        ...metric, detail: <>{metric.detail}<br />{metrics.groups.filter(group => (group.failed_cases || 0) >= 2).slice(0,10).map(group => <span key={group.id}>{group.name} · {group.failed_cases} cases. {(group.failure_evidence || []).slice(0,3).map((entry,index) => <a key={index} href={`/executions?execution=${encodeURIComponent(entry.execution_id)}&testCase=${encodeURIComponent(entry.test_case_id)}`}>Case {entry.test_case_id} Evidence </a>)}</span>)}</>
      } : metric.label === 'Open Defects' && metrics?.open_defect_evidence?.length ? {
        ...metric, detail: <>{metric.detail}<ul>{metrics.open_defect_evidence.map(defect => <li key={defect.issue_id}><a href={`/issues?issue=${encodeURIComponent(defect.issue_id)}`}>{defect.display_id || defect.issue_id} · {defect.title}</a><span> · {defect.group_name} · </span><a href={`/executions?execution=${encodeURIComponent(defect.execution_id)}&testCase=${encodeURIComponent(defect.test_case_id)}`}>Failure Evidence</a></li>)}</ul>{(metrics.open_defect_count || 0) > metrics.open_defect_evidence.length ? <span>Showing the {metrics.open_defect_evidence.length} most recently created defects.</span> : null}</>
      } : metric)} /> : null}
      {metricsQuery.isError ? <p role="status">Shared Step metrics could not be loaded. <button className="text-button" type="button" onClick={() => void metricsQuery.refetch()}>Retry Metrics</button></p> : null}
      <ToastMessage message={message} onDismiss={() => setMessage("")} tone={messageTone} />

      <WorkspaceMasterDetail
        browseView={(
          <Panel
            title={groupCopy("Shared Step Group list")}
            subtitle={appTypeId ? undefined : "Choose an app type to begin."}
          >
            <div className="design-list-toolbar catalog-command-toolbar test-case-catalog-toolbar">
              <div className="catalog-toolbar-discovery" aria-label={groupCopy("Shared Step Group views, search, and selection")}>
                <CatalogViewToggle onChange={setCatalogViewMode} value={catalogViewMode} />
                <CatalogSearchFilter
                  activeFilterCount={Number(Boolean(searchTerm.trim()))}
                  ariaLabel={groupCopy("Search Shared Step Groups")}
                  onChange={setSearchTerm}
                  placeholder="Search group name, description, or step text"
                  subtitle={groupCopy("Find Shared Step Groups by intent, summary, or step content.")}
                  title={groupCopy("Filter Shared Step Groups")}
                  value={searchTerm}
                >
                  <div className="catalog-filter-grid">
                    <div className="catalog-filter-actions">
                      <button className="ghost-button" disabled={!searchTerm.trim()} onClick={() => setSearchTerm("")} type="button">
                        Clear search
                      </button>
                    </div>
                  </div>
                </CatalogSearchFilter>
                <CatalogSelectionControls
                  allSelected={selectedVisibleGroupIds.length === visibleGroupIds.length}
                  canSelectAll={Boolean(visibleGroupIds.length)}
                  onClear={() => setSelectedGroupIds([])}
                  onSelectAll={() => setSelectedGroupIds((current) => Array.from(new Set([...current, ...visibleGroupIds])))}
                  selectedCount={selectedGroupIds.length}
                />
              </div>
              <div className="catalog-toolbar-actions" aria-label={groupCopy("Shared Step Group actions")}>
                {canManageSharedStepGroups ? (<button className="primary-button catalog-selection-button" disabled={!appTypeId || !canManageSharedStepGroups} onClick={beginCreateGroup} type="button">
                  <AddIcon />
                  <span>{groupCopy("New Shared Step Group")}</span>
                </button>) : null}
                {canManageSharedStepGroups ? (<button
                  className="ghost-button danger catalog-selection-button"
                  disabled={!canManageSharedStepGroups || !selectedGroupIds.length || deleteSharedGroup.isPending}
                  onClick={() => void handleDeleteSelectedGroups()}
                  type="button"
                >
                  <TrashIcon />
                  <span>{deleteSharedGroup.isPending ? "Deleting selected" : "Delete selected"}</span>
                </button>) : null}
              </div>
            </div>

            <TileBrowserPane className="test-case-library-scroll" scrollKey={`shared-steps:${projectId}:${appTypeId}`}>
              {sharedGroupsQuery.isLoading ? <TileCardSkeletonGrid label={`Loading ${groupLabel.toLowerCase()}s`} /> : null}
              {!sharedGroupsQuery.isLoading && filteredGroups.length && catalogViewMode === "tile" ? (
                <div className="tile-browser-grid">
                  {filteredGroups.map((group) => {
                    const isActive = !isCreating && selectedGroupId === group.id;
                    const isSelected = selectedGroupIds.includes(group.id);
                    const stepCount = group.step_count || group.steps.length;
                    const usageCount = canViewTestCases ? group.usage_count || 0 : null;
                    const measured = measuredGroupById.get(group.id);
                    const preview = richTextToPlainText(group.steps[0]?.action || group.steps[0]?.expected_result || "") || "No step preview yet";
                    const groupHistory = historyBySharedGroupId[group.id] || [];
                    const history = groupHistory.slice(0, 5);
                    const executedSteps = measured?.executed_steps ?? null;
                    const passedSteps = measured?.passed_steps ?? null;
                    const failedSteps = measured?.failed_steps ?? null;
                    const executionUnavailable = !canViewTestCases ? metricUnavailable : !canViewRunHistory ? "Run and result access is required." : measured?.execution_evidence_reason || metricUnavailable;
                    const passRate = executedSteps ? Math.round((passedSteps || 0) / executedSteps * 100) : null;
                    const completeStepCount = group.steps.filter((step) => (
                      richTextToPlainText(step.action || "").trim()
                      && richTextToPlainText(step.expected_result || "").trim()
                    )).length;
                    const definitionCompleteness = stepCount ? Math.round((completeStepCount / stepCount) * 100) : 0;
                    const runCount = measured?.run_count ?? null;
                    const latestRun = history[0];
                    const cardTone = ["failed", "blocked"].includes(latestRun?.status || "")
                      ? "is-risk"
                      : !stepCount || !usageCount || (passRate !== null && passRate < 70)
                        ? "is-warning"
                        : "is-healthy";

                    return (
                      <article
                        className={["record-card tile-card test-case-card test-case-catalog-card shared-step-group-tile-card", cardTone, isActive ? "is-active" : ""].filter(Boolean).join(" ")}
                        key={group.id}
                        onClick={(event) => {
                          if ((event.target as HTMLElement).closest("a, button, input, label, select, textarea")) {
                            return;
                          }
                          openSharedGroupWorkspace(group.id);
                        }}
                      >
                        <div className="tile-card-main">
                          <div className="tile-card-select-row">
                            <label className="checkbox-field" onClick={(event) => event.stopPropagation()}>
                              <input
                                aria-label={`Select ${groupLabel} ${group.name}`}
                                checked={isSelected}
                                onChange={(event) => {
                                  setSelectedGroupIds((current) =>
                                    event.target.checked
                                      ? [...current, group.id]
                                      : current.filter((groupId) => groupId !== group.id)
                                  );
	                                }}
		                                type="checkbox"
		                              />
		                            </label>
		                            <EntityIdBadge icon={<SharedStepsIconGraphic size={16} />} value={group.display_id || group.id} />
		                          </div>
	                          <div className="tile-card-header">
			                            <button
                                  aria-current={isActive ? "page" : undefined}
                                  className="tile-card-title-group test-case-card-title-group test-case-card-title-group--identity tile-card-open-button"
                                  onClick={() => openSharedGroupWorkspace(group.id)}
                                  type="button"
                                >
		                              <strong>{group.name}</strong>
		                            </button>
	                          </div>
                          <RichTextContent className="tile-card-description" value={group.description} fallback={preview} />
                          <div className="tile-card-progress-stack shared-step-group-progress-stack">
                            <TileCardProgress
                              breakdown={{ total: stepCount, segments: [
                                { key: "covered", label: "Complete steps", count: completeStepCount },
                                { key: "uncovered", label: "Incomplete steps", count: stepCount - completeStepCount }
                              ] }}
                              displayValue={stepCount ? `${definitionCompleteness}%` : "No steps"}
                              label="Step completeness"
                              title={stepCount ? `${completeStepCount} of ${stepCount} steps include both an action and expected result` : "No steps are defined"}
                              tone={!stepCount ? "neutral" : definitionCompleteness === 100 ? "success" : definitionCompleteness >= 60 ? "warning" : "danger"}
                              value={stepCount ? definitionCompleteness : null}
                            />
                            <TileCardProgress
                              breakdown={{ total: executedSteps ?? 0, segments: [
                                { key: "passed", label: "Passed", count: passedSteps ?? 0 },
                                { key: "failed", label: "Failed", count: failedSteps ?? 0 }
                              ] }}
                              displayValue={passRate === null ? "Unavailable" : `${passRate}%`}
                              label="Shared Step Pass Rate"
                              title={executedSteps ? `${passedSteps} passed of ${executedSteps} recorded passed/failed shared step outcomes in the last 90 days. Case failures do not imply shared step failures.` : measured?.execution_evidence_reason || "No recorded shared step execution outcomes"}
                              tone={passRate === null ? "neutral" : passRate >= 80 ? "success" : passRate >= 60 ? "warning" : "danger"}
                              value={passRate}
                            />
                          </div>
                          <div className="tile-card-metric-grid shared-step-group-tile-metrics" aria-label={`${group.name} metrics`}>
                            <TileCardMetric
                              label="Steps"
                              title={`${stepCount} steps in this group; ${completeStepCount} include an action and expected result.`}
                              tone={stepCount ? "info" : "neutral"}
                              value={stepCount}
                            />
                            <TileCardMetric
                              label="Case Reuse"
                              title={canViewTestCases ? `${usageCount} distinct current test cases use this group.` : "Test case access is required."}
                              tone={usageCount ? "success" : "neutral"}
                              value={usageCount ?? "Unavailable"}
                            />
                            <TileCardMetric
                              label="Executed Steps"
                              title={executedSteps === null ? executionUnavailable : `${executedSteps} recorded passed or failed shared-step outcomes across ${runCount} runs in the last 90 days.`}
                              tone={executedSteps ? "info" : "neutral"}
                              value={executedSteps ?? "Unavailable"}
                            />
                            <TileCardMetric
                              label="Failed Steps"
                              title={failedSteps === null ? executionUnavailable : `${failedSteps} recorded failed shared-step outcomes across ${measured?.failed_cases ?? 0} distinct cases in the last 90 days.`}
                              tone={failedSteps ? "danger" : executedSteps ? "success" : "neutral"}
                              value={failedSteps ?? "Unavailable"}
                            />
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : null}
              {!sharedGroupsQuery.isLoading && filteredGroups.length && catalogViewMode === "list" ? (
                <DataTable
                  columns={sharedGroupListColumns}
                  emptyMessage={groupCopy("No Shared Step Groups match the current search.")}
                  getRowClassName={(group) => (!isCreating && selectedGroupId === group.id ? "is-active-row" : "")}
                  getRowKey={(group) => group.id}
                  onRowClick={(group) => openSharedGroupWorkspace(group.id)}
                  renderRowActions={(group) => (
                    <CatalogActionMenu
                      actions={[
                        {
                          label: "Open group",
                          description: groupCopy("Open this Shared Step Group in the workspace."),
                          icon: <OpenIcon />,
                          onClick: () => openSharedGroupWorkspace(group.id)
                        },
                        {
                          label: "View usage",
                          description: group.usage_count
                            ? "See which test cases currently reuse this group."
                            : "No linked test cases are using this group yet.",
                          icon: <LayersIcon />,
                          onClick: () => openSharedGroupUsage(group.id),
                          disabled: !group.usage_count
                        },
                        {
                          label: "Delete group",
                          description: groupCopy("Delete this Shared Step Group and keep linked case steps as local copies."),
                          icon: <TrashIcon />,
                          onClick: () => void handleDeleteSharedGroupItem(group),
                          disabled: !canManageSharedStepGroups || deleteSharedGroup.isPending,
                          tone: "danger" as const
                        }
                      ]}
                      label={`${group.name} actions`}
                    />
                  )}
                  rows={filteredGroups}
                  storageKey="hellotest:shared-steps:list-columns"
                />
              ) : null}
              {!sharedGroupsQuery.isLoading && !filteredGroups.length ? (
                sharedGroups.length ? (
                  <div className="empty-state compact">{groupCopy("No Shared Step Groups match the current search.")}</div>
                ) : (
                  <div className="empty-state compact">
                    <div>{groupCopy("No Shared Step Groups exist for this app type yet.")}</div>
                    {canManageSharedStepGroups ? (<button className="primary-button" disabled={!appTypeId || !canManageSharedStepGroups} onClick={beginCreateGroup} type="button">Create first group</button>) : null}
                  </div>
                )
              ) : null}
            </TileBrowserPane>
          </Panel>
        )}
        detailView={(
          <Panel
            title={groupCopy("Shared Step Group workspace")}
            subtitle={selectedGroupId || isCreating ? isAutomationLibrary ? "Edit reusable sections and instructions for insertion into automation cases." : "Edit the Shared Step Group and keep its step sequence ready for test case insertion." : groupCopy("Select a Shared Step Group or create a new one.")}
          >
            {selectedGroupId || isCreating ? (
              <form className="detail-stack shared-step-workspace-form" onSubmit={(event) => void handleSaveGroup(event)}>
                <div className="shared-step-workspace-nav">
                  <WorkspaceBackButton label={groupCopy("Back to Shared Step Group list")} onClick={closeWorkspace} />
                  <div className="shared-step-workspace-primary-actions">
                    <button className="ghost-button compact" onClick={() => setIsParameterDialogOpen(true)} type="button">
                      <SharedGroupParameterIcon />
                      <span>{detectedSharedParameters.length ? `Group Params · ${detectedSharedParameters.length}` : "Group Params"}</span>
                    </button>
                    {!isCreating && selectedGroup && canViewTestCases ? (
                      <button className="ghost-button compact" disabled={!selectedGroup.usage_count} onClick={() => setIsUsageDialogOpen(true)} type="button">
                        <LinkedCasesIcon />
                        <span>{selectedGroup.usage_count ? `Linked cases · ${selectedGroup.usage_count}` : "Linked cases"}</span>
                      </button>
                    ) : null}
                    {!isAutomationLibrary ? <button
                      aria-pressed={isVisualBuilderActive}
                      className="ghost-button compact"
                      disabled={groupDraft.authoring_mode === "gherkin"}
                      onClick={() => setIsVisualBuilderActive((current) => !current)}
                      type="button"
                    >
                      <LayersIcon />
                      <span>{isVisualBuilderActive ? "Step list" : "Visual builder"}</span>
                    </button> : null}
                    {canUseSharedStepAi ? (
                      <button className="ghost-button compact" disabled={groupDraft.authoring_mode === "gherkin" || !groupDraft.steps.length || isImprovingSteps} onClick={() => void improveSharedGroupSteps()} title={groupDraft.authoring_mode === "gherkin" ? "Switch to Structured to improve individual steps" : undefined} type="button">
                        <SparkIcon size={16} />
                        <span>{isImprovingSteps ? "Improving…" : selectedStepIds.length ? `AI Improve · ${selectedStepIds.length}` : isAutomationLibrary ? "AI Improve Sections" : "AI Improve Steps"}</span>
                      </button>
                    ) : null}
                  </div>
                </div>
                <div aria-label={groupCopy("Shared Step Group authoring format")} className="test-authoring-mode-card shared-step-authoring-mode-card">
                  {isAutomationLibrary ? <div className="test-authoring-mode-toggle" role="tablist" aria-label="Shared Section Group authoring mode">
                    {(["instructions", "source", "gherkin"] as const).filter(view => view !== "source" || canViewSectionCode).map(view => (
                      <button key={view} id={`shared-sections-${view}-tab`} type="button" role="tab"
                        aria-selected={automationSectionView === view} aria-controls="shared-step-group-authoring-panel"
                        tabIndex={automationSectionView === view ? 0 : -1}
                        className={automationSectionView === view ? "is-active" : ""}
                        onClick={() => setAutomationSectionView(view)}
                        onKeyDown={event => {
                          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                          event.preventDefault();
                          const modes = (["instructions", "source", "gherkin"] as const).filter(mode => mode !== "source" || canViewSectionCode);
                          const index = modes.indexOf(view);
                          const next = event.key === "Home" ? modes[0] : event.key === "End" ? modes[modes.length - 1] : modes[(index + (event.key === "ArrowRight" ? 1 : -1) + modes.length) % modes.length];
                          setAutomationSectionView(next);
                          requestAnimationFrame(() => document.getElementById(`shared-sections-${next}-tab`)?.focus());
                        }}
                      >{view === "instructions" ? "Instructions" : view === "source" ? "Source" : "Gherkin"}</button>
                    ))}
                  </div> : (                  <div className="test-authoring-mode-toggle" role="tablist" aria-label={groupCopy("Shared Step Group authoring mode")}>
                    <button
                      aria-controls="shared-step-group-authoring-panel"
                      aria-selected={groupDraft.authoring_mode === "structured"}
                      className={groupDraft.authoring_mode === "structured" ? "is-active" : ""}
                      onClick={() => selectSharedGroupAuthoringMode("structured")}
                      role="tab"
                      tabIndex={groupDraft.authoring_mode === "structured" ? 0 : -1}
                      type="button"
                    >Structured</button>
                    <button
                      aria-controls="shared-step-group-authoring-panel"
                      aria-selected={groupDraft.authoring_mode === "gherkin"}
                      className={groupDraft.authoring_mode === "gherkin" ? "is-active" : ""}
                      onClick={() => selectSharedGroupAuthoringMode("gherkin")}
                      role="tab"
                      tabIndex={groupDraft.authoring_mode === "gherkin" ? 0 : -1}
                      type="button"
                    >Gherkin</button>
                  </div>) }
                </div>
                <div id="shared-step-group-authoring-panel" role="tabpanel" aria-labelledby={isAutomationLibrary ? `shared-sections-${automationSectionView}-tab` : undefined}>
                <div className="editor-accordion">
                  <SharedStepAccordionSection
                    countLabel={groupDraft.name.trim() ? "Ready" : "Draft"}
                    isExpanded={expandedWorkspaceSections.details}
                    onToggle={() =>
                      setExpandedWorkspaceSections((current) => ({ ...current, details: !current.details }))
                    }
                    summary={isAutomationLibrary ? "Set the group name and description before curating reusable automation sections." : "Set the Shared Step Group name and description before curating the linked reusable steps."}
                    title={groupCopy("Shared Step Group details")}
                  >
                    <div className="form-grid">
                      <div className="record-grid">
                        <FormField label="Group name" required>
                          <input
                            data-autofocus="true"
                            required
                            value={groupDraft.name}
                            onChange={(event) => setGroupDraft((current) => ({ ...current, name: event.target.value }))}
                          />
                        </FormField>
                      </div>

                      <FormField label="Description">
                        <RichTextEditor
                          appearance="canonical"
                          rows={3}
                          value={groupDraft.description}
                          onChange={(description) => setGroupDraft((current) => ({ ...current, description }))}
                        />
                      </FormField>
                    </div>
                  </SharedStepAccordionSection>

                  <SharedStepAccordionSection
                    countLabel={`${authoredSharedSteps.length} ${isAutomationLibrary ? "section" : "step"}${authoredSharedSteps.length === 1 ? "" : "s"}`}
                    isExpanded={expandedWorkspaceSections.steps}
                    onToggle={() =>
                      setExpandedWorkspaceSections((current) => ({ ...current, steps: !current.steps }))
                    }
                    summary={sharedStepSectionSummary}
                    title={isAutomationLibrary ? "Sections" : "Steps"}
                  >
                    {isAutomationLibrary ? automationSectionView === "gherkin" ? (
                      <GherkinEditor
                        value={buildAutomationGherkin(groupDraft.name, automationSections, linkedDataRow || undefined, { repository: asArray<AutomationLearningCacheEntry>(sectionObjects.data), parameterValues: resolvedSharedParameterValues })}
                        featureTitle={groupDraft.name} readOnly minimalBehaviorEditor onChange={() => undefined}
                        parameterValues={resolvedSharedParameterValues} availableParameters={detectedSharedParameters}
                      />
                    ) : automationSectionView === "source" && canViewSectionCode ? (
                      <section className="automation-full-source" aria-label="Shared Section Group source">
                        <div className="automation-source-toolbar">
                          <button className="ghost-button compact" type="button" onClick={() => { void navigator.clipboard?.writeText(automationSections.map(automationSectionSource).join("\n\n")).catch(error => showError(error, "Unable to copy section source.")); }}><CopyIcon size={15} />Copy full source</button>
                        </div>
                        <AutomationSourceSections steps={automationSections} onCopy={source => { void navigator.clipboard?.writeText(source).catch(error => showError(error, "Unable to copy section source.")); }} />
                      </section>
                    ) : (
                      <SharedAutomationSectionsEditor
                        key={`${projectId}:${appTypeId}:${selectedGroupId || "new"}`}
                        sections={automationSections} view="instructions"
                        canEdit={canManageSharedStepGroups && canEditSectionInstructions}
                        canViewCode={canViewSectionCode}
                        parameters={detectedSharedParameters} values={resolvedSharedParameterValues}
                        repository={asArray<AutomationLearningCacheEntry>(sectionObjects.data)}
                        onUpdate={(id, input) => updateDraftStep(id, sharedSectionInput(input))}
                        onInsert={(index, input) => insertDraftStepAt(index, sharedSectionInput(input))}
                        onMove={moveDraftStep} onCopy={copyDraftSteps} onCut={cutDraftSteps}
                        onPaste={pasteDraftStepsAt} onRemove={deleteDraftSteps}
                        onEditInstructions={id => setInstructionStepId(id)}
                        onImprove={canUseSharedStepAi && !isImprovingSteps ? id => { void improveSharedGroupSteps([id]); } : undefined}
                        canPaste={Boolean(copiedSteps.length)} selectedIds={selectedStepIds}
                        onSelect={toggleDraftStepSelected}
                        onSelectAll={checked => setSelectedStepIds(checked ? groupDraft.steps.map(step => step.id) : [])}
                      />
                    ) : groupDraft.authoring_mode === "gherkin" ? (
                      <SharedStepGherkinEditor
                        availableParameters={detectedSharedParameters}
                        groupName={groupDraft.name}
                        onChange={(gherkin_document) => setGroupDraft((current) => ({ ...current, gherkin_document }))}
                        parameterValues={resolvedSharedParameterValues}
                        value={groupDraft.gherkin_document}
                      />
                    ) : (isVisualBuilderActive ? (
                      <VisualTestBuilder testSteps={visualSharedSteps} />
                    ) : (
                    <div className="step-editor step-editor--embedded step-editor--shared">
                      {!isCreating && selectedGroup ? (
                        <div className="detail-summary">
                          <strong>
                            {selectedGroup.usage_count
                              ? `Used in ${selectedGroup.usage_count} test case${selectedGroup.usage_count === 1 ? "" : "s"}`
                              : "Not used in any test cases yet"}
                          </strong>
                          <span>
                            {selectedGroup.usage_count
                              ? groupCopy("Editing this Shared Step Group updates every linked test case while preserving execution history snapshots.")
                              : "Once this group is inserted into a test case, linked case usage will appear here."}
                          </span>
                        </div>
                      ) : null}

                      {!groupDraft.steps.length ? (
                        <div className="empty-state compact">
                          <div>No steps yet. Add at least one step so this group is useful across cases.</div>
                          {stepInsertIndex === null ? (
                            <button className="ghost-button" onClick={() => activateStepInsert(0)} type="button">Add first step</button>
                          ) : null}
                        </div>
                      ) : null}

                      <div className="action-row step-editor-toolbar shared-step-editor-toolbar">
                        <label className="checkbox-field step-select-all">
                          <input
                            checked={allStepsSelected}
                            disabled={!groupDraft.steps.length}
                            onChange={(event) =>
                              setSelectedStepIds(event.target.checked ? groupDraft.steps.map((step) => step.id) : [])
                            }
                            type="checkbox"
                          />
                          Select all steps
                        </label>
                        <div className="shared-step-editor-toolbar-actions">
                          <SharedGroupStepActionMenu
                            actions={sharedEditorActions}
                            className="step-card-menu--inline step-card-menu--inline-right"
                            label="Step actions"
                            openOnHover
                            previewActions={sharedEditorActions}
                          />
                          <SharedGroupStepIconButton
                            ariaLabel="Add step"
                            onClick={() => activateStepInsert(groupDraft.steps.length)}
                            title="Add step"
                            type="button"
                          >
                            <SharedGroupStepInsertIcon />
                          </SharedGroupStepIconButton>
                        </div>
                      </div>

                      <div className="step-list">
                        {!groupDraft.steps.length ? (
                          <InlineSharedGroupStepInsertSlot
                            availableParameters={detectedSharedParameters}
                            draft={newStepDraft}
                            index={0}
                            isActive={stepInsertIndex === 0}
                            parameterValues={resolvedSharedParameterValues}
                            isVisibleByDefault={true}
                            onActivate={() => activateStepInsert(0)}
                            onCancel={resetStepComposer}
                            onChange={setNewStepDraft}
                            onSubmit={handleInsertStep}
                          />
                        ) : null}

                        {groupDraft.steps.map((step, index) => (
                          <Fragment key={step.id}>
                            <InlineSharedGroupStepInsertSlot
                              availableParameters={detectedSharedParameters}
                              draft={newStepDraft}
                              index={index}
                              isActive={stepInsertIndex === index}
                              parameterValues={resolvedSharedParameterValues}
                              onActivate={() => activateStepInsert(index)}
                              onCancel={resetStepComposer}
                              onChange={setNewStepDraft}
                              onSubmit={handleInsertStep}
                            />
                            <SharedGroupDraftStepCard
                              availableParameters={detectedSharedParameters}
                              onEditInstructions={canManageSharedStepGroups && canEditSectionInstructions ? () => setInstructionStepId(step.id) : undefined}
                              canMoveDown={index < groupDraft.steps.length - 1}
                              canMoveUp={index > 0}
                              canPaste={Boolean(copiedSteps.length)}
                              isExpanded={expandedStepIds.includes(step.id)}
                              isSelected={selectedStepIds.includes(step.id)}
                              parameterValues={resolvedSharedParameterValues}
                              onChange={(input) => updateDraftStep(step.id, input)}
                              onCopy={() => copyDraftSteps([step.id])}
                              onCut={() => cutDraftSteps([step.id])}
                              onDelete={() => deleteDraftSteps([step.id])}
                              onChangeStepType={(nextType) => handleChangeDraftStepType(step.id, nextType)}
                              onInsertAbove={() => activateStepInsert(index)}
                              onInsertBelow={() => activateStepInsert(index + 1)}
                              onMoveDown={() => moveDraftStep(step.id, "down")}
                              onMoveUp={() => moveDraftStep(step.id, "up")}
                              onPasteAbove={() => pasteDraftStepsAt(index)}
                              onPasteBelow={() => pasteDraftStepsAt(index + 1)}
                              onToggle={() => toggleDraftStepExpanded(step.id)}
                              onToggleSelect={(checked) => toggleDraftStepSelected(step.id, checked)}
                              step={step}
                              stepNumber={index + 1}
                            />
                            {index === groupDraft.steps.length - 1 ? (
                              <InlineSharedGroupStepInsertSlot
                                availableParameters={detectedSharedParameters}
                                draft={newStepDraft}
                                index={index + 1}
                                isActive={stepInsertIndex === index + 1}
                                parameterValues={resolvedSharedParameterValues}
                                onActivate={() => activateStepInsert(index + 1)}
                                onCancel={resetStepComposer}
                                onChange={setNewStepDraft}
                                onSubmit={handleInsertStep}
                              />
                            ) : null}
                          </Fragment>
                        ))}
                      </div>
                    </div>
                    ))}
                  </SharedStepAccordionSection>
                  <SharedStepAccordionSection
                    countLabel={groupDraft.test_data_set_id ? "1 iteration" : "None"}
                    isExpanded={expandedWorkspaceSections.dataSets}
                    onToggle={() => setExpandedWorkspaceSections((current) => ({ ...current, dataSets: !current.dataSets }))}
                    summary={isAutomationLibrary ? "One data row supplies defaults to every automation case that uses this group." : "One data row supplies the same defaults to every linked test case in either authoring format."}
                    title="Data Sets"
                  >
                    <AuthoringDataSetPanel
                      dataSet={linkedDataSet}
                      linkedDataSetId={groupDraft.test_data_set_id}
                      isLoading={testDataSetsQuery.isLoading}
                      error={testDataSetsQuery.isError ? "Data sets could not be loaded." : undefined}
                      onRetry={() => void testDataSetsQuery.refetch()}
                      gherkin={groupDraft.authoring_mode === "gherkin"}
                      singleIteration
                      selectedRowIndex={groupDraft.test_data_row_index}
                      canView={canViewTestData}
                      canLink={canLinkTestData}
                      canCreate={canCreateAndLinkTestData}
                      onCreate={openDataSetCreator}
                      onLink={openDataSetPicker}
                      onUnlink={() => setGroupDraft((current) => ({ ...current, test_data_set_id: null, test_data_row_index: 0 }))}
                      onManageParameters={() => setIsParameterDialogOpen(true)}
                      hasParameters={detectedSharedParameters.length > 0}
                      onDownloadTemplate={() => downloadParameterCsvTemplate(detectedSharedParameters, "shared-step-test-params-template.csv")}
                    />
                  </SharedStepAccordionSection>
                </div>
                </div>

                <div className="action-row">
                  {canManageSharedStepGroups ? (<button className="primary-button" disabled={!canManageSharedStepGroups || createSharedGroup.isPending || updateSharedGroup.isPending} type="submit">
                    {isCreating ? (createSharedGroup.isPending ? "Creating…" : groupCopy("Create Shared Step Group")) : (updateSharedGroup.isPending ? "Saving…" : groupCopy("Save Shared Step Group"))}
                  </button>) : null}
                  {isCreating ? (
                    <button className="ghost-button" onClick={closeWorkspace} type="button">
                      Cancel
                    </button>
                  ) : null}
                  {!isCreating && selectedGroup ? (
                    (canManageSharedStepGroups ? (<button className="ghost-button danger" disabled={!canManageSharedStepGroups || deleteSharedGroup.isPending} onClick={() => void handleDeleteGroup()} type="button">
                      Delete group
                    </button>) : null)
                  ) : null}
                </div>
              </form>
            ) : (
              <div className="empty-state compact">
                {selectedProject && selectedAppType
                  ? `Select a ${groupLabel} for ${selectedProject.name} / ${selectedAppType.name}, or create a new one.`
                  : groupCopy("Choose a project and app type, then select a Shared Step Group or create a new one.")}
              </div>
            )}
          </Panel>
        )}
        isDetailOpen={Boolean(selectedGroupId) || isCreating}
      />

      {isDataSetCreatorOpen && canCreateAndLinkTestData ? <ResourceModalShell
        className="resource-modal-card--test-data"
        closeDisabled={createTestDataSet.isPending}
        onClose={() => {
          if (createTestDataSet.isPending) return;
          setIsDataSetCreatorOpen(false);
          setNewDataSetDraft(buildEmptyDataSetDraft(defaultDataSetMode));
        }}
        title="Create Test Data Set"
      >
        <DataSetForm
          maxRows={1}
          dataSetModeOptions={dataSetModeOptions}
          draft={newDataSetDraft}
          isSubmitting={createTestDataSet.isPending}
          onChange={setNewDataSetDraft}
          onSubmit={handleCreateAndLinkDataSet}
          savedDataSets={testDataSets}
          submitLabel={createTestDataSet.isPending ? "Creating…" : "Create and Select"}
        />
      </ResourceModalShell> : null}

      {isDataSetLinkerOpen && canLinkTestData ? <TestDataSetPickerDialog
        singleIteration
        canCreateDataSet={canCreateAndLinkTestData}
        dataSets={testDataSets}
        isLoading={testDataSetsQuery.isLoading}
        error={testDataSetsQuery.isError ? "Data sets could not be loaded." : undefined}
        onRetry={() => void testDataSetsQuery.refetch()}
        search={dataSetSearch}
        selectedId={dataSetLinkDraftId}
        onSearchChange={setDataSetSearch}
        onSelect={setDataSetLinkDraftId}
        onClose={() => {
          setIsDataSetLinkerOpen(false);
          setDataSetLinkDraftId("");
          setDataSetSearch("");
        }}
        onCreateNew={() => {
          setIsDataSetLinkerOpen(false);
          openDataSetCreator();
        }}
        onConfirm={() => {
          const selectedDataSet = testDataSets.find((dataSet) => dataSet.id === dataSetLinkDraftId);
          if (!selectedDataSet || (selectedDataSet.mode === "table" && selectedDataSet.rows.length !== 1)) return;
          setGroupDraft((current) => ({
            ...current,
            test_data_set_id: dataSetLinkDraftId,
            test_data_row_index: 0
          }));
          setIsDataSetLinkerOpen(false);
          setDataSetSearch("");
          showSuccess(groupCopy("Data set selected. Save the Shared Step Group to keep the link. Every linked test case inherits this row."));
        }}
      /> : null}

      {isParameterDialogOpen ? (
        <StepParameterDialog
          headerContent={<div className="run-data-actions"><p>Saved group values supply defaults. A linked data row overrides those defaults. Test Case, Suite, and Run data can override group data when enabled.</p><button className="ghost-button template-download-action" type="button" disabled={!detectedSharedParameters.length} onClick={() => downloadParameterCsvTemplate(detectedSharedParameters, "shared-step-test-params-template.csv")}>Download Test Params Template</button></div>}
          onChange={(name, value) =>
            setSharedParameterValues((current) => ({
              ...current,
              [name]: value
            }))
          }
          onClose={() => setIsParameterDialogOpen(false)}
          parameters={detectedSharedParameters.map((parameter) => sensitiveDataParameterNames.includes(parameter.name) ? { ...parameter, sensitive: true } : parameter)}
          allowSensitiveValueOverrides
          inheritedParameterNames={sensitiveDataParameterNames}
          getInputState={(parameter) => ({
            disabled: !canManageSharedStepGroups,
            hint: Object.prototype.hasOwnProperty.call(linkedDataParameterValues, parameter.name) || sensitiveDataParameterNames.includes(parameter.name)
              ? "This field edits the fallback group default. A linked data row takes precedence while linked; private values stay hidden." : undefined
          })}
          previewValues={resolvedSharedParameterValues}
          scopeLabels={{ t: groupCopy("Shared Step Group") }}
          subtitle={groupCopy("Detected @params from the current Shared Step Group. These values are previewed inline so reusable flows stay readable.")}
          title={groupCopy("Shared Step Group Params")}
          values={sharedParameterValues}
        />
      ) : null}

      {isUsageDialogOpen && selectedGroup && canViewTestCases ? (
        <SharedStepUsageDialog
          groupName={selectedGroup.name}
          onClose={() => setIsUsageDialogOpen(false)}
          onViewTestCase={openTestCaseWorkspace}
          usedTestCases={selectedGroup.used_test_cases || []}
        />
      ) : null}

      {linkedPreviewCase && canViewTestCases ? (
        <LinkedTestCaseModal
          appTypeName={selectedAppType?.name || ""}
          projectName={selectedProject?.name || ""}
          requirements={requirements}
          suites={suites}
          testCase={linkedPreviewCase}
          onClose={() => setLinkedPreviewCaseId("")}
        />
      ) : null}
    </div>
  );
}

function SharedStepUsageDialog({
  groupName,
  usedTestCases,
  onClose,
  onViewTestCase
}: {
  groupName: string;
  usedTestCases: Array<{
    id: string;
    title: string;
    status: string | null;
    referenced_step_count: number;
  }>;
  onClose: () => void;
  onViewTestCase: (testCaseId: string) => void;
}) {
  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div
        aria-labelledby="shared-step-usage-title"
        aria-modal="true"
        className="modal-card shared-step-usage-modal"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
      >
        <div className="import-modal-header">
          <div className="import-modal-title">
            <p className="dialog-context-label">Linked cases</p>
            <div className="modal-title-info-row">
              <h2 className="dialog-title" id="shared-step-usage-title">{groupName}</h2>
              <InfoTooltip
                content="These test cases are currently linked to this Shared Step Group."
                label="Linked cases information"
              />
            </div>
          </div>
          <button aria-label="Close linked cases dialog" className="ghost-button" onClick={onClose} type="button">
            Close
          </button>
        </div>

        <div className="stack-list">
          {usedTestCases.map((testCase) => (
            <div className="stack-item shared-step-usage-row" key={testCase.id}>
              <div className="shared-step-usage-copy">
                <strong>{testCase.title}</strong>
                <span>{testCase.referenced_step_count} linked step{testCase.referenced_step_count === 1 ? "" : "s"} from this group</span>
              </div>
              <div className="shared-step-usage-actions">
                <StatusBadge value={testCase.status || "draft"} />
                <button className="ghost-button inline-button" onClick={() => onViewTestCase(testCase.id)} type="button">
                  <TileCardLinkIcon />
                  <span>View test case</span>
                </button>
              </div>
            </div>
          ))}
          {!usedTestCases.length ? <div className="empty-state compact">No linked test cases yet.</div> : null}
        </div>
      </div>
    </div>
  );
}

function SharedGroupStepIconButton({
  children,
  ariaLabel,
  title,
  onClick,
  disabled = false,
  type = "button"
}: {
  children: ReactNode;
  ariaLabel: string;
  title: string;
  onClick: () => void;
  disabled?: boolean;
  type?: "button" | "submit" | "reset";
}) {
  return (
    <button aria-label={ariaLabel} className="step-action-button" disabled={disabled} onClick={onClick} title={title} type={type}>
      {children}
    </button>
  );
}

function SharedGroupStepIconShell({ children }: { children: ReactNode }) {
  return (
    <svg aria-hidden="true" fill="none" height="16" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.9" viewBox="0 0 24 24" width="16">
      {children}
    </svg>
  );
}

function SharedGroupStepInsertIcon() {
  return (
    <SharedGroupStepIconShell>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
      <path d="M7 5h10" />
      <path d="M7 19h10" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupParameterIcon() {
  return (
    <SharedGroupStepIconShell>
      <path d="M5 7h14" />
      <path d="M5 12h14" />
      <path d="M5 17h14" />
      <circle cx="10" cy="7" r="2.1" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r="2.1" fill="currentColor" stroke="none" />
      <circle cx="11.5" cy="17" r="2.1" fill="currentColor" stroke="none" />
      <path d="M4 11.5a3.7 3.7 0 0 0 0 1" />
      <path d="M3.1 9.4 4.3 10" />
      <path d="M4.3 14 3.1 14.6" />
      <path d="M2.5 12h1.2" />
    </SharedGroupStepIconShell>
  );
}

function LinkedCasesIcon() {
  return (
    <SharedGroupStepIconShell>
      <path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 1 0-7.07-7.07L10.8 5.1" />
      <path d="M14 11a5 5 0 0 0-7.07 0L4.8 13.12a5 5 0 0 0 7.07 7.07l1.33-1.29" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupStepInsertAboveIcon() {
  return (
    <SharedGroupStepIconShell>
      <path d="M12 19V7" />
      <path d="m8.5 10.5 3.5-3.5 3.5 3.5" />
      <path d="M6 4h12" />
      <path d="M8 15h8" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupStepInsertBelowIcon() {
  return (
    <SharedGroupStepIconShell>
      <path d="M12 5v12" />
      <path d="m8.5 13.5 3.5 3.5 3.5-3.5" />
      <path d="M8 9h8" />
      <path d="M6 20h12" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupStepMoveUpIcon() {
  return (
    <SharedGroupStepIconShell>
      <path d="m12 6-4 4" />
      <path d="m12 6 4 4" />
      <path d="M12 6v12" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupStepMoveDownIcon() {
  return (
    <SharedGroupStepIconShell>
      <path d="m12 18-4-4" />
      <path d="m12 18 4-4" />
      <path d="M12 6v12" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupStepExpandAllIcon() {
  return (
    <SharedGroupStepIconShell>
      <path d="M12 12V4" />
      <path d="m8.5 7.5 3.5-3.5 3.5 3.5" />
      <path d="M12 12v8" />
      <path d="m8.5 16.5 3.5 3.5 3.5-3.5" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupStepSaveIcon() {
  return (
    <SharedGroupStepIconShell>
      <path d="M5 4h12l2 2v14H5z" /><path d="M8 4v6h8V4" /><path d="M8 20v-6h8v6" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupStepCollapseAllIcon() {
  return (
    <SharedGroupStepIconShell>
      <path d="M12 4v8" />
      <path d="m8.5 8.5 3.5 3.5 3.5-3.5" />
      <path d="M12 20v-8" />
      <path d="m8.5 15.5 3.5-3.5 3.5 3.5" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupStepCopyIcon() {
  return (
    <SharedGroupStepIconShell>
      <rect x="9" y="9" width="10" height="10" rx="2" />
      <path d="M7 15H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v1" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupStepCutIcon() {
  return (
    <SharedGroupStepIconShell>
      <circle cx="6" cy="7" r="2" />
      <circle cx="6" cy="17" r="2" />
      <path d="M8 8.5 19 18" />
      <path d="M8 15.5 19 6" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupStepPasteIcon() {
  return (
    <SharedGroupStepIconShell>
      <path d="M8 5.5A2.5 2.5 0 0 1 10.5 3h3A2.5 2.5 0 0 1 16 5.5V7H8z" />
      <path d="M7 7h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z" />
      <path d="M12 10v6" />
      <path d="m9.5 13.5 2.5 2.5 2.5-2.5" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupStepPasteAboveIcon() {
  return (
    <SharedGroupStepIconShell>
      <path d="M8 5.5A2.5 2.5 0 0 1 10.5 3h3A2.5 2.5 0 0 1 16 5.5V7H8z" />
      <path d="M7 7h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z" />
      <path d="M12 16V10" />
      <path d="m8.5 12.5 3.5-3.5 3.5 3.5" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupStepPasteBelowIcon() {
  return (
    <SharedGroupStepIconShell>
      <path d="M8 5.5A2.5 2.5 0 0 1 10.5 3h3A2.5 2.5 0 0 1 16 5.5V7H8z" />
      <path d="M7 7h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z" />
      <path d="M12 10v6" />
      <path d="m8.5 15.5 3.5 3.5 3.5-3.5" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupStepDeleteIcon() {
  return (
    <SharedGroupStepIconShell>
      <path d="M4 7h16" />
      <path d="M9 7V5.8A1.8 1.8 0 0 1 10.8 4h2.4A1.8 1.8 0 0 1 15 5.8V7" />
      <path d="M7 7l.8 11.1A2 2 0 0 0 9.8 20h4.4a2 2 0 0 0 2-1.9L17 7" />
      <path d="M10 11v5" />
      <path d="M14 11v5" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupStepKebabIcon() {
  return (
    <SharedGroupStepIconShell>
      <circle cx="12" cy="6" r="1.5" />
      <circle cx="12" cy="12" r="1.5" />
      <circle cx="12" cy="18" r="1.5" />
    </SharedGroupStepIconShell>
  );
}

function SharedGroupStepActionMenu({
  label,
  actions,
  previewActions,
  openOnHover = false,
  className = ""
}: {
  label: string;
  actions: SharedGroupStepActionMenuAction[];
  previewActions?: SharedGroupStepActionMenuAction[];
  openOnHover?: boolean;
  className?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [isHovering, setIsHovering] = useState(false);
  const [menuPlacement, setMenuPlacement] = useState<"below" | "above">("below");
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const hoverExitTimeoutRef = useRef<number | null>(null);
  const isInline = className.split(/\s+/).includes("step-card-menu--inline");
  const visiblePreviewActions = previewActions?.filter((action) => !action.disabled) || [];

  const updateMenuPlacement = () => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === "undefined") return;
    const rect = trigger.getBoundingClientRect();
    const estimatedMenuHeight = Math.max(menuRef.current?.offsetHeight || 260, 220);
    const bottomRoom = window.innerHeight - rect.bottom;
    setMenuPlacement(bottomRoom < estimatedMenuHeight + 24 && rect.top > bottomRoom ? "above" : "below");
  };

  const clearHoverExitTimeout = () => {
    if (hoverExitTimeoutRef.current === null) return;
    window.clearTimeout(hoverExitTimeoutRef.current);
    hoverExitTimeoutRef.current = null;
  };

  const handleHoverEnter = () => {
    if (!openOnHover) {
      return;
    }

    clearHoverExitTimeout();
    setIsHovering(true);
  };

  const handleHoverLeave = () => {
    if (!openOnHover) {
      return;
    }

    clearHoverExitTimeout();
    hoverExitTimeoutRef.current = window.setTimeout(() => {
      setIsHovering(false);
      hoverExitTimeoutRef.current = null;
    }, 140);
  };

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handlePointer = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }

      setIsOpen(false);
    };

    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    };

    window.addEventListener("mousedown", handlePointer);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("mousedown", handlePointer);
      window.removeEventListener("keydown", handleKey);
    };
  }, [isOpen]);

  useEffect(() => () => clearHoverExitTimeout(), []);

  return (
    <div
      className={["step-card-menu", isInline ? "" : "step-card-menu--floating", className].filter(Boolean).join(" ")}
      onMouseEnter={handleHoverEnter}
      onMouseLeave={handleHoverLeave}
    >
      {openOnHover && visiblePreviewActions.length && isHovering && !isOpen ? (
        <div className="step-card-menu-panel is-horizontal" role="menu">
          {visiblePreviewActions.map((action) => (
            <button
              aria-label={action.label}
              className={["step-card-menu-item", action.tone ? `is-${action.tone}` : ""].filter(Boolean).join(" ")}
              disabled={action.disabled}
              key={action.label}
              onClick={() => {
                action.onClick();
                setIsHovering(false);
              }}
              role="menuitem"
              title={action.label}
              type="button"
            >
              {action.icon}
            </button>
          ))}
        </div>
      ) : null}
      <button
        aria-expanded={isOpen}
        aria-haspopup="menu"
        aria-label={label}
        className="step-card-menu-trigger"
        onClick={() => {
          updateMenuPlacement();
          setIsOpen((current) => !current);
        }}
        ref={triggerRef}
        title={label}
        type="button"
      >
        <SharedGroupStepKebabIcon />
      </button>
      {isOpen ? (
        <div className={menuPlacement === "above" ? "step-card-menu-panel is-open-above" : "step-card-menu-panel"} ref={menuRef} role="menu">
          {actions.map((action) => (
            <button
              className={["step-card-menu-item", action.tone ? `is-${action.tone}` : ""].filter(Boolean).join(" ")}
              disabled={action.disabled}
              key={action.label}
              onClick={() => {
                action.onClick();
                setIsOpen(false);
              }}
              role="menuitem"
              title={action.label}
              type="button"
            >
              {action.icon}
              <span className="step-card-menu-item-content">
                <span className="step-card-menu-item-label-row">
                  <span className="step-card-menu-item-label">{action.label}</span>
                  {action.description ? (
                    <InfoTooltip
                      content={action.description}
                      label={`${action.label} information`}
                      trigger="span"
                    />
                  ) : null}
                </span>
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function InlineSharedGroupStepInsertSlot({
  availableParameters,
  index,
  isActive,
  isVisibleByDefault = false,
  draft,
  parameterValues,
  onActivate,
  onCancel,
  onChange,
  onSubmit
}: {
  availableParameters: StepParameterDefinition[];
  index: number;
  isActive: boolean;
  isVisibleByDefault?: boolean;
  draft: SharedGroupStepInput;
  parameterValues: Record<string, string>;
  onActivate: () => void;
  onCancel: () => void;
  onChange: (draft: SharedGroupStepInput) => void;
  onSubmit: () => void;
}) {
  const insertTitle = index === 0 ? "Add first step" : "Insert step here";

  if (!isActive && !isVisibleByDefault) {
    return null;
  }

  return (
    <div className={["step-insert-slot", isActive ? "is-active" : "", isVisibleByDefault ? "is-visible" : ""].filter(Boolean).join(" ")}>
      {!isActive ? (
        <div className="step-insert-actions">
          <SharedGroupStepIconButton ariaLabel={insertTitle} onClick={onActivate} title={insertTitle} type="button">
            <SharedGroupStepInsertIcon />
          </SharedGroupStepIconButton>
        </div>
      ) : (
        <div className="step-create step-create--inline" role="group" aria-label="New shared step">
          <div className="step-card-summary-top">
            <span aria-label="Shared Step Group step" className="step-kind-badge is-shared" title="Shared Step Group step">
              <StandardStepIcon />
            </span>
            <strong>{index === 0 ? "+ Add Step" : "+ Insert Step"}</strong>
          </div>
          <FormField label="Action">
            <RichTextEditor
              autoFocus
              availableParameters={availableParameters}
              parameterValues={parameterValues}
              rows={2}
              value={draft.action}
              onChange={(action) => onChange({ ...draft, action })}
            />
          </FormField>
          <FormField label="Expected result">
            <RichTextEditor
              availableParameters={availableParameters}
              parameterValues={parameterValues}
              rows={3}
              value={draft.expected_result}
              onChange={(expected_result) => onChange({ ...draft, expected_result })}
            />
          </FormField>
          <div className="action-row">
            <button className="primary-button" onClick={onSubmit} type="button">Save step</button>
            <button className="ghost-button" onClick={onCancel} type="button">
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SharedGroupDraftStepCard({
  availableParameters,
  step,
  stepNumber,
  parameterValues,
  isSelected,
  isExpanded,
  canPaste,
  canMoveUp,
  canMoveDown,
  onChange,
  onCopy,
  onCut,
  onDelete,
  onInsertAbove,
  onInsertBelow,
  onMoveUp,
  onMoveDown,
  onPasteAbove,
  onPasteBelow,
  onToggle,
  onToggleSelect,
  onChangeStepType,
  onEditInstructions,
}: {
  onEditInstructions?: () => void;
  availableParameters: StepParameterDefinition[];
  step: SharedGroupDraftStep;
  stepNumber: number;
  parameterValues: Record<string, string>;
  isSelected: boolean;
  isExpanded: boolean;
  canPaste: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onChange: (input: SharedGroupStepInput) => void;
  onCopy: () => void;
  onCut: () => void;
  onDelete: () => void;
  onInsertAbove: () => void;
  onInsertBelow: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onPasteAbove: () => void;
  onPasteBelow: () => void;
  onToggle: () => void;
  onToggleSelect: (checked: boolean) => void;
  onChangeStepType: (nextType: SharedGroupDraftStep["step_type"]) => void;
}) {
  const stepLabel = "Shared Step Group step";
  const stepActions: SharedGroupStepActionMenuAction[] = [
    ...(onEditInstructions ? [{ label: "Edit instructions", icon: <LayersIcon size={15} />, onClick: onEditInstructions }] : []),
    {
      label: "Insert above",
      description: "Open a new step slot right above this step.",
      icon: <SharedGroupStepInsertAboveIcon />,
      onClick: onInsertAbove
    },
    {
      label: "Insert below",
      description: "Open a new step slot right below this step.",
      icon: <SharedGroupStepInsertBelowIcon />,
      onClick: onInsertBelow
    },
    ...(canPaste
      ? [{
          label: "Paste above",
          description: "Insert the clipboard steps before this step.",
          icon: <SharedGroupStepPasteAboveIcon />,
          onClick: onPasteAbove
        }, {
          label: "Paste below",
          description: "Insert the clipboard steps after this step.",
          icon: <SharedGroupStepPasteBelowIcon />,
          onClick: onPasteBelow
        }]
      : []),
    {
      label: "Copy step",
      description: "Place this step in the clipboard.",
      icon: <SharedGroupStepCopyIcon />,
      onClick: onCopy
    },
    {
      label: "Cut step",
      description: "Move this step after you paste it somewhere else.",
      icon: <SharedGroupStepCutIcon />,
      onClick: onCut
    },
    {
      label: "Move up",
      description: "Shift this step earlier in the group.",
      icon: <SharedGroupStepMoveUpIcon />,
      onClick: onMoveUp,
      disabled: !canMoveUp
    },
    {
      label: "Move down",
      description: "Shift this step later in the group.",
      icon: <SharedGroupStepMoveDownIcon />,
      onClick: onMoveDown,
      disabled: !canMoveDown
    },
    {
      label: "Delete step",
      description: "Remove this step from the group.",
      icon: <SharedGroupStepDeleteIcon />,
      onClick: onDelete,
      tone: "danger"
    }
  ];

  return (
    <article className={["step-card step-card--shared", isExpanded ? "is-expanded" : ""].join(" ")}>
      <div className="step-card-top">
        <label className="checkbox-field step-card-select">
          <input
            aria-label={`Select step ${stepNumber}`}
            checked={isSelected}
            onChange={(event) => onToggleSelect(event.target.checked)}
            type="checkbox"
          />
        </label>
        <div className="step-inline-tools shared-step-type-control">
          <StepTypePickerButton value={step.step_type} onChange={onChangeStepType} />
        </div>
        <button
          aria-label={isExpanded ? `Hide step ${stepNumber} details` : `Show step ${stepNumber} details`}
          className="step-card-toggle"
          onClick={onToggle}
          type="button"
        >
          <div className="step-card-summary">
            <div className="step-card-summary-row">
              <div className="step-card-summary-top">
                <span aria-label={stepLabel} className="step-kind-badge is-shared" title={stepLabel}>
                  <StandardStepIcon />
                </span>
                <strong>Step {stepNumber}</strong>
              </div>
              <StepParameterizedText
                className="step-card-parameterized"
                fallback="Step details"
                text={richTextToPlainText(step.action || step.expected_result || "")}
                values={parameterValues}
              />
            </div>
          </div>
        </button>
        <SharedGroupStepActionMenu
          actions={stepActions}
          className="step-card-menu--floating"
          label={`Step ${stepNumber} actions`}
          openOnHover
          previewActions={stepActions}
        />
      </div>

      {isExpanded ? (
        <div className="step-card-body">
          <FormField label="Action">
            <RichTextEditor
              availableParameters={availableParameters}
              parameterValues={parameterValues}
              rows={2}
              value={step.action}
              onChange={(action) =>
                onChange({
                  action,
                  expected_result: step.expected_result,
                  step_type: step.step_type,
                  automation_code: step.automation_code,
                  api_request: step.api_request
                })
              }
            />
          </FormField>
          <FormField label="Expected result">
            <RichTextEditor
              availableParameters={availableParameters}
              parameterValues={parameterValues}
              rows={3}
              value={step.expected_result}
              onChange={(expected_result) =>
                onChange({
                  action: step.action,
                  expected_result,
                  step_type: step.step_type,
                  automation_code: step.automation_code,
                  api_request: step.api_request
                })
              }
            />
          </FormField>
        </div>
      ) : null}
    </article>
  );
}

function SharedStepAccordionSection({
  title,
  summary,
  countLabel,
  isExpanded,
  onToggle,
  actions,
  children
}: {
  title: string;
  summary: string;
  countLabel: string;
  isExpanded: boolean;
  onToggle: () => void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={isExpanded ? "editor-accordion-section is-expanded" : "editor-accordion-section"}>
      <div className="editor-accordion-head">
        <button
          aria-expanded={isExpanded}
          className="editor-accordion-toggle"
          onClick={onToggle}
          type="button"
        >
          <div className="editor-accordion-toggle-main">
            <span aria-hidden="true" className={isExpanded ? "editor-accordion-icon is-expanded" : "editor-accordion-icon"}>
              <SharedStepAccordionChevronIcon />
            </span>
            <div className="editor-accordion-toggle-copy">
              <strong>{title}</strong>
              <span>{summary}</span>
            </div>
          </div>
        </button>
        <div className="editor-accordion-toggle-meta">
          <span className="editor-accordion-toggle-count">{countLabel}</span>
          {actions ? <div className="editor-accordion-actions">{actions}</div> : null}
          <button
            aria-label={isExpanded ? `Collapse ${title}` : `Expand ${title}`}
            className="editor-accordion-toggle-state explorer-icon-button"
            onClick={onToggle}
            title={isExpanded ? "Collapse section" : "Expand section"}
            type="button"
          >
            <CollapseExpandIcon isExpanded={isExpanded} />
          </button>
        </div>
      </div>
      {isExpanded ? <div className="editor-accordion-body">{children}</div> : null}
    </section>
  );
}

function SharedStepAccordionChevronIcon() {
  return (
    <svg aria-hidden="true" fill="none" height="18" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 24 24" width="18">
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}
