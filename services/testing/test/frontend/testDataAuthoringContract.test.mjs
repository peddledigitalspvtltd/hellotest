import { readTestingWorkspaceSource as readSourceFile } from "../../../../scripts/checks/helpers/read-source.mjs";
import { readApiSources } from "../../../platform/frontend/test/helpers/readApiSources.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const readSource = (path) => readSourceFile(new URL(path, import.meta.url), "utf8");

test("test data format conversion preserves table columns and rejects destructive conversions", async () => {
  const source = await readFile(new URL("../../frontend/lib/testDataImport.ts", import.meta.url), "utf8");
  const exports = {};
  new Function("require", "exports", ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText)(() => ({}), exports);
  const { convertTestDataFormat } = exports;
  const table = { mode: "table", columns: ["user", "empty field", "account"], rows: [{ user: "Ada", "empty field": "", account: "1" }] };
  const pairs = convertTestDataFormat(table, "key_value");
  assert.deepEqual(pairs.rows, [
    { key: "user", value: "Ada" },
    { key: "empty field", value: "" },
    { key: "account", value: "1" }
  ]);
  pairs.rows[2].value = "2";
  assert.deepEqual(convertTestDataFormat(pairs, "table"), { ...table, rows: [{ ...table.rows[0], account: "2" }] });
  assert.throws(() => convertTestDataFormat({ ...table, rows: [...table.rows, { user: "Grace" }] }, "key_value"), /preserve all rows/);
  assert.throws(() => convertTestDataFormat({ ...pairs, rows: [{ ...pairs.rows[0], is_secret: "true", has_stored_value: "true" }] }, "table"), /secret/);
  assert.throws(() => convertTestDataFormat({ ...pairs, rows: [{ key: "user", value: "Ada" }, { key: "USER", value: "Grace" }] }, "table"), /unique name/);
});

test("Test Case author is selectable and defaults to the signed-in user", async () => {
  const [page, api] = await Promise.all([
    readSource("../../frontend/pages/TestCasesPage.tsx"),
    readApiSources()
  ]);

  assert.match(page, /author_id: currentUserId/);
  assert.match(page, /author_id: caseDraft\.author_id/);
  assert.match(page, /selectedTestCase\.author_id \|\| selectedTestCase\.author\?\.id \|\| selectedTestCase\.created_by/);
  assert.match(page, /resolveAuditUserLabel\(testCase\.created_by, userById\)/);
  assert.match(page, /aria-label="Test case author"/);
  assert.match(page, /assigneeOptions\.map/);
  assert.match(api, /author_id\?: string/);
});

test("Test Data creation uses compact name-sized columns and grouped utilities", async () => {
  const [page, styles] = await Promise.all([
    readSource("../../frontend/pages/TestEnvironmentPage.tsx"),
    readSource("../../../platform/frontend/src/styles.css")
  ]);

  assert.match(page, /getTestDataColumnWidth/);
  assert.match(page, /clamp\(8rem,/);
  assert.doesNotMatch(page, /className="resource-column-letter"/);
  assert.match(page, /aria-label="Available data utilities"/);
  assert.match(page, /Built-in utilities/);
  assert.match(page, /Saved templates/);
  assert.match(page, /aria-label=\{`Value for \$\{modalContextLabel/);
  assert.match(page, /resource-remove-icon/);
  assert.match(page, /<span aria-hidden="true">X<\/span>/);
  assert.match(styles, /--test-data-column-width/);
  assert.match(styles, /\.test-data-form \.resource-remove-icon/);
});

test("Test Case tiles keep every detail while progress bars lead modern metric cards", async () => {
  const [page, modalStyles] = await Promise.all([
    readSource("../../frontend/components/CaseLibraryCard.tsx"),
    readSource("../../../platform/frontend/src/modal-system.css")
  ]);
  const cardStart = page.indexOf('"record-card tile-card test-case-card test-case-catalog-card"');
  const cardEnd = page.length;
  const card = page.slice(cardStart, cardEnd);

  assert.ok(cardStart >= 0 && cardEnd > cardStart);
  for (const detail of ["Story", "Steps", "Defect density", "Test Quality", "Failed", "Automation candidate", "Stability", "test-case-ai-note"]) {
    assert.match(card, new RegExp(detail));
  }
  assert.ok(card.indexOf("test-case-readiness-grid") < card.indexOf("test-case-tile-metrics"));
  assert.ok(card.indexOf("test-case-tile-metrics") < card.indexOf("test-case-ai-note"));
  assert.equal((card.match(/<TileCardMetric/g) || []).length, 4);
  assert.equal((card.match(/<TileCardProgress/g) || []).length, 2);
  assert.match(card, /breakdown=\{buildReadinessScoreBreakdown\(automationReadiness\)\}/);
  assert.match(card, /breakdown=\{buildHistoryStatusBreakdown\(history\)\}/);
  assert.match(card, /value=\{automationReadiness\}/);
  assert.match(card, /value=\{history\.length \? stabilityScore : null\}/);
  assert.match(modalStyles, /\.test-case-catalog-card \.test-case-tile-metrics[\s\S]*repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(modalStyles, /@media \(max-width: 560px\)[\s\S]*\.test-case-catalog-card \.test-case-tile-metrics[\s\S]*repeat\(2, minmax\(0, 1fr\)\)/);
});

test("Test Cases reuse full Test Data authoring and link only one mature selection", async () => {
  const [testCases, testData, modalStyles] = await Promise.all([
    readSource("../../frontend/pages/TestCasesPage.tsx"),
    readSource("../../frontend/pages/TestEnvironmentPage.tsx"),
    readSource("../../../platform/frontend/src/modal-system.css")
  ]);
  const picker = await readSource("../../frontend/components/TestDataSetPickerDialog.tsx");
  const panel = await readSource("../../../platform/frontend/src/platform/components/AuthoringDataSetPanel.tsx");

  assert.match(panel, /No Data Sets Defined/);
  assert.match(panel, /Create Data Set/);
  assert.match(panel, /Link Existing Data Set/);
  assert.match(testCases, /<DataSetForm/);
  assert.match(testCases, /setLinkedDataSetDraftIds\(\[created\.id\]\)/);
  assert.match(testCases, /setLinkedDataSetDraftIds\(\[dataSetLinkDraftId\]\)/);
  assert.match(testCases, /linkedDataSetDraftIds\.slice\(0, 1\)/);
  assert.match(picker, /role="radiogroup"/);
  assert.match(picker, /type="radio"/);
  assert.doesNotMatch(picker, /type="checkbox"/);
  assert.match(picker, /Search by name, description, format, or column/);
  assert.match(testData, /export function DataSetForm/);
  assert.match(testData, /Data file import/);
  assert.match(testData, /Built-in utilities/);
  assert.match(testData, /Saved templates/);
  assert.match(modalStyles, /\.test-case-data-set-inline-empty/);
  assert.match(modalStyles, /\.test-data-set-picker-option\.is-selected/);
});
