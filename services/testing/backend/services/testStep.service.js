const { normalizeSharedSteps } = require("../domain/sharedStepDefinition");
const { sharedDefaultsFromCase } = require("../domain/sharedStepParameters");
const db = require("@hellotest/platform/backend/src/db");
const { randomUUID: uuid } = require("crypto");
const sharedStepSyncService = require("./sharedStepSync.service");
const apiRequestExecutionService = require("@hellotest/automation/requests");
const mobileFeatureService = require("@hellotest/platform/backend/services/mobileFeature.service");
const { containsMobileStepPayload } = require("@hellotest/platform/backend/src/utils/mobileFeature");
const { storedAutomationCaseType, resolveAutomationCaseSteps } = require('@hellotest/platform/backend/src/utils/automationCaseType');
const {
  normalizeApiRequest,
  validateAuthoredApiRequest,
  authoredStepType,
  authoredApiRequestUnchanged,
  normalizeRichText,
  normalizeTestStepType,
  parseJsonValue
} = require("@hellotest/platform/backend/src/utils/testStepAutomation");

const selectTestCase = db.prepare(`
  SELECT id, app_type_id, automated, authoring_mode, parameter_values, test_data_options
  FROM test_cases
  WHERE id = ?
`);

const selectSharedStepGroup = db.prepare(`
  SELECT id, app_type_id, name, steps
  FROM shared_step_groups
  WHERE id = ?
`);

const selectStep = db.prepare(`
  SELECT *
  FROM test_steps
  WHERE id = ?
`);

const selectStepsForCase = db.prepare(`
  SELECT *
  FROM test_steps
  WHERE test_case_id = ?
  ORDER BY step_order ASC, id ASC
`);

