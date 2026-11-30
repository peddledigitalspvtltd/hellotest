import { AiLlmSelect } from "@hellotest/ai/frontend/components/AiLlmSelect";
import { SparkIcon } from "@hellotest/platform/frontend/src/platform/components/AppIcons";
import { DialogCloseButton } from "@hellotest/platform/frontend/src/shared/components/DialogCloseButton";
import { useDialogFocus } from "@hellotest/platform/frontend/src/shared/hooks/useDialogFocus";
import { asArray } from "@hellotest/platform/frontend/src/shared/lib/collectionGuards";
import { ExecutionContextSelector } from "@hellotest/testing/frontend/components/ExecutionContextSelector";
import { AUTOMATION_RUNTIMES } from "../lib/automationRuntime";
import type { TestStepType } from "@hellotest/platform/frontend/src/types";
import type { AutomationCasesController } from "../workspaces/cases/useAutomationCasesController";
import { AutomationBrowserBuildMode } from "./AutomationBrowserBuildMode";
import { AutomationBuildVerificationSettings } from "./AutomationBuildVerificationSettings";

type BatchBuildSettings = Pick<AutomationCasesController,
  "agentMission" | "setAgentMission" | "agentScheduledAt" | "setAgentScheduledAt" | "appTypeId" | "projectId" |
  "batchBuildTargetIds" | "batchHasUrlRuntime" | "batchStartUrl" | "batchStartUrlRequired" | "batchStartUrlValidation" |
  "setBatchStartUrl" | "batchBuildReadinessQuery" | "allowBrowserActions" | "setAllowBrowserActions" |
  "buildAgentSelection" | "setBuildAgentSelection" | "automationLlmIntegrationsQuery" | "buildBrowserLocation" |
  "setBuildBrowserLocation" | "builderContext" | "setBuilderContext" | "buildVerificationMode" | "setBuildVerificationMode" |
  "canVerifyBuild" | "canUseAutomationAi" | "selectedExecutionConfigurationId" | "selectedExecutionDataSetId" |
  "selectedExecutionEnvironmentId" | "setSelectedExecutionConfigurationId" | "setSelectedExecutionDataSetId" |
  "setSelectedExecutionEnvironmentId" | "setIsBatchAgentOpen"
>;

