import type { StepApiRequest, TestStep, TestDataOptions } from "@hellotest/platform/frontend/src/types";
import { normalizeApiRequest, normalizeStepType } from "@hellotest/automation/frontend/lib/stepAutomation";
import { parseCsvGrid } from "@hellotest/platform/frontend/src/shared/lib/csvGrid";
import type { ImportPreviewData } from "@hellotest/platform/frontend/src/shared/components/EditableImportPreview";

export type ImportedTestCaseStep = {
  step_order?: number;
  action?: string;
  expected_result?: string;
  step_type?: TestStep["step_type"];
  automation_code?: string;
  api_request?: StepApiRequest | null;
  step_group_name?: string;
  step_group_kind?: string;
  shared_group_id?: string;
  group_id?: string;
  group_name?: string;
  group_kind?: string;
  reusable_group_id?: string;
};

export type ImportedTestCaseRow = {
  title: string;
  labels?: string[];
  author?: string;
  reviewer?: string;
  authoring_mode?: string;
  test_case_type?: string;
  gherkin_document?: string;
  automation_status?: string;
  automation_start_url?: string;
  action?: string;
  expected_result?: string;
  requirements?: string;
  requirement?: string;
  suites?: string;
  suite?: string;
  modules?: string;
  module?: string;
  test_data_references?: string;
  test_data_options?: TestDataOptions;
  shared_groups?: Array<Record<string, unknown>>;
  description?: string;
  external_references?: string[];
  automated?: string;
  priority?: number;
  status?: string;
  step_group_name?: string;
  step_group_kind?: string;
  shared_group_id?: string;
  parameter_values?: Record<string, string>;
  steps?: ImportedTestCaseStep[];
};

type ParsedCsv = {
  headers: string[];
  rows: ImportedTestCaseRow[];
  warnings: string[];
};

const HEADER_ALIASES: Record<keyof ImportedTestCaseRow, string[]> = {
  labels: ["labels", "tags"],
  author: ["author", "authorid"],
  reviewer: ["reviewer", "reviewerid"],
  authoring_mode: ["authoringmode", "stepformat"],
  test_case_type: ["testcasetype", "casetype"],
  gherkin_document: ["gherkindocument", "gherkin"],
  automation_status: ["automationstatus"],
  automation_start_url: ["automationstarturl", "starturl"],
  title: ["title", "testcasetitle", "testcase", "testcasename", "name"],
  action: ["action", "actions", "step", "teststep", "teststeps"],
  expected_result: ["expectedresult", "expectedresults", "expected", "result", "outcome"],
  requirements: ["stories", "storytitles", "linkedstories", "requirements", "requirementtitles", "linkedrequirements"],
  requirement: ["story", "storytitle", "linkedstory", "requirement", "requirementtitle", "linkedrequirement"],
  suites: ["suites", "suitenames", "linkedsuites"],
  suite: ["suite", "suitename", "linkedsuite"],
  modules: ["modules", "modulenames", "linkedmodules"],
  module: ["module", "modulename", "linkedmodule"],
  test_data_references: ["testdatareferences", "testdatasetids", "testdatasets", "linkeddatasets"],
  test_data_options: ["testdataoptions", "dataoverrideoptions"],
  shared_groups: ["sharedgroups", "sharedstepgroups", "reusablegroups"],
  description: ["description", "details", "notes", "scenario"],
  external_references: ["externalreferences", "externalreference", "references", "reference", "externallinks", "externaltickets", "ticketlinks", "tickets", "jira", "issue", "issues"],
  automated: ["automated", "automation", "isautomated", "automatedcase", "autocoverage"],
  priority: ["priority", "severity"],
  status: ["status", "state"],
  step_group_name: ["stepgroupname", "groupname", "sharedgroupname", "stepgroup", "group"],
  step_group_kind: ["stepgroupkind", "groupkind", "sharedgroupkind", "grouptype", "grouprole"],
  shared_group_id: ["sharedgroupid", "reusablegroupid", "stepgroupsourceid", "sharedgroupref"],
  parameter_values: ["testdata", "test_data", "testdatavalues", "parametervalues", "parameters", "data", "variables"],
  steps: ["steps", "stepdetails", "teststepsjson"]
};

