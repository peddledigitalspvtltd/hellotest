const { resolveAutomationCaseType } = require('@hellotest/platform/backend/src/utils/automationCaseType');
const db = require('@hellotest/platform/backend/src/db');
const { createToken } = require('@hellotest/platform/backend/src/utils/token');
const tasks = require('./artifactTasks');
const { fail } = require('./connections');
const { normalizeDataOptions } = require('@hellotest/platform/backend/src/utils/scopedTestData');
const { manualCaseSource } = require('./automationNodeInputs');
const { incompleteAutomation, needsExecutionReview, pendingVerificationReason } = require('./automationResult');
const securityGate = require('./qe/security');
const { canonicalConnectedSprintNodes } = require('./sprintWorkflowMigration');
const { pinnedGenerationOptions, sprintJourneyWorkflow } = require('./generationNodeOptions');

const manualAcceptanceSlot = (nodeId, path, sourceId) => `manual-case:${tasks.fingerprint([nodeId,path || [],sourceId])}`;
const manualAcceptanceDigest = (source, automation, appTypeId) => tasks.fingerprint({source,automation,app_type_id:appTypeId});

async function projectManualAutomationSaves(run, nodes, user) {
  if (!['completed', 'needs_review'].includes(run.status) || run.execution_mode !== 'review' || !run.app_type_id) return;
  const manualNodeIds = new Set((run.workflow_snapshot?.nodes || []).filter(node => manualCaseSource(node.data)).map(node => node.id));
  const candidates = new Map();
  for (const [index, node] of nodes.entries()) {
    if (!manualNodeIds.has(node.node_id)) continue;
    const raw = run.node_results[index];
    const iterations = Array.isArray(node.iterations) ? node.iterations : [];
    const snapshots = [[node, raw], ...iterations.map((item, position) => [item, raw.iterations[position]])];
    for (const [snapshot, original] of snapshots) {
      const {manual_case:source,automation} = (original?.execution_context || original?.output)?.data || {};
      if (snapshot?.status !== 'completed' || !snapshot.output?.data?.manual_case || !source?.id || !source.source_fingerprint
          || automation?.validation?.status !== 'passed') continue;
      const path = snapshot.iteration_path || (snapshot === node ? iterations.at(-1)?.iteration_path : undefined);
      const slot = manualAcceptanceSlot(node.node_id, path, source.id);
      if (!candidates.has(slot)) candidates.set(slot, []);
      candidates.get(slot).push({nodeId:node.node_id, source, automation, data:snapshot.output.data});
    }
  }
  if (!candidates.size) return;
  const access = await require('@hellotest/platform/backend/services/optionalEvidenceAccess.service')
    .getOptionalEvidenceAccess(user, run.project_id, ['testcase.view']);
  if (access['testcase.view'] !== true) return;
  const rows = await db.prepare(`SELECT accepted.node_id, accepted.story_id, accepted.request_hash, accepted.receipt
    FROM workflow_draft_acceptances accepted JOIN test_cases saved
      ON saved.id = accepted.receipt->>'id' AND saved.app_type_id = ? AND saved.automated = 'yes'
    JOIN app_types app ON app.id = saved.app_type_id AND app.project_id = accepted.project_id
    WHERE accepted.run_id = ? AND accepted.project_id = ? AND accepted.kind = 'automation' AND accepted.case_index = 0
      AND accepted.story_id IN (SELECT jsonb_array_elements_text(?::jsonb))`)
    .all(run.app_type_id, run.id, run.project_id, [...candidates.keys()]);
  for (const row of rows) for (const candidate of candidates.get(row.story_id) || []) {
    if (row.node_id === candidate.nodeId && row.receipt?.saved === true && row.receipt.manual_test_case_id === candidate.source.id
        && row.request_hash === manualAcceptanceDigest(candidate.source, candidate.automation, run.app_type_id)) {
      candidate.data.saved_automation_case_id = row.receipt.id;
    }
  }
}

function automationDataSetIds(automated) {
  const sources = [automated?.test_data_set_ids ?? [], automated?.draft?.test_data_set_ids ?? []];
  if (automated?.execution_context?.test_data_set_id) sources.push([automated.execution_context.test_data_set_id]);
  if (sources.some(source => !Array.isArray(source))) throw fail('The recorded automation has invalid Test Data Set references. Rebuild this draft before acceptance.', 409);
  const ids = [...new Set(sources.flat())];
  if (ids.length > 1) throw fail('The recorded automation has conflicting Test Data Set references. Rebuild this draft before acceptance.', 409);
  return ids;
}