const insertStep = db.prepare(`
  INSERT INTO test_steps (
    id,
    test_case_id,
    step_order,
    action,
    expected_result,
    step_type,
    automation_code,
    api_request,
    group_id,
    group_name,
    group_kind,
    reusable_group_id
  )
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const updateStep = db.prepare(`
  UPDATE test_steps
  SET
    test_case_id = ?,
    step_order = ?,
    action = ?,
    expected_result = ?,
    step_type = ?,
    automation_code = ?,
    api_request = ?,
    group_id = ?,
    group_name = ?,
    group_kind = ?,
    reusable_group_id = ?
  WHERE id = ?
`);

const shiftStepOrdersForward = db.prepare(`
  UPDATE test_steps
  SET step_order = step_order + ?
  WHERE test_case_id = ? AND step_order >= ?
`);

const shiftStepOrdersBackward = db.prepare(`
  UPDATE test_steps
  SET step_order = step_order - 1
  WHERE test_case_id = ? AND step_order > ?
`);

const moveStepsUp = db.prepare(`
  UPDATE test_steps
  SET step_order = step_order + 1
  WHERE test_case_id = ? AND step_order >= ? AND step_order < ?
`);

const moveStepsDown = db.prepare(`
  UPDATE test_steps
  SET step_order = step_order - 1
  WHERE test_case_id = ? AND step_order > ? AND step_order <= ?
`);

const setStepGroup = db.prepare(`
  UPDATE test_steps
  SET group_id = ?, group_name = ?, group_kind = ?, reusable_group_id = ?
  WHERE id = ?
`);

const clearGroupByCase = db.prepare(`
  UPDATE test_steps
  SET group_id = NULL, group_name = NULL, group_kind = NULL, reusable_group_id = NULL
  WHERE test_case_id = ? AND group_id = ?
`);

const updateOrder = db.prepare(`
  UPDATE test_steps
  SET step_order = ?
  WHERE id = ?
`);

const updateStepAutomation = db.prepare(`
  UPDATE test_steps
  SET step_type = ?, automation_code = ?, api_request = ?
  WHERE id = ?
`);

const normalizeText = (value) => {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim();
  return normalized ? normalized : null;
};

const normalizeGroupKind = (value) => {
  if (value === "local" || value === "reusable") {
    return value;
  }

  return null;
};

const normalizeStepOrder = (value, fallback = 1) => {
  const numeric = Number(value);

  if (!Number.isFinite(numeric)) {
    return fallback;
  }

  return Math.max(1, Math.trunc(numeric));
};


const ensureTestCase = async (testCaseId) => {
  const testCase = await selectTestCase.get(testCaseId);

  if (!testCase) {
    throw new Error("Test case not found");
  }

  return testCase;
};

const ensureStep = async (id) => {
  const step = await selectStep.get(id);

  if (!step) {
    throw new Error("Test step not found");
  }

  return step;
};

const listStepsForCase = async (testCaseId) => {
  return selectStepsForCase.all(testCaseId);
};

async function lockCases(caseIds) {
  for (const id of [...new Set(caseIds)].sort()) await db.prepare('SELECT id FROM test_cases WHERE id = ? FOR UPDATE').get(id);
}

async function lockSharedGroups(groupIds) {
  for (const id of [...new Set(groupIds.filter(Boolean))].sort()) await db.prepare('SELECT id FROM shared_step_groups WHERE id = ? FOR UPDATE').get(id);
}

async function refreshPlanReadiness(testCase) {
  if (testCase.automated !== 'yes') return {};
  const steps = await listStepsForCase(testCase.id);
  const { issues } = await require('@hellotest/automation/plan-readiness').prepareExecutablePlan(steps);
  const status = steps.length && !issues.length ? 'ready' : 'incomplete';
  await db.prepare(`UPDATE test_cases SET automation_status = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND automation_status IS DISTINCT FROM ?`).run(status, testCase.id, status);
  return { automation_status: status, case_revision: await require('./testCaseVersion.service').currentRevision(testCase.id) };
}

const syncSharedGroupFromStep = async (step, previousSteps) => {
  if (!step?.reusable_group_id || !step?.group_id) {
    return;
  }

  await sharedStepSyncService.syncSharedGroupFromReference(
    step.reusable_group_id,
    step.test_case_id,
    step.group_id,
    { previousReferenceSteps: previousSteps?.filter(row => row.reusable_group_id === step.reusable_group_id && row.group_id === step.group_id) }
  );
};

const assertMobileStepMutationEnabled = async (testCaseId, payload) => {
  if (containsMobileStepPayload(payload) || await mobileFeatureService.testCaseUsesMobile(testCaseId)) {
    await mobileFeatureService.assertMobileFeatureEnabled();
  }
};
const assertCaseStepRuntime = (testCase, steps) => {
  // Legacy plans remain editable until they explicitly select a platform.
  if (testCase.automated === 'yes' && storedAutomationCaseType(testCase)) resolveAutomationCaseSteps(testCase, steps);
};

exports.createTestStep = async ({
  test_case_id,
  step_order,
  action,
  expected_result,
  step_type,
  automation_code,
  api_request,
  group_id,
  group_name,
  group_kind,
  reusable_group_id
}, options = {}) => {
  if (!test_case_id || step_order === undefined) {
    throw new Error("Missing required fields");
  }

  validateAuthoredApiRequest(api_request, { stepOrder:step_order });
  await assertMobileStepMutationEnabled(test_case_id, { step_type });

  const id = uuid();
  return db.transaction(async () => {
    if (options.syncSharedGroup !== false) await lockSharedGroups([reusable_group_id]);
    await lockCases([test_case_id]);
    const testCase = await ensureTestCase(test_case_id);
    assertCaseStepRuntime(testCase, [{ step_order, action, expected_result, step_type, automation_code, api_request }]);
    const existingSteps = await listStepsForCase(test_case_id);
    const targetOrder = normalizeStepOrder(step_order, existingSteps.length + 1);
    const boundedOrder = Math.min(targetOrder, existingSteps.length + 1);

    await shiftStepOrdersForward.run(1, test_case_id, boundedOrder);
    await insertStep.run(
      id,
      test_case_id,
      boundedOrder,
      normalizeText(action),
      normalizeText(expected_result),
      authoredStepType({ step_type, automation_code, api_request }),
      normalizeRichText(automation_code),
      normalizeApiRequest(api_request),
      normalizeText(group_id),
      normalizeText(group_name),
      normalizeGroupKind(group_kind || (group_id ? "local" : null)),
      normalizeText(reusable_group_id)
    );
    if (options.syncSharedGroup === false) return { id };
    await syncSharedGroupFromStep({ test_case_id, group_id: normalizeText(group_id), reusable_group_id: normalizeText(reusable_group_id) }, existingSteps);
    return { id, ...(await refreshPlanReadiness(testCase)) };
  })();
};

exports.createTestSteps = async ({ test_case_id, insertion_index = 0, steps = [] } = {}) => {
  if (!Array.isArray(steps) || !steps.length) throw new Error("Select at least one step to insert");
  if (steps.length > 100) throw new Error("Insert at most 100 steps at a time");
  steps.forEach((step,index)=>validateAuthoredApiRequest(step.api_request,{stepOrder:index+1}));
  await assertMobileStepMutationEnabled(test_case_id, steps);

  const ids = steps.map(() => uuid());
  return db.transaction(async () => {
    await lockSharedGroups(steps.map(step => step.reusable_group_id));
    await lockCases([test_case_id]);
    const testCase = await ensureTestCase(test_case_id);
    assertCaseStepRuntime(testCase, steps);
    const existingSteps = await listStepsForCase(test_case_id);
    const parsedIndex = Number.parseInt(String(insertion_index), 10);
    const boundedIndex = Math.max(0, Math.min(Number.isFinite(parsedIndex) ? parsedIndex : existingSteps.length, existingSteps.length));
    const firstOrder = boundedIndex + 1;
    await shiftStepOrdersForward.run(steps.length, test_case_id, firstOrder);
    for (const [index, step] of steps.entries()) {
      await insertStep.run(
        ids[index],
        test_case_id,
        firstOrder + index,
        normalizeText(step.action),
        normalizeText(step.expected_result),
        authoredStepType(step),
        normalizeRichText(step.automation_code),
        normalizeApiRequest(step.api_request),
        normalizeText(step.group_id),
        normalizeText(step.group_name),
        normalizeGroupKind(step.group_kind || (step.group_id ? "local" : null)),
        normalizeText(step.reusable_group_id)
      );
    }
    const sharedGroups = new Map();
    for (const step of steps) if (step.reusable_group_id && step.group_id) sharedGroups.set(`${step.reusable_group_id}:${step.group_id}`, step);
    for (const step of sharedGroups.values()) await syncSharedGroupFromStep({ ...step, test_case_id }, existingSteps);
    return { ids, created: ids.length, ...(await refreshPlanReadiness(testCase)) };
  })();
};

exports.deleteTestSteps = async ({ test_case_id, step_ids = [] } = {}) => {
  await ensureTestCase(test_case_id);
  const ids = [...new Set((Array.isArray(step_ids) ? step_ids : []).map((value) => String(value || "").trim()).filter(Boolean))];
  if (!ids.length) return { deleted: 0 };
  if (ids.length > 200) throw new Error("Delete at most 200 steps at a time");
  const placeholders = ids.map(() => "?").join(",");
  const selected = await db.prepare(`SELECT * FROM test_steps WHERE id IN (${placeholders})`).all(...ids);
  if (selected.length !== ids.length || selected.some((step) => step.test_case_id !== test_case_id)) {
    const error = new Error("Every selected step must belong to the current test case");
    error.statusCode = 409;
    throw error;
  }

  return db.transaction(async () => {
    await lockSharedGroups(selected.map(step => step.reusable_group_id));
    await lockCases([test_case_id]);
    const testCase = await ensureTestCase(test_case_id);
    const previousSteps = await listStepsForCase(test_case_id);
    const current = new Map(previousSteps.map(step => [step.id, step]));
    if (selected.some(step => !current.has(step.id) || current.get(step.id).reusable_group_id !== step.reusable_group_id)) {
      throw Object.assign(new Error('The selected sections changed before deletion. Refresh the plan and try again.'), { statusCode: 409, code: 'TEST_STEP_SCOPE_CHANGED' });
    }
    await db.prepare(`DELETE FROM test_steps WHERE test_case_id = ? AND id IN (${placeholders})`).run(test_case_id, ...ids);
    const remaining = await listStepsForCase(test_case_id);
    for (const [index, step] of remaining.entries()) {
      if (Number(step.step_order) !== index + 1) await updateOrder.run(index + 1, step.id);
    }
    const sharedGroups = new Map();
    for (const id of ids) {
      const step = current.get(id);
      if (step.reusable_group_id && step.group_id) sharedGroups.set(`${step.reusable_group_id}:${step.group_id}`, step);
    }
    for (const step of sharedGroups.values()) await syncSharedGroupFromStep(step, previousSteps);
    return { deleted: ids.length, ...(await refreshPlanReadiness(testCase)) };
  })();
};

exports.getTestSteps = async ({ test_case_id }) => {
  let query = `SELECT * FROM test_steps WHERE 1=1`;
  const params = [];

  if (test_case_id) {
    query += ` AND test_case_id = ?`;
    params.push(test_case_id);
  }

  query += ` ORDER BY test_case_id ASC, step_order ASC, id ASC`;

  return db.prepare(query).all(...params);
};

exports.getTestStep = async (id) => {
  return ensureStep(id);
};

exports.getTestCaseAutomationStartUrl = async (id) => {
  const row=await db.prepare('SELECT automation_start_url FROM test_cases WHERE id = ?').get(id);
  return row?.automation_start_url??null;
};

exports.runApiRequestPreview = async (input) => {
  return apiRequestExecutionService.runApiRequestPreview(input);
};

exports.updateTestStep = async (id, data = {}, options = {}) => {
  const observed = await ensureStep(id);
  const nextTestCaseId = data.test_case_id ?? observed.test_case_id;
  return db.transaction(async () => {
    if (options.syncSharedGroup !== false) await lockSharedGroups([observed.reusable_group_id, data.reusable_group_id]);
    await lockCases([observed.test_case_id, nextTestCaseId]);
    const existing = await ensureStep(id);
    if (existing.test_case_id !== observed.test_case_id || existing.reusable_group_id !== observed.reusable_group_id
      || options.expectedTestCaseId && existing.test_case_id !== options.expectedTestCaseId) {
      throw Object.assign(new Error('The step case or shared group changed while saving. Refresh before editing.'), { statusCode: 409, code: 'TEST_STEP_SCOPE_CHANGED' });
    }
    const moved = nextTestCaseId !== existing.test_case_id;
    const sourceTestCase = await ensureTestCase(existing.test_case_id);
    const targetTestCase = moved ? await ensureTestCase(nextTestCaseId) : sourceTestCase;
    if (sourceTestCase.app_type_id !== targetTestCase.app_type_id) throw new Error('Test Steps can only move between Test Cases in the same app type');
    assertCaseStepRuntime(targetTestCase, [{ ...existing, ...data }]);
    await assertMobileStepMutationEnabled(existing.test_case_id, [existing, data]);
    if (moved) await assertMobileStepMutationEnabled(nextTestCaseId, [existing, data]);
    const previousSteps = existing.reusable_group_id ? await listStepsForCase(existing.test_case_id) : undefined;
    let nextStepOrder = data.step_order !== undefined ? normalizeStepOrder(data.step_order, existing.step_order) : existing.step_order;
    const apiRequestChanged = data.api_request !== undefined && !authoredApiRequestUnchanged(data.api_request, existing.api_request);
    if (apiRequestChanged) validateAuthoredApiRequest(data.api_request, { stepOrder: nextStepOrder });
    const nextApiRequest = apiRequestChanged ? normalizeApiRequest(data.api_request) : parseJsonValue(existing.api_request, null);
    const nextStepType = apiRequestChanged || data.step_type !== undefined
      ? authoredStepType({ ...existing, ...data, api_request: nextApiRequest }) : existing.step_type;
    if (moved) {
      nextStepOrder = Math.min(nextStepOrder, (await listStepsForCase(nextTestCaseId)).length + 1);
      await shiftStepOrdersBackward.run(existing.test_case_id, existing.step_order);
      await shiftStepOrdersForward.run(1, nextTestCaseId, nextStepOrder);
    } else if (nextStepOrder < existing.step_order) {
      await moveStepsUp.run(existing.test_case_id, nextStepOrder, existing.step_order);
    } else if (nextStepOrder > existing.step_order) {
      await moveStepsDown.run(existing.test_case_id, existing.step_order, nextStepOrder);
    }

    await updateStep.run(
      nextTestCaseId,
      nextStepOrder,
      data.action !== undefined ? normalizeText(data.action) : existing.action,
      data.expected_result !== undefined ? normalizeText(data.expected_result) : existing.expected_result,
      nextStepType,
      data.automation_code !== undefined ? normalizeRichText(data.automation_code) : existing.automation_code,
      nextApiRequest,
      data.group_id !== undefined ? normalizeText(data.group_id) : existing.group_id,
      data.group_name !== undefined ? normalizeText(data.group_name) : existing.group_name,
      data.group_kind !== undefined ? normalizeGroupKind(data.group_kind) : existing.group_kind,
      data.reusable_group_id !== undefined ? normalizeText(data.reusable_group_id) : existing.reusable_group_id,
      id
    );
    const savedStep = await ensureStep(id);
    if (options.syncSharedGroup === false) return { updated: true };
    await syncSharedGroupFromStep(savedStep, previousSteps);
    if (moved) await refreshPlanReadiness(sourceTestCase);
    return { updated: true, saved_step: savedStep, ...(await refreshPlanReadiness(targetTestCase)) };
  })();
};

exports.moveTestStepAutomation = async ({ source_step_id, target_step_id } = {}) => {
  if (!source_step_id || !target_step_id || source_step_id === target_step_id) {
    throw new Error("Choose two different test steps to move automation");
  }

  const source = await ensureStep(source_step_id);
  const target = await ensureStep(target_step_id);

  if (source.test_case_id !== target.test_case_id) {
    throw new Error("Automation can only move between steps in the same test case");
  }
  await assertMobileStepMutationEnabled(source.test_case_id, [source, target]);
  const previousSteps = await listStepsForCase(source.test_case_id);

  const transaction = db.transaction(async () => {
    await updateStepAutomation.run(
      normalizeTestStepType(target.step_type, "web"),
      normalizeRichText(target.automation_code),
      parseJsonValue(target.api_request, null),
      source.id
    );
    await updateStepAutomation.run(
      normalizeTestStepType(source.step_type, "web"),
      normalizeRichText(source.automation_code),
      parseJsonValue(source.api_request, null),
      target.id
    );
  });

  await transaction();
  await syncSharedGroupFromStep(await ensureStep(source.id), previousSteps);
  if (source.reusable_group_id !== target.reusable_group_id || source.group_id !== target.group_id) await syncSharedGroupFromStep(await ensureStep(target.id), previousSteps);
  return { moved: true, source_step_id, target_step_id };
};

exports.reorderTestSteps = async (testCaseId, stepIds = []) => {
  await ensureTestCase(testCaseId);

  if (!Array.isArray(stepIds) || !stepIds.length) {
    throw new Error("step_ids must be a non-empty array");
  }

  const existingSteps = await listStepsForCase(testCaseId);
  const sharedGroupSyncTargets = existingSteps
    .filter((step) => step.reusable_group_id && step.group_id)
    .reduce((targets, step) => {
      const key = `${step.reusable_group_id}::${step.group_id}`;

      if (targets.some((target) => target.key === key)) {
        return targets;
      }

      const previousSequence = existingSteps
        .filter((item) => item.reusable_group_id === step.reusable_group_id && item.group_id === step.group_id)
        .map((item) => item.id);
      const nextSequence = [...previousSequence].sort((left, right) => stepIds.indexOf(left) - stepIds.indexOf(right));

      if (previousSequence.every((item, index) => item === nextSequence[index])) {
        return targets;
      }

      targets.push({
        key,
        reusable_group_id: step.reusable_group_id,
        test_case_id: step.test_case_id,
        group_id: step.group_id,
        previousReferenceSteps: existingSteps.filter(item => item.reusable_group_id === step.reusable_group_id && item.group_id === step.group_id)
      });
      return targets;
    }, []);

  if (existingSteps.length !== stepIds.length) {
    throw new Error("step_ids must include every step in the test case");
  }

  const existingIds = existingSteps.map((step) => step.id).sort();
  const proposedIds = [...new Set(stepIds)].sort();

  if (existingIds.length !== proposedIds.length || existingIds.some((item, index) => item !== proposedIds[index])) {
    throw new Error("step_ids must match the steps belonging to the test case");
  }
  const positions = new Map(stepIds.map((id, index) => [id, index]));
  const reusableInstances = new Map();
  for (const step of existingSteps.filter(step => step.reusable_group_id && step.group_id)) {
    if (!reusableInstances.has(step.group_id)) reusableInstances.set(step.group_id, []);
    reusableInstances.get(step.group_id).push(positions.get(step.id));
  }
  for (const indexes of reusableInstances.values()) {
    indexes.sort((left, right) => left - right);
    if (indexes.some((position, index) => index > 0 && position !== indexes[index - 1] + 1)) {
      throw Object.assign(new Error("Keep every Shared Section Group continuous when reordering sections."), { statusCode: 409, code: "SHARED_GROUP_REORDER_SPLIT" });
    }
  }

  const transaction = db.transaction(async () => {
    for (const [index, stepId] of stepIds.entries()) {
      await updateOrder.run(index + 1, stepId);
    }
  });

  await transaction();
  for (const target of sharedGroupSyncTargets) {
    await sharedStepSyncService.syncSharedGroupFromReference(
      target.reusable_group_id,
      target.test_case_id,
      target.group_id,
      { previousReferenceSteps: target.previousReferenceSteps }
    );
  }
  return { reordered: true };
};

exports.duplicateTestSteps = async ({ test_case_id, source_test_case_id = test_case_id, step_ids = [], insert_after_step_id, as_standalone = false }) => {
  const copyError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
  if (!test_case_id || !Array.isArray(step_ids) || !step_ids.length) throw copyError("test_case_id and step_ids are required");
  const source = await ensureTestCase(source_test_case_id);
  const target = await ensureTestCase(test_case_id);
  if (source.app_type_id !== target.app_type_id) throw copyError("Copy sections within the same application scope.",403);
  return db.transaction(async () => {
    await lockCases([test_case_id, source_test_case_id]);
    const lockedTarget = await ensureTestCase(test_case_id);
    const existingSteps = await listStepsForCase(test_case_id);
    const sourceSteps = source_test_case_id === test_case_id ? existingSteps : await listStepsForCase(source_test_case_id);
    const ids = new Set(step_ids);
    const selectedSteps = sourceSteps.filter(step => ids.has(step.id));
    if (selectedSteps.length !== ids.size) throw copyError("All copied sections must belong to the source case.");
    assertCaseStepRuntime(lockedTarget, selectedSteps);
    await assertMobileStepMutationEnabled(test_case_id, selectedSteps);
    if (!as_standalone && selectedSteps.some(step => step.group_id && sourceSteps.some(other => other.group_id === step.group_id && !ids.has(other.id)))) throw copyError("Copy the complete group, or copy a section as a standalone section.");
    const anchor = insert_after_step_id ? existingSteps.find(step => step.id === insert_after_step_id) : source_test_case_id === test_case_id ? selectedSteps.at(-1) : existingSteps.at(-1);
    if (insert_after_step_id && !anchor) throw copyError("Paste target no longer exists.",409);
    if (anchor?.group_id && existingSteps.some(step => step.group_id === anchor.group_id && step.step_order > anchor.step_order)) throw copyError("Paste after the complete group to preserve group continuity.");
    const insertionOrder = (anchor?.step_order || 0) + 1;
    const groupIds = new Map();
    await shiftStepOrdersForward.run(selectedSteps.length, test_case_id, insertionOrder);
    for (const [index, step] of selectedSteps.entries()) {
      if (step.group_id && !groupIds.has(step.group_id)) groupIds.set(step.group_id, uuid());
      await insertStep.run(uuid(), test_case_id, insertionOrder + index, step.action, step.expected_result, step.step_type || "web", step.automation_code, parseJsonValue(step.api_request, null), as_standalone ? null : step.group_id ? groupIds.get(step.group_id) : null, as_standalone ? null : step.group_name, as_standalone ? null : step.group_kind, as_standalone ? null : step.reusable_group_id);
    }
    return { duplicated: true, ...(await refreshPlanReadiness(lockedTarget)) };
  })();
};

exports.groupTestSteps = async ({ test_case_id, step_ids = [], name, kind = "local", reusable_group_id, group_id, create_shared_group = false, created_by }) => db.transaction(async () => {
  if (!test_case_id || !Array.isArray(step_ids) || !step_ids.length) throw new Error("test_case_id and step_ids are required");
  const resolvedName = normalizeText(name);
  if (!resolvedName) throw new Error("Group name is required");
  const testCase = await ensureTestCase(test_case_id);
  await db.prepare("SELECT id FROM test_steps WHERE test_case_id = ? ORDER BY step_order, id FOR UPDATE").all(test_case_id);
  const existingSteps = await listStepsForCase(test_case_id);
  const uniqueStepIds = [...new Set(step_ids)];
  const selectedSteps = existingSteps.filter(step => uniqueStepIds.includes(step.id));
  if (selectedSteps.length !== uniqueStepIds.length) throw new Error("All grouped steps must belong to the selected test case");
  if (!selectedSteps.every((step, index) => index === 0 || step.step_order === selectedSteps[index - 1].step_order + 1)) throw new Error("Select a continuous section range before grouping");
  for (const step of selectedSteps.filter(step => step.group_kind === "reusable" && step.group_id)) {
    if (existingSteps.some(other => other.group_id === step.group_id && !uniqueStepIds.includes(other.id))) throw new Error("Select the entire Shared Section Group before regrouping or converting it");
  }
  const groupId = normalizeText(group_id) || uuid();
  const resolvedKind = create_shared_group ? "reusable" : normalizeGroupKind(kind) || "local";
  let sharedId = resolvedKind === "reusable" ? normalizeText(reusable_group_id) : null;
  if (create_shared_group && sharedId) throw new Error("Choose a new shared group or an existing shared group, not both");
  if (sharedId) {
    const shared = await selectSharedStepGroup.get(sharedId);
    if (!shared || shared.app_type_id !== testCase.app_type_id) throw new Error("Shared Section Group must belong to the same application");
  }
  if (create_shared_group) {
    const shared = await require('./sharedStepGroup.service').createSharedStepGroup({ app_type_id: testCase.app_type_id, name: resolvedName,
      description: "Reusable automation sections created from a reviewed case selection.", created_by,
      parameter_values: sharedDefaultsFromCase(testCase, selectedSteps),
      steps: selectedSteps.map((step, index) => ({ step_order: index + 1, action: step.action, expected_result: step.expected_result,
        step_type: step.step_type, automation_code: step.automation_code, api_request: step.api_request })) });
    sharedId = shared.id;
  }
  if (resolvedKind === "reusable" && !sharedId) throw new Error("A reusable group reference is required");
  for (const step of selectedSteps) await setStepGroup.run(groupId, resolvedName, resolvedKind, sharedId, step.id);
  if (sharedId) await sharedStepSyncService.syncSharedGroupFromReference(sharedId, test_case_id, groupId);
  return { grouped: true, group_id: groupId, reusable_group_id: sharedId };
})();

exports.ungroupTestSteps = async ({ test_case_id, group_id }) => {
  if (!test_case_id || !group_id) {
    throw new Error("test_case_id and group_id are required");
  }

  await ensureTestCase(test_case_id);
  await clearGroupByCase.run(test_case_id, group_id);
  return { updated: true };
};

exports.insertSharedStepGroup = async ({ test_case_id, shared_step_group_id, insert_after_step_id }) => {
  if (!test_case_id || !shared_step_group_id) {
    throw new Error("test_case_id and shared_step_group_id are required");
  }

  return db.transaction(async () => {
    const sharedGroup = await db.prepare("SELECT id, app_type_id, name, steps FROM shared_step_groups WHERE id = ? FOR UPDATE").get(shared_step_group_id);
    await db.prepare("SELECT id FROM test_cases WHERE id = ? FOR UPDATE").get(test_case_id);
    const testCase = await ensureTestCase(test_case_id);

    if (!sharedGroup) {
      throw new Error("Shared Step Group not found");
    }

    if (testCase.app_type_id && sharedGroup.app_type_id !== testCase.app_type_id) {
      throw new Error("Shared Step Group must belong to the same app type");
    }

    const sharedSteps = normalizeSharedSteps(parseJsonValue(sharedGroup.steps, []));

    if (!sharedSteps.length) {
      throw new Error("Shared Step Group does not contain any steps");
    }
    assertCaseStepRuntime(testCase, sharedSteps);
    await assertMobileStepMutationEnabled(test_case_id, sharedSteps);

    const existingSteps = await listStepsForCase(test_case_id);
    const insertAfterStep = insert_after_step_id
      ? existingSteps.find((step) => step.id === insert_after_step_id)
      : existingSteps[existingSteps.length - 1];

    if (insert_after_step_id && !insertAfterStep) {
      throw new Error("Insert target step was not found in the selected test case");
    }
    if (insertAfterStep?.group_id && existingSteps.some(step => step.group_id === insertAfterStep.group_id && step.step_order > insertAfterStep.step_order)) {
      throw Object.assign(new Error("Insert after the complete section group to preserve its section order."), { statusCode: 409, code: "SHARED_GROUP_INSERT_TARGET_SPLIT" });
    }

    const insertionOrder = insertAfterStep ? insertAfterStep.step_order + 1 : 1;
    const groupInstanceId = uuid();

    await shiftStepOrdersForward.run(sharedSteps.length, test_case_id, insertionOrder);

    for (const [index, step] of sharedSteps.entries()) {
      await insertStep.run(
        uuid(),
        test_case_id,
        insertionOrder + index,
        step.action,
        step.expected_result,
        step.step_type || "web",
        step.automation_code,
        step.api_request || null,
        groupInstanceId,
        sharedGroup.name,
        "reusable",
        sharedGroup.id
      );
    }
    return { inserted: true, ...(await refreshPlanReadiness(testCase)) };
  })();
};

exports.deleteTestStep = async (id) => {
  const step = await ensureStep(id);
  const outcome = await exports.deleteTestSteps({ test_case_id: step.test_case_id, step_ids: [id] });
  return { ...outcome, deleted: true };
};
