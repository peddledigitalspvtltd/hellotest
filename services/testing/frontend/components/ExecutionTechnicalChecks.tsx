import { executionLineResults, type ExecutionStepAutomationDetail, type ExecutionStepWebDetail } from "../lib/executionLogs";
import "./ExecutionTechnicalChecks.css";

const readinessLabels: Record<string, string> = {
  actionability: "Native actionability",
  application_busy: "Application busy check",
  application_requests: "Application requests",
  commit: "Navigation committed",
  domcontentloaded: "DOM content loaded",
  element_attached: "Element attached",
  element_editable: "Element editable",
  element_enabled: "Element enabled",
  element_visible: "Element visible",
  load: "Page loaded",
  locator_resolved: "Locator resolved",
  navigation: "Navigation completed",
  networkidle: "Network idle"
};

export function ExecutionTechnicalChecksToggle({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="execution-technical-checks-toggle">
      <input checked={checked} onChange={event => onChange(event.target.checked)} type="checkbox" />
      <span>Show technical checks</span>
    </label>
  );
}

export function ExecutionTechnicalChecks({ webDetail, automationDetail, code }: {
  webDetail?: ExecutionStepWebDetail | null;
  automationDetail?: ExecutionStepAutomationDetail | null;
  code?: string;
}) {
  const waits = webDetail?.readiness_waits || [];
  const { technical: lines } = executionLineResults(automationDetail, code);
  if (!waits.length && !lines.length) return null;

  return (
    <div className="execution-technical-checks">
      <strong>Technical checks</strong>
      <ul aria-label="Technical checks">
        {waits.map((wait, index) => (
          <li key={`readiness-${index}`}>
            <span>{readinessLabels[wait.state] || wait.state.replace(/_/g, " ")}</span>
            <span>{wait.status.replace(/_/g, " ")} · {wait.duration_ms} ms{wait.attempt != null ? ` · attempt ${wait.attempt}` : ""}{wait.line != null ? ` · line ${wait.line}` : ""}</span>
            {wait.scope || wait.checks?.length ? <small>{[wait.scope, ...(wait.checks || []).map(check => check.replace(/_/g, " "))].filter(Boolean).join(" · ")}</small> : null}
            {wait.message ? <small>{wait.message}</small> : null}
          </li>
        ))}
        {lines.map((line, index) => (
          <li key={`line-${line.line}-${line.attempt}-${index}`}>
            <span>{line.label || "Generated automation operation"}</span>
            <span>{line.status} · {line.duration_ms} ms · attempt {line.attempt} · line {line.line}</span>
            {line.error ? <small>{line.error}</small> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ExecutionAutomationSource({ code, detail }: { code: string; detail?: ExecutionStepAutomationDetail | null }) {
  const latestResults = new Map((detail?.line_results || []).map(result => [result.line, result]));
  return (
    <pre className="execution-automation-code-block">
      {code.split(/\r?\n/).map((line, index) => {
        const lineNumber = index + 1;
        const result = latestResults.get(lineNumber);
        const isCurrent = lineNumber === (detail?.error_line || detail?.active_line);
        return (
          <span className={isCurrent ? "is-hot-line" : ""} key={lineNumber}>
            <strong title={result ? `${result.status} · ${result.duration_ms} ms · attempt ${result.attempt}` : "No awaited operation recorded"}>
              {lineNumber}{result ? result.status === "passed" ? " ✓" : " ✕" : ""}
            </strong>
            <code>{line || " "}</code>
          </span>
        );
      })}
    </pre>
  );
}