const normalizeHeader = (header: string) => header.toLowerCase().replace(/[^a-z0-9]/g, "");
const parseReferenceList = (value: string) =>
  Array.from(new Set(value.split(/,|\r?\n|\|/).map((item) => item.trim()).filter(Boolean)));

const findCanonicalKey = (header: string) => {
  const normalized = normalizeHeader(header);

  return (Object.entries(HEADER_ALIASES) as Array<[keyof ImportedTestCaseRow, string[]]>).find(([, aliases]) =>
    aliases.includes(normalized)
  )?.[0];
};

export const testCaseImportColumnWarnings = (headers: string[]) => Object.fromEntries(
  headers.flatMap((header, index) => findCanonicalKey(header) === "title"
    ? [[index, "A Title column is required to import test cases."]]
    : [])
);

/** Read the file structure separately so invalid values can be corrected in the preview. */
export function stageTestCaseCsv(text: string): { preview: ImportPreviewData; warnings: string[] } {
  const [sourceHeaders = [], ...sourceRows] = parseCsvGrid(text.replace(/^\uFEFF/, ""), { strict: true });
  if (!sourceHeaders.length) return { preview: { headers: [], rows: [] }, warnings: ["The CSV file is empty."] };
  const width = sourceRows.reduce((maximum, cells) => Math.max(maximum, cells.length), sourceHeaders.length);
  const headers = Array.from({ length: width }, (_, index) => sourceHeaders[index] || `Extra column ${index + 1}`);
  const warnings = sourceRows.some(cells => cells.length !== sourceHeaders.length)
    ? ["Some rows have a different number of cells than the headers. Review their alignment before queuing."] : [];
  return { preview: { headers, rows: sourceRows.map((cells, index) => ({ sourceRow: index + 2, cells })) }, warnings };
}

/** Source reports already have typed fields. Render them without losing scalars or structured values. */
export function stageNormalizedTestCases(rows: ImportedTestCaseRow[], sourceRows?: number[]): ImportPreviewData {
  const fields = (Object.keys(HEADER_ALIASES) as Array<keyof ImportedTestCaseRow>)
    .filter(key => key !== "title" && rows.some(row => Object.prototype.hasOwnProperty.call(row, key)));
  if (rows.length) fields.unshift("title");
  return {
    headers: fields.map(key => key === "gherkin_document" ? "Gherkin Document" : key.split("_").map(word => word[0].toUpperCase() + word.slice(1)).join(" ")),
    rows: rows.map((row, index) => ({ sourceRow: sourceRows?.[index] ?? index + 1, cells: fields.map(key => {
      const value = row[key];
      return value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    }) }))
  };
}

const normalizeParameterName = (value: string) =>
  value
    .trim()
    .replace(/^@+/, "")
    .toLowerCase();

