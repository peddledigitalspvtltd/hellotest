const { fail } = require('./endpointPolicy');

const MAX_CHECKPOINT_BYTES = 4 * 1024 * 1024;
const rows = value => Array.isArray(value) ? value : [];

// Workflow previews only publish complete cases. Interpret sparse progress
// against the authored plan and keep any reported section count monotonic.
function createBuildProgress(steps, projectMessage) {
  let completedSections, activeStepOrder, percent = 0;
  const orders = new Map(steps.map(step => [step.id, step.step_order]));
  return event => {
    const details = event.details ?? {};
    const stepId = details.active_step_id || details.step_id;
    const order = stepId ? orders.get(stepId) : details.step_order;
    if (Number.isInteger(order) && order > 0 && order <= steps.length) activeStepOrder = Math.max(activeStepOrder ?? 0, order);
    const completed = details.completed_sections ?? details.saved_sections;
    if (Number.isInteger(completed)) {
      completedSections = Math.max(completedSections ?? 0, Math.min(steps.length, completed));
    }
    const reported = completedSections == null ? event.percent : completedSections * 100 / steps.length;
    if (Number.isFinite(reported)) percent = Math.max(percent, Math.min(99, Math.round(reported)));
    const message = typeof event.message === 'string' ? event.message : 'Generating automation.';
    const previewMessage = message.replace('Previously saved sections remain in Plan.',
      'The manual case and test data are unchanged. Automation generation did not finish.');
    return { percent, automation_progress: {
      active_phase: typeof event.phase === 'string' ? event.phase.slice(0, 120) : 'automation.agent.started',
      active_message: projectMessage(previewMessage).slice(0, 500),
      ...(activeStepOrder != null ? { active_step_order: activeStepOrder } : {}),
      ...(completedSections != null ? { completed_sections: completedSections } : {}),
      total_sections: steps.length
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
    return { completed: packet.automation.filter(Boolean).length, failed: rows(packet.automation_failures).length,
      needs_input: rows(packet.automation_input_required).length, processed: caseIndex, total: totalCases };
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

module.exports = { createBuildProgress, createAutomationCheckpointReporter };

