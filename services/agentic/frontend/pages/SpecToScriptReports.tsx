import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@hellotest/platform/frontend/src/auth/AuthContext";
import { useCurrentAppType, useCurrentProject } from "@hellotest/platform/frontend/src/platform/hooks/useCurrentProject";
import { useCapabilityAccess } from "@hellotest/platform/frontend/src/platform/hooks/useCapabilityAccess";
import { PageHeader } from "@hellotest/platform/frontend/src/shared/components/PageHeader";
import { SubnavTabs } from "@hellotest/platform/frontend/src/shared/components/SubnavTabs";
import { LoadingState } from "@hellotest/platform/frontend/src/shared/components/LoadingState";
import { agenticApi } from "../api.client";
import type { QeAutomationItem, QeReport, QeStory, QeVerification } from "../lib/qeReport";
import "./SpecToScriptReports.css";

type Section = "invest" | "stories" | "automation" | "security";
const GATE_LABEL = { PASSED: "Passed", PASSED_WITH_WARNINGS: "Passed with warnings", FAILED: "Failed" } as const;
const GATE_TONE = { PASSED: "good", PASSED_WITH_WARNINGS: "warn", FAILED: "bad" } as const;
const when = (value: string | null) => value ? new Date(value).toLocaleString() : "—";
const tone = (status: string) => status === "passed" ? "good" : status === "needs_input" ? "warn" : "bad";

function Chip({ kind, children }: { kind: "good" | "warn" | "bad" | "muted"; children: React.ReactNode }) { return <span className={`qe-chip qe-chip--${kind}`}>{children}</span>; }

function Metric({ label, value, hint, kind }: { label: string; value: React.ReactNode; hint?: string; kind?: "good" | "warn" | "bad" }) {
  return <div className={`qe-metric${kind ? ` qe-metric--${kind}` : ""}`}><dt>{label}</dt><dd>{value}</dd>{hint ? <small>{hint}</small> : null}</div>;
}

/** The legacy INVEST dashboard exactly as the old system produced it: one self-contained HTML file, sandboxed. */
function InvestDashboard({ runId, report }: { runId: string; report: QeReport }) {
  const [busy, setBusy] = useState<"open" | "download" | null>(null);
  const [error, setError] = useState("");
  const save = async (download: boolean) => {
    setBusy(download ? "download" : "open"); setError("");
    try {
      const blob = await agenticApi.qeReports.investHtml(runId, download);
      const url = URL.createObjectURL(new Blob([blob], { type: "text/html" }));
      if (download) { const link = document.createElement("a"); link.href = url; link.download = `invest-${runId}.html`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000); }
      else { window.open(url, "_blank", "noopener"); setTimeout(() => URL.revokeObjectURL(url), 60_000); }
    } catch (failure) { setError(failure instanceof Error ? failure.message : "The report could not be opened."); }
    finally { setBusy(null); }
  };
  if (!report.invest.html) return <p className="qe-empty">No Story has been scored yet. Scores appear as Story Intake completes for each Story.</p>;
  return <section aria-label="INVEST dashboard" className="qe-invest">
    <div className="qe-invest-actions">
      <span>{report.invest.stories.length} {report.invest.stories.length === 1 ? "Story" : "Stories"} · pass threshold {report.invest.pass_threshold}</span>
      <button className="ghost-button" disabled={busy !== null} onClick={() => save(false)} type="button">Open in a new tab</button>
      <button className="ghost-button" disabled={busy !== null} onClick={() => save(true)} type="button">Download HTML</button>
    </div>
    {error ? <p className="qe-error" role="alert">{error}</p> : null}
    {/* srcDoc with a sandbox that allows only the report's own toggle script: it cannot reach the app, its storage or the network. */}
    <iframe className="qe-invest-frame" sandbox="allow-scripts" srcDoc={report.invest.html} title="INVEST dashboard" />
  </section>;
}

function Verification({ value, failure }: { value?: QeVerification; failure?: { message: string } }) {
  if (!value) return <Chip kind="muted">Not run</Chip>;
  return <span><Chip kind={tone(value.status)}>{value.status === "passed" ? "Passed" : "Needs review"}</Chip>{failure ? <small className="qe-note">{failure.message}</small> : value.limitations?.length ? <small className="qe-note">{value.limitations[0]}</small> : null}</span>;
}

