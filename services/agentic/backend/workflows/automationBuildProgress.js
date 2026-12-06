const { fail } = require('./endpointPolicy');
const { incompleteAutomation } = require('./automationResult');

const MAX_CHECKPOINT_BYTES = 4 * 1024 * 1024;
const RECENT_BUILD_EVENTS = 6;
const rows = value => Array.isArray(value) ? value : [];
const stages = new Map([
  ['automation.agent.case.started', 'planning'],
  ['automation.agent.flow.planning', 'planning'],
  ['automation.agent.flow.planned', 'planning'],
  ['automation.agent.section.started', 'building'],
  ['automation.agent.section.completed', 'building'],
  ['automation.agent.generation.partitioned', 'retrying'],
  ['automation.agent.prerequisite.approved', 'recovering'],
  ['automation.agent.intent.resolving', 'building'],
  ['automation.agent.intent.resolved', 'building'],
  ['automation.agent.intent.fidelity', 'building'],
  ['automation.agent.browser.startup_retry', 'retrying'],
  ['automation.agent.model.transport.retry', 'retrying'],
  ['automation.agent.model.proposal.retry', 'retrying'],
  ['automation.agent.upstream.observation.retry', 'retrying'],
  ['automation.agent.section.blocked', 'needs_attention'],
  ['automation.agent.generation.partial', 'needs_attention'],
  ['automation.agent.validation.blocked', 'needs_attention'],
  ['automation.agent.browser.failed', 'needs_attention'],
  ['automation.agent.save.failed', 'needs_attention'],
  ['automation.llm.failed', 'needs_attention'],
  ['automation.agent.verification', 'verification']
]);
const buildStages = new Set(stages.values());

function projectBuildPosition(progress) {
  if (!buildStages.has(progress?.stage)) return;
  const { stage, active_step_order: step, total_sections: total } = progress;
  const validTotal = Number.isSafeInteger(total) && total > 0 && total <= 200;
  return { stage, ...(validTotal ? { total_sections: total } : {}),
    ...(validTotal && Number.isSafeInteger(step) && step > 0 && step <= total ? { active_step_order: step } : {}) };
}

// Interpret sparse progress against the authored plan and keep the reported
// completion count monotonic. A completed section can still need verification.
function createBuildProgress(steps, projectMessage) {
  let completedSections, activeStepOrder, activeStage, percent = 0;
  const recentActivity = [];
  const byId = new Map(steps.map(step => [step.id, step]));
  const byOrder = new Map(steps.map(step => [step.step_order, step]));
  return event => {
    const details = event.details ?? {};
    if (!byOrder.size && event.phase === 'automation.agent.flow.planned' && details.flow_source === 'agent_brief') {
      const planned = rows(details.steps);
      if (planned.length <= 200 && planned.every((step,index)=>step?.step_order === index+1 && typeof step.step_id === 'string'
        && (step.step_type === 'web' || step.step_type === 'api')) && new Set(planned.map(step=>step.step_id)).size === planned.length) {
        for (const step of planned) { byId.set(step.step_id,step); byOrder.set(step.step_order,step); }
      }
    }
    const stage = stages.get(event.phase);
    if (stage) activeStage = stage;
    const stepId = details.active_step_id || details.step_id;
    const step = stepId ? byId.get(stepId) : byOrder.get(details.step_order);
    if (stage === 'verification') activeStepOrder = undefined;
    else if (step && (event.phase === 'automation.agent.section.started' || !activeStepOrder || step.step_order >= activeStepOrder)) {
      // An explicit section start can revisit an earlier authored step. Late
      // or sparse notices from a prior section must preserve the current one.
      activeStepOrder = step.step_order;
    }
    const completed = details.completed_sections ?? details.saved_sections;
    if (Number.isInteger(completed)) {
      completedSections = Math.max(completedSections ?? 0, Math.min(byOrder.size, completed));
    }
    const reported = completedSections == null || !byOrder.size ? event.percent : completedSections * 100 / byOrder.size;
    if (Number.isFinite(reported)) percent = Math.max(percent, Math.min(99, Math.round(reported)));
    const receivedVerification = stage === 'verification' && details.verification?.status === 'passed';
    const message = receivedVerification ? 'Checking the execution receipt against this draft.'
      : typeof event.message === 'string' ? event.message : 'Generating automation.';
    const previewMessage = message.replace('Previously saved sections remain in Plan.',
      'The manual case and test data are unchanged. Automation generation did not finish.');
    const activeMessage = projectMessage(previewMessage).slice(0, 500);
    const runtime = byOrder.get(activeStepOrder)?.step_type;
    if (stage) {
      const entry = { stage, message: activeMessage, ...(activeStepOrder != null ? { step_order: activeStepOrder } : {}) };
      const previous = recentActivity.at(-1);
      if (previous?.stage !== entry.stage || previous.message !== entry.message || previous.step_order !== entry.step_order) {
        recentActivity.push(entry);
        if (recentActivity.length > RECENT_BUILD_EVENTS) recentActivity.shift();
      }
    }
    return { percent, automation_progress: {
      active_phase: typeof event.phase === 'string' ? event.phase.slice(0, 120) : 'automation.agent.started',
      active_message: activeMessage,
      ...(activeStage ? { stage: activeStage } : {}),
      ...(activeStepOrder != null ? { active_step_order: activeStepOrder } : {}),
      ...(runtime === 'web' || runtime === 'api' ? { active_runtime: runtime } : {}),
      ...(completedSections != null ? { completed_sections: completedSections } : {}),
      ...(recentActivity.length ? { recent_activity: recentActivity.slice() } : {}),
      total_sections: byOrder.size
    }, ...(event.phase === 'automation.agent.browser.startup_retry' ? { automation_startup_retry: true } : {}) };
  };
}

