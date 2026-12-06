import { memo, useId, useMemo, useState } from "react";
import type { AgenticWorkflowRun, AiArtifactAssuranceReview } from "@hellotest/platform/frontend/src/types";
import { ArtifactAssuranceWorkspace } from "@hellotest/ai/frontend/components/ArtifactAssuranceWorkspace";
import { useCapabilityAccess } from "@hellotest/platform/frontend/src/platform/hooks/useCapabilityAccess";
import { agenticApi } from "../api.client";
import { automationBuildObserved, automationExecutionIssue, automationNeedsReconciliation, automationVerificationId, incompleteAutomation, savedSprintCaseIds, sprintTaskRecords, workflowPublicationReceipts, type SprintDraftResult } from "./sprintDraftResults";
import { WorkflowLibraryReviewActions } from "./WorkflowLibraryReviewActions";
import { WorkflowDataView } from "./WorkflowDataView";
import { WorkflowAutomationSections } from "./WorkflowAutomationSections";
import { WorkflowTestDataDetails } from './WorkflowTestDataResult';
import { WorkflowFailureDetails } from "./WorkflowFailureDetails";
import { WorkflowSprintOutcome, caseOutcome } from "./WorkflowSprintOutcome";
import { WorkflowManualCaseJourney } from './WorkflowSprintStageResult';
import { AutomationReconciliationNotice, AutomationRequiredInputs, AutomationVerificationStatus } from './WorkflowAutomationEvidence';

const EMPTY_ACCEPTED_CASES: Record<string, string> = {};
const publicationTarget = (storyId: string, caseIndex: number, kind: 'manual' | 'automation') => JSON.stringify([storyId, caseIndex, kind]);

