import { IconListDetails, IconLink, IconTargetArrow, IconCpu } from "@tabler/icons-react";
import { AUTOMATION_RUNTIMES } from "../lib/automationRuntime";
import type { TestStepType } from "@hellotest/platform/frontend/src/types";

export function AutomationBuildContext({ stepCount, expectedResultCount, manualCaseCount, manualStepCount, manualExpectedResultCount, repositoryCount, runtimes }: {
  stepCount: number;
  expectedResultCount: number;
  manualCaseCount: number;
  manualStepCount: number | null;
  manualExpectedResultCount: number | null;
  repositoryCount: number;
  runtimes: TestStepType[];
}) {
  return <details className="automation-build-context" aria-label="Context included in the build">
    <summary><span className="automation-context-token"><IconListDetails size={14} />{stepCount} saved sections</span>{manualCaseCount ? <span className="automation-context-token"><IconLink size={14} />{manualStepCount === null ? `${manualCaseCount} linked manual cases` : `${manualStepCount} manual steps`}</span> : null}<span className="automation-context-token"><IconTargetArrow size={14} />{repositoryCount} repository fields</span><span className="automation-context-token"><IconCpu size={14} />{runtimes.map(type => AUTOMATION_RUNTIMES[type].label).join(" / ")}</span><span className="automation-context-expand">Context details</span></summary>
    <dl><div><dt>Saved plan</dt><dd>{stepCount} sections · {expectedResultCount} expected results</dd></div>{manualCaseCount ? <div><dt>Manual coverage</dt><dd>{manualStepCount === null ? "Linked steps await a successful read." : `${manualStepCount} steps · ${manualExpectedResultCount} expected results across ${manualCaseCount} linked manual ${manualCaseCount === 1 ? "case" : "cases"}`}</dd></div> : null}<div><dt>Test data</dt><dd>The review uses scoped Case, Suite, environment and selected Data Set values. Review overrides before starting.</dd></div><div><dt>Execution</dt><dd>{runtimes.map(type => `${AUTOMATION_RUNTIMES[type].label} · ${AUTOMATION_RUNTIMES[type].engine}`).join(" / ")}</dd></div></dl>
  </details>;
}