function StoryCard({ story }: { story: QeStory }) {
  const rules = story.business_rules, scenarios = story.scenario_design, trace = story.traceability;
  const covered = new Map((scenarios?.obligation_coverage || []).map(item => [item.obligation, item]));
  return <details className="qe-story">
    <summary>
      <strong>{story.display_id || story.story_id}</strong><span>{story.title}</span>
      <Chip kind={tone(story.status)}>{story.status === "passed" ? "All stages passed" : "Needs review"}</Chip>
      {story.story_intake?.invest ? <Chip kind={story.story_intake.invest.verdict === "PASS" ? "good" : "bad"}>INVEST {story.story_intake.invest.overall}</Chip> : null}
    </summary>
    <div className="qe-story-body">
      <table className="qe-table qe-stages"><thead><tr><th>Stage</th><th>Result</th><th>Output</th></tr></thead><tbody>
        <tr><td>Story intake</td><td><Verification failure={story.story_intake?.failure} value={story.story_intake?.verification} /></td><td>{story.story_intake ? `${story.story_intake.acceptance_criteria?.length || 0} acceptance criteria, ${story.story_intake.ambiguities?.length || 0} ambiguities` : "—"}</td></tr>
        <tr><td>API contract</td><td><Verification failure={story.api_contract?.failure} value={story.api_contract?.verification} /></td><td>{story.api_contract ? `${story.api_contract.endpoints.length} endpoints, ${story.api_contract.ambiguities.length} ambiguities` : "—"}</td></tr>
        <tr><td>Business rules</td><td><Verification failure={rules?.failure} value={rules?.verification} /></td><td>{rules ? `${rules.rules?.length || 0} rules, ${rules.obligations?.length || 0} obligations, ${rules.ambiguities?.length || 0} ambiguities` : "—"}</td></tr>
        <tr><td>Existing test reuse</td><td><Verification failure={story.existing_test_reuse?.failure} value={story.existing_test_reuse?.verification} /></td><td>{story.existing_test_reuse ? `${story.existing_test_reuse.feature_decision?.decision || "—"} · ${story.existing_test_reuse.coverage?.length || 0} covered by the Library` : "—"}</td></tr>
        <tr><td>Scenario design</td><td><Verification failure={scenarios?.failure} value={scenarios?.verification} /></td><td>{scenarios ? `${scenarios.scenarios?.length || 0} scenarios` : "—"}</td></tr>
      </tbody></table>
      {rules?.category_status?.length ? <><h4>Obligation categories</h4><div className="qe-categories">{rules.category_status.map(item =>
        <span className={`qe-category qe-category--${item.status}`} key={item.category} title={item.reason || ""}>{item.label}<b>{item.status === "covered" ? item.obligations : "n/a"}</b></span>)}</div></> : null}
      {scenarios?.scenarios?.length ? <><h4>Scenarios{trace ? <small> · {trace.summary.covered} of {trace.summary.scenarios} have a generated Test Case</small> : null}</h4>
        <table className="qe-table"><thead><tr><th>ID</th><th>Type</th><th>Description</th><th>Confidence</th><th>Data</th><th>Test Case</th></tr></thead><tbody>
          {scenarios.scenarios.map(item => { const row = trace?.rows.find(entry => entry.scenario === item.id); return <tr key={item.id}>
            <td>{item.id}</td><td>{item.type}</td><td>{item.description}<small className="qe-note">{item.sources.join(", ")}</small></td>
            <td><Chip kind={item.confidence === "Confirmed" ? "good" : item.confidence === "Pending Confirmation" ? "warn" : "muted"}>{item.confidence}</Chip></td>
            <td>{item.data_feasibility}</td><td>{row ? row.status === "covered" ? row.cases.map(entry => entry.title).join("; ") : <Chip kind="warn">Not generated</Chip> : "—"}{row ? <small className="qe-note">Automation {row.automation_readiness}</small> : null}</td></tr>; })}
        </tbody></table></> : null}
      {rules?.obligations?.length ? <><h4>Obligation coverage</h4><table className="qe-table"><thead><tr><th>Obligation</th><th>Condition</th><th>Expected</th><th>Disposition</th></tr></thead><tbody>
        {rules.obligations.map(item => { const row = covered.get(item.id); return <tr key={item.id}><td>{item.id}</td><td>{item.condition}</td><td>{item.expected}{item.http_status ? <small className="qe-note">HTTP {item.http_status}</small> : null}</td>
          <td>{row ? <><Chip kind={row.status === "covered" || row.status === "existing" ? "good" : row.status === "ambiguous" ? "warn" : "muted"}>{row.status}</Chip> {row.reference}</> : "—"}</td></tr>; })}
      </tbody></table></> : null}
    </div>
  </details>;
}