const parseParameterValuesText = (value: string) =>
  value
    .split(/\r?\n|\|/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .reduce<Record<string, string>>((next, entry) => {
      const separatorIndex = entry.search(/[:=]/);
      const key = normalizeParameterName(separatorIndex >= 0 ? entry.slice(0, separatorIndex) : entry);

      if (!key) {
        return next;
      }

      next[key] = separatorIndex >= 0 ? entry.slice(separatorIndex + 1).trim() : "";
      return next;
    }, {});

const normalizeExplicitImportedSteps = (steps: ImportedTestCaseRow["steps"]) =>
  Array.isArray(steps)
    ? steps
        .map((step, index) => ({
          step_order: step?.step_order || index + 1,
          action: String(step?.action || "").trim(),
          expected_result: String(step?.expected_result || "").trim(),
          step_type: normalizeStepType(step?.step_type),
          automation_code: String(step?.automation_code || "").trim(),
          api_request: normalizeApiRequest(step?.api_request),
          step_group_name: String(step?.step_group_name || step?.group_name || "").trim(),
          step_group_kind: String(step?.step_group_kind || step?.group_kind || "").trim(),
          shared_group_id: String(step?.shared_group_id || step?.reusable_group_id || "").trim()
        }))
        .filter((step) => step.action || step.expected_result || step.automation_code || step.api_request)
        .sort((left, right) => left.step_order - right.step_order)
    : [];

function prepareTestCaseColumnMapping(headers: string[]) {
  const headerMap = headers.map(findCanonicalKey);
  if (!headerMap.includes("title")) throw new Error("A Title column is required.");
  const mapped = headerMap.filter(Boolean);
  if (new Set(mapped).size !== mapped.length) throw new Error("Two columns map to the same field. Keep one column per field.");
  return headerMap;
}

function parseTestCaseImportRow(
  cells: string[], headers: string[], headerMap: ReturnType<typeof prepareTestCaseColumnMapping>, options: { normalized?: boolean; reviewed?: boolean } = {}
): ImportedTestCaseRow {
  const invalid = (message: string): never => { throw new Error(message); };
  if (cells.length > headers.length || (!options.reviewed && cells.length !== headers.length)) invalid(`Expected ${headers.length} columns; found ${cells.length}. Quote values that contain commas.`);
  const row: Partial<ImportedTestCaseRow> = {};
  cells.forEach((raw, index) => {
    const value = raw?.trim() ?? "";
    const key = headerMap[index];
    if (!value) return;
    if (!key) invalid(`Unsupported column "${headers[index]}" contains data.`);
    const json = () => { try { return JSON.parse(value) as unknown; } catch { return invalid(`${headers[index]} must contain valid JSON.`); } };
    if (key === "priority") {
      const priority = Number(value.replace(/^P/i, ""));
      if (!Number.isInteger(priority) || priority < 1 || priority > 5) invalid("Priority must be an integer from 1 to 5.");
      row.priority = priority;
    } else if (key === "test_data_options") {
      const parsed = json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
        || Object.entries(parsed).some(([name, entry]) => name === "shared_data_kind" ? !["steps", "sections"].includes(String(entry)) : ["parameter_overrides", "private_parameter_names"].includes(name) ? !Array.isArray(entry)||entry.length>256||entry.some(key=>typeof key!=="string"||!key.trim()||key.length>220||/[\u0000-\u001f\u007f]/.test(key)) : !["override_lower_scopes", "override_shared_steps", "override_shared_sections", "override_test_case_data", "override_suite_data"].includes(name) || typeof entry !== "boolean")) {
        invalid("Test Data Options must contain supported boolean override flags, bounded parameter name lists, and an optional shared_data_kind of steps or sections.");
      }
      row.test_data_options = parsed as TestDataOptions;
    } else if (key === "parameter_values") {
      const parsed = value.startsWith("{") ? json() : parseParameterValuesText(value);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.values(parsed).some((entry) => entry !== null && typeof entry === "object")) invalid("Parameter Values must be a JSON object of scalar values or name=value pairs.");
      row.parameter_values = Object.fromEntries(Object.entries(parsed as Record<string, unknown>).map(([name, entry]) => [name, String(entry ?? "")]));
    } else if (key === "steps" || key === "shared_groups") {
      if (key === "steps" && !value.startsWith("[") && !value.startsWith("{")) {
        row.action = value; // Legacy plain-text Steps columns remain supported.
        return;
      }
      const parsed = json();
      if (!Array.isArray(parsed) || parsed.some((entry) => !entry || typeof entry !== "object" || Array.isArray(entry))) invalid(`${headers[index]} must be a JSON array of objects.`);
      row[key] = parsed as never;
    } else if (key === "external_references" || key === "labels") {
      const parsed = options.normalized && value.startsWith("[") ? json() : parseReferenceList(value);
      if (!Array.isArray(parsed) || parsed.some(entry => typeof entry !== "string")) invalid(`${headers[index]} must be a list of text values.`);
      row[key] = parsed as string[];
    } else {
      row[key!] = value as never;
    }
  });
  if (!row.title?.trim()) invalid("Title is required.");
  if (row.authoring_mode && !["structured", "gherkin"].includes(row.authoring_mode)) invalid("Authoring Mode must be structured or gherkin.");
  if (row.authoring_mode === "gherkin" && !row.gherkin_document?.trim()) invalid("Gherkin Document is required for Gherkin authoring.");
  return row as ImportedTestCaseRow;
}

