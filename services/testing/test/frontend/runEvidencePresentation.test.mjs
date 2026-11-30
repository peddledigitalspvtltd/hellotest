import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadTsModule } from "../../../platform/frontend/test/helpers/loadTsModule.mjs";

const load = path => loadTsModule(fileURLToPath(new URL(path, import.meta.url)));
const { discoverRowColumns, formatDiscoveredValue } = load("../../../platform/frontend/src/shared/lib/tablePreferences/columnDiscovery.ts");
const { buildExecutionDefectFallback, buildExecutionDefectReport } = load("../../frontend/lib/executionDefectReport.ts");

test("empty snapshot arrays do not create an object column and supported lists remain readable", () => {
  const rows = [
    { suite_snapshots: [], tags: [] },
    { suite_snapshots: [{ name: "Checkout suite" }], tags: ["Checkout", "Smoke"] }
  ];
  assert.equal(discoverRowColumns(rows, []).map(column => column.key).join(","), "tags");
  assert.equal(formatDiscoveredValue(rows[1].suite_snapshots, "list"), "—");
  assert.equal(formatDiscoveredValue(rows[1].tags, "list"), "Checkout, Smoke");
});

test("defect report copy uses case titles and readable IDs, while the exact origin stays available", () => {
  const execution = { id: "private-run-id", name: "Checkout regression", project_id: "project" };
  const result = { id: "result-id", test_case_id: "private-case-id", status: "failed" };
  const fallback = buildExecutionDefectFallback({ scope: "case", execution, runStatus: "running", caseDisplayId: "TC-96",
    caseTitle: "Checkout", totals: { all: 1, failed: 1, blocked: 0 } });
  assert.match(fallback.message, /Test case ID: TC-96/);
  assert.doesNotMatch(fallback.message, /private-(run|case)-id/);
  const report = buildExecutionDefectReport({ execution, result, runStatus: "running", caseTitle: "", steps: [],
    includeRunAttachments: false, toPlainText: value => value || "" });
  assert.equal(report.caseId, result.test_case_id);
  assert.equal(report.resultId, result.id);
  assert.doesNotMatch(report.message + report.title, /private-(run|case)-id/);
});