async function dataOptionsForDraft({ run, user, draft, automated }) {
  const options = { ...(draft.test_data_options || {}), ...(automated?.test_data_options || {}) };
  const environmentIds = [...new Set([options.test_environment_id, automated?.test_environment_id, automated?.execution_context?.test_environment_id].filter(id => id != null))];
  if (environmentIds.length > 1) throw fail('The recorded automation has conflicting Test Environment references. Rebuild this draft before acceptance.', 409);
  if (environmentIds.length) options.test_environment_id = environmentIds[0];
  const hasOptions = Object.values(options).some(value => value != null && (!Array.isArray(value) || value.length > 0));
  if (hasOptions || automationDataSetIds(automated ?? draft).length) await tasks.access(user, run.project_id, ['data.view']);
  if (!hasOptions) return undefined;
  const normalized = normalizeDataOptions(options);
  if (normalized.test_environment_id) await require('./automationNodeInputs').selectedEnvironment({ run, node: { data: { testEnvironmentId: normalized.test_environment_id } }, user, access: tasks.access });
  return normalized;
}

async function acceptManualCaseAutomation({run,nodeId,node,path,definition,user}) {
  const {manual_case:source,automation} = (node.execution_context || node.output)?.data || {};
  if (node.output?.artifact_task !== 'automation-engineer' || node.output.generation_mode !== 'native'
    || !source?.id || !source.source_fingerprint || automation?.validation?.status !== 'passed'
    || !Array.isArray(automation.steps) || !automation.steps.length) {
    throw fail('Choose a completed script that passed the native automation checks.', 409);
  }
  await tasks.access(user,run.project_id,['agentic_workflow.view','testcase.view','testcase.create','automation.view','automation.build','automation.code.view']);
  const mobile = require('@hellotest/platform/backend/src/utils/mobileFeature');
  if (mobile.containsMobileStepPayload(automation.steps)) await tasks.access(user,run.project_id,['mobile.manage']);
  // The receipt slot is namespaced independently from Sprint Story IDs.
  const slot = manualAcceptanceSlot(nodeId,path,source.id);
  const key = `workflow-draft:${run.id}:${slot}:automation`;
  const digest = manualAcceptanceDigest(source,automation,run.app_type_id);
  return db.transaction(async () => {
    await db.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get(key);
    const previous = await db.prepare("SELECT request_hash,receipt FROM workflow_draft_acceptances WHERE run_id=? AND story_id=? AND case_index=0 AND kind='automation' AND project_id=?")
      .get(run.id,slot,run.project_id);
    if (previous) {
      if (previous.request_hash !== digest) throw fail('This workflow draft changed after its Library save.',409);
      return {...previous.receipt,reused:true};
    }
    const locked=await db.prepare('SELECT id FROM test_cases WHERE id=? AND app_type_id=? FOR UPDATE').get(source.id,run.app_type_id);
    if (!locked) throw fail('The source manual Test Case is no longer in this application.',409);
    await db.prepare('SELECT id FROM test_steps WHERE test_case_id=? ORDER BY id FOR SHARE').all(source.id);
    const current=await require('./manualAutomationTask').loadSource({run,node:definition,user,access:tasks.access,automationSteps:tasks.automationSteps});
    if (current.source.id !== source.id || current.source.revision !== source.revision || tasks.fingerprint(current.draft) !== source.source_fingerprint) {
      throw fail('The manual Test Case changed after generation. Build from its current revision before saving the script.',409);
    }
    const draft=automation.draft || {};
    const dataOptions=await dataOptionsForDraft({run,user,draft,automated:automation});
    const saved=await require('@hellotest/testing/backend/services/testCase.service').createTestCase({
      app_type_id:run.app_type_id,title:current.draft.title,description:current.draft.description,
      status:'draft',authoring_mode:current.draft.authoring_mode,gherkin_document:current.draft.gherkin_document,
      automated:'yes',automation_status:'incomplete',automation_case_type:resolveAutomationCaseType(automation,{steps:automation.steps}),
      automation_start_url:automation.automation_start_url || undefined,manual_test_case_ids:[source.id],steps:automation.steps,
      parameter_values:automation.parameter_values || {},test_data_set_ids:automationDataSetIds(automation),
      ...(current.draft.execution_hooks?.length ? {execution_hooks:current.draft.execution_hooks} : {}),
      ...(dataOptions ? {test_data_options:dataOptions} : {}),source_idempotency_key:key,
      ai_generation_source:'interactive',ai_generation_review_status:'pending',review_status:'pending',
      reviewer_id:user.id,author_id:user.id,created_by:user.id,updated_by:user.id
    });
    if (!saved?.id) throw fail('The Test Case service did not return its saved identity.',502);
    const receipt={id:saved.id,manual_test_case_id:source.id,title:current.draft.title,kind:'automation',saved:true,
      requires_review:true,review_status:'pending',verification_status:'unverified',requires_test_run:true};
    await db.prepare("INSERT INTO workflow_draft_acceptances(run_id,node_id,story_id,case_index,kind,project_id,actor_id,request_hash,receipt) VALUES(?,?,?,0,'automation',?,?,?,?)")
      .run(run.id,nodeId,slot,run.project_id,user.id,digest,receipt);
    return receipt;
  })();
}