function PlanTable({ title, items, kind }: { title: string; items: QeAutomationItem[]; kind: "good" | "warn" | "bad" | "muted" }) {
  return <section className="qe-plan-group"><h4>{title} <Chip kind={kind}>{items.length}</Chip></h4>
    {items.length ? <table className="qe-table"><thead><tr><th>Story</th><th>Test Case</th><th>Scenarios</th></tr></thead><tbody>{items.map(item =>
      <tr key={`${item.story_id}-${item.client_id}`}><td>{item.display_id || item.story_id}</td><td>{item.title}</td><td>{item.scenarios.join(", ") || "—"}</td></tr>)}</tbody></table> : <p className="qe-empty">None.</p>}</section>;
}

function Automation({ report }: { report: QeReport }) {
  const plan = report.automation_plan;
  return <section aria-label="Automation plan">
    <div className="qe-plan-grid">
      <PlanTable items={plan.runnable} kind="good" title="Runnable" />
      <PlanTable items={plan.limited} kind="warn" title="Limited" />
      <PlanTable items={plan.blocked} kind="bad" title="Blocked" />
    </div>
    {plan.not_built.length ? <PlanTable items={plan.not_built} kind="muted" title="Not built" /> : null}
    <h4>Open actions <Chip kind={plan.open_actions.length ? "warn" : "good"}>{plan.open_actions.length}</Chip></h4>
    {plan.open_actions.length ? <table className="qe-table"><thead><tr><th>Ambiguity</th><th>What is unknown</th><th>Question to answer</th><th>Who confirms</th><th>Blocks</th></tr></thead><tbody>
      {plan.open_actions.map(item => <tr key={`${item.story_id}-${item.ambiguity}`}><td>{item.ambiguity}<small className="qe-note">{item.display_id || item.story_id} · {item.area}</small></td>
        <td>{item.unknown || "—"}</td><td>{item.question}</td><td>{item.owner_role}</td><td>{[...item.blocked_obligations, ...item.blocked_scenarios].join(", ") || "—"}<small className="qe-note">Automation impact: {item.automation_impact}</small></td></tr>)}
    </tbody></table> : <p className="qe-empty">Every ambiguity has been resolved or none were found.</p>}
  </section>;
}

function Security({ report }: { report: QeReport }) {
  const security = report.totals.security;
  const cases = report.stories.flatMap(story => (story.case_results || []).filter(item => item.security).map(item => ({ story, item })));
  if (!security.scanned) return <p className="qe-empty">No Test Case has been scanned yet. Security Governance runs after the Automation Build Agent inside For each Test Case.</p>;
  return <section aria-label="Security governance">
    <p className="qe-gate">Gate status <Chip kind={GATE_TONE[security.gate_status || "PASSED"]}>{GATE_LABEL[security.gate_status || "PASSED"]}</Chip>
      <span>{security.passed} passed · {security.warned} with warnings · {security.failed} failed. A failed case is withheld from the Library until its findings are fixed.</span></p>
    <table className="qe-table"><thead><tr><th>Test Case</th><th>Gate</th><th>Findings</th></tr></thead><tbody>
      {cases.map(({ story, item }) => <tr key={`${story.story_id}-${item.client_id}`}><td>{item.title}<small className="qe-note">{story.display_id || story.story_id}</small></td>
        <td><Chip kind={GATE_TONE[item.security!.gate_status]}>{GATE_LABEL[item.security!.gate_status]}</Chip></td>
        <td>{item.security!.findings.length ? <ul className="qe-findings">{item.security!.findings.map(finding => <li key={finding.id}><b>{finding.id}</b> {finding.category} · {finding.file} · {finding.location}
          <small className="qe-note">{finding.masked ? `Found ${finding.masked}. ` : ""}{finding.required_replacement}</small></li>)}</ul> : "No findings"}</td></tr>)}
    </tbody></table>
  </section>;
}