function AutomationReadiness({ readiness, built }: { readiness?: AiArtifactAssuranceReview["automation_readiness"]; built?: boolean }) {
  if (!readiness) return null;
  const labels = { ready: "Ready for generation", needs_input: "Needs input", unknown: "Not established", not_applicable: "Requires another verification method" };
  const assessment = <>
    <strong>Automation readiness · {labels[readiness.status]}</strong>
    <p>{readiness.summary}</p>
    {readiness.missing_context.length > 0 && <ul>{readiness.missing_context.map((gap, index) => <li key={index}>{gap.reason}{gap.step_refs.length ? ` (${gap.step_refs.join(", ")})` : ""}</li>)}</ul>}
    {readiness.status === "ready" && <p>This assessment permits generation. Execution evidence is recorded for each build.</p>}
  </>;
  return built && readiness.status !== "ready"
    ? <details className="studio-notice"><summary>Automation draft generated · Earlier assessment</summary><p>Source validation passed. See the case’s automation result for execution evidence.</p>{assessment}</details>
    : <div className="studio-notice">{assessment}</div>;
}
export const WorkflowSprintDrafts = memo(function WorkflowSprintDrafts({ run, drafts }: { run: AgenticWorkflowRun; drafts: SprintDraftResult[] }) {
  const { can } = useCapabilityAccess(run.project_id);
  const resultsId = useId();
  const caseId = (storyIndex: number, caseIndex: number) => `${resultsId}-${storyIndex}-${caseIndex}`;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [accepted, setAccepted] = useState<{runId: string; cases: Record<string, string>}>({runId: run.id, cases: {}});
  const saved = accepted.runId === run.id ? accepted.cases : EMPTY_ACCEPTED_CASES;
  const { hasPublication, publicationByCase } = useMemo(() => {
    const receipts = sprintTaskRecords(run).flatMap(item => workflowPublicationReceipts((item.output as { library_publication?: unknown })?.library_publication));
    const publicationByCase = new Map<string, typeof receipts>();
    for (const receipt of receipts) {
      if (receipt.story_id == null || receipt.case_index == null) continue;
      const key = publicationTarget(receipt.story_id, receipt.case_index, receipt.kind);
      const matching = publicationByCase.get(key);
      if (matching) matching.push(receipt);
      else publicationByCase.set(key, [receipt]);
    }
    return { hasPublication: receipts.length > 0, publicationByCase };
  }, [run]);
  const reviewIds = useMemo(() => savedSprintCaseIds(run, saved), [run, saved]);
  if (!drafts.length && !reviewIds.length) return null;
  const accept = async (storyIndex: number, caseIndex: number, kind: "manual" | "automation") => {
    const key = `${storyIndex}:${caseIndex}:${kind}`;
    setBusy(key); setError("");
    const target = kind === "automation" ? drafts[storyIndex].automationTargets[caseIndex] : drafts[storyIndex].manualTargets[caseIndex];
    if (!target) { setError("The assessed draft is not available for acceptance yet."); setBusy(""); return; }
    try { const receipt = await agenticApi.agenticWorkflows.acceptWorkflowDraft(run.id, { node_id: target.nodeId, story_index: target.storyIndex, case_index: caseIndex, kind, ...(target.iterationPath ? { iteration_path: target.iterationPath } : {}) }); setAccepted(current => ({runId: run.id, cases: {...(current.runId === run.id ? current.cases : {}), [key]: receipt.id}})); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "The draft could not be saved. Review its permissions and evidence."); }
    finally { setBusy(""); }
  };
  return <section className="studio-sprint-drafts" aria-label="Sprint Test Case drafts">
    <h3>{hasPublication ? "Sprint results and Library cases" : "Sprint drafts ready for review"}</h3>
    {hasPublication && <p>AI generated Test Cases await Library review.</p>}
    <WorkflowSprintOutcome drafts={drafts} caseId={caseId} />
    <WorkflowLibraryReviewActions run={run} caseIds={reviewIds} />
    {error && <p role="alert">{error}</p>}
    {drafts.map(({packet, manualTargets, automationTargets}, storyIndex) => <details key={`${packet.story_id}:${packet.story_revision || "legacy"}`}>
      <summary>{packet.story?.title || packet.story_id} · {packet.cases.length} {packet.cases.length === 1 ? "Test Case" : "Test Cases"}</summary>
      {packet.story_assurance?.failure?.message && <div className="studio-notice" role="status"><strong>Story assurance needs review</strong><p>{packet.story_assurance.failure.message}</p></div>}
      {packet.test_case_generation?.failure?.message && <div className="studio-notice" role="status"><strong>Test Case generation needs review</strong><p>{packet.test_case_generation.failure.message}</p>
        <WorkflowFailureDetails value={packet.test_case_generation.failure} />
      </div>}
      {packet.automation_progress && <div className="studio-notice" role="status">
        <strong>{packet.automation_progress.completed} automation draft{packet.automation_progress.completed === 1 ? "" : "s"}{packet.automation_progress.partial ? ` · ${packet.automation_progress.partial} partial` : ""} · {packet.automation_progress.failed} failed · {packet.automation_progress.needs_input} need input</strong>
      </div>}
      {packet.story_assurance?.analysis && <details><summary>Story quality metrics and evidence</summary><ArtifactAssuranceWorkspace analysis={packet.story_assurance.analysis} title="AI Story Assurance" reviewState="review-required" analysisSource="ai" criteriaKey="metric.assurance.story" /></details>}
      {packet.cases.map((draft, caseIndex) => {
        const data = packet.test_data?.[caseIndex];
        const assurance = packet.case_assurance?.[caseIndex];
        const assuranceFailure = packet.case_assurance_failures?.[caseIndex];
        const automation = packet.automation?.[caseIndex];
        const required = packet.automation_input_required?.[caseIndex];
        const failure = packet.automation_failures?.[caseIndex];
        const executionIssue = automationExecutionIssue(automation);
        const replayPassed = Boolean(automationVerificationId(automation));
        const canReviewBuild = ['completed', 'needs_review'].includes(run.status)
          && Boolean(failure || required || incompleteAutomation(automation) || automation?.live_validation?.status === 'blocked')
          && !automationNeedsReconciliation(automation) && !failure?.reconciliation_required && !failure?.outcome_unknown && !required?.review_prior_actions
          && can('testcase.create') && can('automation.view') && can('automation.build') && can('automation.ai');
        return <article key={`${packet.story_id}:${caseIndex}`}>
        <h4 id={caseId(storyIndex, caseIndex)} tabIndex={-1}>{draft.title}</h4>
        {(() => {
          const outcome = caseOutcome(packet, caseIndex);
          return <p className="studio-case-status" data-attention={outcome.attention} role="status"><strong>{outcome.automation}</strong>{outcome.reason && <span> · {outcome.reason}</span>}</p>;
        })()}
        <details open={!automation && !data}><summary>Test steps and expected results</summary><WorkflowManualCaseJourney draft={draft}/></details>
        {!data && draft.parameter_values && Object.keys(draft.parameter_values).length > 0 && <details><summary>Test data and parameters</summary><WorkflowDataView value={draft.parameter_values} defaultMode="json" jsonLabel="Test Case parameters JSON" copyJsonLabel="Copy Test Case parameters JSON" /></details>}
        {data && <details><summary>Prepared data · {data.source === "dataset" ? data.test_data_set_name || "Test Data Set" : "Case data and synthetic samples"} · {data.status === 'ready' ? 'Ready' : 'Needs input'}</summary>
          <WorkflowTestDataDetails data={data} />
        </details>}
        {assuranceFailure && <div role="status" className="studio-notice"><strong>Test Case assurance needs review</strong><p>{assuranceFailure.message}</p></div>}
        {/* Case assurance ran before the Test Data step, so once automation has run its own result is the current word. */}
        {!automation && <AutomationReadiness readiness={assurance?.assurance_review?.automation_readiness} built={false} />}
        {assurance?.analysis && <details><summary>Test Case quality metrics and evidence</summary><ArtifactAssuranceWorkspace analysis={assurance.analysis} title="AI Test Case Quality Assurance" reviewState="review-required" analysisSource="ai" criteriaKey="metric.assurance.test_case" /></details>}
        {required && <div className="studio-notice"><strong>Automation needs input</strong><AutomationRequiredInputs input={required} /></div>}
        {failure && <div role="status" className="studio-notice">
          <strong>Automation generation failed</strong><p>{failure.message}</p>
          <WorkflowFailureDetails value={failure}/>
          {failure.reconciliation_required || failure.outcome_unknown ? <AutomationReconciliationNotice />
            : <p>Completed drafts are retained. Review this case’s inputs and instructions before retrying.</p>}
        </div>}
        {automation && <details><summary>{incompleteAutomation(automation) ? executionIssue : executionIssue ? `Draft generated · ${executionIssue} · unverified`
          : automationVerificationId(automation) ? "Generated draft · Verified in an isolated browser check"
            : automationBuildObserved(automation) ? "Generated draft · Browser actions observed · Replay pending" : "Generated draft · Unverified"}</summary>
          <AutomationVerificationStatus draft={automation} showStatus={false} />
          {can("automation.code.view") && <WorkflowAutomationSections draft={automation} />}
        </details>}
        {(["manual", "automation"] as const).map(kind => {
          const key = `${storyIndex}:${caseIndex}:${kind}`;
          if (kind === "automation" && (!can("automation.view") || !can("automation.build") || !can("automation.code.view"))) return null;
          const receipt = publicationByCase.get(publicationTarget(packet.story_id, caseIndex, kind))?.find(item => !item.client_id || item.client_id === draft.client_id);
          if (!receipt && (kind === "manual" ? !assurance || !manualTargets[caseIndex] : !automation || !automationTargets[caseIndex])) return null;
          const savedId = receipt?.id || saved[key];
          const savedStatus = kind === "manual" ? "Test Case · Pending review" : replayPassed
            ? "automation · Pending review · Build replay passed"
            : receipt?.build_verification_status === "partial_automation" ? `automation · Partial · ${receipt.completed_sections ?? 0} of ${receipt.total_sections ?? "?"} sections built, build the rest to finish`
            : receipt?.build_verification_status ? "automation · Pending review · Test Run needed" : "automation · Draft · Unverified";
          return savedId ? <p role="status" key={key}>Saved AI generated {savedStatus} · <a href={`/${kind === "automation" ? "automation" : "test-cases"}?case=${encodeURIComponent(savedId)}`}>Open Library</a>
            {kind === 'manual' && canReviewBuild && <> · <a href={`/automation?create=1&manual=${encodeURIComponent(savedId)}`}>Review a build for this case</a></>}
          </p>
            : <button type="button" className="ghost-button" key={key} disabled={Boolean(busy) || !can("testcase.create") || !["completed", "needs_review"].includes(run.status)} onClick={() => void accept(storyIndex, caseIndex, kind)}>{busy === key ? "Saving…" : `Accept ${kind === "manual" ? "Test Case" : "automation"} into Library`}</button>;
        })}
      </article>;
      })}
    </details>)}
  </section>;
});