async function accept(app, req, run) {
  if (req.apiKey) throw fail('Use your signed-in session to accept workflow drafts.', 403);
  if (!['completed', 'needs_review'].includes(run.status) || run.execution_mode !== 'review') throw fail('Wait for a completed native workflow before accepting its drafts.', 409);
  const { node_id: nodeId, story_index: storyIndex, case_index: caseIndex, kind = 'manual' } = req.body || {};
  if (!['manual', 'automation'].includes(kind) || !Number.isInteger(storyIndex) || storyIndex < 0 || !Number.isInteger(caseIndex) || caseIndex < 0) throw fail('Choose a recorded Story, Test Case and draft kind.');
  let node = run.node_results.find(row => row.node_id === nodeId && row.node_type === 'artifactTask');
  const path = req.body?.iteration_path;
  if (path !== undefined) {
    if (!Array.isArray(path) || !path.length || path.length > 8 || path.length % 2
      || path.some((part, index) => index % 2 === 0 ? typeof part !== 'string' || !part || part.length > 160 : !Number.isInteger(part) || part < 0 || part > 99)) throw fail('Choose a valid recorded loop iteration.');
    node = node?.iterations?.find(item => JSON.stringify(item.iteration_path) === JSON.stringify(path));
  }
  if (node?.status !== 'completed') throw fail('Choose a completed native task or loop iteration.', 409);
  const definition=run.workflow_snapshot?.nodes?.find(item=>item.id===nodeId);
  if (manualCaseSource(definition?.data)) {
    if (kind !== 'automation' || storyIndex !== 0 || caseIndex !== 0) throw fail('Choose the recorded manual-case automation draft.',422);
    return acceptManualCaseAutomation({run,nodeId,node,path:path || node.iteration_path || node.iterations?.at(-1)?.iteration_path,definition,user:req.user});
  }
  const packet = (node?.execution_context || node?.output)?.data?.[storyIndex];
  const draft = packet?.cases?.[caseIndex];
  if (!draft || !packet.case_assurance?.[caseIndex] || packet.case_assurance[caseIndex].verification?.status !== 'passed' || packet.case_assurance[caseIndex].case_fingerprint !== tasks.fingerprint(draft)) throw fail('Choose a recorded, assessed Test Case draft.', 409);
  if (!packet.story_revision || !Array.isArray(draft.requirement_ids) || draft.requirement_ids.length !== 1 || draft.requirement_ids[0] !== packet.story_id) throw fail('The recorded draft is missing its selected Story revision or traceability. Run the native workflow again.', 409);
  await tasks.access(req.user, run.project_id, ['agentic_workflow.view', 'testcase.create']);
  if (kind === 'automation') await tasks.access(req.user, run.project_id, ['automation.view', 'automation.code.view', 'automation.build']);
  const automated = packet.automation?.[caseIndex] || packet.automation_by_case?.[draft.client_id];
  if (kind === 'automation' && (!automated || automated.case_fingerprint !== tasks.fingerprint(draft) || !Array.isArray(automated.steps) || !automated.steps.length || automated.validation?.status !== 'passed')) throw fail('The automation draft has not passed its native contract checks. Review its output before acceptance.', 409);
  const appType = await require('@hellotest/platform/backend/public/applicationAccess').getAppType(run.app_type_id);
  if (appType.project_id !== run.project_id) throw fail('The workflow application is unavailable in this project.', 403);
  const digest = tasks.fingerprint({ draft, automated: kind === 'automation' ? automated : null, app_type_id: run.app_type_id });
  return db.transaction(async () => {
    const key = `${run.id}:${packet.story_id}:${caseIndex}:${kind}`;
    await db.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))').get(`workflow-draft:${key}`);
    const previous = await db.prepare('SELECT request_hash,receipt FROM workflow_draft_acceptances WHERE run_id=? AND story_id=? AND case_index=? AND kind=? AND project_id=?').get(run.id, packet.story_id, caseIndex, kind, run.project_id);
    if (previous) {
      if (previous.request_hash !== digest) throw fail('This saved draft has changed. Open its library record to make further edits.', 409);
      return { ...previous.receipt, reused: true };
    }
    await db.prepare('SELECT id FROM requirements WHERE id=? AND project_id=? FOR SHARE').get(packet.story_id, run.project_id);
    const story = await tasks.loadStory(run, req.user, packet);
    // If the reviewed manual version was accepted first, keep the native
    // manual-to-automation relationship rather than creating an unrelated case.
    const manualReceipt = kind === 'automation' ? await db.prepare('SELECT request_hash,receipt FROM workflow_draft_acceptances WHERE run_id=? AND story_id=? AND case_index=? AND kind=? AND project_id=?').get(run.id, packet.story_id, caseIndex, 'manual', run.project_id) : null;
    const dataOptions = await dataOptionsForDraft({ run, user: req.user, draft, automated: kind === 'automation' ? automated : null });
    const payload = { app_type_id: run.app_type_id, title: draft.title, description: draft.description, priority: draft.priority, test_case_type: draft.test_case_type, status: 'draft', requirement_ids: [story.id], authoring_mode: draft.authoring_mode, gherkin_document: draft.gherkin_document, parameter_values: draft.parameter_values || {}, steps: draft.steps, ai_generation_source: 'interactive', ai_generation_review_status: 'pending', review_status: 'pending', reviewer_id: req.user.id,
      test_data_set_ids: automationDataSetIds(kind === 'automation' ? automated : draft),
      ...(dataOptions ? { test_data_options: dataOptions } : {}),
      ...(kind === 'automation' ? { automated: 'yes', automation_status: 'incomplete', automation_case_type: resolveAutomationCaseType(automated,{steps:automated.steps}), automation_start_url: automated.automation_start_url || automated.start_url || undefined, steps: automated.steps, parameter_values: automated.parameter_values || draft.parameter_values || {}, ...(manualReceipt?.receipt?.id ? { manual_test_case_ids: [manualReceipt.receipt.id] } : {}) } : {}) };
    const response = await app.inject({ method: 'POST', url: '/test-cases', headers: { authorization: `Bearer ${createToken(req.user)}` }, payload });
    let body; try { body = response.json(); } catch { throw fail('The Test Case service returned an invalid receipt.', 502); }
    if (response.statusCode >= 400) throw fail(body.publicMessage || body.error || body.message || 'The Test Case could not be accepted.', response.statusCode);
    if (typeof body.id !== 'string' || !body.id) throw fail('The Test Case service did not return its saved identity.', 502);
    const receipt = { id: body.id, story_id: story.id, title: draft.title, kind, saved: true, verification_status: kind === 'automation' ? 'unverified' : 'pending_review', requires_test_run: kind === 'automation' };
    await db.prepare('INSERT INTO workflow_draft_acceptances(run_id,node_id,story_id,case_index,kind,project_id,actor_id,request_hash,receipt) VALUES(?,?,?,?,?,?,?,?,?)').run(run.id, nodeId, story.id, caseIndex, kind, run.project_id, req.user.id, digest, receipt);
    return receipt;
  })();
}
const automaticPublication = run => require('./sprintPipeline').isAutomaticSprintPublication(run?.workflow_snapshot?.settings);
const publicationCancelled = () => Object.assign(new Error('Automatic Library publication stopped. Saved cases remain in the Library with review pending.'), {
  name: 'AbortError', code: 'WORKFLOW_CANCELLED', statusCode: 499, retryable: false, nonRetryable: true,
  publicMessage: 'Automatic Library publication stopped. Saved cases remain in the Library with review pending.'
});
const assertPublicationActive = signal => { if (signal?.aborted) throw publicationCancelled(); };

