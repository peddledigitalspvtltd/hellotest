import { useState } from "react";
import { automationBuildObserved, automationExecutionIssue, automationNeedsReconciliation, automationVerificationId, incompleteAutomation, type SprintDraftResult, type SprintPacket } from "./sprintDraftResults";
import "./WorkflowSprintOutcome.css";

export function caseOutcome(packet: SprintPacket, index: number) {
  const assurance = packet.case_assurance?.[index];
  const assuranceFailure = packet.case_assurance_failures?.[index];
  const data = packet.test_data?.[index];
  const draft = packet.automation?.[index];
  const failure = packet.automation_failures?.[index];
  const required = packet.automation_input_required?.[index];
  const verificationIssue = automationExecutionIssue(draft);
  const incomplete = incompleteAutomation(draft);
  const verified = Boolean(automationVerificationId(draft));
  const observed = !verified && !verificationIssue && automationBuildObserved(draft);
  const readiness = assurance?.assurance_review?.automation_readiness;
  const needsInput = !draft && readiness?.status === "needs_input";
  const unknownAction = automationNeedsReconciliation(draft) || failure?.outcome_unknown || failure?.reconciliation_required || required?.review_prior_actions;
  const automation = unknownAction ? "Reconcile browser state" : failure ? "Build failed" : required ? "Needs input"
    : incomplete ? verificationIssue : verified ? "Verified in isolation" : verificationIssue ? `Draft · ${verificationIssue}`
    : observed ? "Browser actions observed · Replay pending" : draft ? "Draft · Unverified" : "No result";
  return {
    assurance: assuranceFailure ? "Needs review" : assurance?.analysis ? "Assessed" : "No result",
    data: data?.status === "ready" ? (data.source === "dataset" ? data.test_data_set_name || "Data Set ready" : "Ready")
      : data ? "Needs input" : "No result",
    automation,
    verified,
    observed,
    generated: Boolean(draft) && !incomplete,
    partial: draft?.completion_status === 'partial',
    attention: Boolean(unknownAction || failure || required || verificationIssue || needsInput || assuranceFailure || (data && data.status !== "ready")),
    reason: unknownAction ? "Review the application state before rerunning this case."
      : failure?.message || required?.message || (verificationIssue && (draft?.live_validation?.reason || draft?.blocked_steps?.[0]?.reason || draft?.verification?.message || verificationIssue))
      || (data?.status === "needs_input" && (data.message || data.failure?.message || "Provide the missing Test Case data."))
      || assuranceFailure?.message || (needsInput && readiness?.summary) || undefined
  };
}

export function WorkflowSprintOutcome({ drafts, caseId }: {
  drafts: SprintDraftResult[];
  caseId: (storyIndex: number, caseIndex: number) => string;
}) {
  const [onlyAttention, setOnlyAttention] = useState(false);
  const cases = drafts.flatMap(({ packet }, storyIndex) => packet.cases.map((draft, caseIndex) => ({
    id: caseId(storyIndex, caseIndex), story: packet.story?.title || packet.story_id, title: draft.title,
    ...caseOutcome(packet, caseIndex)
  })));
  const storyIssues = drafts.flatMap(({ packet }) => {
    const reason = packet.story_assurance?.failure?.message || packet.test_case_generation?.failure?.message;
    return reason ? [{ id: packet.story_id, title: packet.story?.title || packet.story_id, reason }] : [];
  });
  if (!cases.length && !storyIssues.length) return null;
  const attention = cases.filter(item => item.attention);
  const rows = onlyAttention ? attention : cases;
  const verified = cases.filter(item => item.verified).length;
  const observed = cases.filter(item => item.observed).length;
  const unverified = cases.filter(item => item.generated && !item.verified && !item.observed).length;
  const partial = cases.filter(item => item.partial).length;
  const openCase = (id: string) => {
    const heading = document.getElementById(id);
    const disclosure = heading?.closest("details");
    if (disclosure) disclosure.open = true;
    heading?.focus();
  };
  return <div className="studio-sprint-outcome">
    {cases.length > 0 && <>
      <div className="studio-sprint-outcome-toolbar">
        <p>{cases.length} {cases.length === 1 ? "Test Case" : "Test Cases"} · {verified} verified in isolation{observed ? ` · ${observed} observed during build` : ''} · {unverified} other unverified drafts{partial ? ` · ${partial} partial` : ""} · {attention.length} need attention</p>
        <label><input type="checkbox" checked={onlyAttention} onChange={event => setOnlyAttention(event.target.checked)} /> Needs attention only</label>
      </div>
      {rows.length ? <div className="studio-sprint-outcome-scroll" role="region" aria-label="Sprint Test Case outcomes" tabIndex={0}>
        <table aria-label="Sprint Test Case outcomes">
          <thead><tr><th scope="col">Test Case</th><th scope="col">Assurance</th><th scope="col">Test Data</th><th scope="col">Automation</th></tr></thead>
          <tbody>{rows.map(item => <tr key={item.id}>
            <th scope="row"><button type="button" onClick={() => openCase(item.id)}>{item.title}</button><small>{item.story}</small></th>
            <td>{item.assurance}</td>
            <td>{item.data}</td>
            <td>{item.automation}{item.reason && <small>{item.reason}</small>}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p>No Test Cases need attention.</p>}
    </>}
    {storyIssues.length > 0 && <ul aria-label="Story issues">{storyIssues.map(item => <li key={item.id}><strong>{item.title}</strong><small>{item.reason}</small></li>)}</ul>}
  </div>;
}