export function SpecToScriptReports() {
  const { session } = useAuth();
  const [projectId] = useCurrentProject();
  const [appTypeId] = useCurrentAppType(projectId);
  const { can } = useCapabilityAccess(projectId);
  const allowed = can("agentic_workflow.view") && can("requirement.view") && can("testcase.view");
  const [runId, setRunId] = useState("");
  const [section, setSection] = useState<Section>("invest");
  const runs = useQuery({ queryKey: ["qe-report-runs", projectId, appTypeId], enabled: Boolean(session && projectId && allowed), queryFn: ({ signal }) => agenticApi.qeReports.list({ project_id: projectId, app_type_id: appTypeId || undefined, limit: 30 }, { signal }), refetchInterval: 15_000 });
  useEffect(() => { if (!runId && runs.data?.length) setRunId(runs.data[0].id); }, [runId, runs.data]);
  const report = useQuery({ queryKey: ["qe-report", runId], enabled: Boolean(runId && allowed), queryFn: ({ signal }) => agenticApi.qeReports.get(runId, { signal }),
    refetchInterval: query => ["running", "queued", "pending"].includes(String(query.state.data?.run.status)) ? 5_000 : false });
  const selected = useMemo(() => runs.data?.find(run => run.id === runId), [runs.data, runId]);
  const data = report.data;
  const totals = data?.totals;
  return <div className="qe-reports">
    <PageHeader eyebrow="Test Runs & Results" title="Spec-to-Script reports"
      description="The INVEST dashboard, API contract, business rules, scenarios, automation plan and security gate for each SpecToScript run."
      actions={runs.data?.length ? <label className="qe-run-picker"><span>Run</span><select aria-label="SpecToScript run" onChange={event => setRunId(event.target.value)} value={runId}>
        {runs.data.map(run => <option key={run.id} value={run.id}>{when(run.created_at)} · {run.workflow_name || "SpecToScript"} · {run.status}</option>)}</select></label> : undefined} />
    {!allowed ? <p className="qe-empty">You need access to workflows, Stories and Test Cases to read these reports.</p>
      : runs.isLoading ? <LoadingState label="Loading SpecToScript runs" />
      : runs.isError ? <p className="qe-error" role="alert">The runs could not be loaded. {runs.error instanceof Error ? runs.error.message : ""}</p>
      : !runs.data?.length ? <p className="qe-empty">No SpecToScript run has been started in this project. Create one from Agent Studio → Workflows → SpecToScript, choose a Sprint and run it.</p>
      : report.isLoading || !data || !totals ? <LoadingState label="Building the report" />
      : <>
        <dl className="qe-metrics" aria-label="Run summary">
          <Metric hint={`${totals.invest_passed} of ${totals.invest_scored} pass`} kind={totals.invest_scored && totals.invest_passed < totals.invest_scored ? "warn" : undefined} label="Average INVEST" value={totals.average_invest ?? "—"} />
          <Metric label="Stories" value={totals.stories} />
          <Metric hint={`${totals.journeys} journeys · ${totals.ambiguities} ambiguities`} label="Obligations" value={totals.obligations} />
          <Metric hint={`${totals.scenarios_not_generated} without a case`} kind={totals.scenarios_not_generated ? "warn" : undefined} label="Scenarios covered" value={`${totals.scenarios_covered}/${totals.scenarios}`} />
          <Metric hint={`${totals.automation.limited} limited · ${totals.automation.blocked} blocked`} label="Automation runnable" value={totals.automation.runnable} />
          <Metric hint={totals.security.scanned ? `${totals.security.scanned} cases scanned` : "not scanned yet"} kind={totals.security.gate_status ? GATE_TONE[totals.security.gate_status] : undefined} label="Security gate" value={totals.security.gate_status ? GATE_LABEL[totals.security.gate_status] : "—"} />
        </dl>
        <p className="qe-run-meta">Run {selected?.sprint_id ? `for Sprint ${selected.sprint_id}` : ""} <Chip kind={tone(data.run.status === "completed" ? "passed" : data.run.status === "failed" ? "failed" : "needs_input")}>{data.run.status}</Chip> · {when(data.run.created_at)}</p>
        <SubnavTabs ariaLabel="Report sections" items={[{ value: "invest", label: "INVEST dashboard" }, { value: "stories", label: "Stories", meta: String(data.stories.length) },
          { value: "automation", label: "Automation plan" }, { value: "security", label: "Security" }]} onChange={setSection} value={section} />
        <div className="qe-section">
          {section === "invest" ? <InvestDashboard report={data} runId={data.run.id} />
            : section === "stories" ? (data.stories.length ? data.stories.map(story => <StoryCard key={story.story_id} story={story} />) : <p className="qe-empty">No Story has completed a QE stage yet.</p>)
            : section === "automation" ? <Automation report={data} /> : <Security report={data} />}
        </div>
      </>}
  </div>;
}

export default SpecToScriptReports;
