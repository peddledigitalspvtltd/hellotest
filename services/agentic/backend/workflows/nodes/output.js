
const graphContract=require('@hellotest/platform/backend/src/utils/agenticWorkflowGraph');
const scheduling=require('../workflowScheduling');
const {contextFor,readPath,safePath}=require('./shared/values');
const {collectReviews,reviewSource}=require('./shared/reviewContext');
const {verificationId,needsExecutionReview}=require('../automationResult');
const { canonicalConnectedSprintNodes } = require('../sprintWorkflowMigration');

const rows = snapshot => Array.isArray(snapshot?.output?.data) ? snapshot.output.data : [];

function sprintCoverage(run, node, results) {
  if (node.id !== 'sprint-output' || !canonicalConnectedSprintNodes(run.workflow_snapshot)) return null;
  const byId = new Map(results.map(result => [result.node_id, result]));
  const history = id => byId.get(id)?.iterations || [];
  const storiesWithCases = history('test-case-generation').flatMap(rows).filter(row => row.cases?.length > 0);
  const assessments = history('test-case-assurance').flatMap(rows);
  const data = history('test-data-generator').flatMap(rows);
  return {
    stories_selected: byId.get('sprint-stories')?.output?.data?.items?.length || 0,
    stories_processed: byId.get('each-story')?.output?.processed || 0,
    stories_with_cases: new Set(storiesWithCases.map(row => row.story_id)).size,
    cases_generated: storiesWithCases.reduce((total, row) => total + row.cases.length, 0),
    cases_assessed: assessments.filter(row => row.case_assurance?.verification?.status === 'passed').length,
    cases_data_ready: data.filter(row => row.test_data?.status === 'ready').length,
    cases_data_needing_input: data.filter(row => row.test_data?.status === 'needs_input').length,
    cases_build_reached: history('automation-engineer').filter(item => item.started_at && !item.bypassed).length
  };
}

function configuration(data) {
  const errors = [];
  const { resultTitle, resultFields } = data || {};
  const title = typeof resultTitle === 'string' ? resultTitle.trim() : '';
  if (resultTitle !== undefined && (typeof resultTitle !== 'string' || title.length > 120 || /[\r\n]/.test(title))) {
    errors.push('Use a single-line Result title of at most 120 characters.');
  }
  const fields = typeof resultFields === 'string' && resultFields.length <= 2048
    ? [...new Set(resultFields.split(/[,\r\n]+/).map(path => path.trim()).filter(Boolean))]
    : [];
  if (resultFields !== undefined && (typeof resultFields !== 'string' || resultFields.length > 2048
    || fields.length > 20 || fields.some(path => path.length > 160 || !safePath(path)))) {
    errors.push('Select up to 20 simple field paths separated by commas or line breaks.');
  }
  return { title, fields, errors };
}

async function execute({run,node,sources}){
    const { title, fields, errors } = configuration(node.data);
    if (errors.length) throw Object.assign(new Error(errors.join(' ')), { statusCode: 422, publicMessage: errors.join(' ') });
    const ancestors = new Set();
    const bodies = graphContract.loopBodies(run.workflow_snapshot.nodes, run.workflow_snapshot.edges);
    const visit = id => {
      for (const edge of run.workflow_snapshot.edges.filter(item => item.target === id && !scheduling.isReturn(item))) {
        if (!ancestors.has(edge.source)) { ancestors.add(edge.source); visit(edge.source); }
      }
      for (const child of bodies[id] || []) if (!ancestors.has(child)) { ancestors.add(child); visit(child); }
    };
    visit(node.id);
    const results = run.node_results.filter(item=>ancestors.has(item.node_id));
    const snapshots = results.flatMap(item=>item.iterations?.length ? item.iterations : [item]);
    const batchFailures = snapshots.flatMap(item=>item.output?.iteration_failures || []);
    const counts = {verified:0,unverified:0,failed:0,needs_input:0};
    let partial = 0;
    let executionReviewCount = 0;
    let hasAutomation = false;
    for (const item of snapshots) {
      const output = item.output;
      if (output?.artifact_task !== 'automation-engineer') continue;
      hasAutomation = true;
      const rows = Array.isArray(output.data) ? output.data : output.data ? [output.data] : [];
      for (const row of rows) {
        const generated = Array.isArray(row.automation) ? row.automation : [row.automation];
        for (const draft of generated.filter(Boolean)) {
          if (draft.completion_status === 'partial') partial++;
          else if (draft.completion_status === 'blocked') counts.needs_input++;
          else counts[verificationId(draft) ? 'verified' : 'unverified']++;
          if (needsExecutionReview(draft)) executionReviewCount++;
        }
        counts.failed += Array.isArray(row.automation_failures) ? row.automation_failures.filter(Boolean).length : Number(Boolean(row.automation_failure));
        counts.needs_input += Array.isArray(row.automation_input_required) ? row.automation_input_required.filter(Boolean).length : Number(Boolean(row.automation_input_required));
      }
    }
    const input = contextFor(run, sources).input;
    const project = value => Object.fromEntries(fields.map(path => [path, readPath(value, path)]).filter(([, selected]) => selected !== undefined));
    const data = fields.length ? (Array.isArray(input) ? input.map(project) : project(input)) : input;
    const coverage = sprintCoverage(run, node, results);
    return {reviews:collectReviews(results.filter(reviewSource)),data,...(title ? { title } : {}),
      sources:sources.map(source=>({node_id:source.node_id,node_name:source.node_name,output_key:source.output_key,status:source.status})),
      ...(coverage ? {sprint_coverage:coverage} : {}),
      ...(hasAutomation ? {automation_counts:{...counts,...(partial ? {partial} : {})}} : {}),
      ...(executionReviewCount ? {automation_execution_review_count:executionReviewCount} : {}),
      ...(batchFailures.length ? {iteration_failures:batchFailures} : {}),requires_human_review:true};
}
module.exports=require("./definition")("output",{connectionPolicy:{incoming:'required',outgoing:'forbidden'},validate:node=>configuration(node.data).errors,execute});
