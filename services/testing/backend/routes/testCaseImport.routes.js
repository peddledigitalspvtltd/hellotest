const service = require("../services/testCase.service");
const { readImportRowNumbers } = require("../services/testCaseImportResolution");
const batchProcessService = require("../services/batchProcess.service");
const appTypeService = require("@hellotest/platform/backend/public/applicationAccess");
const projectService = require("@hellotest/platform/backend/public/projectAccess");

module.exports = function registerTestCaseImportRoutes(fastify, requireMobileAuthoringPermission) {
  const handleTestCaseImport = async (req, validateOnly = false) => {
    await fastify.authenticate(req);

    fastify.validate({
      app_type_id: { required: true, type: "string" },
      requirement_id: { required: false, type: "string" },
      import_source: { required: false, type: "string" },
      batches: { required: false, type: "array" },
      rows: { required: false, type: "array" }
    }, req.body);

    if (!Array.isArray(req.body.rows) && !Array.isArray(req.body.batches)) {
      throw new Error("Provide rows or batches to import");
    }

    if (Array.isArray(req.body.rows) && !req.body.rows.every((row) => row && typeof row === "object" && !Array.isArray(row))) {
      throw new Error("rows must contain import row objects");
    }

    if (
      Array.isArray(req.body.batches)
      && !req.body.batches.every(
        (batch) =>
          batch
          && typeof batch === "object"
          && !Array.isArray(batch)
          && Array.isArray(batch.rows)
          && batch.rows.every((row) => row && typeof row === "object" && !Array.isArray(row))
      )
    ) {
      throw new Error("batches must contain import batches with row objects");
    }
    for (const batch of req.body.batches || []) readImportRowNumbers(batch.row_numbers, batch.rows.length);

    const appType = await appTypeService.getAppType(req.body.app_type_id);
    await projectService.getProject(appType.project_id, req.user.id);
    await requireMobileAuthoringPermission(fastify, req, appType.project_id, {
      appType,
      payload: req.body
    });

    const importRows = [...(req.body.rows || []), ...(req.body.batches || []).flatMap(batch => batch.rows || [])];
    if (importRows.some(row => row.shared_groups?.length)) await fastify.requirePermission("shared_step.manage", { projectId: appType.project_id })(req);
    if (importRows.some(row => row.test_data_references || row.test_data_set_ids?.length || row.test_data_options !== undefined
      || row.shared_groups?.some(group => group.test_data_set_id || group.test_data_row_index !== undefined))) {
      await fastify.requirePermission("data.view", { projectId: appType.project_id })(req);
    }
    if (importRows.some(row => row.modules || row.module || row.module_id)) await fastify.requirePermission("testcase.update", { projectId: appType.project_id })(req);

    if (validateOnly) return service.preflightTestCaseImport(req.body);

    return batchProcessService.queueTestCaseImport({
      ...req.body,
      created_by: req.user.id
    });
  };
  fastify.post("/test-cases/import/validate", req => handleTestCaseImport(req, true));
  fastify.post("/test-cases/import", req => handleTestCaseImport(req));
};