/** The full source parser keeps its strict contract for callers outside the editable dialog. */
export function parseTestCaseCsv(text: string): ParsedCsv {
  const [headers, ...grid] = parseCsvGrid(text.replace(/^\uFEFF/, ""), { strict: true });
  if (!headers) return { headers: [], rows: [], warnings: ["The CSV file is empty."] };
  const headerMap = prepareTestCaseColumnMapping(headers);
  const warnings = headers.filter((_header, index) => !headerMap[index]).map((header) => `Unrecognized column: ${header}`);
  const rows = grid.map((cells, index) => {
    try {
      return parseTestCaseImportRow(cells, headers, headerMap);
    } catch (error) {
      throw new Error(`Row ${index + 2}: ${error instanceof Error ? error.message : "Invalid test case"}`);
    }
  });
  return { headers, rows, warnings };
}

/** Collect review issues before the UI submits any file to server validation. */
export function validateTestCaseImportPreview(data: ImportPreviewData, normalized = false) {
  const headerMap = prepareTestCaseColumnMapping(data.headers);
  const rows: ImportedTestCaseRow[] = [];
  const errors: Array<{ row: number; message: string }> = [];
  let failed = 0;
  for (const { sourceRow, cells } of data.rows) {
    try {
      rows.push(parseTestCaseImportRow(cells, data.headers, headerMap, { normalized, reviewed: true }));
    } catch (error) {
      failed += 1;
      if (errors.length < 100) errors.push({ row: sourceRow, message: error instanceof Error ? error.message : "Invalid test case" });
    }
  }
  return { rows, errors, failed };
}

/** Downloadable template is accepted unchanged and demonstrates structured metadata. */
export function buildTestCaseImportTemplate(): Array<Record<string, unknown>> {
  const sharedSteps = [{ step_order: 1, action: "Open @base_url", expected_result: "Sign-in page appears", step_type: "web" }];
  return [{
    Title: "Verify sign-in with a valid account", Description: "A registered user can access the application using valid credentials.",
    Status: "draft", Priority: 2, "Test Case Type": "functional", Author: "", Reviewer: "", Labels: "smoke|authentication",
    "Authoring Mode": "structured", "Gherkin Document": "", Automated: "no", "Automation Status": "not_automated", "Automation Start URL": "", "External References": "",
    Stories: "", Suites: "", Modules: "", "Test Data References": "",
    "Test Data Options": { override_shared_steps: true },
    "Parameter Values": { base_url: "https://example.test", username: "sample-user", password: "sample-password" },
    Steps: [
      { ...sharedSteps[0], group_name: "Example sign-in setup", group_kind: "reusable" },
      { step_order: 2, action: "Enter @username and @password", expected_result: "Credentials are populated", group_name: "Credentials", group_kind: "local", step_type: "web" },
      { step_order: 3, action: "Submit the form", expected_result: "Account home is displayed", group_name: "Credentials", group_kind: "local", step_type: "web" }
    ],
    "Shared Step Groups": [{ name: "Example sign-in setup", description: "Reusable navigation precondition", steps: sharedSteps, parameter_values: { base_url: "https://example.test" }, test_data_set_id: null, test_data_row_index: 0 }]
  }];
}

const splitSequence = (value?: string) =>
  String(value || "")
    .split(/\r?\n|\|/)
    .map((item) => item.trim())
    .filter(Boolean);

const pickSequenceValue = (items: string[], index: number) => {
  if (!items.length) {
    return "";
  }

  if (index < items.length) {
    return items[index] || "";
  }

  return items.length === 1 ? items[0] || "" : "";
};

const normalizeImportedGroupKind = (value?: string) => {
  const normalized = String(value || "").trim().toLowerCase().replace(/[^a-z]/g, "");

  if (!normalized) {
    return "";
  }

  if (normalized === "reusable" || normalized === "shared" || normalized === "sharedgroup" || normalized === "sharedstepgroup" || normalized === "snapshot") {
    return "reusable";
  }

  if (normalized === "local" || normalized === "grouped" || normalized === "group") {
    return "local";
  }

  return "";
};

