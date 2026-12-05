const { Readable } = require('node:stream');
const activity = require('../services/automationAgentActivity.service');
const transactions = require('@hellotest/platform/backend/services/workspaceTransaction.service');
const applications = require('@hellotest/platform/backend/public/applicationAccess');
const projects = require('@hellotest/platform/backend/public/projectAccess');
const { activityCursor, streamAutomationActivity } = require("../lib/build/automationActivityStream");

const codegenPermissions = ['testcase.view', 'automation.build', 'automation.code.view', 'step.manage'];

module.exports = async function automationActivityRoutes(fastify) {
  const codegenPlan = async req => {
    await fastify.authenticate(req);
    const service = require('../services/automationCodegenImport.service');
    const testCase = await service.loadCase(req.params.id);
    if (!testCase) throw Object.assign(new Error('Automation plan not found.'), { statusCode: 404 });
    await projects.getProject(testCase.project_id, req.user.id);
    for (const code of codegenPermissions) {
      await fastify.requirePermission(code, { projectId: testCase.project_id })(req);
    }
    return { service, testCase };
  };
  fastify.post('/test-cases/:id/automation/codegen/preview', { bodyLimit: 512 * 1024 }, async (req, reply) => {
    const { service, testCase } = await codegenPlan(req);
    fastify.validate({ source: { required: true, type: 'string' } }, req.body || {});
    return reply.header('Cache-Control', 'private, no-store').send(await service.preview(testCase, req.body.source));
  });
  fastify.post('/test-cases/:id/automation/codegen/import', { bodyLimit: 512 * 1024 }, async (req, reply) => {
    const { service, testCase } = await codegenPlan(req);
    fastify.validate({
      source: { required: true, type: 'string' },
      preview_key: { required: true, type: 'string' }
    }, req.body || {});
    return reply.code(201).send(await service.append(testCase, req.body.source, req.body.preview_key));
  });
  fastify.post('/automation/codegen/preview', { bodyLimit: 512 * 1024 }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    await fastify.authenticate(req);
    fastify.validate({
      app_type_id: { required: true, type: 'string', minLength: 1, maxLength: 255 },
      automation_case_type: { required: true, type: 'string', enum: ['web', 'unified'] },
      source: { required: true, type: 'string' }
    }, req.body || {});
    const app = await applications.getAppType(req.body.app_type_id);
    const projectId = app.project_id;
    await projects.getProject(projectId, req.user.id);
    for (const code of ['testcase.create', ...codegenPermissions]) {
      await fastify.requirePermission(code, { projectId })(req);
    }
    return require('../services/automationCodegenImport.service').compileForPlan(req.body.source);
  });
  fastify.get('/automation/build-scorecard', async (req, reply) => {
    await fastify.authenticate(req);
    const { project_id: projectId } = req.query || {};
    fastify.validate({ project_id: { required: true, type: 'string' } }, req.query || {});
    await projects.getProject(projectId, req.user.id);
    for (const code of ['automation.view', 'automation.build']) await fastify.requirePermission(code, { projectId })(req);
    const { getOptionalEvidenceAccess } = require('@hellotest/platform/backend/services/optionalEvidenceAccess.service');
    const access = await getOptionalEvidenceAccess(req.user, projectId, ['environment.view']);
    return reply.header('Cache-Control', 'private, no-store').send(await require('../services/automationBuildScorecard.service').load({
      projectId, canViewEnvironments: access['environment.view'] === true
    }));
  });
  fastify.post('/automation/browser-preflight', async (req, reply) => {
    await fastify.authenticate(req);
    const input = req.body || {};
    fastify.validate({
      case_id: { required: true, type: 'string' },
      start_url: { required: true, type: 'string' },
      test_environment_id: { required: false, type: 'string' },
      test_configuration_id: { required: false, type: 'string' },
      test_data_set_id: { required: false, type: 'string' },
      test_suite_id: { required: false, type: 'string' },
      integration_id: { required: false, type: 'string' }
    }, req.body || {});
    const controller = new AbortController();
    const close = () => { if (!reply.raw.writableEnded) controller.abort(); };
    reply.raw.once('close', close);
    try {
      return await require('../services/aiAutomationBuilder.service').preflightAutomationBrowser({
        caseId: input.case_id, startUrl: input.start_url, environmentId: input.test_environment_id,
        configurationId: input.test_configuration_id, dataSetId: input.test_data_set_id, suiteId: input.test_suite_id,
        integrationId: input.integration_id, checkModel: true, user: req.user, signal: controller.signal
      });
    } finally { reply.raw.off('close', close); }
  });
  fastify.get('/test-cases/:id/automation/authoring-state', async req => {
    await fastify.authenticate(req);
    const testCase = await require('@hellotest/platform/backend/src/db').prepare('SELECT tc.id,tc.app_type_id,app.project_id FROM test_cases tc JOIN app_types app ON app.id=tc.app_type_id WHERE tc.id=?').get(req.params.id);
    if (!testCase) throw Object.assign(new Error('Test case not found.'), { statusCode: 404 });
    await projects.getProject(testCase.project_id, req.user.id);
    for (const code of ['testcase.view', 'automation.view']) await fastify.requirePermission(code, { projectId: testCase.project_id })(req);
    return require('../services/automationAuthoringAdmission.service').state({ testCase });
  });
  fastify.get('/test-cases/automation/jobs/:transactionId/events', async (req, reply) => {
    await fastify.authenticate(req);
    const originalUser = req.user.id;
    const notFound = () => Object.assign(new Error('Automation build not found.'), { statusCode: 404 });
    const query = req.query?.after, header = req.headers['last-event-id'];
    if (query != null && header != null && String(query) !== String(header)) throw Object.assign(new Error('Activity cursors must match.'), { statusCode: 400 });
    const cursor = activityCursor(query ?? header ?? 0);
    const read = async (offset, refreshCredentials = true) => {
      if (refreshCredentials) {
        // A streaming request outlives the auth decorator's ordinary request cache.
        req.user = null;
        req.apiKey = null;
        req.authMethod = null;
        await fastify.authenticate(req);
        if (req.user.id !== originalUser) throw Object.assign(new Error('Automation activity credentials changed.'), { statusCode: 401 });
      }
      const transaction = await transactions.getTransaction(req.params.transactionId).catch(error => {
        if (error.message === 'Workspace transaction not found') throw notFound();
        throw error;
      });
      if (transaction.category !== 'automation_build' || !transaction.project_id) throw notFound();
      await projects.getProject(transaction.project_id, req.user.id).catch(error => {
        if (['Project not found', 'Access denied: You are not a member of this project'].includes(error.message)) throw notFound();
        throw error;
      });
      for (const code of ['automation.build', 'automation.view', 'automation.code.view', 'automation.ai']) await fastify.requirePermission(code, { projectId: transaction.project_id })(req);
      return activity.activity(transaction, { events_offset: offset, events_limit: 200 });
    };
    const initial = await read(cursor, false), controller = new AbortController();
    const close = () => controller.abort();
    reply.raw.once('close', close);
    async function* events() {
      try { yield* streamAutomationActivity({ read, initial, cursor, signal: controller.signal }); }
      finally { reply.raw.off('close', close); controller.abort(); }
    }
    return reply.header('Cache-Control', 'private, no-store, no-transform').header('X-Accel-Buffering', 'no')
      .type('text/event-stream; charset=utf-8').send(Readable.from(events()));
  });
};
