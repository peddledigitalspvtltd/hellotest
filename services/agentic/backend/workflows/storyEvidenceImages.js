'use strict';
/**
 * Mockups and recording frames from a Story's attachments travel beside the evidence, never inside the JSON prompt.
 * `images` remembers which frames belong to which supporting-context object so the generator can attach them as image inputs.
 */
const images = new WeakMap();
const { GUIDANCE } = require('@hellotest/ai/services/storyEvidenceBundle');

/** Whether the selected model connection can read images; a missing flag means it can. */
async function modelReadsImages({ run, node, user }) {
  const integration = await require('@hellotest/integration/backend/services/aiLlmSelection.service').resolveLlmIntegrationForUsage({
    integrationId: node.data?.llmIntegrationId || run.input_payload?.integration_id || undefined, userId: user.id, projectId: run.project_id,
    usageKey: 'ai.test_case.design', fallback: 'project-then-global'
  });
  return integration?.config?.supports_vision !== false;
}

module.exports = { images, GUIDANCE, modelReadsImages };