const IMPORTED_ACTION_PREFIX_PATTERN = /^\[(shared step group|shared steps|sharedgroup|shared|group|grouped|local)\s*:\s*([^\]]+)\]\s*(.*)$/i;

const parseAnnotatedActionLine = (value?: string) => {
  const raw = String(value || "").trim();

  if (!raw) {
    return {
      action: "",
      group_name: "",
      group_kind: ""
    };
  }

  const match = raw.match(IMPORTED_ACTION_PREFIX_PATTERN);

  if (!match) {
    return {
      action: raw,
      group_name: "",
      group_kind: ""
    };
  }

  const [, kindToken, groupName, actionBody] = match;
  const canonicalKind = normalizeImportedGroupKind(kindToken);

  return {
    action: String(actionBody || "").trim(),
    group_name: String(groupName || "").trim(),
    group_kind: canonicalKind
  };
};

export function buildImportedStepPreview(row: ImportedTestCaseRow) {
  const explicitSteps = normalizeExplicitImportedSteps(row.steps);

  if (explicitSteps.length) {
    return explicitSteps.map((step) => ({
      action:
        step.step_type === "api" && step.api_request?.url
          ? `${String(step.api_request.method || "GET").toUpperCase()} ${step.api_request.url}`
          : step.action,
      expected_result: step.expected_result,
      step_group_name: step.step_group_name,
      step_group_kind: normalizeImportedGroupKind(step.step_group_kind),
      shared_group_id: step.shared_group_id
    }));
  }

  const actions = splitSequence(row.action);
  const expectedResults = splitSequence(row.expected_result);
  const groupNames = splitSequence(row.step_group_name);
  const groupKinds = splitSequence(row.step_group_kind);
  const sharedGroupIds = splitSequence(row.shared_group_id);
  const size = Math.max(actions.length, expectedResults.length, groupNames.length, groupKinds.length, sharedGroupIds.length, 0);

  return Array.from({ length: size }, (_, index) => {
    const annotatedAction = parseAnnotatedActionLine(pickSequenceValue(actions, index));
    const legacyGroupName = pickSequenceValue(groupNames, index);
    const sharedGroupId = pickSequenceValue(sharedGroupIds, index);
    const resolvedGroupKind =
      annotatedAction.group_kind
      || normalizeImportedGroupKind(pickSequenceValue(groupKinds, index))
      || (sharedGroupId ? "reusable" : legacyGroupName ? "local" : "");
    const resolvedGroupName = annotatedAction.group_name || legacyGroupName;

    return {
      action: annotatedAction.action,
      expected_result: pickSequenceValue(expectedResults, index),
      step_group_name: resolvedGroupName,
      step_group_kind: resolvedGroupKind,
      shared_group_id: sharedGroupId
    };
  }).filter((step) => step.action || step.expected_result || step.step_group_name || step.shared_group_id);
}

export function countImportedSteps(row: ImportedTestCaseRow) {
  return buildImportedStepPreview(row).length;
}

export function countImportedSuites(row: ImportedTestCaseRow) {
  return splitSequence(row.suites || row.suite).length;
}

export function countImportedGroups(row: ImportedTestCaseRow) {
  let previousSignature = "";
  let count = 0;

  buildImportedStepPreview(row).forEach((step) => {
    const signature =
      step.step_group_name || step.shared_group_id || step.step_group_kind
        ? `${step.step_group_kind || "local"}::${step.step_group_name || ""}::${step.shared_group_id || ""}`
        : "";

    if (signature && signature !== previousSignature) {
      count += 1;
    }

    previousSignature = signature;
  });

  return count;
}

export function getImportedStepPreviewLabel(row: ImportedTestCaseRow) {
  const firstStep = buildImportedStepPreview(row)[0];

  if (!firstStep) {
    return "No step content supplied";
  }

  const summary = firstStep.action || firstStep.expected_result || "Step";

  if (!firstStep.step_group_name) {
    return summary;
  }

  return `${summary} · ${firstStep.step_group_kind === "reusable" ? "Shared Step Group" : "Group"}: ${firstStep.step_group_name}`;
}
