const service = require("../services/requirement.service");
const appTypeService = require("@hellotest/platform/backend/public/applicationAccess");
const projectService = require("@hellotest/platform/backend/public/projectAccess");
const requirementDesignService = require("../services/requirementDesign.service");
const batchProcessService = require("@hellotest/testing/backend/services/batchProcess.service");
const requirementWorkspaceService = require("../services/requirementWorkspace.service");
const richTextAiService = require("@hellotest/ai/services/richTextAi");
const { requirementMetadata } = require("@hellotest/platform/backend/src/utils/nativeIssueMetadata");
const { paginate, shouldPaginate } = require("@hellotest/platform/backend/src/utils/pagination");
const { httpConfig } = require("@hellotest/platform/backend/src/runtime/httpConfig");

const normalizeScopeId = (value) => typeof value === "string" && value.trim() ? value.trim() : null;
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);

const ensureRequirementPermission = async (fastify, req, requirement, permissionCode) => {
  await projectService.getProject(requirement.project_id, req.user.id);
  await fastify.requirePermission(permissionCode, { projectId: requirement.project_id })(req);
  return requirement;
};

module.exports = async function (fastify) {
  fastify.get("/requirements/create-metadata", async (req) => {
    await fastify.authenticate(req);
    const project = await projectService.getProject(req.query.project_id, req.user.id);
    return requirementMetadata({ project });
  });

  fastify.get("/requirements/:id/edit-metadata", async (req) => {
    await fastify.authenticate(req);
    const requirement = await service.getRequirement(req.params.id);
    const project = await projectService.getProject(requirement.project_id, req.user.id);
    return requirementMetadata({ project, mode: "edit", currentValues: requirement });
  });

  fastify.post("/requirements/:id/ai-groom-preview", async (req) => {
    await fastify.authenticate(req);
    fastify.validate({
      proposed_change: { required: false, type: "object" },
      project_id: { required: false, type: "string", maxLength: 255 },
      integration_id: { required: false, type: "string", maxLength: 255 },
      additional_context: { required: false, type: "string", maxLength: 12000 },
      prompt_guidance: { required: false, type: "string", maxLength: 4000 }
    }, req.body || {});
    const requirement = await service.getRequirement(req.params.id, { includeLinkedRecords: false });
    const project = await projectService.getProject(requirement.project_id, req.user.id);
    if (req.body?.project_id && req.body.project_id !== project.id) throw Object.assign(new Error("Story does not belong to the selected project"), { statusCode: 403 });
    await fastify.requirePermission("requirement.ai", { projectId: project.id })(req);
    return requirementWorkspaceService.previewGrooming({
      requirement,
      project,
      userId: req.user.id,
      user: req.user,
      additionalContext: req.body?.additional_context,
      proposedChange: req.body?.proposed_change
    });
  });

  for (const [path, kind] of [["ai-groom-jobs", "grooming"], ["design-test-cases-jobs", "case-design"]]) {
    fastify.post(`/requirements/:id/${path}`, async (req, reply) => {
      await fastify.authenticate(req);
      fastify.validate({
        project_id: { required: true, type: "string", maxLength: 255 },
        app_type_id: { required: kind === "case-design", type: "string", maxLength: 255 },
        integration_id: { required: false, type: "string", maxLength: 255 },
        additional_context: { required: false, type: "string", maxLength: kind === "grooming" ? 12000 : 18000 },
        prompt_guidance: { required: false, type: "string", maxLength: 4000 },
        proposed_change: { required: false, type: "object" },
        authoring_mode: { required: false, type: "string", enum: ["structured", "gherkin"] },
        max_cases: { required: false, type: "number" },
        external_links: { required: false, type: "array", items: "string", maxItems: 10 },
        images: { required: false, type: "array", maxItems: 4 }
      }, req.body || {});
      const requirement = await service.getRequirement(req.params.id, { includeLinkedRecords: false });
      const project = await projectService.getProject(requirement.project_id, req.user.id);
      if (req.body.project_id !== project.id) throw Object.assign(new Error("Story does not belong to the selected project"), { statusCode: 403 });
      await fastify.requirePermission("requirement.ai", { projectId: project.id })(req);
      if (kind === "case-design") {
        const app = await appTypeService.getAppType(req.body.app_type_id);
        if (app.project_id !== project.id) throw Object.assign(new Error("Application does not belong to this project"), { statusCode: 403 });
        if (!Number.isInteger(req.body.max_cases ?? 1) || Number(req.body.max_cases ?? 1) < 1 || Number(req.body.max_cases ?? 1) > 10) throw Object.assign(new Error("Generate between one and ten cases."), { statusCode: 422 });
      }
      const input = kind === "grooming"
        ? { additional_context: req.body.additional_context, proposed_change: req.body.proposed_change }
        : req.body;
      const job = await requirementWorkspaceService.createGenerationJob({ kind, userId: req.user.id, input: { ...input, project_id: project.id, requirement_id: requirement.id } });
      reply.code(202).header("Location", `/requirements/ai-create-jobs/${encodeURIComponent(job.id)}?project_id=${encodeURIComponent(project.id)}`).header("Retry-After", "2");
      return job;
    });
  }

  fastify.post("/requirements/ai-description-rephrase", async (req) => {
    await fastify.authenticate(req);
    fastify.validate({ project_id: { required: true, type: "string" }, description: { required: false, type: "string" }, description_html: { required: false, type: "string" }, additional_context: { required: false, type: "string", maxLength: 12000 }, requirement: { required: false, type: "object" } }, req.body || {});
    await projectService.getProject(req.body.project_id, req.user.id);
    await fastify.requirePermission("requirement.ai", { projectId: req.body.project_id })(req);
    const content = String(req.body.description || req.body.description_html || "").trim();
    if (!content) throw Object.assign(new Error("A Story description is required for AI rephrase"), { statusCode: 400 });
    const result = await richTextAiService.rephrase({ user: req.user, projectId: req.body.project_id, content: req.body.description || content, contentHtml: req.body.description_html, entityType: "requirement", entityTitle: req.body.requirement?.title, fieldLabel: "Description", additionalContext: req.body.additional_context });
    return { integration: result.integration, requirement: { id: req.body.requirement?.id || null, display_id: req.body.requirement?.display_id || null, title: req.body.requirement?.title || null }, description: result.content, provenance: result.provenance };
  });

  fastify.post("/requirements/export", async (req) => {
    await fastify.authenticate(req);
    fastify.validate({ project_id: { required: true, type: "string" }, requirement_ids: { required: false, type: "array", items: "string" }, format: { required: false, type: "string", enum: ["csv", "json"] } }, req.body || {});
    await projectService.getProject(req.body.project_id, req.user.id);
    await fastify.requirePermission("requirement.export", { projectId: req.body.project_id })(req);
    return requirementWorkspaceService.exportRequirements({ projectId: req.body.project_id, requirementIds: req.body.requirement_ids || [], userId: req.user.id, format: req.body.format || "csv" });
  });

  fastify.post("/requirements/ai-gherkin-preview", async (req) => {
    await fastify.authenticate(req);
    fastify.validate({ project_id: { required: true, type: "string", maxLength: 255 }, requirements: { required: true, type: "array", maxItems: 20 }, integration_id: { required: false, type: "string", maxLength: 255 }, additional_context: { required: false, type: "string", maxLength: 18000 } }, req.body || {});
    await projectService.getProject(req.body.project_id, req.user.id);
    await fastify.requirePermission("requirement.ai", { projectId: req.body.project_id })(req);
    return requirementWorkspaceService.previewGherkin({ ...req.body, user: req.user });
  });

  fastify.post("/requirements/ai-create-jobs", async (req, reply) => {
    await fastify.authenticate(req);
    fastify.validate({
      project_id: { required: true, type: "string", maxLength: 255 },
      prompt_guidance: { required: false, type: "string", maxLength: 6000 },
      integration_id: { required: false, type: "string", maxLength: 255 },
      additional_context: { required: false, type: "string", maxLength: 20000 },
      external_links: { required: false, type: "array", items: "string", maxItems: 20 },
      images: { required: false, type: "array", maxItems: 4 },
      max_requirements: { required: false, type: "number" },
      priority: { required: false, type: "number" },
      status: { required: false, type: "string", maxLength: 100 }
    }, req.body || {});
    await projectService.getProject(req.body.project_id, req.user.id);
    await fastify.requirePermission("requirement.ai", { projectId: req.body.project_id })(req);
    const requestId = req.headers["idempotency-key"];
    if (requestId !== undefined && (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(requestId))) {
      throw Object.assign(new Error("Use a request ID of 8–128 letters, digits, underscores or hyphens."), { statusCode: 400 });
    }
    const job = await requirementWorkspaceService.createGenerationJob({ input: req.body, userId: req.user.id, requestId });
    reply.code(202);
    reply.header("Location", `/requirements/ai-create-jobs/${encodeURIComponent(job.id)}?project_id=${encodeURIComponent(job.project_id)}`);
    reply.header("Retry-After", "2");
    return job;
  });

  fastify.get("/requirements/ai-create-jobs/:jobId", async (req) => {
    await fastify.authenticate(req);
    fastify.validate({ project_id: { required: true, type: "string", maxLength: 255 } }, req.query || {});
    const project = await projectService.getProject(req.query.project_id, req.user.id);
    await fastify.requirePermission("requirement.ai", { projectId: project.id })(req);
    return requirementWorkspaceService.getGenerationJob(req.params.jobId, project.id);
  });

  fastify.post("/requirements/ai-create-jobs/:jobId/cancel", async (req) => {
    await fastify.authenticate(req);
    fastify.validate({ project_id: { required: true, type: "string", maxLength: 255 } }, req.body || {});
    const project = await projectService.getProject(req.body.project_id, req.user.id);
    await fastify.requirePermission("requirement.ai", { projectId: project.id })(req);
    return requirementWorkspaceService.cancelGenerationJob(req.params.jobId, project.id);
  });

  fastify.get("/requirements/ai-create-jobs", async (req) => {
    await fastify.authenticate(req);
    fastify.validate({ project_id: { required: true, type: "string", maxLength: 255 }, status: { required: false, type: "string", enum: ["queued", "running", "completed", "failed", "cancelled"] }, limit: { required: false, type: "string", maxLength: 3 } }, req.query || {});
    const project = await projectService.getProject(req.query.project_id, req.user.id);
    await fastify.requirePermission("requirement.ai", { projectId: project.id })(req);
    return requirementWorkspaceService.listGenerationJobs(project.id, req.query.status, req.query.limit);
  });

  fastify.post("/requirements", async (req) => {
    await fastify.authenticate(req);
    
    fastify.validate({
      project_id: { required: true, type: "string" },
      title: { required: true, type: "string", minLength: 2 },
      description: { required: false, type: "string" },
      acceptance_criteria: { required: false, type: "array", items: "string", maxItems: 100 },
      gherkin_scenarios: { required: false, type: "array", items: "string", maxItems: 20 },
      additional_fields: { required: false, type: "object" },
      ai_review: { required: false, type: "object" },
      external_references: { required: false, type: "array", items: "string" },
      labels: { required: false, type: "array", items: "string" },
      sprint: { required: false, type: "string" },
      fix_version: { required: false, type: "string" },
      release: { required: false, type: "string" },
      release_id: { required: false, type: "string" },
      iteration_id: { required: false, type: "string" },
      dev_completion_target_date: { required: false, type: "string" },
      qa_completion_target_date: { required: false, type: "string" },
      scrum_team: { required: false, type: "string", maxLength: 255 },
      specification_format: { required: false, type: "string", enum: ["gherkin", "speckit"] },
      specification_content: { required: false, type: "string", maxLength: 40000 },
      priority: { required: false, type: "number" },
      status: { required: false, type: "string", maxLength: 100 },
      related_requirement_ids: { required: false, type: "array", items: "string", maxItems: 100 }
    }, req.body);

    // Verify user is member of project
    await projectService.getProject(req.body.project_id, req.user.id);
    await fastify.requirePermission("requirement.create", { projectId: req.body.project_id })(req);
    if (normalizeScopeId(req.body.iteration_id) || normalizeScopeId(req.body.release_id)) {
      await fastify.requirePermission("requirement_iteration.update", { projectId: req.body.project_id })(req);
    }

    return service.createRequirement({
      ...req.body,
      created_by: req.user.id
    });
  });

  fastify.post("/requirements/import", { bodyLimit:httpConfig.largeBodyLimitBytes }, async (req) => {
    await fastify.authenticate(req);

    fastify.validate({
      project_id: { required: true, type: "string" },
      rows: { required: true, type: "array", minItems:1, maxItems:10000 },
      row_numbers: { required: false, type: "array", maxItems:10000 }
    }, req.body);

    if (!req.body.rows.every((row) => row && typeof row === "object" && !Array.isArray(row))) {
      throw new Error("rows must contain requirement objects");
    }

    await projectService.getProject(req.body.project_id, req.user.id);

    await fastify.requirePermission("requirement.import", { projectId: req.body.project_id })(req);
    if (req.body.rows.some(row => row.story_id)) await fastify.requirePermission("requirement.update", { projectId: req.body.project_id })(req);
    if (req.body.rows.some(row => hasOwn(row, "linked_test_cases"))) {
      await fastify.requirePermission("testcase.update", { projectId: req.body.project_id })(req);
      await fastify.requirePermission("requirement.view", { projectId: req.body.project_id })(req);
    }
    if (req.body.rows.some(row => hasOwn(row, "linked_bugs"))) await fastify.requirePermission("feedback.manage", { projectId: req.body.project_id })(req);
    if (req.body.rows.some(row => hasOwn(row, "iteration_id") || hasOwn(row, "release_id"))) {
      await fastify.requirePermission("requirement_iteration.update", { projectId: req.body.project_id })(req);
    }

    return batchProcessService.queueRequirementImport({
      ...req.body,
      created_by: req.user.id
    });
  });

  fastify.get("/requirements/alm/projects", async (req) => {
    await fastify.authenticate(req);

    fastify.validate({
      integration_id: { required: true, type: "string" }
    }, req.query);

    return service.listAlmProjects({
      integration_id: req.query.integration_id
    });
  });

  fastify.get("/requirements/alm/requirements", async (req) => {
    await fastify.authenticate(req);

    fastify.validate({
      integration_id: { required: true, type: "string" },
      alm_project_key: { required: true, type: "string" },
      query: { required: false, type: "string" }
    }, req.query);

    return service.listAlmRequirements({
      integration_id: req.query.integration_id,
      alm_project_key: req.query.alm_project_key,
      query: req.query.query
    });
  });

  fastify.post("/requirements/import/alm", async (req) => {
    await fastify.authenticate(req);

    fastify.validate({
      project_id: { required: true, type: "string" },
      integration_id: { required: true, type: "string" },
      alm_project_key: { required: true, type: "string" },
      requirement_keys: { required: true, type: "array", items: "string" }
    }, req.body);

    if (!req.body.requirement_keys.length) {
      throw new Error("Select at least one ALM requirement to import");
    }

    await projectService.getProject(req.body.project_id, req.user.id);

    return batchProcessService.queueAlmRequirementImport({
      ...req.body,
      created_by: req.user.id
    });
  });

  fastify.post("/requirements/ai-create-preview", async (req) => {
    await fastify.authenticate(req);

    fastify.validate({
      project_id: { required: true, type: "string" },
      prompt_guidance: { required: false, type: "string", maxLength: 6000 },
      integration_id: { required: false, type: "string", maxLength: 255 },
      additional_context: { required: false, type: "string", maxLength: 20000 },
      external_links: { required: false, type: "array", items: "string", maxItems: 20 },
      images: { required: false, type: "array", maxItems: 4 },
      max_requirements: { required: false, type: "number" },
      priority: { required: false, type: "number" },
      status: { required: false, type: "string" }
    }, req.body || {});

    await projectService.getProject(req.body.project_id, req.user.id);
    await fastify.requirePermission("requirement.ai", { projectId: req.body.project_id })(req);

    return service.previewRequirementCreation({
      ...req.body,
      user_id: req.user.id
    });
  });

  fastify.get("/requirements/metrics", async (req) => {
    await fastify.authenticate(req);
    fastify.validate({ project_id: { required: true, type: "string" } }, req.query);
    await projectService.getProject(req.query.project_id, req.user.id);
    await fastify.requirePermission("requirement.view", { projectId: req.query.project_id })(req);
    const includeSprints = req.query.include_sprints === "true";
    if (includeSprints) await fastify.requirePermission("requirement_iteration.view", { projectId: req.query.project_id })(req);
    if (req.query.include_execution === "true") {
      await fastify.requirePermission("run.view", { projectId: req.query.project_id })(req);
      await fastify.requirePermission("result.view", { projectId: req.query.project_id })(req);
    }
    return require("../services/requirementCatalog.service").getMetrics({ ...req.query, include_sprints: includeSprints });
  });

  fastify.get("/requirements", async (req) => {
    await fastify.authenticate(req);
    const { project_id, status, priority, sprint_id, unassigned } = req.query;

    if (project_id) {
      await projectService.getProject(project_id, req.user.id);
      await fastify.requirePermission("requirement.view", { projectId: project_id })(req);
    } else if (req.user.role !== "admin") {
      const error = new Error("project_id is required when listing Stories");
      error.statusCode = 400;
      throw error;
    }
    
    if (req.query.include_execution === "true") {
      await fastify.requirePermission("run.view", { projectId: project_id })(req);
      await fastify.requirePermission("result.view", { projectId: project_id })(req);
    }
    if (shouldPaginate(req.query)) return service.getRequirementsPage(req.query);

    const items = await service.getRequirements({
      project_id,
      status,
      priority: priority !== undefined ? Number(priority) : undefined
    });
    const scoped = sprint_id
      ? items.filter((item) => String(item.iteration_id || "") === String(sprint_id))
      : unassigned === "true"
        ? items.filter((item) => !item.iteration_id)
        : items;
    return shouldPaginate(req.query) ? paginate(scoped, req.query) : scoped;
  });

  fastify.get("/requirements/:id", async (req) => {
    await fastify.authenticate(req);
    fastify.validate({ project_id: { required:false, type:"string", minLength:1, maxLength:255 }, include_linked_test_cases: { required:false, enum:["true", "false"] } }, req.query);
    const projectId = normalizeScopeId(req.query.project_id);
    if (req.query.project_id !== undefined && !projectId) throw Object.assign(new Error('Supply a valid Story project.'), { statusCode:400 });
    if (projectId) {
      await projectService.getProject(projectId, req.user.id);
      await fastify.requirePermission("requirement.view", { projectId })(req);
    }
    const requirement = await service.getRequirement(req.params.id, projectId ? {projectId} : undefined);
    if (projectId && requirement.project_id !== projectId) throw Object.assign(new Error('Requirement not found'), { statusCode:404 });
    if (!projectId) await ensureRequirementPermission(fastify, req, requirement, "requirement.view");
    if (req.query.include_execution === "true") {
      await fastify.requirePermission("run.view", { projectId: requirement.project_id })(req);
      await fastify.requirePermission("result.view", { projectId: requirement.project_id })(req);
    }
    const catalog = require("../services/requirementCatalog.service");
    const [detailed] = await catalog.withCatalogMetrics([requirement], req.query);
    if (req.query.include_linked_test_cases === "true") {
      await fastify.requirePermission("testcase.view", { projectId: requirement.project_id })(req);
      return { ...detailed, linked_test_cases: await catalog.getLinkedTestCaseSummaries(requirement) };
    }
    return detailed;
  });

  fastify.put("/requirements/:id/readiness", async (req) => {
    await fastify.authenticate(req);
    fastify.validate({ expected_revision:{ required:true, type:"number" }, checks:{ required:true, type:"object" } }, req.body || {});
    const requirement = await service.getRequirement(req.params.id, { includeLinkedRecords:false });
    await ensureRequirementPermission(fastify, req, requirement, "requirement.update");
    return require("@hellotest/ai/services/storyReadiness").update(req.params.id, { ...req.body, updated_by:req.user.id });
  });

  fastify.put("/requirements/:id", async (req) => {
    await fastify.authenticate(req);
    
    fastify.validate({
      project_id: { required: false, type: "string" },
      title: { required: false, type: "string", minLength: 2 },
      description: { required: false, type: "string" },
      acceptance_criteria: { required: false, type: "array", items: "string", maxItems: 100 },
      gherkin_scenarios: { required: false, type: "array", items: "string", maxItems: 20 },
      additional_fields: { required: false, type: "object" },
      ai_review: { required: false, type: "object" },
      external_references: { required: false, type: "array", items: "string" },
      labels: { required: false, type: "array", items: "string" },
      sprint: { required: false, type: "string" },
      fix_version: { required: false, type: "string" },
      release: { required: false, type: "string" },
      release_id: { required: false, type: "string" },
      iteration_id: { required: false, type: "string" },
      dev_completion_target_date: { required: false, type: "string" },
      qa_completion_target_date: { required: false, type: "string" },
      scrum_team: { required: false, type: "string", maxLength: 255 },
      specification_format: { required: false, type: "string", enum: ["gherkin", "speckit"] },
      specification_content: { required: false, type: "string", maxLength: 40000 },
      priority: { required: false, type: "number" },
      status: { required: false, type: "string" },
      expected_revision: { required: false, type: "number" }
    }, req.body);

    const requirement = await service.getRequirement(req.params.id);
    await ensureRequirementPermission(fastify, req, requirement, "requirement.update");

    const targetProjectId = normalizeScopeId(req.body.project_id) || requirement.project_id;
    if (targetProjectId !== requirement.project_id) {
      await projectService.getProject(targetProjectId, req.user.id);
      await fastify.requirePermission("requirement.update", { projectId: targetProjectId })(req);
    }

    const previousIterationId = normalizeScopeId(requirement.iteration_id);
    const nextIterationId = hasOwn(req.body, "iteration_id")
      ? normalizeScopeId(req.body.iteration_id)
      : previousIterationId;
    if (nextIterationId !== previousIterationId || hasOwn(req.body, "release_id")) {
      await fastify.requirePermission("requirement_iteration.update", { projectId: requirement.project_id })(req);
      if (targetProjectId !== requirement.project_id) {
        await fastify.requirePermission("requirement_iteration.update", { projectId: targetProjectId })(req);
      }
    }

    return service.updateRequirement(req.params.id, {
      ...req.body,
      updated_by: req.user.id
    });
  });

  fastify.put("/requirements/:id/related-requirements", async (req) => {
    await fastify.authenticate(req);
    fastify.validate({ requirement_ids: { required: true, type: "array", items: "string" } }, req.body || {});
    const requirement = await service.getRequirement(req.params.id);
    await ensureRequirementPermission(fastify, req, requirement, "requirement.update");
    return service.replaceRelatedRequirements(req.params.id, req.body.requirement_ids);
  });

  fastify.post("/requirements/:id/ai-optimize-preview", async (req) => {
    await fastify.authenticate(req);

    fastify.validate({
      requirement_context: { required: false, type: "object" },
      prompt_guidance: { required: false, type: "string", maxLength: 6000 },
      integration_id: { required: false, type: "string", maxLength: 255 },
      additional_context: { required: false, type: "string", maxLength: 20000 },
      external_links: { required: false, type: "array", items: "string", maxItems: 20 },
      images: { required: false, type: "array", maxItems: 6 }
    }, req.body || {});

    const requirement = await service.getRequirement(req.params.id, { includeLinkedRecords: false });
    await projectService.getProject(requirement.project_id, req.user.id);
    await fastify.requirePermission("requirement.ai", { projectId: requirement.project_id })(req);

    return service.previewRequirementOptimization({
      id: req.params.id,
      requirement_context: req.body?.requirement_context,
      prompt_guidance: req.body?.prompt_guidance,
      integration_id: req.body?.integration_id,
      user_id: req.user.id,
      user: req.user,
      additional_context: req.body?.additional_context,
      external_links: req.body?.external_links,
      images: req.body?.images
    });
  });

  fastify.post("/requirements/:id/generate-test-cases", async (req) => {
    await fastify.authenticate(req);

    fastify.validate({
      app_type_id: { required: true, type: "string" },
      integration_id: { required: false, type: "string" },
      max_cases: { required: false, type: "number" },
      authoring_mode: { required: false, type: "string", enum: ["structured", "gherkin"] },
      status: { required: false, type: "string" },
      additional_context: { required: false, type: "string" },
      external_links: { required: false, type: "array", items: "string" },
      images: { required: false, type: "array" }
    }, req.body);

    const requirement = await service.getRequirement(req.params.id);
    await projectService.getProject(requirement.project_id, req.user.id);

    const appType = await appTypeService.getAppType(req.body.app_type_id);

    if (appType.project_id !== requirement.project_id) {
      throw new Error("App type must belong to the same project as the requirement");
    }

    return requirementDesignService.generateRequirementTestCases({
      requirement,
      appType,
      integration_id: req.body.integration_id,
      user_id: req.user.id,
      max_cases: req.body.max_cases,
      authoring_mode: req.body.authoring_mode,
      status: req.body.status,
      additional_context: req.body.additional_context,
      external_links: req.body.external_links,
      images: req.body.images
    });
  });

  fastify.post("/requirements/:id/design-test-cases-preview", async (req) => {
    await fastify.authenticate(req);

    fastify.validate({
      app_type_id: { required: true, type: "string" },
      integration_id: { required: false, type: "string" },
      max_cases: { required: false, type: "number" },
      authoring_mode: { required: false, type: "string", enum: ["structured", "gherkin"] },
      additional_context: { required: false, type: "string" },
      external_links: { required: false, type: "array", items: "string" },
      images: { required: false, type: "array" }
    }, req.body);

    const requirement = await service.getRequirement(req.params.id);
    await projectService.getProject(requirement.project_id, req.user.id);

    const appType = await appTypeService.getAppType(req.body.app_type_id);

    if (appType.project_id !== requirement.project_id) {
      throw new Error("App type must belong to the same project as the requirement");
    }

    return requirementDesignService.previewRequirementTestCases({
      requirement,
      appType,
      integration_id: req.body.integration_id,
      user_id: req.user.id,
      max_cases: req.body.max_cases,
      authoring_mode: req.body.authoring_mode,
      additional_context: req.body.additional_context,
      external_links: req.body.external_links,
      images: req.body.images
    });
  });

  fastify.post("/requirements/:id/design-test-cases-accept", async (req) => {
    await fastify.authenticate(req);

    fastify.validate({
      app_type_id: { required: true, type: "string" },
      status: { required: false, type: "string" },
      cases: { required: true, type: "array" }
    }, req.body);

    if (!req.body.cases.every((item) => item && typeof item === "object" && !Array.isArray(item))) {
      throw new Error("cases must contain test case objects");
    }

    const requirement = await service.getRequirement(req.params.id);
    await projectService.getProject(requirement.project_id, req.user.id);

    const appType = await appTypeService.getAppType(req.body.app_type_id);

    if (appType.project_id !== requirement.project_id) {
      throw new Error("App type must belong to the same project as the requirement");
    }

    return requirementDesignService.acceptRequirementTestCases({
      requirement,
      appType,
      status: req.body.status,
      cases: req.body.cases,
      created_by: req.user.id
    });
  });

  fastify.delete("/requirements/:id", async (req) => {
    await fastify.authenticate(req);
    const requirement = await service.getRequirement(req.params.id);
    await ensureRequirementPermission(fastify, req, requirement, "requirement.delete");
    return service.deleteRequirement(req.params.id);
  });
};
