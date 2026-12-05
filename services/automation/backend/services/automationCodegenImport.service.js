const { createHash } = require('node:crypto');
const db = require('@hellotest/platform/backend/src/db');
const testSteps = require('@hellotest/testing/backend/services/testStep.service');
const { ALLOWED_STEP_TYPES, resolveAutomationCaseType } = require('@hellotest/platform/backend/src/utils/automationCaseType');
const { withPlanImport } = require('./automationAuthoringAdmission.service');
const { inspectExecutablePlan } = require('./automationReadiness.service');
const { compilePlaywrightCodegen } = require('../lib/recording/automationCodegenImport');

const error = (message, code, statusCode) => Object.assign(new Error(message), { code, statusCode });

function loadCase(caseId, lock = false) {
  return db.prepare(`SELECT tc.id, tc.app_type_id, tc.automated, tc.test_data_options, tc.automation_start_url, app.project_id, app.type AS app_type_kind
    FROM test_cases tc JOIN app_types app ON app.id = tc.app_type_id
    WHERE tc.id = ?${lock ? ' FOR UPDATE OF tc FOR SHARE OF app' : ''}`).get(caseId);
}

async function importContext(testCase) {
  const steps = await testSteps.getTestSteps({ test_case_id: testCase.id });
  const caseType = resolveAutomationCaseType(testCase, { steps, appTypeKind: testCase.app_type_kind });
  if (testCase.automated !== 'yes' || !ALLOWED_STEP_TYPES[caseType]?.includes('web')) {
    throw error('Choose an automation plan that supports Web sections.', 'AUTOMATION_CODEGEN_WEB_PLAN_REQUIRED', 422);
  }
  return { steps, caseType };
}

function reviewKey(testCase, caseType, steps, source, sections) {
  // The same saved-plan snapshot and conversion must be reviewed before append.
  // A repeated commit after a lost response sees a different plan snapshot.
  return createHash('sha256').update(JSON.stringify([
    testCase.id, testCase.project_id, testCase.app_type_id, caseType, testCase.automation_start_url, source, sections,
    steps.map(({ id, step_order, action, expected_result, step_type, automation_code, api_request, group_id, reusable_group_id }) =>
      [id, step_order, action, expected_result, step_type, automation_code, api_request, group_id, reusable_group_id])
  ])).digest('hex');
}

function compileForPlan(source) {
  const compiled = compilePlaywrightCodegen(source);
  if (!compiled.ready) return compiled;
  const sections = compiled.sections.filter(section => inspectExecutablePlan([section]).length > 0);
  if (!sections.length) return compiled;
  return {
    ready: false,
    sections: [],
    diagnostics: sections.map(section => ({
      code: 'CODEGEN_SECTION_UNEXECUTABLE', line: section.source_line, column: 1,
      message: 'This section does not meet the managed Test Engine’s executable instruction contract.'
    })),
    required_parameters: [], repository_candidates: [], operation_count: 0, action_count: 0, assertion_count: 0, requires_base_url: false
  };
}

async function preview(testCase, source) {
  const { steps, caseType } = await importContext(testCase);
  const compiled = compileForPlan(source);
  return {
    ...compiled,
    ...(compiled.ready ? { preview_key: reviewKey(testCase, caseType, steps, source, compiled.sections) } : {})
  };
}

async function append(testCase, source, previewKey) {
  const compiled = compileForPlan(source);
  if (!compiled.ready) throw error('Resolve the findings in the Codegen preview before adding sections.', 'AUTOMATION_CODEGEN_REVIEW_REQUIRED', 422);
  return withPlanImport({ testCase }, async () => {
    const current = await loadCase(testCase.id, true);
    if (!current || current.project_id !== testCase.project_id || current.app_type_id !== testCase.app_type_id) {
      throw error('The plan moved to a different application. Open the current plan to import.', 'AUTOMATION_CODEGEN_PLAN_CHANGED', 409);
    }
    const { steps, caseType } = await importContext(current);
    if (previewKey !== reviewKey(current, caseType, steps, source, compiled.sections)) {
      throw error('The plan or source changed after preview. Load a new preview before adding sections.', 'AUTOMATION_CODEGEN_PLAN_CHANGED', 409);
    }
    return testSteps.createTestSteps({
      test_case_id: current.id,
      insertion_index: steps.length,
      steps: compiled.sections.map(({ action, expected_result, automation_code }) => ({
        step_type: 'web', action, expected_result, automation_code
      }))
    });
  });
}

module.exports = { loadCase, preview, append, compileForPlan };
