import { invalidateAutomationWorkspace } from "../../lib/automationQueryKeys";
import { parseAutomationStepDraft } from "../../lib/automationStepDraft";
import { parseAutomationStepOptions } from "../../lib/automationStepOptions";
import { type AutomationAgentActivityRecord } from "../../components/AutomationAgentActivity";
import { caseParameterSaveOptions } from "@hellotest/platform/frontend/src/shared/lib/parameterPrivacy";
import { useCallback } from "react";
import { automationSavedPlanReceipt, mergeRefreshedAutomationDrafts } from "../../lib/automationBuildTracking";
import { mergeAutomationMetadataFields } from "../../lib/automationMetadataDraft";
import { api } from "@hellotest/platform/frontend/src/lib/api";
import { hasPermission } from "@hellotest/platform/frontend/src/platform/lib/permissions";
import { getRoutableId } from "@hellotest/platform/frontend/src/shared/lib/urlSelection";
import { parseStepParameterName, type StepParameterScope } from "@hellotest/platform/frontend/src/shared/lib/stepParameters";
import type { TestCase, TestStep } from "@hellotest/platform/frontend/src/types";
import { type AutomationCaseSectionKey, type AutomationWorkspaceTab, automationCaseDetailQueryKey, normalizeAutomationParameterValues } from "../../lib/automationWorkspaceSupport";
import type { AutomationCaseScope } from './useAutomationCaseScope';
import type { AutomationCaseState } from './useAutomationCaseState';
import type { AutomationCaseModel } from './useAutomationCaseModel';
export function useAutomationCaseServices(input: AutomationCaseScope & AutomationCaseState & AutomationCaseModel) {
    const {projectId, appTypeId, selectedCaseId, setSearchParams, activeCase, startUrl, automatedCases, setBatchStartUrl, setBatchBuildTargetIds, setIsBatchAgentOpen, queryClient, closingCaseRouteRef, setIsParameterDialogOpen, setActiveAutomationWorkspaceTab, setSelectedCaseId, automationBuildDraftBaselineRef, automationDraftStore, automatedSteps, currentAutomationSelectionRef, setAgentPlanRefreshError, setStepDrafts, setStepOptionDrafts, setStepCodeDrafts, agentBuildTracking, agentBuildStatus, latestAgentActivityRef, reviewBuildActivity, authoring, handledAgentActivityRef, refreshingAgentActivityRef, navigate, canUpdateAutomationCase, session, selectedParameterSuite, activeCaseSuiteIds, setSuiteParameterValues, visiblePrivateNames, setPrivateCaseParameterDraft, caseParameterPrivacyScope, caseParameterOverrideDraftRef, setTestCaseParameterValues, searchParams, setAutomationStudioStep, setExpandedCaseSections, caseSelection, setMessageTone, setMessage, lastAutomationCaseDraftSeedRef, testCaseParameterValues, privateCaseParameterDraft, canViewTestData, suiteParameterValues, canEditAutomationSuiteLinks, setSuiteLinkDraftIds, setApiSourceDrafts, unsavedAutomationStepIds, setSectionClipboard} = input;
    const agentBriefScope = `${projectId}:${appTypeId}:${selectedCaseId}`;
    const caseParameterDraftReady = Boolean(activeCase && lastAutomationCaseDraftSeedRef.current?.caseKey === `case:${projectId}:${activeCase.id}`);
    const selectBuildMethod = (method: "agent" | "record") => setSearchParams(current => { const next = new URLSearchParams(current); next.set("build_method", method); return next; }, { replace: true });
    const openAutomationBuild = (ids: string[]) => {
        const savedUrls = ids.map(id => activeCase?.id === id ? startUrl.trim() : automatedCases.find(testCase => testCase.id === id)?.automation_start_url?.trim() || "");
        setBatchStartUrl(savedUrls.length && savedUrls.every(url => url === savedUrls[0]) ? savedUrls[0] : "");
        setBatchBuildTargetIds(ids);
        setIsBatchAgentOpen(true);
    };
    const invalidateAutomationData = () => invalidateAutomationWorkspace(queryClient);
    const selectAutomationCase = useCallback((testCaseId: string) => {
        closingCaseRouteRef.current = "";
        const targetCase = automatedCases.find((testCase) => testCase.id === testCaseId) || null;
        setIsParameterDialogOpen(false);
        setActiveAutomationWorkspaceTab("steps");
        setSelectedCaseId(testCaseId);
        setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            next.delete("repository");
            next.delete("agent_activity");
            next.set("case", getRoutableId(targetCase) || testCaseId);
            return next;
        }, { replace: true });
    }, [automatedCases, setSearchParams]);
    const rememberAutomationBuildDrafts = () => {
        automationBuildDraftBaselineRef.current = { projectId, caseId: selectedCaseId, steps: automationDraftStore.read("steps"), options: automationDraftStore.read("options"), code: automationDraftStore.read("code") };
    };
    const openGeneratedAutomationPlan = async (outputCaseId: string, outputProjectId = projectId, sourceCaseIds = [selectedCaseId], focusPlan = true, savedParameterDraft?: Record<string, string>) => {
        const previous = automationBuildDraftBaselineRef.current;
        const baseline = previous.projectId === outputProjectId && previous.caseId === outputCaseId ? previous : {
            steps: Object.fromEntries(automatedSteps.map(step => [step.id, parseAutomationStepDraft(step)])),
            options: Object.fromEntries(automatedSteps.map(step => [step.id, parseAutomationStepOptions(step)])),
            code: Object.fromEntries(automatedSteps.map(step => [step.id, step.automation_code || ""]))
        };
        const [detail, freshSteps] = await Promise.all([
            api.testCases.get(outputCaseId, { project_id: outputProjectId }),
            api.testSteps.list({ test_case_id: outputCaseId })
        ]);
        const draftSeed = lastAutomationCaseDraftSeedRef.current;
        if (savedParameterDraft && draftSeed?.caseKey === `case:${outputProjectId}:${outputCaseId}`) {
            // Server-resolved values, such as AI data, replace the submitted draft. Newer edits still merge by key.
            setTestCaseParameterValues(current => mergeAutomationMetadataFields(current, savedParameterDraft,
                normalizeAutomationParameterValues(detail.parameter_values, "t")));
            lastAutomationCaseDraftSeedRef.current = { ...draftSeed, detail: { ...draftSeed.detail, parameter_values: detail.parameter_values } };
        }
        queryClient.setQueryData(automationCaseDetailQueryKey(outputProjectId, outputCaseId), detail);
        queryClient.setQueryData(["test-steps", "automation-workspace", outputCaseId], freshSteps);
        if (currentAutomationSelectionRef.current.projectId !== outputProjectId
            || ![outputCaseId, ...sourceCaseIds].includes(currentAutomationSelectionRef.current.selectedCaseId))
            return;
        setAgentPlanRefreshError("");
        const outputChanged = currentAutomationSelectionRef.current.selectedCaseId !== outputCaseId;
        const refreshedSteps = Object.fromEntries(freshSteps.map((step) => [step.id, parseAutomationStepDraft(step)]));
        const refreshedOptions = Object.fromEntries(freshSteps.map((step) => [step.id, parseAutomationStepOptions(step)]));
        const refreshedCode = Object.fromEntries(freshSteps.map((step) => [step.id, step.automation_code || ""]));
        setStepDrafts((current) => outputChanged ? refreshedSteps : mergeRefreshedAutomationDrafts(current, baseline.steps, refreshedSteps));
        setStepOptionDrafts((current) => outputChanged ? refreshedOptions : mergeRefreshedAutomationDrafts(current, baseline.options, refreshedOptions));
        setStepCodeDrafts((current) => outputChanged ? refreshedCode : mergeRefreshedAutomationDrafts(current, baseline.code, refreshedCode));
        automationBuildDraftBaselineRef.current = { projectId: outputProjectId, caseId: outputCaseId, steps: refreshedSteps, options: refreshedOptions, code: refreshedCode };
        if (!outputChanged && !["build", "steps"].includes(currentAutomationSelectionRef.current.workspaceTab))
            return;
        if (focusPlan) {
            selectAutomationCase(outputCaseId);
            setActiveAutomationWorkspaceTab("steps");
        }
    };
    const handleAutomationAgentActivity = async (transaction: AutomationAgentActivityRecord) => {
        if (transaction.project_id !== projectId || transaction.app_type_id !== appTypeId)
            return;
        const tracking = agentBuildTracking;
        if (tracking?.caseIds.includes(selectedCaseId) && ["queued", "running"].includes(agentBuildStatus) && tracking.transactionId !== transaction.id)
            return;
        latestAgentActivityRef.current = transaction;
        const inputs = Array.isArray(transaction.metadata.input_test_case_ids) ? transaction.metadata.input_test_case_ids.filter((id): id is string => typeof id === "string") : [selectedCaseId];
        const outputs = Array.isArray(transaction.metadata.output_test_case_ids) ? transaction.metadata.output_test_case_ids.filter((id): id is string => typeof id === "string") : [];
        const caseIds = [...new Set([...inputs, ...outputs])];
        const completed = transaction.status === 'completed', cancelled = transaction.metadata.cancelled === true, failed = ['failed', 'cancelled', 'canceled'].includes(transaction.status);
        const status = cancelled ? 'cancelled' : failed || transaction.metadata.outcome_status === 'incomplete' ? 'failed' : transaction.metadata.outcome_status === 'partial' ? 'paused' : completed ? 'completed' : transaction.status === 'running' ? 'running' : 'queued';
        reviewBuildActivity({ transactionId: transaction.id, projectId, caseIds }, status);
        authoring.buildUpdated(transaction.id, status);
        const saved = automationSavedPlanReceipt(transaction.metadata, selectedCaseId);
        // The final save can update case readiness without changing a section receipt.
        const receipt = JSON.stringify([transaction.id, completed || failed, saved.signature]);
        const refreshing = refreshingAgentActivityRef.current;
        if (saved.caseId && !handledAgentActivityRef.current.has(receipt) && !refreshing.receipts.has(receipt)) {
            refreshing.receipts.add(receipt);
            const caseKey = JSON.stringify([projectId, saved.caseId]);
            const refresh = Promise.resolve(refreshing.byCase.get(caseKey)).then(async () => {
                try {
                    await openGeneratedAutomationPlan(saved.caseId, projectId, caseIds, false);
                    handledAgentActivityRef.current.add(receipt);
                    invalidateAutomationData();
                } catch {
                    if (currentAutomationSelectionRef.current.projectId === projectId && currentAutomationSelectionRef.current.selectedCaseId === saved.caseId)
                        setAgentPlanRefreshError("Saved instructions could not be loaded into Plan. Your drafts are retained.");
                }
            });
            refreshing.byCase.set(caseKey, refresh);
            try {
                await refresh;
            } finally {
                refreshing.receipts.delete(receipt);
                if (refreshing.byCase.get(caseKey) === refresh) refreshing.byCase.delete(caseKey);
            }
        }
    };
    const openLinkedManualCase = (automationCase: TestCase, manualCaseIdOverride?: string) => {
        const manualCaseId = manualCaseIdOverride || automationCase.manual_test_case_ids?.[0] || automationCase.manual_test_case_id || automationCase.id;
        navigate(`/test-cases?case=${encodeURIComponent(manualCaseId)}`);
    };
    const resolveParameterInputState = (scope: StepParameterScope) => {
        if (!canUpdateAutomationCase || (scope === "s" && !hasPermission(session, "suite.update", projectId)))
            return { disabled: true, hint: "Update access is required to edit these parameters." };
        if (scope === "s" && !selectedParameterSuite) {
            return {
                disabled: true,
                hint: activeCaseSuiteIds.length ? "Choose a linked suite before editing @s values." : "Link this automation case to a suite before editing @s values."
            };
        }
        if (scope === "r") {
            return { hint: "Saved as an automation case default. Explicit run values can replace it during execution." };
        }
        return {};
    };
    const handleParameterValueChange = (name: string, value: string) => {
        const parsed = parseStepParameterName(name);
        if (!parsed || resolveParameterInputState(parsed.scope).disabled) {
            return;
        }
        if (parsed.scope === "s") {
            setSuiteParameterValues((current) => ({ ...current, [parsed.name]: value }));
            return;
        }
        if (visiblePrivateNames.has(parsed.name))
            setPrivateCaseParameterDraft(current => ({ scope: caseParameterPrivacyScope, names: [...new Set([...(current.scope === caseParameterPrivacyScope ? current.names : []), parsed.name])] }));
        if (caseParameterOverrideDraftRef.current.scope !== caseParameterPrivacyScope)
            caseParameterOverrideDraftRef.current = { scope: caseParameterPrivacyScope, names: new Set() };
        caseParameterOverrideDraftRef.current.names.add(parsed.name);
        setTestCaseParameterValues((current) => ({ ...current, [parsed.name]: value }));
    };
    const closeAutomationCaseWorkspace = () => {
        // Route updates can arrive after local state; do not reopen the old case.
        closingCaseRouteRef.current = searchParams.get("case") || "";
        setIsParameterDialogOpen(false);
        setAutomationStudioStep(null);
        setActiveAutomationWorkspaceTab("steps");
        setSelectedCaseId("");
        setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            next.delete("case");
            return next;
        }, { replace: true });
    };
    const selectAutomationWorkspaceTab = (tab: AutomationWorkspaceTab) => {
        setActiveAutomationWorkspaceTab(tab);
        const section: AutomationCaseSectionKey | null = tab === "details" || tab === "data" || tab === "hooks"
            ? "case"
            : tab === "runs" || tab === "history" ? "history" : ["repository", "suites", "defects"].includes(tab) ? null : tab as AutomationCaseSectionKey;
        if (section) {
            setExpandedCaseSections((current) => ({ ...current, [section]: true }));
        }
    };
    const toggleAutomationStep = (stepId: string) => {
        caseSelection.toggleExpandedStep(stepId);
    };
    const showSuccess = (text: string) => {
        setMessageTone("success");
        setMessage(text);
    };
    const showError = (error: unknown, fallback: string) => {
        setMessageTone("error");
        setMessage(error instanceof Error ? error.message : fallback);
    };
    const parameterChanges = (() => {
        if (!activeCase) return null;
        const same = (left: Record<string, string>, right: Record<string, string>) => JSON.stringify(Object.entries(left).sort()) === JSON.stringify(Object.entries(right).sort());
        const ownValues = normalizeAutomationParameterValues(testCaseParameterValues, "t");
        const savedValues = normalizeAutomationParameterValues(activeCase.parameter_values, "t");
        const options = caseParameterSaveOptions(activeCase.test_data_options, ownValues, savedValues, visiblePrivateNames, caseParameterOverrideDraftRef.current.scope === caseParameterPrivacyScope ? caseParameterOverrideDraftRef.current.names : [], privateCaseParameterDraft.scope === caseParameterPrivacyScope ? privateCaseParameterDraft.names : []);
        const savedOptions = caseParameterSaveOptions(activeCase.test_data_options, savedValues, savedValues, visiblePrivateNames);
        const priorityChanged = (options.parameter_overrides || []).join("\0") !== (savedOptions.parameter_overrides || []).join("\0");
        const privacyChanged = (options.private_parameter_names || []).join("\0") !== (savedOptions.private_parameter_names || []).join("\0");
        const suiteValues = normalizeAutomationParameterValues(suiteParameterValues, "s");
        const suite = selectedParameterSuite && input.lastAutomationSuiteParameterSeedRef.current?.suiteId === selectedParameterSuite.id
            && activeCaseSuiteIds.includes(selectedParameterSuite.id)
            && !same(suiteValues, normalizeAutomationParameterValues(selectedParameterSuite.parameter_values, "s"))
            ? { id: selectedParameterSuite.id, values: suiteValues } : null;
        return { options, ownValues, suite,
            caseChanged: !same(ownValues, savedValues) || priorityChanged || privacyChanged };
    })();
    const hasUnsavedAutomationParameters = caseParameterDraftReady && Boolean(parameterChanges?.caseChanged || parameterChanges?.suite);
    const recordingCaseParameterPatch = caseParameterDraftReady && parameterChanges?.caseChanged ? {
        parameter_values: parameterChanges.ownValues,
        test_data_options: {
            parameter_overrides: parameterChanges.options.parameter_overrides,
            private_parameter_names: parameterChanges.options.private_parameter_names
        }
    } : null;
    const flushAutomationBuildParameters = async (caseIds: string[], { suiteOnly = false } = {}) => {
        if (!activeCase || !caseIds.includes(activeCase.id) || !parameterChanges) return;
        if (lastAutomationCaseDraftSeedRef.current?.caseKey !== `case:${projectId}:${activeCase.id}`)
            throw new Error("Wait for this case's Test Params to finish loading.");
        const { ownValues, options, suite, caseChanged } = parameterChanges;
        if (caseChanged && !suiteOnly) {
            if (!canUpdateAutomationCase || !canViewTestData)
                throw new Error("Case update and Test Data access are required to use edited Test Params.");
            const response = await api.testCases.update(activeCase.id, { parameter_values: ownValues, test_data_options: options, expected_revision: activeCase.revision });
            queryClient.setQueriesData<TestCase>({ queryKey: automationCaseDetailQueryKey(projectId, activeCase.id) }, current => current ? { ...current, parameter_values: ownValues, test_data_options: options, ...(response.revision ? { revision: response.revision } : {}) } : current);
        }
        if (suite) {
            if (!hasPermission(session, "suite.update", projectId))
                throw new Error("Suite update access is required to use edited Suite Params.");
            await api.testSuites.update(suite.id, { parameter_values: suite.values });
            await queryClient.invalidateQueries({ queryKey: ["test-case-suites"] });
        }
    };
    const saveAutomationSuiteLinks = async (ids: string[]) => {
        if (!activeCase || !canEditAutomationSuiteLinks)
            return;
        const caseId = activeCase.id;
        const response = await api.testCases.update(caseId, { suite_ids: ids, expected_revision: activeCase.revision });
        queryClient.setQueryData<TestCase>(automationCaseDetailQueryKey(projectId, caseId), current => current ? { ...current, suite_ids: ids, suite_id: ids[0] || null, revision: response.revision } : current);
        if (currentAutomationSelectionRef.current.selectedCaseId === caseId)
            setSuiteLinkDraftIds(ids);
        await Promise.all([queryClient.invalidateQueries({ queryKey: automationCaseDetailQueryKey(projectId, caseId), exact: true }), queryClient.invalidateQueries({ queryKey: ["test-case-suites"] }), queryClient.invalidateQueries({ queryKey: ["test-cases"] })]);
    };
    const syncAutomationStepDrafts = (step: TestStep) => {
        setStepDrafts((current) => ({ ...current, [step.id]: parseAutomationStepDraft(step) }));
        setStepCodeDrafts((current) => ({ ...current, [step.id]: step.automation_code || "" }));
        setApiSourceDrafts((current) => { const next = { ...current }; delete next[step.id]; return next; });
        setStepOptionDrafts((current) => ({ ...current, [step.id]: parseAutomationStepOptions(step) }));
    };
    const reconcileAutomationPlanSave = (caseId: string, receipt?: { case_revision?: number; automation_status?: TestCase["automation_status"] }) => {
        const detailKey = automationCaseDetailQueryKey(projectId, caseId);
        const revision = receipt?.case_revision;
        if (revision !== undefined) queryClient.setQueryData<TestCase>(detailKey, latest => latest && (latest.revision || 0) <= revision ? {
            ...latest, automation_status: receipt?.automation_status ?? latest.automation_status, revision
        } : latest);
        void queryClient.invalidateQueries({ queryKey: detailKey, exact: true });
    };
    const refreshAutomationStepAfterSave = async (caseId: string, stepId: string, receipt?: Awaited<ReturnType<typeof api.testSteps.update>>) => {
        const stepsKey = ["test-steps", "automation-workspace", caseId];
        reconcileAutomationPlanSave(caseId, receipt);
        if (receipt?.saved_step?.id === stepId && receipt.saved_step.test_case_id === caseId) {
            const saved = receipt.saved_step;
            queryClient.setQueryData<TestStep[]>(stepsKey, current => current?.map(step => step.id === saved.id ? saved : step));
            void queryClient.invalidateQueries({ queryKey: stepsKey, exact: true });
            return saved;
        }
        const steps = await api.testSteps.list({ test_case_id: caseId }).catch(() => null);
        const saved = steps?.find((candidate) => candidate.id === stepId);
        if (!steps || !saved) throw new Error("The step save completed. Refresh the case to load its latest instructions.");
        queryClient.setQueryData(stepsKey, steps);
        return saved;
    };
    const copyAutomationSections = (ids: string[], standalone = false) => {
        if (!activeCase)
            return;
        if (unsavedAutomationStepIds.some(id => ids.includes(id))) {
            showError(new Error("Save the selected section changes before copying."), "Unable to copy sections.");
            return;
        }
        setSectionClipboard({ projectId, caseId: activeCase.id, appTypeId, ids, standalone });
        showSuccess("Sections copied. Choose Paste sections or Paste after group.");
    };
    return { agentBriefScope, selectBuildMethod, openAutomationBuild, invalidateAutomationData, selectAutomationCase, rememberAutomationBuildDrafts, openGeneratedAutomationPlan, handleAutomationAgentActivity, openLinkedManualCase, resolveParameterInputState, handleParameterValueChange, closeAutomationCaseWorkspace, selectAutomationWorkspaceTab, toggleAutomationStep, showSuccess, showError, caseParameterDraftReady, hasUnsavedAutomationParameters, recordingCaseParameterPatch, flushAutomationBuildParameters, saveAutomationSuiteLinks, syncAutomationStepDrafts, reconcileAutomationPlanSave, refreshAutomationStepAfterSave, copyAutomationSections };
}
export type AutomationCaseServices = ReturnType<typeof useAutomationCaseServices>;
