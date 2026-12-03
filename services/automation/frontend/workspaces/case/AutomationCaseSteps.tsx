import { AutomationNewSectionDialog, type NewSectionRequest } from "./AutomationNewSectionDialog";
import { type ReactNode, useRef, useState } from "react";
import { AutomationPlanRow, type AutomationPlanRowInput } from "../../components/AutomationPlanRow";
import { useCallback } from "react";
import { AUTOMATION_KEYWORDS_BY_TYPE, formatKeywordDisplay, parseAutomationStepDraft, buildAutomationApiRequest, buildAutomationCodeFromDraft, type AutomationStepDraft } from "../../lib/automationStepDraft";
import { applyAutomationStepOptions, parseAutomationStepOptions } from "../../lib/automationStepOptions";
import { getAutomationKeywordInputSpec } from "../../lib/automationKeywordInputs";
import { stepAutomationReviewIssues } from "../../lib/stepAutomation";
import { automationMappingFieldsEqual, buildAutomationEditorStep, patchAutomationStepDraft, resolveAutomationMappingSave, getAutomationStepReorder } from "../../lib/automationStepPersistence";
import { richTextToPlainText } from "@hellotest/platform/frontend/src/platform/components/RichTextEditor";
import { canonicalizeSavedLocatorWrappers } from "../../../shared/automationProgramCompatibility.mjs";
import { parseApiRequestDraftSource } from "../../lib/apiRequestSource";
import { collectAutomationInputBindings } from "../../lib/automationInputBindings";
import { automationMappingIsComplete, isAutomationPrecondition } from "../../lib/automationPlan";
import { IconFolder, IconFolderShare, IconClipboard, IconFolderOff, IconWorld, IconApi, IconBrandAndroid, IconBrandApple, IconArrowUp, IconArrowDown, IconBraces, IconCode } from "@tabler/icons-react";
import { StepParameterizedText } from "@hellotest/testing/frontend/components/StepParameterizedText";
import { AutomationIconButton, AutomationOverlay } from "../../components/AutomationOverlay";
import { AddIcon, CopyIcon, LayersIcon, MousePointerIcon, PencilIcon, RefreshIcon, SparkIcon, TrashIcon } from "@hellotest/platform/frontend/src/platform/components/AppIcons";
import { CatalogActionMenu } from "@hellotest/platform/frontend/src/shared/components/CatalogActionMenu";
import { hasPermission } from "@hellotest/platform/frontend/src/platform/lib/permissions";
import { AutomationInstructionPreview } from "../../components/AutomationInstructionPreview";
import { AutomationCodegenImportDialog } from "../../components/AutomationCodegenImportDialog";
import { AutomationParameterInput, AutomationReferencedParameters, AutomationRepositoryFieldPicker } from "../../components/AutomationAuthoringInputs";
import { collectStepParameters } from "@hellotest/platform/frontend/src/shared/lib/stepParameters";
import { GherkinStepTextField } from "@hellotest/testing/frontend/components/GherkinStepTextField";
import { AutomationCodeLines } from "../../components/AutomationCodeLines";
import type { TestStepType } from "@hellotest/platform/frontend/src/types";
import { type AutomationStepView, AutomationAccordionSection } from "../../lib/automationWorkspaceSupport";
import { AutomationSourceSections } from "../../components/AutomationSourceSections";
import { GherkinEditor } from "@hellotest/testing/frontend/components/GherkinEditor";
import { AutomationCaseData } from "./AutomationCaseData";
import type { useAutomationCaseDetailController } from "./useAutomationCaseDetailController";
type Controller = ReturnType<typeof useAutomationCaseDetailController>;
export type AutomationCaseStepsProps = Pick<Controller, "showSuccess" | "refreshAutomationStepAfterSave" | "currentAutomationSelectionRef" | "queryClient" | "activeAutomationCaseType" | "showSuccess" | "refreshAutomationStepAfterSave" | "currentAutomationSelectionRef" | "queryClient" | "activeAutomationCaseType" | "activeCase" | "allowedStepTypes" | "appTypeId" | "automatedSteps" | "automatedStepsQuery" | "automationDraftStore" | "automationGherkin" | "automationStepGroups" | "automationStepView" | "canEditAutomationCode" | "canUpdateAutomationCase" | "canUseAutomationAi" | "canUseMobileAppium" | "canUseRecorder" | "canViewAutomationCode" | "canViewTestData" | "caseDataSetId" | "dataSettingsChanged" | "saveAutomationDataSettings" | "caseDraft" | "caseSelection" | "completeAutomationCode" | "copyAutomationSections" | "deleteAutomationStep" | "detectedStepParameters" | "effectiveCaseDataSetId" | "expandedAutomationStepIds" | "exportContextError" | "exportContextLoading" | "exportSourceInvalid" | "exportSourceSnapshot" | "exportSteps" | "learningCache" | "linkedManualCases" | "mergedParameterValues" | "openSectionGroupDialog" | "overrideSharedSteps" | "pasteAutomationSections" | "projectId" | "recorderSession" | "removeAutomationPlanStep" | "reorderAutomationStep" | "rephraseAutomationStep" | "resolvedParameterValues" | "retryExportContext" | "sectionClipboard" | "selectAutomationWorkspaceTab" | "selectedAutomationStepIds" | "session" | "setApiSourceDrafts" | "setAutomationStepView" | "setAutomationStudioStep" | "selectBuildMethod" | "setCaseDataSetId" | "setInputBindingStep" | "setIsAutomationCodePreviewOpen" | "setIsParameterDialogOpen" | "setIsSharedGroupLibraryOpen" | "setOverrideSharedSteps" | "setRecordingTargetStepId" | "setSelectedExecutionDataSetId" | "setStepCodeDrafts" | "setStepDrafts" | "setStepOptionDrafts" | "showError" | "startRecorder" | "syncAutomationStepDrafts" | "testDataSets" | "testDataSetsQuery" | "toggleAutomationStep" | "ungroupAutomationSteps" | "updateAutomationStep" | "updateAutomationStepCode" | "visibleInstructionIds"> & { activeCase: NonNullable<Controller["activeCase"]> };

