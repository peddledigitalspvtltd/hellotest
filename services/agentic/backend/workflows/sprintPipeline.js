const { fail } = require('./endpointPolicy');
const { withDatabaseConnectionRetry } = require('./workflowDatabaseRetry');

const WORKSPACE_SPRINT_STORIES = 'workspaceSprintStories';
const isSprintDraftPipeline = settings => ['sprint-automator', 'spec-to-script'].includes(settings?.template_id);
const isAutomaticSprintPublication = settings => isSprintDraftPipeline(settings) && settings.library_publication_mode === 'automatic';
const sprintHasNoStories = () => fail('This Sprint has no Stories. Add a Story to the Sprint or select another Sprint.', 422);
const hasCommittedLibraryReceipt = publication => Array.isArray(publication?.receipts)
  && publication.receipts.some(receipt => receipt?.saved === true
    && typeof receipt.id === 'string' && receipt.id.trim()
    && ['manual', 'automation'].includes(receipt.kind));

async function resolveSprintScope(run, user) {
  const tasks = require('./artifactTasks');
  const sprints = require('@hellotest/manual/backend/services/requirementIteration.service');
  const sprintId = tasks.checkSprintInput(run);
  await tasks.access(user, run.project_id, ['requirement_iteration.view', 'requirement.view']);
  const sprint = await sprints.getIterationSummary(sprintId).catch(error => {
    if (error.message !== 'Iteration not found') throw error;
    return null;
  });
  if (!sprint || sprint.project_id !== run.project_id) throw fail('Choose a Sprint in the workflow project.', 404);
  const capacity = require('./workflowLoopBudget').sprintCapacity(run.workflow_snapshot, run.input_payload) ?? 100;
  return { sprintId, capacity };
}

function sprintCapacityError(capacity, total) {
  const message = total === undefined ? 'The selected Sprint exceeds' : `The selected Sprint has ${total} Stories, exceeding`;
  return fail(`${message} this workflow's ${capacity}-Story capacity. Reduce the configured case count or use a smaller Sprint.`, 422);
}

async function preflightWorkspaceSprintStories({ workflow, user, payload, hasInput, warnOnce }) {
  if (!hasInput) {
    await withDatabaseConnectionRetry(() => require('./artifactTasks').access(user, workflow.project_id, ['requirement_iteration.view', 'requirement.view']));
    return;
  }
  const run = { project_id: workflow.project_id, workflow_snapshot: workflow, input_payload: payload };
  const { sprintId, capacity } = await withDatabaseConnectionRetry(() => resolveSprintScope(run, user));
  const catalog = require('@hellotest/manual/backend/services/requirementCatalog.service');
  const total = await withDatabaseConnectionRetry(() => catalog.count({ project_id: run.project_id, sprint_id: sprintId }));
  if (!total) throw sprintHasNoStories();
  if (total > capacity) throw sprintCapacityError(capacity, total);
  warnOnce(`The selected Sprint contains ${total} ${total === 1 ? 'Story' : 'Stories'} and fits the execution budget of ${capacity} Stories with the current inputs.`);
}

async function readWorkspaceSprintStories({ run, user, signal }) {
  const { sprintId, capacity } = await withDatabaseConnectionRetry(() => resolveSprintScope(run, user), signal);
  const { revision } = require('./artifactTasks');
  const stories = require('@hellotest/manual/backend/services/requirement.service');
  signal?.throwIfAborted();
  const page = await withDatabaseConnectionRetry(() => stories.getRequirementsPage({
    project_id: run.project_id, sprint_id: sprintId, page_size: capacity, include_total: false
  }), signal);
  signal?.throwIfAborted();
  if (!page.is_last) throw sprintCapacityError(capacity);
  // Recheck the real snapshot. A Story can be moved after readiness completes.
  if (!page.items.length) throw sprintHasNoStories();
  return { data: { items: page.items.map(story => ({
    story_id: story.id, story_revision: revision(story), title: story.title, display_id: story.display_id
  })), sprint_id: sprintId } };
}

module.exports = { WORKSPACE_SPRINT_STORIES, isSprintDraftPipeline, isAutomaticSprintPublication, hasCommittedLibraryReceipt, preflightWorkspaceSprintStories, readWorkspaceSprintStories };