async function currentActor(user, run) {
  if (!user?.id || run.created_by !== user.id) throw fail('Automatic publication must use the original workflow actor.', 403);
  const actor = await db.prepare('SELECT id,status,is_workspace_admin FROM users WHERE id=?').get(user.id);
  if (!actor || actor.status !== 'active') throw fail('The workflow actor is no longer active.', 403);
  return { id: actor.id, role: actor.is_workspace_admin ? 'admin' : 'member' };
}

async function publishCase({ run, nodeId, packet, draft, caseIndex, kind, automated, pendingVerification, user, signal }) {
  assertPublicationActive(signal);
  const digest = tasks.fingerprint({ draft, automated: kind === 'automation' ? automated : null, app_type_id: run.app_type_id });
  return db.transaction(async () => {
    // A cancellation may arrive between generated cases or from another
    // worker. Hold the run only for this atomic case+receipt, then recheck for
    // the next case. Cancellation never waits for the complete Sprint batch.
    const current = await db.prepare('SELECT status FROM agentic_workflow_runs WHERE id=? FOR SHARE').get(run.id);
    assertPublicationActive(signal);
    if (current?.status === 'cancelled') throw publicationCancelled();
    if (!current || !['running', 'completed', 'needs_review'].includes(current.status)) throw fail('This workflow is no longer eligible to publish generated cases.', 409);
    const actor = await currentActor(user, run);
    await tasks.access(actor, run.project_id, ['agentic_workflow.view', 'testcase.create', 'requirement.view']);
    if (kind === 'automation') await tasks.access(actor, run.project_id, ['automation.view', 'automation.code.view', 'automation.build']);
    await require('@hellotest/platform/backend/public/projectAccess').getProject(run.project_id, actor.id);
    const appType = await require('@hellotest/platform/backend/public/applicationAccess').getAppType(run.app_type_id);
    if (appType.project_id !== run.project_id) throw fail('The workflow application is unavailable in this project.', 403);
    const { isMobileAppType, containsMobileStepPayload } = require('@hellotest/platform/backend/src/utils/mobileFeature');
    if (isMobileAppType(appType.type) || containsMobileStepPayload(kind === 'automation' ? automated.steps : draft.steps)) {
      await tasks.access(actor, run.project_id, ['mobile.manage']);
    }
    const key = `${run.id}:${packet.story_id}:${caseIndex}:${kind}`;
    await db.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get(`workflow-draft:${key}`);
    const previous = await db.prepare('SELECT request_hash,receipt FROM workflow_draft_acceptances WHERE run_id=? AND story_id=? AND case_index=? AND kind=? AND project_id=?')
      .get(run.id, packet.story_id, caseIndex, kind, run.project_id);
    if (previous) {
      if (previous.request_hash !== digest) throw fail('This published draft has changed. Its existing Library case was retained.', 409);
      return { ...previous.receipt, reused: true };
    }
    await db.prepare('SELECT id FROM requirements WHERE id=? AND project_id=? FOR SHARE').get(packet.story_id, run.project_id);
    const story = await tasks.loadStory(run, actor, packet);
    const manual = kind === 'automation' ? await db.prepare("SELECT receipt FROM workflow_draft_acceptances WHERE run_id=? AND story_id=? AND case_index=? AND kind='manual' AND project_id=?")
      .get(run.id, story.id, caseIndex, run.project_id) : null;
    if (kind === 'automation' && !manual?.receipt?.id) throw fail('Publish the generated manual case before its automation.', 409);
    const dataOptions = await dataOptionsForDraft({ run, user: actor, draft, automated: kind === 'automation' ? automated : null });
    // The Test Case service derives executable-plan readiness from the normalized
    // saved instructions. Review and execution evidence keep their own states.
    const useNativePlanReadiness = kind === 'automation' && canonicalConnectedSprintNodes(run.workflow_snapshot);
    // Automatic publication saves authored data for later review. It never
    // records a reviewer decision or claims the generated automation was run.
    const payload = { app_type_id: run.app_type_id, title: draft.title, description: draft.description,
      priority: draft.priority, test_case_type: draft.test_case_type, status: 'draft', requirement_ids: [story.id],
      authoring_mode: draft.authoring_mode, gherkin_document: draft.gherkin_document, parameter_values: draft.parameter_values || {},
      steps: draft.steps, ai_generation_source: 'interactive', ai_generation_review_status: 'pending',
      review_status: 'pending', reviewer_id: actor.id, author_id: actor.id, created_by: actor.id, updated_by: actor.id,
      test_data_set_ids: automationDataSetIds(kind === 'automation' ? automated : draft),
      source_idempotency_key: `workflow-draft:${key}`,
      ...(dataOptions ? { test_data_options: dataOptions } : {}),
      ...(kind === 'automation' ? { automated: 'yes', ...(useNativePlanReadiness ? {} : { automation_status: 'incomplete' }),
        automation_case_type: resolveAutomationCaseType(automated,{steps:automated.steps}),
        automation_start_url: automated.automation_start_url || automated.start_url || undefined,
        steps: automated.steps, parameter_values: automated.parameter_values || draft.parameter_values || {},
        manual_test_case_ids: [manual.receipt.id] } : {}) };
    assertPublicationActive(signal);
    const saved = await require('@hellotest/testing/backend/services/testCase.service').createTestCase(payload);
    if (typeof saved?.id !== 'string' || !saved.id) throw fail('The Test Case service did not return its saved identity.', 502);
    const receipt = { id: saved.id, story_id: story.id, case_index: caseIndex, client_id: draft.client_id,
      workflow_run_id: run.id, workflow_node_id: nodeId,
      title: draft.title, kind, saved: true, publication_mode: 'automatic', ai_generation_source: 'interactive',
      ai_generation_review_status: 'pending', review_status: 'pending', requires_review: true,
      verification_status: kind === 'automation' ? 'unverified' : 'pending_review',
      // A partial case has nothing to replay yet: it needs its remaining sections built first.
      requires_test_run: kind === 'automation' && pendingVerification !== 'partial_automation',
      ...(pendingVerification ? { build_verification_status: pendingVerification } : {}),
      ...(pendingVerification === 'partial_automation' ? { completed_sections: automated.completed_step_ids.length, total_sections: automated.steps.length } : {}) };
    await db.prepare('INSERT INTO workflow_draft_acceptances(run_id,node_id,story_id,case_index,kind,project_id,actor_id,request_hash,receipt) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(run.id, nodeId, story.id, caseIndex, kind, run.project_id, actor.id, digest, receipt);
    return receipt;
  })();
}

async function publishNodeArtifacts({ run, node, user, signal }) {
  if (!automaticPublication(run)) return null;
  assertPublicationActive(signal);
  // Reload the recorded checkpoint. Caller-provided output, policy or actor
  // fields cannot substitute for the immutable run and its native lineage.
  const stored = await db.prepare('SELECT * FROM agentic_workflow_runs WHERE id=?').get(run.id);
  if (!stored || !automaticPublication(stored) || stored.workflow_snapshot.execution_mode !== 'review'
    || !['running', 'completed', 'needs_review'].includes(stored.status)) throw fail('Automatic publication needs a recorded native Sprint workflow.', 409);
  const nodeId = node?.id || node?.node_id;
  const definition = stored.workflow_snapshot.nodes.find(item => item.id === nodeId);
  const result = stored.node_results.find(item => item.node_id === nodeId && item.node_type === 'artifactTask' && item.status === 'completed');
  const task = definition?.data?.artifactTask;
  if (definition?.data?.kind !== 'artifactTask' || !['test-case-generation', 'automation-engineer'].includes(task)
    || require('./automationNodeInputs').manualCaseSource(definition.data)) return null;
  if (!result || result.output?.artifact_task !== task || result.output.generation_mode !== 'native'
    || !['passed', 'needs_input', 'not_required'].includes(result.output.verification?.status)) throw fail('Publish only completed native artifact task output.', 409);
  const packets = (result.execution_context || result.output).data;
  if (!Array.isArray(packets) || packets.length > tasks.MAX_STORIES) throw fail('The native publication checkpoint is invalid.', 409);
  const receipts = [], seen = new Set();
  // Security governance: a case whose text, data or automation holds a real-looking credential or personal value is never
  // published, whichever node the workflow placed the gate in. Warnings are reported but do not stop a draft.
  const withheld = [], warned = [];
  const saveCompleteDraftsForVerification = sprintJourneyWorkflow(stored.workflow_snapshot);
  const maxCases = pinnedGenerationOptions(stored).maxCases;
  const summary = status => ({ mode: 'automatic', status, receipts,
    ...(withheld.length ? { withheld_by_security_gate: withheld } : {}), ...(warned.length ? { security_warnings: warned } : {}),
    manual_cases_saved: receipts.filter(item => item.kind === 'manual').length,
    automation_cases_saved: receipts.filter(item => item.kind === 'automation').length,
    requires_review: true, approved: false });
  try {
  for (const packet of packets) {
    if (!packet?.story_revision || seen.has(packet.story_id)) throw fail('Publish each revision-pinned Story once.', 409);
    seen.add(packet.story_id);
    if (task === 'test-case-generation' && packet.test_case_generation?.verification?.status === 'needs_input'
      && Array.isArray(packet.cases) && packet.cases.length === 0) continue;
    tasks._internals.assertDrafts(packet.cases, packet.story_id, maxCases);
    if (packet.test_case_generation?.verification?.status !== 'passed'
      || tasks.fingerprint(packet.test_case_generation.cases) !== tasks.fingerprint(packet.cases)) throw fail('The generated cases changed after native validation.', 409);
    for (const [caseIndex, draft] of packet.cases.entries()) {
      const automated = packet.automation?.[caseIndex] || packet.automation_by_case?.[draft.client_id];
      let pendingVerification;
      if (task === 'automation-engineer') {
        if (automated == null) continue;
        // A build that stopped part-way still did real work. Its completed sections are saved with their code and the pending
        // ones without, as an incomplete automation case, instead of being dropped with the section that could not continue.
        const partial = saveCompleteDraftsForVerification && automated.completion_status === 'partial'
          && Array.isArray(automated.completed_step_ids) && automated.completed_step_ids.length > 0 && automated.completed_step_ids.length < (automated.steps || []).length;
        if (incompleteAutomation(automated) && !partial) continue;
        const assessed = packet.case_assurance?.[caseIndex];
        if (assessed?.verification?.status !== 'passed' || assessed.case_fingerprint !== tasks.fingerprint(draft)
          || (definition.data.readinessPolicy === 'require-ready' && assessed.assurance_review?.automation_readiness?.status !== 'ready')
          || automated.case_fingerprint !== tasks.fingerprint(draft) || (!partial && automated.validation?.status !== 'passed')
          || !['unverified','verified'].includes(automated.verification_status) || !Array.isArray(automated.steps) || !automated.steps.length) {
          throw fail('Automatic automation publication requires an assessed and validated native draft.', 409);
        }
        if (partial) pendingVerification = 'partial_automation';
        else if (needsExecutionReview(automated)) {
          pendingVerification = saveCompleteDraftsForVerification && pendingVerificationReason(automated);
          if (!pendingVerification) continue;
        }
      }
      const gate = securityGate.publicationGate({ packet, draft, automated, caseIndex, kind: task === 'test-case-generation' ? 'manual' : 'automation' });
      if (!gate.publish) { withheld.push(gate.withheld); continue; }
      if (gate.warning) warned.push(gate.warning);
      receipts.push(await publishCase({ run: stored, nodeId, packet, draft, caseIndex,
        kind: task === 'test-case-generation' ? 'manual' : 'automation', automated, pendingVerification, user, signal }));
    }
  }
  } catch (error) {
    error.library_publication = summary(receipts.length ? 'partial' : error.transactionOutcomeUnknown ? 'unknown' : 'failed');
    if (error.transactionOutcomeUnknown) {
      Object.assign(error, { code: 'AGENT_LIBRARY_PUBLICATION_OUTCOME_UNKNOWN', outcome_unknown: true,
        retryable: false, nonRetryable: true,
        publicMessage: 'The Library publication acknowledgement was lost. Check the recorded case and receipt before retrying; the write may have completed.' });
    }
    error.publicMessage ||= receipts.length
      ? 'Library publication stopped. The recorded saved cases remain in the Library with review pending.'
      : 'Generated cases could not be saved to the Library. Review the publication error before retrying.';
    error.code ||= 'WORKFLOW_PUBLICATION_FAILED';
    throw error;
  }
  return summary(receipts.length ? 'saved' : 'skipped');
}
module.exports = { accept, projectManualAutomationSaves, publishNodeArtifacts, isAutomaticPublication: automaticPublication };
