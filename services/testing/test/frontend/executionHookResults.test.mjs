import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";

const require = createRequire(new URL("../../../platform/frontend/package.json", import.meta.url));
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const compile = (file, resolve = require) => {
  const exports = {};
  new Function("require", "exports", ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
  }).outputText)(resolve, exports);
  return exports;
};
const logs = compile("../../frontend/lib/executionLogs.ts");
const technicalChecks = compile("../../frontend/components/ExecutionTechnicalChecks.tsx", id => {
  if (id.endsWith("executionLogs")) return logs;
  if (id.endsWith(".css")) return {};
  return require(id);
});
const { ExecutionHookResults } = compile("../../frontend/components/ExecutionHookResults.tsx", id => {
  if (id.endsWith("executionLogs")) return logs;
  if (id.endsWith("executionAttachments")) return {};
  if (id.endsWith("ExecutionTechnicalChecks")) return technicalChecks;
  if (id.endsWith("StatusBadge")) return { StatusBadge: ({ value }) => React.createElement("span", {}, value) };
  if (id.endsWith(".css")) return {};
  return require(id);
});
const hookId = "test:post:cleanup:step";
const payload = JSON.stringify({ stepStatuses: { normal: "passed", [hookId]: "failed" }, stepNotes: {
  normal: "MAIN_CASE_STEP", [hookId]: "Delete test order\nCleanup timed out"
}, stepAutomationDetails: { [hookId]: { engine: "web", code: "PRIVATE_HOOK_CODE", line_results: [{ line: 2, status: "failed", attempt: 1, duration_ms: 54 }, { line: 1, kind: "technical", label: "Resolve recorded field", status: "passed", attempt: 1, duration_ms: 10 }] } },
stepWebDetails: { [hookId]: { readiness_waits: [{ state: "element_attached", status: "ready", duration_ms: 10 }] } },
stepEvidence: { [hookId]: { attachmentId: "proof", fileName: "cleanup.png" } }, stepApiDetails: { [hookId]: { response: { status: 504 }, assertions: [{ passed: false }] } } });

test("hook failures remain visible with timing and assertions while case steps stay separate", () => {
  const output = renderToStaticMarkup(React.createElement(ExecutionHookResults, { logs: payload }));
  assert.match(output, /open=""/);
  for (const text of ["Delete test order", "Cleanup timed out", "After test", "54 ms", "HTTP 504", "0\/1 assertions passed"]) assert.match(output, new RegExp(text));
  assert.doesNotMatch(output, /MAIN_CASE_STEP|PRIVATE_HOOK_CODE|Open hook evidence|Resolve recorded field|Element attached/);
});

test("code and evidence require their explicit read permissions", () => {
  const output = renderToStaticMarkup(React.createElement(ExecutionHookResults, { logs: payload, canViewEvidence: true, canViewAutomationCode: true }));
  assert.doesNotMatch(output, /PRIVATE_HOOK_CODE/);
  assert.match(output, /Open hook evidence/);
  const withChecks = renderToStaticMarkup(React.createElement(ExecutionHookResults, { logs: payload, canViewAutomationCode: true, showTechnicalChecks: true }));
  for (const text of ["PRIVATE_HOOK_CODE", "Resolve recorded field", "Element attached"]) assert.match(withChecks, new RegExp(text));
  const withoutCode = renderToStaticMarkup(React.createElement(ExecutionHookResults, { logs: payload, showTechnicalChecks: true }));
  assert.doesNotMatch(withoutCode, /PRIVATE_HOOK_CODE/);
  assert.match(withoutCode, /Resolve recorded field/);
  assert.equal(renderToStaticMarkup(React.createElement(ExecutionHookResults, { logs: "invalid" })), "");
});

test("legacy trace classification preserves authored Playwright waits and explicit business provenance", () => {
  const code = [
    "await web.waitForRecordedReadiness();",
    "await page.waitForLoadState('load');",
    "await web.waitForRecordedReadiness();",
    "// await web.waitForRecordedReadiness();",
    "const target = await web.resolveRecordedTarget([page.locator('#save'), page.getByTestId('save')]);",
    "await web.waitForRecordedTarget(target, 'visible-enabled');",
    "await target.waitFor({state:'visible'});",
    "await web.waitForRecordedTarget(target, 'visible'); await target.click();"
  ].join("\n");
  const lineResults = code.split("\n").map((_, index) => ({ line: index + 1, attempt: 1, duration_ms: 1, status: "passed" }));
  lineResults[2].kind = "business";
  const result = logs.executionLineResults({ code, line_results: lineResults });
  assert.deepEqual(result.technical.map(result => result.line), [1, 5, 6]);
  assert.deepEqual(result.business.map(result => result.line), [2, 3, 4, 7, 8]);
});

test("a running hook is visible before a final step status arrives", () => {
  const output = renderToStaticMarkup(React.createElement(ExecutionHookResults, { logs: JSON.stringify({ stepAutomationDetails: { "test:pre:setup:step": { status: "running", engine: "android" } } }) }));
  assert.match(output, /Before test/);
  assert.match(output, /running/);
  assert.match(output, /ANDROID/);
});