export function AutomationCaseSteps({ showSuccess, refreshAutomationStepAfterSave, currentAutomationSelectionRef, queryClient, activeAutomationCaseType, activeCase, allowedStepTypes, appTypeId, automatedSteps, automatedStepsQuery, automationDraftStore, automationGherkin, automationStepGroups, automationStepView, canEditAutomationCode, canUpdateAutomationCase, canUseAutomationAi, canUseMobileAppium, canUseRecorder, canViewAutomationCode, canViewTestData, caseDataSetId, dataSettingsChanged, saveAutomationDataSettings, caseDraft, caseSelection, completeAutomationCode, copyAutomationSections, deleteAutomationStep, detectedStepParameters, effectiveCaseDataSetId, expandedAutomationStepIds, exportContextError, exportContextLoading, exportSourceInvalid, exportSourceSnapshot, exportSteps, learningCache, linkedManualCases, mergedParameterValues, openSectionGroupDialog, overrideSharedSteps, pasteAutomationSections, projectId, recorderSession, removeAutomationPlanStep, reorderAutomationStep, rephraseAutomationStep, resolvedParameterValues, retryExportContext, sectionClipboard, selectAutomationWorkspaceTab, selectedAutomationStepIds, session, setApiSourceDrafts, setAutomationStepView, setAutomationStudioStep, selectBuildMethod, setCaseDataSetId, setInputBindingStep, setIsAutomationCodePreviewOpen, setIsParameterDialogOpen, setIsSharedGroupLibraryOpen, setOverrideSharedSteps, setRecordingTargetStepId, setSelectedExecutionDataSetId, setStepCodeDrafts, setStepDrafts, setStepOptionDrafts, showError, startRecorder, syncAutomationStepDrafts, testDataSets, testDataSetsQuery, toggleAutomationStep, ungroupAutomationSteps, updateAutomationStep, updateAutomationStepCode, visibleInstructionIds }: AutomationCaseStepsProps) {
const [flowExpanded,setFlowExpanded]=useState(() => ({preconditions:automatedSteps.some(isAutomationPrecondition),steps:true,dataSets:false}));
const [newSection,setNewSection]=useState<NewSectionRequest|null>(null);
const [codegenCaseId,setCodegenCaseId]=useState<string | null>(null);
const canManageShared = hasPermission(session, "shared_step.manage", projectId);
const planRowRendererRef = useRef<(input: AutomationPlanRowInput) => ReactNode>(() => null);
const renderPlanRow = useCallback((input: AutomationPlanRowInput) => planRowRendererRef.current(input), []);
const planRowPresentationKey = JSON.stringify([canEditAutomationCode, canViewAutomationCode, canViewTestData, canUseRecorder, canUseMobileAppium, canUseAutomationAi, automationStepView, resolvedParameterValues, detectedStepParameters, learningCache, allowedStepTypes, selectedAutomationStepIds, sectionClipboard, Boolean(recorderSession), startRecorder.isPending, reorderAutomationStep.isPending, rephraseAutomationStep.isPending, pasteAutomationSections.isPending, deleteAutomationStep.isPending, removeAutomationPlanStep.isPending, updateAutomationStep.isPending, updateAutomationStepCode.isPending, session?.user?.permissions, session?.user?.project_permissions, session?.user?.workspace_permissions, session?.user?.id, projectId]);
planRowRendererRef.current = ({ step, group, precondition }) => {
        const draft = automationDraftStore.read("steps")[step.id] || parseAutomationStepDraft(step);
        const options = automationDraftStore.read("options")[step.id] || parseAutomationStepOptions(step);
        const expanded = expandedAutomationStepIds.includes(step.id);
        const instructionsVisible = visibleInstructionIds.includes(step.id);
        const spec = getAutomationKeywordInputSpec(draft.keyword, draft.step_type);
        const sourceCode = automationDraftStore.read("code")[step.id] ?? step.automation_code ?? "";
        const mappingReviewIssues = stepAutomationReviewIssues({ ...step, automation_code: sourceCode });
        const savedDraft = parseAutomationStepDraft(step);
        const programNeedsEditor = resolveAutomationMappingSave({ currentCode: sourceCode, previousMappingCode: buildAutomationCodeFromDraft(savedDraft), nextMappingCode: sourceCode, mappingUnchanged: false }).requiresProgramEditor;
        const apiSource = automationDraftStore.read("api")[step.id];
        const isShared = Boolean(step.reusable_group_id && step.group_id);
        const canEditSection = canEditAutomationCode && (!isShared || canManageShared);
        const hasChanges = apiSource !== undefined || JSON.stringify(draft) !== JSON.stringify(savedDraft) || sourceCode !== (step.automation_code || "") || JSON.stringify(options) !== JSON.stringify(parseAutomationStepOptions(step));
        const sectionName = richTextToPlainText(draft.name || step.action || "Untitled section");
        const openInputBindings = () => {
            try {
                const pending = { ...step, action: draft.name, expected_result: draft.expected_result,
                    automation_code: canonicalizeSavedLocatorWrappers(sourceCode).source,
                    api_request: step.step_type === "api" && apiSource !== undefined ? parseApiRequestDraftSource(apiSource) : step.api_request };
                collectAutomationInputBindings(pending);
                setInputBindingStep(pending);
            }
            catch (error) {
                showError(error, "Correct the source before binding its inputs.");
            }
        };
        const openInstructionEditor = () => {
            try {
                const mappingUnchanged = automationMappingFieldsEqual(draft, savedDraft);
                const apiRequest = step.step_type === "api" && apiSource !== undefined
                    ? parseApiRequestDraftSource(apiSource)
                    : mappingUnchanged ? step.api_request : buildAutomationApiRequest(draft, step.api_request);
                const editorStep = buildAutomationEditorStep({
                    step, draft, currentCode: sourceCode,
                    previousMappingCode: buildAutomationCodeFromDraft(savedDraft),
                    nextMappingCode: automationMappingIsComplete(draft) ? buildAutomationCodeFromDraft(draft) : "",
                    mappingUnchanged, apiRequest
                });
                const optionsChanged = JSON.stringify(options) !== JSON.stringify(parseAutomationStepOptions(step));
                if (editorStep.automation_code?.trim() && (editorStep.automation_code !== sourceCode || optionsChanged)) {
                    editorStep.automation_code = applyAutomationStepOptions(editorStep.automation_code, options);
                }
                caseSelection.expandSteps([]);
                setAutomationStudioStep(editorStep);
            } catch (error) {
                showError(error, "Correct the request JSON before opening the request editor.");
            }
        };
        const updateDraft = (change: Partial<AutomationStepDraft>) => setStepDrafts((current) => patchAutomationStepDraft(current, step.id, draft, change));
        return <article className={`automation-plan-row automation-program-section${expanded ? " is-editing" : ""}`} key={step.id}>
                            <div className="automation-plan-summary">
                              <input aria-label={`Select step ${step.step_order}`} checked={selectedAutomationStepIds.includes(step.id)} disabled={!canEditAutomationCode || precondition} onChange={(event) => caseSelection.toggleStep(step.id,event.target.checked)} type="checkbox"/>
                              <button aria-controls={`automation-plan-step-${step.id}`} aria-expanded={instructionsVisible} onClick={() => caseSelection.toggleInstructions(step.id)} type="button">
                                <span className="automation-section-chevron" aria-hidden="true">{instructionsVisible ? "⌄" : "›"}</span><span className="automation-plan-number">{String(step.step_order).padStart(2, "0")}</span><span className="automation-section-platform" title={draft.step_type === "ios" ? "iOS" : draft.step_type.toUpperCase()} aria-label={draft.step_type === "ios" ? "iOS" : draft.step_type.toUpperCase()}>{draft.step_type === "api" ? <IconApi size={17}/> : draft.step_type === "android" ? <IconBrandAndroid size={17}/> : draft.step_type === "ios" ? <IconBrandApple size={17}/> : <IconWorld size={17}/>}</span>
                                <span className="automation-plan-copy"><strong><StepParameterizedText text={sectionName} values={resolvedParameterValues}/></strong>{draft.expected_result ? <small><span className="automation-section-expect">Expect</span><StepParameterizedText text={richTextToPlainText(draft.expected_result)} values={resolvedParameterValues}/></small> : null}</span>{hasChanges ? <span className="automation-section-unsaved">Unsaved</span> : null}

                              </button>
                            {canEditAutomationCode ? <div className="automation-section-tools">
                              <AutomationIconButton label="Move up" disabled={reorderAutomationStep.isPending || automatedSteps.findIndex(item => item.id === step.id) === 0 || isAutomationPrecondition(automatedSteps[automatedSteps.findIndex(item => item.id === step.id) - 1] || step) !== precondition} onClick={() => reorderAutomationStep.mutate({ stepId: step.id, direction: "up" })}><IconArrowUp size={15}/></AutomationIconButton>
                              <AutomationIconButton label="Move down" disabled={reorderAutomationStep.isPending || automatedSteps.findIndex(item => item.id === step.id) === automatedSteps.length - 1 || isAutomationPrecondition(automatedSteps[automatedSteps.findIndex(item => item.id === step.id) + 1] || step) !== precondition} onClick={() => reorderAutomationStep.mutate({ stepId: step.id, direction: "down" })}><IconArrowDown size={15}/></AutomationIconButton>
                              <AutomationIconButton label={isShared ? "Edit shared section" : "Edit"} disabled={!canEditSection} onClick={() => toggleAutomationStep(step.id)}><PencilIcon size={15}/></AutomationIconButton>
                              <AutomationIconButton label={step.step_type === "api" ? "Edit API request" : "Add instruction"} disabled={!canEditSection} onClick={openInstructionEditor}><AddIcon size={15}/></AutomationIconButton>
                              {canViewTestData ? <AutomationIconButton label={`Bind parameters for section ${step.step_order}`} disabled={!canEditSection} onClick={openInputBindings}><IconBraces size={15}/></AutomationIconButton> : null}
                              <CatalogActionMenu label={`${sectionName} actions`} actions={[
                    { label: "Group Selected Sections", icon: <IconFolder size={15}/>, disabled: selectedAutomationStepIds.length < 2, onClick: () => openSectionGroupDialog("group", selectedAutomationStepIds) },
                    ...(step.group_id ? [{ label: "Ungroup sections", icon: <IconFolderOff size={15}/>, onClick: () => openSectionGroupDialog("ungroup", group.steps.map(item => item.id), group.title, step.group_id || undefined) }, { label: step.group_kind === "reusable" ? "Convert to local section group" : "Convert to Shared Section Group", icon: step.group_kind === "reusable" ? <IconFolder size={15}/> : <IconFolderShare size={15}/>, disabled: step.group_kind !== "reusable" && !hasPermission(session, "shared_step.manage", projectId), onClick: () => openSectionGroupDialog(step.group_kind === "reusable" ? "local" : "shared", group.steps.map(item => item.id), group.title, step.group_id || undefined) }] : []),
                    { label: "Insert after", icon: <AddIcon size={15}/>, disabled: isShared && !canManageShared, onClick: () => { setNewSection({precondition,placement:{mode:"after",stepId:step.id}}); } },
                    ...(!isShared && canUseRecorder && step.step_type !== "api" && (!["android", "ios"].includes(step.step_type || "") || canUseMobileAppium) ? [{ label: "Replace with recording", icon: <MousePointerIcon size={15}/>, disabled: Boolean(recorderSession) || startRecorder.isPending, onClick: () => { setRecordingTargetStepId(step.id); selectBuildMethod("record"); selectAutomationWorkspaceTab("build"); } }] : []),
                    ...(canUseAutomationAi && !isShared ? [{ label: "Improve wording", icon: <SparkIcon size={15}/>, disabled: rephraseAutomationStep.isPending, onClick: () => rephraseAutomationStep.mutate(step) }] : []),
                    { label: "Copy section", icon: <CopyIcon size={15}/>, onClick: () => copyAutomationSections([step.id], true) },
                    { label: "Paste after section", icon: <CopyIcon size={15}/>, disabled: !sectionClipboard || pasteAutomationSections.isPending, onClick: () => pasteAutomationSections.mutate(step.id) },
                    ...(!isShared ? [{ label: "Clear implementation", icon: <RefreshIcon size={15}/>, tone: "danger" as const, disabled: deleteAutomationStep.isPending, onClick: () => deleteAutomationStep.mutate(step) }] : []),
                    { label: "Remove section", icon: <TrashIcon size={15}/>, tone: "danger", disabled: removeAutomationPlanStep.isPending, onClick: () => removeAutomationPlanStep.mutate(step) }
                ]}/>
                            </div> : null}
                            </div>
                            {mappingReviewIssues.length ? <aside className="automation-mapping-review" role="note" aria-label={`Section ${step.step_order} mapping review`}>{mappingReviewIssues.map(issue => <p key={issue.code} data-review-kind={issue.kind}>{issue.message}</p>)}{canEditSection ? <button className="ghost-button compact" type="button" onClick={openInstructionEditor}>Review mapping</button> : null}</aside> : null}
                            <div id={`automation-plan-step-${step.id}`} hidden={!instructionsVisible}>
                            {instructionsVisible && !canViewAutomationCode ? <p className="muted">Executable instructions are hidden by your role.</p> : null}
                            {instructionsVisible && canViewAutomationCode ? <AutomationInstructionPreview view={automationStepView === "code" ? "source" : "instructions"} context={{ repository: learningCache, parameterValues: resolvedParameterValues, platform: step.step_type || "web" }} renderArgument={argument => <StepParameterizedText text={argument} values={resolvedParameterValues}/>} code={step.step_type === "api" ? "" : sourceCode} stepId={step.id} instructionMapping={step.automation_instructions} apiRequest={step.step_type === "api" ? step.api_request : null} sectionName={sectionName} emptyAction={canEditSection ? <button className="ghost-button compact" onClick={openInstructionEditor} type="button"><AddIcon size={13}/>{step.step_type === "api" ? "Edit API request" : "Add instruction"}</button> : undefined}/> : null}
                            {step.step_type === "api" && !programNeedsEditor && step.api_request?.query_params?.length ? <div className="automation-plan-api-parameters" aria-label={`Step ${step.step_order} query parameters`}>{step.api_request.query_params.filter((parameter) => parameter.key).map((parameter, index) => <span key={`${parameter.key}:${index}`}><code>{parameter.key}</code><span>=</span>{/password|secret|token|api.?key/i.test(parameter.key) ? <span>Hidden value</span> : <StepParameterizedText text={parameter.value} values={resolvedParameterValues} fallback="Empty value"/>}</span>)}</div> : null}
                            {step.step_type === "api" && !programNeedsEditor ? <AutomationReferencedParameters parameters={collectStepParameters([step]).map((parameter) => detectedStepParameters.find((available) => available.name === parameter.name) || parameter)} values={resolvedParameterValues}/> : null}
                            </div>
                            {expanded && canEditSection ? <AutomationOverlay title={isShared ? "Edit shared section" : "Edit section"} subtitle={`${String(step.step_order).padStart(2, "0")} · ${sectionName}`} icon={<PencilIcon size={20}/>} onClose={() => toggleAutomationStep(step.id)} closeDisabled={updateAutomationStep.isPending || updateAutomationStepCode.isPending}><fieldset disabled={!canEditAutomationCode} className="automation-plan-editor" id={`automation-plan-step-editor-${step.id}`} style={{ border: 0, margin: 0, minWidth: 0 }}>
                              {isShared ? <p className="muted">Saving updates the shared definition and the cases linked to it.</p> : null}
                              <div className="automation-section-details"><div className="automation-plan-behavior-fields">
                                <label className="form-field"><span>Section name</span><GherkinStepTextField ariaLabel={`Step ${step.step_order} action`} availableParameters={detectedStepParameters} parameterValues={mergedParameterValues} onChange={(name) => updateDraft({ name })} value={draft.name}/></label>
                                <label className="form-field"><span>Expected result</span><GherkinStepTextField ariaLabel={`Step ${step.step_order} expected result`} availableParameters={detectedStepParameters} parameterValues={mergedParameterValues} onChange={(expected_result) => updateDraft({ expected_result })} value={draft.expected_result}/></label>
                              </div></div>
                              {step.step_type === "api" ? <>
                                {automationStepView !== "code" ? <AutomationInstructionPreview code="" apiRequest={step.api_request} sectionName={sectionName} /> : null}
                                <details open={automationStepView === "code"}>
                                  <summary>API request source</summary>
                                  <label className="form-field"><span>API request JSON</span><textarea className="automation-code-input" disabled={!canEditAutomationCode} rows={12} spellCheck={false} value={apiSource ?? JSON.stringify(step.api_request || { method: "GET", url: "", validations: [] }, null, 2)} onChange={(event) => setApiSourceDrafts((current) => ({ ...current, [step.id]: event.target.value }))}/></label>
                                </details>
                              </> : automationStepView === "code" ? <label className="form-field"><span>Executable code</span><textarea className="automation-code-input" disabled={!canEditAutomationCode} rows={8} spellCheck={false} onChange={(event) => setStepCodeDrafts((current) => ({ ...current, [step.id]: event.target.value }))} value={automationDraftStore.read("code")[step.id] ?? step.automation_code ?? ""}/></label> : draft.step_type !== "api" ? <AutomationCodeLines mode="instructions" value={sourceCode} context={{ repository:learningCache, parameterValues:resolvedParameterValues, platform:draft.step_type }} onChange={code => setStepCodeDrafts(current => ({ ...current, [step.id]: code }))}/> : <div className="automation-plan-mapping automation-instruction-composer">
                                <label className="form-field"><span>Platform</span><select disabled={!canEditAutomationCode} onChange={(event) => { const nextType = event.target.value as TestStepType; updateDraft({ step_type: nextType, keyword: AUTOMATION_KEYWORDS_BY_TYPE[nextType][0], objectRef: "", value: "" }); }} value={draft.step_type}>{[...new Set([...allowedStepTypes, draft.step_type])].map((type) => <option key={type} value={type} disabled={!allowedStepTypes.includes(type)}>{type === "ios" ? "iOS" : type.toUpperCase()}</option>)}</select></label>
                                <label className="form-field"><span>Keyword</span><select disabled={!canEditAutomationCode} onChange={(event) => updateDraft({ keyword: event.target.value, objectRef: "", value: "" })} value={draft.keyword}>{AUTOMATION_KEYWORDS_BY_TYPE[draft.step_type].map((keyword) => <option key={keyword} value={keyword}>{formatKeywordDisplay(keyword)}</option>)}</select></label>
                                {draft.step_type === "api" ? <div className="automation-plan-target automation-plan-behavior-fields">
                                  <label className="form-field"><span>{draft.keyword === "api.request" ? "HTTP method" : "API operation"}</span>{draft.keyword === "api.request" ? <select disabled={!canEditAutomationCode} onChange={(event) => updateDraft({ apiMethod: event.target.value as AutomationStepDraft["apiMethod"] })} value={draft.apiMethod}>{["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].map((method) => <option key={method}>{method}</option>)}</select> : <span>{formatKeywordDisplay(draft.keyword)}</span>}</label>
                                  <label className="form-field"><span>{draft.keyword === "api.request" ? "API URL" : draft.keyword === "api.expectStatus" ? "Status code" : "Response path"}</span><AutomationParameterInput ariaLabel={`Step ${step.step_order} API target`} availableParameters={detectedStepParameters} parameterValues={mergedParameterValues} disabled={!canEditAutomationCode} onChange={(objectRef) => updateDraft({ objectRef })} value={draft.objectRef}/></label>
                                  {draft.keyword === "api.expectJson" || draft.keyword === "api.capture" ? <label className="form-field"><span>{draft.keyword === "api.capture" ? "Save to parameter" : "Expected value"}</span><AutomationParameterInput ariaLabel={`Step ${step.step_order} API value`} availableParameters={detectedStepParameters} parameterValues={mergedParameterValues} disabled={!canEditAutomationCode} onChange={(value) => updateDraft({ value })} value={draft.value}/></label> : null}
                                  {draft.keyword === "api.request" ? <div className="automation-plan-target">{canEditAutomationCode ? (<button className="ghost-button compact" disabled={!canEditAutomationCode} onClick={openInstructionEditor} type="button">Request settings, parameters & validation</button>) : null}</div> : null}
                                </div> : <>
                                  {spec.target !== "none" ? <label className="form-field automation-plan-target"><span>{spec.targetLabel}</span>{spec.target === "repository" ? <AutomationRepositoryFieldPicker ariaLabel={`Step ${step.step_order} repository field`} disabled={!canEditAutomationCode} objectRepository={learningCache} onChange={(objectRef) => updateDraft({ objectRef })} value={draft.objectRef}/> : <AutomationParameterInput ariaLabel={`Step ${step.step_order} ${spec.targetLabel}`} availableParameters={detectedStepParameters} parameterValues={mergedParameterValues} disabled={!canEditAutomationCode} onChange={(objectRef) => updateDraft({ objectRef })} value={draft.objectRef}/>}</label> : null}
                                  {spec.showValue ? <label className="form-field automation-plan-target"><span>{spec.valueLabel}</span>{spec.valueTarget === "repository" ? <AutomationRepositoryFieldPicker ariaLabel={`Step ${step.step_order} destination field`} disabled={!canEditAutomationCode} objectRepository={learningCache} onChange={(value) => updateDraft({ value })} value={draft.value}/> : <AutomationParameterInput ariaLabel={`Step ${step.step_order} ${spec.valueLabel}`} availableParameters={detectedStepParameters} parameterValues={mergedParameterValues} disabled={!canEditAutomationCode} onChange={(value) => updateDraft({ value })} value={draft.value}/>}</label> : null}
                                </>}
                              </div>}
                              <details><summary>Execution options</summary><div className="automation-plan-actions">{([['optional', 'Optional step'], ['skip', 'Skip step'], ['screenshotOnFailure', 'Screenshot on failure']] as const).map(([key, label]) => <label className="checkbox-field" key={key}><input disabled={!canEditAutomationCode} checked={options[key]} onChange={(event) => setStepOptionDrafts((current) => ({ ...current, [step.id]: { ...options, [key]: event.target.checked } }))} type="checkbox"/>{label}</label>)}<label className="form-field"><span>Step timeout override (ms)</span><input aria-label={`Step ${step.step_order} timeout override`} type="number" min="250" max="120000" step="250" placeholder="Use Test Engine default" value={options.timeoutMs ?? ""} disabled={!canEditAutomationCode} onChange={event => setStepOptionDrafts(current => ({ ...current, [step.id]: { ...options, timeoutMs: event.target.value === "" ? null : Number(event.target.value) } }))}/><small>Blank inherits the Test Engine action/assertion timeout. Allowed range: 250–120000 ms.</small></label></div></details>
                              <div className="automation-plan-actions">
                                {canEditAutomationCode ? (<button className="primary-button compact" disabled={!canEditAutomationCode || updateAutomationStep.isPending || updateAutomationStepCode.isPending} onMouseDown={event => {
                        if (event.button === 0)
                            event.preventDefault();
                    }} onClick={() => updateAutomationStepCode.mutate(step)} type="button">{updateAutomationStep.isPending || updateAutomationStepCode.isPending ? "Saving…" : isShared ? "Save shared section" : "Save section"}</button>) : null}
                                {canEditAutomationCode && hasChanges ? <button className="ghost-button compact" disabled={updateAutomationStep.isPending || updateAutomationStepCode.isPending} onClick={() => syncAutomationStepDrafts(step)} type="button">Discard changes</button> : null}
                                {canEditSection ? <button className="ghost-button compact" onClick={openInstructionEditor} type="button">{draft.step_type === "api" ? "Edit request fields" : "Edit instructions"}</button> : null}
                                {!isShared && canUseRecorder && step.step_type !== "api" && (!["android", "ios"].includes(step.step_type || "") || canUseMobileAppium) ? (<button className="ghost-button compact" disabled={!canUseRecorder || Boolean(recorderSession) || startRecorder.isPending} onClick={() => { setRecordingTargetStepId(step.id); selectBuildMethod("record"); selectAutomationWorkspaceTab("build"); }} type="button">Replace with recording</button>) : null}

                              </div>
                            </fieldset></AutomationOverlay> : null}
                          </article>;
    };
return (<><section className="automation-plan-workspace automation-program-workspace" aria-label="Automation step plan">
                    <div className="test-authoring-mode-card automation-plan-view-toolbar"><div className="automation-plan-actions">
                      <div className="test-authoring-mode-toggle" role="tablist" aria-label="Automation authoring mode">{(["keyword", ...(canViewAutomationCode ? ["code"] : []), "gherkin"] as AutomationStepView[]).map(mode => <button key={mode} role="tab" aria-selected={automationStepView === mode} aria-controls="automation-authoring-mode-panel" id={`automation-${mode}-tab`} tabIndex={automationStepView === mode ? 0 : -1} className={automationStepView === mode ? "is-active" : ""} onClick={() => setAutomationStepView(mode)} onKeyDown={event => {
                                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
                                    return;
                                event.preventDefault();
                                const modes: AutomationStepView[] = canViewAutomationCode ? ["keyword", "code", "gherkin"] : ["keyword", "gherkin"];
                                const index = modes.indexOf(mode);
                                const next = event.key === "Home" ? modes[0] : event.key === "End" ? modes[modes.length - 1] : modes[(index + (event.key === "ArrowRight" ? 1 : -1) + modes.length) % modes.length];
                                setAutomationStepView(next);
                                requestAnimationFrame(() => document.getElementById(`automation-${next}-tab`)?.focus());
                            }} type="button">{mode === "keyword" ? "Instructions" : mode === "code" ? "Source" : "Gherkin"}</button>)}</div>
                      <div className="automation-plan-utilities" role="group" aria-label="Plan tools">
                        {canEditAutomationCode ? <AutomationIconButton label="Shared Section Group" onClick={() => setIsSharedGroupLibraryOpen(true)}><LayersIcon size={17}/></AutomationIconButton> : null}
                        {canEditAutomationCode ? <AutomationIconButton label="Paste sections" disabled={!sectionClipboard || sectionClipboard.appTypeId !== appTypeId || sectionClipboard.projectId !== projectId || pasteAutomationSections.isPending} onClick={() => pasteAutomationSections.mutate(undefined)}><IconClipboard size={17}/></AutomationIconButton> : null}
                        {canEditAutomationCode && allowedStepTypes.includes("web") && hasPermission(session, "step.manage", projectId) ? (
                          <button className="ghost-button compact" disabled={Boolean(recorderSession)} type="button"
                            onClick={() => setCodegenCaseId(activeCase.id)}>Import Playwright Codegen</button>
                        ) : null}
                        <AutomationIconButton label="Parameters" onClick={() => setIsParameterDialogOpen(true)}><IconBraces size={17}/></AutomationIconButton>
                        {canViewAutomationCode ? <AutomationIconButton label="Full source" disabled={!automatedSteps.length} onClick={() => setIsAutomationCodePreviewOpen(true)}><IconCode size={17}/></AutomationIconButton> : null}
                      </div>
                    </div></div>
                    {linkedManualCases.length ? <details className="automation-plan-coverage"><summary>Linked test cases <span>{linkedManualCases.length}</span></summary><ul>{linkedManualCases.map(item => <li key={item.id}>{item.display_id || item.id} · {item.title}</li>)}</ul></details> : null}
                    {selectedAutomationStepIds.length ? <div className="automation-program-selection"><div className="automation-plan-heading"><strong>{selectedAutomationStepIds.length} selected</strong><div className="automation-plan-actions"><button className="ghost-button compact" onClick={() => caseSelection.selectSteps([])} type="button">Clear selection</button>{canEditAutomationCode ? <button className="primary-button compact" disabled={selectedAutomationStepIds.length < 2} onClick={() => openSectionGroupDialog("group", selectedAutomationStepIds)} type="button">Group Selected Sections</button> : null}</div></div></div> : null}
                    {automatedStepsQuery.isError ? <div className="empty-state compact" role="alert">Unable to load the plan.<button className="ghost-button" onClick={() => void automatedStepsQuery.refetch()} type="button">Retry</button></div> : null}
                    <div role="tabpanel" id="automation-authoring-mode-panel" aria-labelledby={`automation-${automationStepView}-tab`}>
                    {automationStepView === "code" && canViewAutomationCode ? <section className="automation-full-source" aria-label="Automation source"><div className="automation-source-toolbar"><button className="ghost-button compact" disabled={exportContextLoading || exportContextError || exportSourceInvalid} onClick={() => navigator.clipboard?.writeText(completeAutomationCode).catch(error => showError(error, "Unable to copy code."))} type="button"><CopyIcon size={14}/>Copy full source</button>{exportContextError ? <button className="ghost-button compact" type="button" onClick={retryExportContext}>Retry context</button> : null}</div>{exportContextLoading || exportContextError ? <p role={exportContextError ? "alert" : "status"}>{exportContextError ? "Automation source could not be prepared. Retry before copying the export." : "Preparing automation source…"}</p> : null}{exportSourceInvalid ? <p role="alert">{exportSourceSnapshot.errors.join(" ")}</p> : null}<AutomationSourceSections steps={exportSteps} onEdit={canEditAutomationCode ? step => {
                      if (step.reusable_group_id && !canManageShared) {
                        showError(new Error("Convert the shared section group to local to edit only this case."), "Shared section editing requires Shared Step management.");
                        return;
                      }
                      setFlowExpanded(current => ({ ...current, [isAutomationPrecondition(step) ? "preconditions" : "steps"]: true }));
                      caseSelection.expandSteps([step.id]);
                    } : undefined} onCopy={source => { void navigator.clipboard?.writeText(source).catch(error => showError(error, "Unable to copy section source.")); }}/></section> : null}
                    {automationStepView === "gherkin" ? <GherkinEditor value={automationGherkin} onChange={() => { }} featureTitle={richTextToPlainText(caseDraft.title)} availableParameters={detectedStepParameters} parameterValues={resolvedParameterValues} readOnly minimalBehaviorEditor exampleColumns={testDataSets.find(item => item.id === effectiveCaseDataSetId)?.columns || []} exampleRows={testDataSets.find(item => item.id === effectiveCaseDataSetId)?.rows || []}/> : null}
                    <div className="automation-instruction-sections" hidden={automationStepView !== "keyword"}>
                    {[true, false].map((precondition) => {
                      const key = precondition ? "preconditions" : "steps";
                      const count = automatedSteps.filter(step => isAutomationPrecondition(step) === precondition).length;
                      const addSection = () => {
                        setFlowExpanded(current => ({ ...current, [key]: true }));
                        setNewSection({precondition,placement:{mode:"end",stepId:""}});
                      };
                      return <AutomationAccordionSection key={key} title={precondition ? "Preconditions" : "Steps"} countLabel={count ? String(count) : undefined} isExpanded={flowExpanded[key]} onToggle={() => setFlowExpanded(current => ({ ...current, [key]: !current[key] }))} actions={canEditAutomationCode && (!precondition || !count) ? <button className={precondition ? "ghost-button compact" : "primary-button compact"} onClick={addSection} type="button"><AddIcon size={14}/>{precondition ? "Add precondition" : "Add section"}</button> : undefined}>
                      {!count ? <p className="automation-plan-empty">{precondition ? "No preconditions." : "No steps yet."}</p> : null}
                      {automationStepGroups.filter((group) => isAutomationPrecondition(group.steps[0]) === precondition).map((group) => {
                                const rows = group.steps.map((step) => <AutomationPlanRow key={step.id} step={step} group={group} precondition={precondition} store={automationDraftStore} render={renderPlanRow} expanded={expandedAutomationStepIds.includes(step.id)} instructionsVisible={visibleInstructionIds.includes(step.id)} selected={selectedAutomationStepIds.includes(step.id)} presentationKey={planRowPresentationKey}/>);
                                return group.isStandalone || precondition ? <div className="automation-program-sections" key={group.id}>{rows}</div> : <details className="automation-plan-group automation-program-group" open key={group.id}><summary><span className="automation-group-kind-icon" title={group.steps[0]?.group_kind === "reusable" ? "Shared Section Group" : "Section Group"}>{group.steps[0]?.group_kind === "reusable" ? <IconFolderShare size={19}/> : <IconFolder size={19}/>}</span><strong>{group.title}</strong><span>{group.steps.length} {group.steps.length === 1 ? "section" : "sections"}{group.steps[0]?.group_kind === "reusable" ? " · Shared Section Group" : ""}</span><span className="automation-plan-actions automation-group-header-actions" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>{canEditAutomationCode ? <><button className="ghost-button compact" aria-label={`Move ${group.title} up`} disabled={!getAutomationStepReorder(automatedSteps, group.steps[0].id, "up") || reorderAutomationStep.isPending} onClick={() => reorderAutomationStep.mutate({ stepId: group.steps[0].id, direction: "up" })} type="button"><IconArrowUp size={15}/></button><button className="ghost-button compact" aria-label={`Move ${group.title} down`} disabled={!getAutomationStepReorder(automatedSteps, group.steps[group.steps.length-1]!.id, "down") || reorderAutomationStep.isPending} onClick={() => reorderAutomationStep.mutate({ stepId: group.steps[group.steps.length-1]!.id, direction: "down" })} type="button"><IconArrowDown size={15}/></button><AutomationIconButton label="Copy group" onClick={() => copyAutomationSections(group.steps.map(step => step.id))}><CopyIcon size={15}/></AutomationIconButton><AutomationIconButton label="Paste after group" disabled={!sectionClipboard || pasteAutomationSections.isPending} onClick={() => pasteAutomationSections.mutate(group.steps[group.steps.length-1]!.id)}><IconClipboard size={15}/></AutomationIconButton></> : null}{canEditAutomationCode ? <CatalogActionMenu label={`${group.title} group actions`} actions={[
                                            { label: "Add section to group", icon: <AddIcon size={15}/>, disabled: Boolean(group.steps[0]?.reusable_group_id && !canManageShared), onClick: () => { setNewSection({precondition:false,placement:{mode:"after",stepId:group.steps[group.steps.length-1].id}}); } },
                                            { label: group.steps[0]?.group_kind === "reusable" ? "Convert to local section group" : "Convert to Shared Section Group", icon: group.steps[0]?.group_kind === "reusable" ? <IconFolder size={15}/> : <IconFolderShare size={15}/>, disabled: group.steps[0]?.group_kind !== "reusable" && !hasPermission(session, "shared_step.manage", projectId), onClick: () => openSectionGroupDialog(group.steps[0]?.group_kind === "reusable" ? "local" : "shared", group.steps.map(step => step.id), group.title, group.steps[0]?.group_id || undefined) },
                                            { label: "Ungroup sections", icon: <IconFolderOff size={15}/>, disabled: ungroupAutomationSteps.isPending, onClick: () => openSectionGroupDialog("ungroup", group.steps.map(step => step.id), group.title, group.steps[0]?.group_id || undefined) }
                                        ]}/> : null}</span></summary>{rows}</details>;
                            })}
                    </AutomationAccordionSection>;
                    })}
                    <AutomationAccordionSection title="Data Sets" countLabel={effectiveCaseDataSetId ? caseDataSetId ? "1 linked" : "Inherited" : undefined} isExpanded={flowExpanded.dataSets} onToggle={() => setFlowExpanded(current => ({ ...current, dataSets: !current.dataSets }))}>
                      <AutomationCaseData {...{activeCase, appTypeId, canUpdateAutomationCase, canViewTestData, caseDataSetId, dataSettingsChanged, saveAutomationDataSettings, detectedStepParameters, effectiveCaseDataSetId, mergedParameterValues, overrideSharedSteps, projectId, session, setCaseDataSetId, setIsParameterDialogOpen, setOverrideSharedSteps, testDataSets, testDataSetsQuery}} />
                    </AutomationAccordionSection>
                    </div>
                    </div>

                  </section>{newSection ? <AutomationNewSectionDialog request={newSection} onClose={()=>setNewSection(null)} {...{activeCase,automatedSteps,allowedStepTypes,activeAutomationCaseType,canEditAutomationCode,queryClient,currentAutomationSelectionRef,syncAutomationStepDrafts,caseSelection,refreshAutomationStepAfterSave,showSuccess,showError,detectedStepParameters,mergedParameterValues}}/> : null}
                    {codegenCaseId === activeCase.id ? <AutomationCodegenImportDialog key={codegenCaseId} caseId={codegenCaseId} repository={learningCache}
                      onClose={() => setCodegenCaseId(null)} onImported={ids => {
                        setCodegenCaseId(null);
                        if (currentAutomationSelectionRef.current.selectedCaseId === activeCase.id) {
                          setFlowExpanded(current => ({ ...current, steps: true }));
                          if (ids[0]) caseSelection.expandSteps([ids[0]]);
                        }
                        void queryClient.invalidateQueries({ queryKey: ["test-steps"] });
                        void queryClient.invalidateQueries({ queryKey: ["test-cases"] });
                        showSuccess("Codegen sections added to the plan.");
                      }}/>: null}</>);
}