/** Own the v1 durable case checkpoint and its optional public progress projection. */
function createAutomationCheckpointReporter({ builderContract, inputFingerprint, saved, storyCount, results, projectStory, showProgress, onProgress }) {
  const resumable = saved?.schema_version === 1 && saved.input_fingerprint === inputFingerprint ? rows(saved.stories) : [];
  const stories = new Map(resumable.map(story => [story.story_id, story]));
  const completedItems = [];
  let checkpoint = snapshot();

  function snapshot() {
    return { schema_version: 1, builder_contract: builderContract, input_fingerprint: inputFingerprint, stories: [...stories.values()] };
  }

  function setStory(packet) {
    const { story_id, story_revision, automation_progress } = packet;
    const prior = stories.get(story_id);
    // A retried early case must preserve later completed cases if the retry is interrupted.
    const automation = rows(prior?.automation).slice();
    for (const [index, draft] of packet.automation.entries()) automation[index] = draft;
    const later = key => rows(prior?.[key]).filter(row => row.case_index >= packet.automation.length);
    stories.set(story_id, { story_id, story_revision, automation, automation_progress,
      automation_input_required: [...packet.automation_input_required, ...later('automation_input_required')],
      automation_failures: [...packet.automation_failures, ...later('automation_failures')] });
    checkpoint = snapshot();
  }

  function measure(packet, caseIndex, totalCases) {
    const drafts = packet.automation.filter(Boolean);
    const partial = drafts.filter(draft=>draft.completion_status === 'partial').length;
    const blocked = drafts.filter(draft=>draft.completion_status === 'blocked').length;
    return { completed: drafts.filter(draft=>!incompleteAutomation(draft)).length, failed: rows(packet.automation_failures).length,
      ...(partial ? {partial} : {}), needs_input: rows(packet.automation_input_required).length + blocked, processed: caseIndex, total: totalCases };
  }

  async function publish(packet, storyIndex, caseIndex, totalCases, fraction, reported = {}) {
    const progress = { automation_checkpoint: checkpoint };
    if (showProgress) {
      while (completedItems.length < results.length) {
        completedItems.push(projectStory(results[completedItems.length]));
      }
      Object.assign(progress, reported, {
        percent: Math.min(fraction === 1 ? 100 : 99,
          Math.round((storyIndex + (caseIndex + fraction) / Math.max(1, totalCases)) * 100 / Math.max(1, storyCount))),
        current_item: storyIndex + 1, total_items: storyCount, current_case: caseIndex + 1, total_cases: totalCases,
        completed_items: [...completedItems, projectStory(packet)]
      });
    }
    if (Buffer.byteLength(JSON.stringify(progress)) > MAX_CHECKPOINT_BYTES) {
      throw fail('Automation progress exceeded its checkpoint budget. Reduce cases per Story or split the Sprint; completed checkpoints are retained.', 422);
    }
    await onProgress(progress);
  }

  return {
    previous(storyId, revision) {
      const story = stories.get(storyId);
      return story?.story_revision === revision ? story : undefined;
    },
    async completed(packet, storyIndex, caseIndex, totalCases) {
      packet.automation_progress = measure(packet, caseIndex + 1, totalCases);
      setStory(packet);
      await publish(packet, storyIndex, caseIndex, totalCases, 1);
    },
    async building({ packet, storyIndex, caseIndex, totalCases, buildProgress }) {
      const { percent, automation_progress, ...reported } = buildProgress;
      packet.automation_progress = { ...measure(packet, caseIndex, totalCases), active_case_index: caseIndex, ...automation_progress };
      await publish(packet, storyIndex, caseIndex, totalCases, percent / 100, reported);
    }
  };
}

module.exports = { createBuildProgress, createAutomationCheckpointReporter, projectBuildPosition };

