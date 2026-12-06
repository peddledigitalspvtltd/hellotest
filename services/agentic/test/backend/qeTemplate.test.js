const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const ts = createRequire(path.resolve(__dirname, '../../../platform/frontend/package.json'))('typescript');
const { validateWorkflowGraph, loopBodies } = require('@hellotest/platform/backend/src/utils/agenticWorkflowGraph');
const registry = require('../../backend/workflows/nodeRegistry');
const { withNativeTaskDefaults } = require('../../backend/workflows/taskProfiles');

const frontend = file => path.resolve(__dirname, '../../frontend/workflows', file);
const shared = file => JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../shared', file), 'utf8'));
// Modules that import plain JSON are compiled with default-import interop; the graph is handed `{ default }` objects instead.
const compile = (file, deps, interop = false) => { const exported = {}; new Function('require', 'exports', ts.transpileModule(fs.readFileSync(frontend(file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: interop } }).outputText)(deps, exported); return exported; };
const specialists = compile('specialistProfiles.ts', () => JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../contracts/agents/workflowSpecialists.json'), 'utf8')), true);
const nativeProfiles = compile('nativeTaskProfiles.ts', () => shared('workflowNativeTasks.json'), true);
const graph = compile('workflowGraph.ts', name => name === '../../shared/workflowNodeKinds.json' ? { default: shared('workflowNodeKinds.json') } : name === './specialistProfiles' ? specialists : name === './dataOperationProfiles' ? compile('dataOperationProfiles.ts', () => shared('workflowDataOperations.json'), true) : name === '@xyflow/react' ? { MarkerType: { ArrowClosed: 'arrowclosed' } } : { isRovoIntegrationId: value => String(value).startsWith('rovo:') });
const templates = compile('workflowTemplates.ts', name => name === './workflowGraph' ? graph : name === './nativeTaskProfiles' ? nativeProfiles : specialists);

const spec = templates.draftFromTemplate(templates.WORKFLOW_TEMPLATES.find(item => item.id === 'spec-to-script')).draft;
const sprint = templates.draftFromTemplate(templates.WORKFLOW_TEMPLATES.find(item => item.id === 'sprint-automator')).draft;

test('the SpecToScript template is a valid graph for the backend, with every QE agent inside the right loop', () => {
  const ordered = validateWorkflowGraph(spec.nodes, spec.edges, { requireNodes: true });
  assert.equal(ordered.length, spec.nodes.length);
  const bodies = loopBodies(spec.nodes, spec.edges);
  assert.deepEqual(['story-intake', 'contract-comprehension', 'business-rule-discovery', 'existing-test-reuse', 'scenario-design', 'story-assurance', 'test-case-generation'].every(id => bodies['each-story'].includes(id)), true);
  assert.deepEqual(['test-case-assurance', 'test-data-generator', 'automation-engineer', 'security-governance'].every(id => bodies['each-test-case'].includes(id)), true, 'the security gate runs per Test Case');
  assert.equal(bodies['each-story'].includes('security-governance'), true, 'the case loop is nested in the story loop');
  assert.equal(validateWorkflowGraph(sprint.nodes, sprint.edges, { requireNodes: true }).length, sprint.nodes.length);
});

test('every node of the template passes the backend node validators, including the new QE agents', () => {
  const issues = registry.validateDraft(spec.nodes.map(node => ({ ...node, ...withNativeTaskDefaults([node])[0] })));
  assert.deepEqual(issues, []);
  // Each node's own validator (task allow-list, retry policy, per-task options) also accepts what the template generates.
  for (const node of spec.nodes.filter(item => item.data.kind === 'artifactTask')) assert.deepEqual(registry.get('artifactTask').validate(node), [], node.id);
  const tasks = spec.nodes.filter(node => node.data.kind === 'artifactTask').map(node => node.data.artifactTask);
  for (const task of ['story-intake', 'contract-comprehension', 'business-rule-discovery', 'existing-test-reuse', 'scenario-design', 'security-governance']) assert.ok(tasks.includes(task), task);
  for (const node of spec.nodes.filter(item => ['story-intake', 'business-rule-discovery', 'scenario-design', 'security-governance'].includes(item.id))) {
    assert.ok(node.data.task && node.data.instructions && node.data.guardrails, `${node.id} carries editable task, instructions and guardrails`);
  }
  // An unknown task is still rejected, so the new tasks are an allow-list entry and not a bypass.
  assert.match(registry.get('artifactTask').validate({ data: { kind: 'artifactTask', artifactTask: 'not-a-task' } }).join(' '), /native artifact task/);
  // A deterministic agent cannot be retried like a model call.
  assert.match(registry.get('artifactTask').validate({ data: { kind: 'artifactTask', artifactTask: 'security-governance', retryCount: '2' } }).join(' '), /Retries are available/);
});

test('the repository evidence agents stay upstream of the Story loop so the contract agent can read them', () => {
  const upstream = id => { const seen = new Set(), pending = [id]; while (pending.length) { const target = pending.pop(); for (const edge of spec.edges) if (edge.target === target && edge.targetHandle !== 'continue' && !seen.has(edge.source)) { seen.add(edge.source); pending.push(edge.source); } } return seen; };
  const ancestors = upstream('contract-comprehension');
  for (const id of ['repository-objects', 'repository-api', 'repository-curator', 'source-barrier', 'sprint-stories', 'request']) assert.ok(ancestors.has(id), id);
  assert.deepEqual(spec.settings.source_evidence_nodes, { objects: 'repository-objects', curator: 'repository-curator', api: 'repository-api' });
});
