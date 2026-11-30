const { aiInstructionBlock } = require('@hellotest/platform/backend/src/utils/aiInstructionBlocks');
const { randomUUID, createHash } = require('node:crypto');
const db = require('@hellotest/platform/backend/src/db');
const objectStorage = require('@hellotest/platform/backend/src/services/objectStorage.service');
const projectService = require('@hellotest/platform/backend/public/projectAccess');
const permissionService = require('@hellotest/platform/backend/services/permission.service');
const { AGENTS, LIMITS, FINDING_KEYS, error } = require('./catalog');
const compiler = require('./compiler');
const agentRegistry = require('./agentRegistry.service');
const assistant = require('../services/agenticAssistant.service');
const repositorySource = require('./repositorySource');
const executionConfiguration = require('@hellotest/platform/backend/src/utils/aiExecutionConfiguration');

const active = new Map();
let accepting = true;
const hash = value => createHash('sha256').update(value).digest('hex');
const cleanText = (value, max = 240) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const SUMMARY_COLUMNS = 'id, project_id, app_type_id, agent_type, status, source, progress, stages, summary, warnings, error, published, cached_from, created_by, created_at, started_at, completed_at, updated_at';
const toPublic = row => {
  if (!row) throw error('Agent run not found.', 404);
  const { input, input_hash, compiler_version, request_key, lease_token, heartbeat_at, ...visible } = row;
  if (visible.result) visible.result = {
    ...visible.result,
    artifacts: (visible.result.artifacts || []).map(({ content, ...artifact }) => ({
      ...artifact, size_bytes: typeof content === 'string' ? Buffer.byteLength(content, 'utf8') : 0
    }))
  };
  return visible;
};
async function requireScope(projectId, appTypeId, user, permission = 'agentic_workflow.view') {
  if (!cleanText(projectId)) throw error('Select a project for this agent.');
  await projectService.getProject(projectId, user.id);
  if (!await permissionService.hasPermission(user, permission, projectId)) throw error(`Permission required: ${permission}`, 403);
  if (appTypeId) {
    const app = await db.prepare('SELECT id, project_id FROM app_types WHERE id = ?').get(appTypeId);
    if (!app || app.project_id !== projectId) throw error('The application must belong to this project.', 403);
  }
}
async function getRun(id, user, permission = 'agentic_workflow.view') {
  const row = await db.prepare('SELECT * FROM repository_agent_runs WHERE id = ?').get(id);
  if (!row) throw error('Agent run not found.', 404);
  await requireScope(row.project_id, row.app_type_id, user, permission);
  return toPublic(row);
}
async function getArtifact(id, name, user) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}$/.test(name)) throw error('Agent artifact not found.', 404);
  const row = await db.prepare("SELECT project_id, app_type_id, status, result->'artifacts' AS artifacts FROM repository_agent_runs WHERE id = ?").get(id);
  if (!row) throw error('Agent run not found.', 404);
  await requireScope(row.project_id, row.app_type_id, user);
  const artifact = row.artifacts?.find(item => item.name === name);
  if (!artifact || !['completed', 'partial'].includes(row.status)) throw error('Agent artifact not found.', 404);
  return { project_id: row.project_id, artifact };
}
async function listRuns({ project_id, app_type_id, agent_type, status, page = 1 }, user) {
  await requireScope(project_id, app_type_id, user);
  if (agent_type && !AGENTS.some(agent => agent.id === agent_type)) throw error('Choose a supported repository agent.');
  if (status && !['queued', 'running', 'completed', 'partial', 'failed', 'cancelled'].includes(status)) throw error('Choose a supported analysis status.');
  const currentPage = Math.max(1, Math.min(10000, Number.parseInt(page, 10) || 1));
  let filter = app_type_id ? 'project_id = ? AND app_type_id = ?' : 'project_id = ?';
  const params = app_type_id ? [project_id, app_type_id] : [project_id];
  if (agent_type) { filter += ' AND agent_type = ?'; params.push(agent_type); }
  if (status) { filter += ' AND status = ?'; params.push(status); }
  const [items, count] = await Promise.all([
    db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM repository_agent_runs WHERE ${filter} ORDER BY created_at DESC, id DESC LIMIT 20 OFFSET ?`).all(...params, (currentPage - 1) * 20),
    db.prepare(`SELECT count(*)::integer AS total FROM repository_agent_runs WHERE ${filter}`).get(...params)
  ]);
  return { items, total: count.total, has_more: currentPage * 20 < count.total };
}
async function createRun(input, user, { file, requestKey, workflowTrace } = {}) {
  // Capture the trusted host scope, never a request-body configuration claim.
  // The queued worker runs after this AsyncLocalStorage context has ended.
  const executionScope = executionConfiguration.current();
  const projectId = cleanText(input.project_id), appTypeId = cleanText(input.app_type_id) || null;
  const agentType = input.agent_type;
  if (!AGENTS.some(agent => agent.id === agentType)) throw error('Choose a supported repository agent.');
  await requireScope(projectId, appTypeId, user, 'agentic_workflow.run');
  const selection = require("../services/qualityAgentContracts").contextSelection({...input,context_scopes:input.context_scopes || require("@hellotest/contracts/agents/contextPolicies.json")[agentType].scopes});
  const reviewFocus = cleanText(input.goal,2000);
  if(input.llm_integration_id && !await permissionService.hasPermission(user,'integration.view',projectId))throw error('Model selection requires integration access.',403);
  const runtime = await compiler.runtimeStatus();
  if (!runtime.available) throw error(runtime.detail, 503);
  const model = await agentRegistry.resolveModel(projectId, user.id, input.llm_integration_id || undefined, `ai.agentic.repository.${agentType}`);
  const version = await compiler.compilerVersion();
  let source, inputHash;
  if (file) {
    const streamed = Boolean(file.archivePath && Number.isSafeInteger(file.size) && typeof file.digest === 'string');
    const bytes = streamed ? file.size : file.buffer?.length;
    if ((!streamed && !Buffer.isBuffer(file.buffer)) || !bytes || bytes > LIMITS.max_archive_bytes || file.truncated) throw error('The source ZIP exceeds the configured repository storage quota or was interrupted.', 413);
    if (!/\.zip$/i.test(file.filename || '') || (!streamed && (bytes < 4 || file.buffer.readUInt16LE(0) !== 0x4b50))) throw error('Upload a valid ZIP source archive.');
    source = { type: 'zip', name: cleanText(String(file.filename).split(/[\\/]/).pop()).replace(/[\x00-\x1f\x7f]/g, '') || 'source.zip', size_bytes: bytes };
    inputHash = streamed ? file.digest : hash(file.buffer);
  } else {
    source = repositorySource.normalizeGithubSource(input.source);
    if (source.integration_id && !await permissionService.hasPermission(user, 'integration.view', projectId)) throw error('Integration access is required to use a saved GitHub connection.', 403);
  }
  const requestHash = hash(JSON.stringify([agentType, appTypeId, source, inputHash, model?.id || null, selection, reviewFocus, executionScope || null]));
  const key = cleanText(requestKey, 160) || null;
  if (requestKey && key !== requestKey) throw error('The request identifier must be between 1 and 160 characters.');
  const id = randomUUID();
  let uploaded, inserted = false;
  try {
    const run = await db.transaction(async () => {
      await db.query('SELECT pg_advisory_xact_lock(hashtext(?))', [`repository-agent-create:${projectId}:${user.id}`]);
      if (key) {
        const existing = await db.prepare('SELECT * FROM repository_agent_runs WHERE project_id = ? AND created_by = ? AND request_key = ?').get(projectId, user.id, key);
        if (existing) {
          if (existing.input.request_hash !== requestHash) throw error('This request identifier was used for different agent settings.', 409);
          return toPublic(existing);
        }
      }
      const busy = await db.prepare("SELECT count(*)::integer AS total FROM repository_agent_runs WHERE project_id = ? AND created_by = ? AND status IN ('queued','running')").get(projectId, user.id);
      if (busy.total >= 3) throw error('Three of your repository analyses are already queued or running. Wait for one to finish or cancel it.', 429);
      const payload = { ...selection, agent_descriptor:require('./agentDescriptors.service').repository(agentType), goal: reviewFocus, request_hash: requestHash, source, llm_integration_id: model?.id || null };
      if (executionScope) payload.execution_configuration = structuredClone(executionScope);
      // Only the host workflow runtime supplies these options. Request-body
      // fields cannot attribute an unrelated repository job to a workflow node.
      if (workflowTrace && [workflowTrace.run_id, workflowTrace.node_id].every(value => typeof value === 'string' && value.length > 0 && value.length <= 255)) {
        payload.workflow_trace = { run_id: workflowTrace.run_id, node_id: workflowTrace.node_id };
      }
      if (file) {
        const objectName = `repository-agents/${projectId}/${id}/source.zip`;
        const stored = await objectStorage.putObject({ objectName, stream: file.archivePath ? require('node:fs').createReadStream(file.archivePath) : file.buffer, mimeType: 'application/zip' });
        uploaded = { bucket: stored.bucket, objectName };
        payload.archive = uploaded;
      }
      const safeSource = { ...source, ...(source.type === 'github' ? { uses_saved_connection: Boolean(source.integration_id) } : {}) }; delete safeSource.integration_id;
      await db.prepare(`INSERT INTO repository_agent_runs (id, project_id, app_type_id, agent_type, source, input, input_hash, compiler_version, request_key, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, projectId, appTypeId, agentType, safeSource, payload, inputHash || null, version, key, user.id);
      inserted = true;
      return toPublic(await db.prepare('SELECT * FROM repository_agent_runs WHERE id = ?').get(id));
    })();
    // Persistent queue is also polled, so a restart between commit and this wakeup
    // cannot lose the task.
    void processQueuedRuns().catch(() => {});
    return run;
  } catch (failure) {
    if (uploaded && (!inserted || !failure.transactionOutcomeUnknown)) await objectStorage.removeObject(uploaded).catch(() => {});
    throw failure;
  }
}
async function cancelRun(id, user) {
  await getRun(id, user, 'agentic_workflow.run');
  await db.prepare(`UPDATE repository_agent_runs
    SET status = 'cancelled', error = NULL, completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP,
        stages = COALESCE((
          SELECT jsonb_agg(
            CASE WHEN stage->>'status' = 'running'
              THEN stage || jsonb_build_object('status', 'cancelled', 'detail', 'Stopped when the analysis was cancelled.')
              ELSE stage END
            ORDER BY position
          )
          FROM jsonb_array_elements(stages) WITH ORDINALITY AS snapshot(stage, position)
        ), '[]'::jsonb)
    WHERE id = ? AND status IN ('queued','running')`).run(id);
  active.get(id)?.abort();
  return getRun(id, user);
}
async function retryRun(id, user) {
  await getRun(id, user, 'agentic_workflow.run');
  const existing = await db.prepare('SELECT * FROM repository_agent_runs WHERE id = ?').get(id);
  if (!['failed', 'cancelled'].includes(existing.status)) throw error('Only failed or cancelled analyses can be retried. Start a new analysis for a fresh repository revision.', 409);
  const requeue = (input, options) => existing.input.execution_configuration
    ? executionConfiguration.run(existing.input.execution_configuration, () => createRun(input, user, options)) : createRun(input, user, options);
  if (!existing.input.archive) return requeue({ ...existing.input, project_id: existing.project_id, app_type_id: existing.app_type_id, agent_type: existing.agent_type, llm_integration_id: existing.input.llm_integration_id, source: { ...existing.input.source, ref: existing.source.commit_sha || existing.input.source.ref } });
  const controller = new AbortController();
  let stagedRetry;
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const buffer = stagedRetry = await readArchive(existing.input.archive, controller.signal, true);
    return requeue({ ...existing.input, project_id: existing.project_id, app_type_id: existing.app_type_id, agent_type: existing.agent_type, llm_integration_id: existing.input.llm_integration_id }, { file: { ...buffer, filename: existing.source.name } });
  } finally { clearTimeout(timer); await stagedRetry?.dispose?.(); }
}
async function readArchive(location, signal, diskBacked = false) {
  if (signal.aborted) throw error('Analysis was cancelled.', 409);
  let cancelLookup;
  const lookup = objectStorage.getObject(location);
  // A late storage response must be closed even if its await was cancelled.
  lookup.then(stream => { if (signal.aborted) stream.destroy(); }, () => {});
  const cancelled = new Promise((_, reject) => {
    cancelLookup = () => reject(error('Source retrieval was cancelled.', 409));
    signal.addEventListener('abort', cancelLookup, { once: true });
    if (signal.aborted) cancelLookup();
  });
  let stream;
  try { stream = await Promise.race([lookup, cancelled]); }
  finally { signal.removeEventListener('abort', cancelLookup); }
  const abort = () => stream.destroy(error('Source retrieval was cancelled.', 409));
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  try {
    if (diskBacked) return await require("./archiveTransfer").spoolArchive(stream, { signal });
    const chunks = []; let bytes = 0;
    for await (const chunk of stream) {
      bytes += chunk.length;
      if (bytes > LIMITS.max_archive_bytes) { stream.destroy(); throw error('The source archive exceeds the configured storage quota.', 413); }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } finally { signal.removeEventListener('abort', abort); }
}
async function claimRun() {
  return db.transaction(async () => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext(?))', ['repository-agent-worker-slots']);
    await db.prepare("UPDATE repository_agent_runs SET status = 'failed', error = 'Analysis was interrupted. Retry to continue from the saved source.', completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE status = 'running' AND heartbeat_at < CURRENT_TIMESTAMP - INTERVAL '90 seconds'").run();
    const busy = await db.prepare("SELECT count(*)::integer AS total FROM repository_agent_runs WHERE status = 'running'").get();
    if (busy.total >= LIMITS.max_concurrent) return null;
    const row = await db.prepare("SELECT id FROM repository_agent_runs WHERE status = 'queued' ORDER BY created_at, id FOR UPDATE SKIP LOCKED LIMIT 1").get();
    if (!row) return null;
    return db.prepare("UPDATE repository_agent_runs SET status = 'running', progress = 5, lease_token = ?, heartbeat_at = CURRENT_TIMESTAMP, started_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ? RETURNING *").get(randomUUID(), row.id);
  })();
}
const workerUser = async id => {
  const row = await db.prepare('SELECT id, email, name, status, is_workspace_admin FROM users WHERE id = ?').get(id);
  if (!row || row.status !== 'active') throw error('The account that started this analysis is no longer active.', 403);
  return { ...row, role: row.is_workspace_admin ? 'admin' : 'member' };
};
async function performRun(run, controller) {
  const signal = controller.signal;
  let stagedArchive;
  let stageChain = Promise.resolve(), stages = [], heartbeatBusy = false;
  const heartbeat = setInterval(async () => {
    if (heartbeatBusy) return; heartbeatBusy = true;
    try {
      const update = await db.prepare("UPDATE repository_agent_runs SET heartbeat_at = CURRENT_TIMESTAMP WHERE id = ? AND lease_token = ? AND status = 'running'").run(run.id, run.lease_token);
      if (!update.changes) controller.abort();
    } catch { controller.abort(); }
    finally { heartbeatBusy = false; }
  }, 10_000);
  const deadline = setTimeout(() => controller.abort(), LIMITS.worker_timeout_ms + 75_000);
  const onStage = incoming => {
    if (signal.aborted || !incoming || typeof incoming.id !== 'string') return;
    const stage = { id: cleanText(incoming.id, 80), label: cleanText(incoming.label, 120), status: ['running','completed','passed','partial','failed','skipped'].includes(incoming.status) ? incoming.status : 'completed', detail: cleanText(incoming.detail, 500), duration_ms: Math.max(0, Number(incoming.duration_ms) || 0) };
    require('@hellotest/platform/agent-metrics').event('repository',{phase:stage.id,...stage,details:{duration_ms:stage.duration_ms}});
    stages = [...stages.filter(item => item.id !== stage.id), stage].slice(-40);
    const snapshot = [...stages];
    stageChain = stageChain.then(() => db.prepare("UPDATE repository_agent_runs SET stages = ?, progress = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND lease_token = ? AND status = 'running'").run(snapshot, Math.min(90, 10 + snapshot.length * 9), run.id, run.lease_token)).catch(() => controller.abort());
  };
  try {
    const user = await workerUser(run.created_by);
    await requireScope(run.project_id, run.app_type_id, user, 'agentic_workflow.run');
    const deployedVersion = await compiler.compilerVersion();
    if (run.compiler_version !== deployedVersion) {
      run.compiler_version = deployedVersion;
      await db.prepare("UPDATE repository_agent_runs SET compiler_version = ? WHERE id = ? AND lease_token = ? AND status = 'running'").run(deployedVersion, run.id, run.lease_token);
    }
    onStage({ id: 'source', label: 'Read repository source', status: 'running', detail: 'Loading a bounded source snapshot.' });
    let buffer, source = run.source;
    if (run.input.archive) { stagedArchive = await readArchive(run.input.archive, signal, true); buffer = stagedArchive; }
    else {
      if (run.input.source.integration_id && !await permissionService.hasPermission(user, 'integration.view', run.project_id)) throw error('GitHub integration access is no longer available.', 403);
      const download = await repositorySource.downloadGithubSource(run.input.source, { signal, projectId: run.project_id, user, diskBacked: true });
      stagedArchive = download.file; buffer = download.buffer; source = { ...download.source, uses_saved_connection: Boolean(run.input.source.integration_id) };
    }
    const fingerprint = stagedArchive?.digest || hash(buffer);
    await db.prepare("UPDATE repository_agent_runs SET source = ?, input_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND lease_token = ? AND status = 'running'").run(source, fingerprint, run.id, run.lease_token);
    onStage({ id: 'source', label: 'Read repository source', status: 'completed', detail: 'Repository snapshot loaded. Repository commands are never executed.' });
    const cached = await db.prepare("SELECT id, result, summary, warnings FROM repository_agent_runs WHERE project_id = ? AND app_type_id IS NOT DISTINCT FROM ? AND agent_type = ? AND input_hash = ? AND compiler_version = ? AND id <> ? AND status IN ('completed','partial') AND result IS NOT NULL ORDER BY completed_at DESC LIMIT 1").get(run.project_id, run.app_type_id, run.agent_type, fingerprint, run.compiler_version, run.id);
    const result = cached ? compiler.validateResult(structuredClone(cached.result), run.agent_type) : await compiler.compileArchive({ buffer: stagedArchive ? undefined : buffer, archivePath: stagedArchive?.archivePath, agentType: run.agent_type, signal, onStage });
    if (signal.aborted) throw error('Analysis was cancelled.', 409);
    await stageChain;
    const findings = result.findings[FINDING_KEYS[run.agent_type]];
    // Cached extraction must not inherit an old model assessment.
    delete result.llm_review;
    delete result.llm_reviews;
    result.stages = result.stages.filter(stage => stage.id !== 'model_review');
    result.warnings = result.warnings.filter(warning => !['MODEL_REVIEW_PARTIAL','MODEL_REVIEW_UNAVAILABLE'].includes(warning.code));
    result.summary = { ...result.summary, generation_mode: 'deterministic', model_review_session_id: null, model_reviewed_findings: 0,model_calls:0,model_max_calls:null };
    let reviewLimited = false;
    if (findings.length) {
    onStage({ id: 'model_review', label: 'LLM source review', status: 'running', detail: 'Reviewing extracted source evidence with the configured model.' });
    const batches = require('./reviewBatches').reviewBatches(findings);
    const reviews = []; let reviewedCount = 0;
    // The first assistant call narrows this ceiling to the saved run's
    // configured policy. Subsequent batches share all provider/repair calls.
    const modelBudget={used:0,max:8};
    // A finite model budget controls cost, independently of upload size. Every
    // omitted batch remains visible as unreviewed; source extraction is retained.
    const maxReviewBatches = Math.max(1, Math.min(100, Number.parseInt(process.env.REPOSITORY_MODEL_REVIEW_BATCHES,10) || 20));
    try {
    for (const [batchIndex,sample] of batches.entries()) {
    if (batchIndex >= maxReviewBatches || modelBudget.used>=modelBudget.max) break;
    if (signal.aborted) throw error('Analysis was cancelled.',409);
    const withConfiguration = work => run.input.execution_configuration ? executionConfiguration.run(run.input.execution_configuration, work)
      : require('../workflows/nodeAiConfiguration').runRequest(run.input, `ai.agentic.repository.${run.agent_type}`, work, {inherit:false});
    const review = await require('@hellotest/platform/backend/src/utils/llmTraceContext').run({
      run_id: run.input.workflow_trace?.run_id || null, node_id: run.input.workflow_trace?.node_id || null, session_id: null, agent_system:'repository'
    }, () => withConfiguration(() => assistant.respond({ user, project_id: run.project_id, app_type_id: run.app_type_id,
      agent_id: 'quality-evaluator', mode: 'agent', integration_id: run.input.llm_integration_id,
      agentPresentation: run.input.workflow_trace ? require('./agentInvocation').workflow : undefined,
      prompt: run.input.goal || aiInstructionBlock(`ai.agentic.repository.${run.agent_type}`, "repository.reviewRequest"),
      smart_context: run.input.smart_context, inputs: run.input.evidence_scope, context_scopes: run.input.context_scopes || [], workflow_policy: { configuration_key: `ai.agentic.repository.${run.agent_type}`, agent_name: AGENTS.find(item=>item.id===run.agent_type).name, custom_task: true, model_budget:modelBudget,skills: [], allowed_tools: run.input.context_scopes?.length ? ['project_evidence','knowledge_search'] : [], context_scopes: run.input.context_scopes || [], guardrails: '',
        connected_input: { source, findings: sample, total_findings: findings.length, included_findings: sample.length, coverage_complete: batches.length === 1, batch: batchIndex + 1, batch_count: batches.length, prior_batch_summaries: reviews.slice(-3).map(item => ({ batch: item.batch, summary: cleanText(item.executive_summary,600) })) } }, signal })));
    if (signal.aborted) throw error('Analysis was cancelled.', 409);
    if (review.provenance?.generation_mode !== 'llm') throw error('Source analysis requires a model-generated review.', 422);
    reviews.push({ session_id: review.transaction.id, batch: batchIndex + 1, finding_ids: sample.map(item => item.id), ...review.result, provenance: review.provenance });
    reviewedCount += sample.length;
    reviewLimited ||= sample.some(item => item.review_excerpt) || review.result.verification?.status === 'needs_input' || review.result.readiness?.status === 'insufficient_evidence';
    onStage({ id: 'model_review', label: 'LLM source review', status: 'running', detail: `Reviewed batch ${batchIndex + 1}/${batches.length} (${reviewedCount}/${findings.length} findings).` });
    }
    result.llm_reviews = reviews;
    result.llm_review = reviews[0];
    reviewLimited ||= reviewedCount < findings.length;
    result.warnings = result.warnings.filter(warning => warning.code !== 'MODEL_REVIEW_PARTIAL');
    if (reviewedCount < findings.length) result.warnings.push({ code: 'MODEL_REVIEW_PARTIAL', message: `The model reviewed ${reviewedCount} of ${findings.length} findings across ${reviews.length} batches. The model budget was reached; remaining source-backed findings require human review.` });
    result.summary = { ...result.summary, generation_mode: 'llm', model_review_session_id: reviews[0]?.session_id, model_reviewed_findings: reviewedCount, model_review_batches: reviews.length, total_review_batches: batches.length,model_calls:modelBudget.used,model_max_calls:modelBudget.max };
    delete result.summary.model_fallback_code;
    const modelStage = { id: 'model_review', label: 'LLM source review', status: reviewLimited ? 'partial' : 'completed', detail: `Model reviews saved for ${reviewedCount} source findings.` };
    onStage(modelStage);
    result.stages = [...result.stages.filter(stage => stage.id !== 'model_review'), modelStage];
    } catch (failure) {
      // Extraction is evidence, never a replacement for the requested AI review.
      throw failure;
    }
    } else {
      // The review prompt contains extracted findings, not repository bytes.
      // An empty batch cannot support an additional source assessment.
      reviewLimited=true;
      result.llm_reviews=[];
      result.summary={...result.summary,model_review_batches:0,total_review_batches:0};
      if(!result.warnings.some(warning=>warning.code==='MODEL_REVIEW_NO_SOURCE_FINDINGS'))result.warnings.push({code:'MODEL_REVIEW_NO_SOURCE_FINDINGS',message:'No source findings were extracted for model review. No model was called; inspect the source scope and extraction limitations before concluding that no relevant behavior exists.'});
      const skipped={id:'model_review',label:'LLM source review',status:'skipped',detail:'No extracted source findings were available. Source coverage remains unverified.'};
      onStage(skipped);
      result.stages=[...result.stages.filter(stage=>stage.id!=='model_review'),skipped];
    }
    const status = result.summary.status === 'partial' || !findings.length || reviewLimited ? 'partial' : 'completed';
    await stageChain;
    const finalStages = cached ? [{ id: 'cache', label: 'Reuse unchanged source analysis', status: 'completed', detail: 'The source snapshot and compiler version match an existing analysis in this project.' }, ...result.stages] : result.stages;
    await db.prepare("UPDATE repository_agent_runs SET status = ?, source = ?, progress = 100, result = ?, summary = ?, warnings = ?, stages = ?, cached_from = ?, completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND lease_token = ? AND status = 'running'").run(status, { ...source, file_count: result.summary.files_scanned }, result, result.summary, result.warnings, finalStages, cached?.id || null, run.id, run.lease_token);
  } catch (failure) {
    await stageChain;
    const message = failure.publicMessage || (failure.statusCode && typeof failure.message === 'string' ? failure.message.slice(0, 500) : 'Repository analysis could not complete. Check the source and retry.');
    await db.prepare("UPDATE repository_agent_runs SET status = 'failed', error = ?, completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND lease_token = ? AND status = 'running'").run(message, run.id, run.lease_token);
  } finally { await stagedArchive?.dispose?.(); clearInterval(heartbeat); clearTimeout(deadline); active.delete(run.id); }
}
async function processQueuedRuns() {
  if (!accepting) return;
  const work = [];
  while (accepting && active.size < LIMITS.max_concurrent) {
    const run = await claimRun();
    if (!run) break;
    const controller = new AbortController(); active.set(run.id, controller);
    work.push(performRun(run, controller));
  }
  await Promise.allSettled(work);
}
async function shutdown() { accepting = false; for (const controller of active.values()) controller.abort(); }
module.exports = { getRun, getArtifact, listRuns, createRun, cancelRun, retryRun, processQueuedRuns, shutdown, requireScope, toPublic, _internals: { hash, readArchive, claimRun, performRun } };