export function AutomationBatchBuildDialog({ settings, pending, busy = false, verificationDisabled = false, onSubmit }: {
  settings: BatchBuildSettings;
  pending: boolean;
  busy?: boolean;
  verificationDisabled?: boolean;
  onSubmit: () => void;
}) {
  const {
    agentMission, setAgentMission, agentScheduledAt, setAgentScheduledAt, appTypeId, projectId,
    batchBuildTargetIds, batchHasUrlRuntime, batchStartUrl, batchStartUrlRequired, batchStartUrlValidation,
    setBatchStartUrl, batchBuildReadinessQuery: readiness, allowBrowserActions, setAllowBrowserActions,
    buildAgentSelection, setBuildAgentSelection, automationLlmIntegrationsQuery, buildBrowserLocation,
    setBuildBrowserLocation, builderContext, setBuilderContext, buildVerificationMode, setBuildVerificationMode,
    canVerifyBuild, canUseAutomationAi, selectedExecutionConfigurationId, selectedExecutionDataSetId,
    selectedExecutionEnvironmentId, setSelectedExecutionConfigurationId, setSelectedExecutionDataSetId,
    setSelectedExecutionEnvironmentId, setIsBatchAgentOpen
  } = settings;
  const onClose = () => { if (!pending) setIsBatchAgentOpen(false); };
  const dialogRef = useDialogFocus<HTMLDivElement>({ closeDisabled: pending, onClose });
  const startUrlLabel = batchStartUrlRequired ? "Build start URL" : "API base URL";
  const canConfigureReplay = batchStartUrlRequired && readiness.data?.every(plan => plan.runtimes.every(runtime => runtime === "web"));
  const canSubmit = !busy && !pending && batchBuildTargetIds.length > 0 && !batchStartUrlValidation
    && readiness.isSuccess && readiness.data.every(result => result.ready);

  return <div className="modal-backdrop" onClick={onClose}>
    <div aria-label="Build with automation agent" aria-modal="true" className="modal-card resource-modal-card automation-batch-agent-dialog"
      onClick={event => event.stopPropagation()} ref={dialogRef} role="dialog" tabIndex={-1}>
      <div className="modal-header"><div><h2>Build with automation agent</h2><p>{batchBuildTargetIds.length} selected cases · Saved plans are checked before building.</p></div><DialogCloseButton disabled={pending} onClick={onClose}/></div>
      <div className="resource-form">
        <div className="resource-form-body automation-agent-brief">
          <label className="form-field"><span>Build instructions (optional)</span><textarea aria-label="Build instructions (optional)" onChange={event => setAgentMission(event.target.value)} rows={4} value={agentMission} placeholder="Each agent uses its case’s saved plan. Add instructions that apply to all selected cases."/></label>
          <div className="automation-plan-behavior-fields">
            {batchHasUrlRuntime ? <label className="form-field">
              <span>{batchStartUrlRequired ? "Start URL (required)" : "API base URL (optional)"}</span>
              <input aria-label={startUrlLabel} type="url" required={batchStartUrlRequired} onChange={event => setBatchStartUrl(event.target.value)} placeholder="https://your-application.example.com" value={batchStartUrl}/>
              <small className="muted">{batchStartUrlRequired ? "Review the application URL for this build, including retries." : "API-only plans may use their configured request URLs."}</small>
              {batchStartUrl.trim() && batchStartUrlValidation ? <small role="alert">{batchStartUrlValidation}</small> : null}
            </label> : null}
            <label className="form-field"><span>Build time</span><input onChange={event => setAgentScheduledAt(event.target.value)} type="datetime-local" value={agentScheduledAt}/><small className="muted">Leave empty to queue now.</small></label>
          </div>
          <details><summary>Additional guidance & execution context</summary><div className="stack-list">
            <AiLlmSelect integrations={asArray(automationLlmIntegrationsQuery.data)} value={buildAgentSelection.integrationId} onChange={integrationId => setBuildAgentSelection(current => ({ ...current, integrationId }))} disabled={pending} scopeKey={projectId}/>
            <label className="form-field"><span>Guidance</span><textarea onChange={event => setBuilderContext(event.target.value)} rows={3} value={builderContext}/></label>
            <ExecutionContextSelector appTypeId={appTypeId} projectId={projectId} onConfigurationChange={setSelectedExecutionConfigurationId} onDataSetChange={setSelectedExecutionDataSetId} onEnvironmentChange={setSelectedExecutionEnvironmentId}
              selectedConfigurationId={selectedExecutionConfigurationId} selectedDataSetId={selectedExecutionDataSetId} selectedEnvironmentId={selectedExecutionEnvironmentId}/>
          </div></details>
          {batchStartUrlRequired ? <AutomationBrowserBuildMode location={buildBrowserLocation} onLocationChange={setBuildBrowserLocation} interactive={allowBrowserActions} onChange={setAllowBrowserActions} disabled={pending}/> : null}
          {canConfigureReplay ? <AutomationBuildVerificationSettings browserLocation={buildBrowserLocation} mode={buildVerificationMode} onModeChange={setBuildVerificationMode} canVerify={canVerifyBuild} interactive={allowBrowserActions}
            hasEnvironment={Boolean(selectedExecutionEnvironmentId)} disabled={pending || verificationDisabled}/> : null}
          <p className="muted">Each build uses its saved sections, linked manual steps, expected results and selected execution context.</p>
          {busy ? <p role="status">Finish or reconcile the selected case’s current authoring operation before starting another build.</p> : null}
          <section className="automation-batch-readiness" aria-label="Selected build plans">
            {readiness.isPending ? <p role="status">Checking saved behavior…</p> : null}
            {readiness.isError ? <div role="alert"><p>{readiness.error instanceof Error ? readiness.error.message : "Saved plans could not be checked."}</p><button className="ghost-button compact" type="button" onClick={() => void readiness.refetch()}>Recheck plans</button></div> : null}
            {readiness.data?.map(result => <div key={result.id}>
              <strong>{result.title}</strong>
              <span>{result.runtimes.map(runtime => AUTOMATION_RUNTIMES[runtime as TestStepType]?.label ?? runtime.toUpperCase()).join(" + ")} · {result.stepCount} steps{result.manualStepCount ? ` · ${result.manualStepCount} manual steps` : ""} · {result.ready ? result.stepCount || result.manualStepCount ? "Ready to build" : "Plan from instructions" : "Needs attention"}</span>
              {result.issues.filter(issue => issue.severity === "blocker").map((issue, index) => <p className="automation-validation-error" key={index}>{issue.order ? `Step ${issue.order} · ` : ""}{issue.message}</p>)}
            </div>)}
          </section>
        </div>
        <div className="modal-footer">
          <button className="ghost-button" type="button" disabled={pending} onClick={onClose}>Cancel</button>
          {canUseAutomationAi ? <button className="primary-button" type="button" disabled={!canSubmit} onClick={onSubmit}><SparkIcon/>{pending ? "Queueing…" : agentScheduledAt ? "Schedule builds" : "Build selected cases"}</button> : null}
        </div>
      </div>
    </div>
  </div>;
}
