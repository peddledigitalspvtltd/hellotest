const unavailable = () => Object.assign(new Error('Choose an available Test Environment.'), {
  code: 'AUTOMATION_ENVIRONMENT_UNAVAILABLE', statusCode: 422, failure_stage: 'context',
  nonRetryable: true, effect_dispatched: false, outcome_unknown: false
});

async function requireBuildEnvironment(id, load) {
  if (!id) return null;
  let environment;
  try { environment = await load(id); }
  catch (error) {
    if (error.statusCode !== 404 && error.message !== 'Test environment not found') throw error;
  }
  if (!environment) throw unavailable();
  return environment;
}

function assertBuildEnvironmentRevision(environment, expectedRevision) {
  if (!expectedRevision) return;
  const expected = new Date(expectedRevision).getTime();
  const actual = environment?.updated_at ? new Date(environment.updated_at).getTime() : NaN;
  if (!Number.isFinite(expected) || expected !== actual) throw Object.assign(
    new Error('The linked Test Environment changed before this case could build. Review its bindings before rebuilding.'),
    { code:'AUTOMATION_ENVIRONMENT_CHANGED',statusCode:409,effect_dispatched:false,outcome_unknown:false });
}

module.exports = { requireBuildEnvironment, assertBuildEnvironmentRevision };
