// Upgrade only canonical Sprint Automator graphs. Explicitly customized
// topology and saved node guidance keep their recorded behavior.
const TASKS = require('../../shared/workflowNativeTasks.json');
const { WORKSPACE_SPRINT_STORIES } = require('./sprintPipeline');
const SPRINT_JOURNEY_TEMPLATE_VERSION = 9;
const SPRINT_LOOP_IDS = ['each-story', 'each-test-case'];
const SPRINT_TASK_IDS = ['story-assurance', 'test-case-generation', 'test-case-assurance', 'test-data-generator', 'automation-engineer'];
const SPRINT_EDGES = [
  ['request', 'sprint-stories'], ['sprint-stories', 'each-story'], ['each-story', 'story-assurance', 'loop'],
  ['story-assurance', 'test-case-generation'], ['test-case-generation', 'each-test-case'], ['each-test-case', 'test-case-assurance', 'loop'],
  ['test-case-assurance', 'test-data-generator'], ['test-data-generator', 'automation-engineer'], ['automation-engineer', 'each-test-case', null, 'continue'],
  ['each-test-case', 'each-story', 'done', 'continue'], ['each-story', 'sprint-output', 'done']
];

function canonicalSprintNodes(workflow, version, storyResource) {
  if (workflow?.settings?.template_id !== 'sprint-automator' || Number(workflow.settings.template_version) !== version
    || !Array.isArray(workflow.nodes) || workflow.nodes.length !== 10
    || !Array.isArray(workflow.edges) || workflow.edges.length !== SPRINT_EDGES.length) return null;
  const byId = new Map(workflow.nodes.map(node => [node.id, node]));
  const reader = byId.get('sprint-stories')?.data;
  if (byId.get('request')?.data?.kind !== 'trigger' || byId.get('sprint-output')?.data?.kind !== 'output'
    || reader?.kind !== 'apiTool' || reader.apiResource !== storyResource
    || SPRINT_LOOP_IDS.some(id => byId.get(id)?.data?.kind !== 'loop' || byId.get(id).data.loopAction !== 'workflow')
    || SPRINT_TASK_IDS.some(id => byId.get(id)?.data?.kind !== 'artifactTask' || byId.get(id).data.artifactTask !== id)
    || byId.get('automation-engineer').data.automationSource === 'manual_case'
    || SPRINT_EDGES.some(([source, target, sourceHandle, targetHandle]) => !workflow.edges.some(edge => edge.source === source && edge.target === target
      && (edge.sourceHandle || null) === (sourceHandle || null) && (edge.targetHandle || null) === (targetHandle || null)))) return null;
  if (version >= 7 && (workflow.nodes.some(node => node.data.disabled === true)
    || byId.get('each-story').data.loopSourceKey !== 'input.items'
    || byId.get('each-test-case').data.loopSourceKey !== 'input.0.cases'
    || SPRINT_LOOP_IDS.some(id => Number(byId.get(id).data.loopBatchSize ?? 1) !== 1))) return null;
  return byId;
}

function canonicalConnectedSprintNodes(workflow) {
  const version = Number(workflow?.settings?.template_version);
  return [8, SPRINT_JOURNEY_TEMPLATE_VERSION].includes(version)
    ? canonicalSprintNodes(workflow, version, WORKSPACE_SPRINT_STORIES) : null;
}

function upgradeLegacySprintWorkflow(workflow) {
  if (workflow?.settings?.template_id !== 'sprint-automator' || Number(workflow.settings.template_version) >= 2
    || !Array.isArray(workflow.nodes) || workflow.nodes.length !== 8 || !Array.isArray(workflow.edges) || workflow.edges.length !== 7) return workflow;
  const byId = new Map(workflow.nodes.map(node => [node.id, node]));
  const first = workflow.nodes.find(node => node.data?.kind === 'trigger');
  const chain = first ? [first] : [];
  while (chain.length && chain.length < 8) {
    const next = workflow.edges.filter(edge => edge.source === chain.at(-1).id);
    if (next.length !== 1 || next[0].sourceHandle || next[0].targetHandle || !byId.has(next[0].target) || chain.some(node => node.id === next[0].target)) return workflow;
    chain.push(byId.get(next[0].target));
  }
  const kinds = ['trigger', 'apiTool', 'loop', 'artifactTask', 'artifactTask', 'artifactTask', 'artifactTask', 'output'];
  const tasks = ['story-assurance', 'test-case-generation', 'test-case-assurance', 'automation-engineer'];
  if (chain.length !== 8 || chain.some((node, index) => node.data?.kind !== kinds[index])
    || chain[1].data.apiResource !== 'sprintStories' || chain[2].data.loopAction !== 'storyPackets'
    || chain.slice(3, 7).some((node, index) => node.data.artifactTask !== tasks[index])) return workflow;
  const loop = chain[2], last = chain[6], output = chain[7];
  const enter = workflow.edges.find(edge => edge.source === loop.id);
  const finish = workflow.edges.find(edge => edge.source === last.id);
  return { ...workflow,
    nodes: workflow.nodes.map(node => node.id === loop.id ? { ...node, data: { ...node.data,
      loopAction: 'workflow', loopBatchSize: '1', timeoutMs: String(workflow.settings.maxDurationMs || 3600000) } } : node),
    edges: workflow.edges.map(edge => edge === enter ? { ...edge, sourceHandle: 'loop' }
      : edge === finish ? { ...edge, target: loop.id, targetHandle: 'continue' } : edge)
      .concat({ id: `${loop.id}-done-${output.id}`, source: loop.id, target: output.id, sourceHandle: 'done' }),
    settings: { ...workflow.settings, template_version: 2,
      ...(workflow.settings.library_publication_mode == null ? { library_publication_mode: 'automatic' } : {}) },
  };
}

function upgradeSprintCaseLoop(workflow) {
  if (workflow?.settings?.template_id !== 'sprint-automator' || Number(workflow.settings.template_version) >= 3
    || Number(workflow.settings.template_version) < 2 || !Array.isArray(workflow.nodes) || workflow.nodes.length !== 8
    || !Array.isArray(workflow.edges) || workflow.edges.length !== 8) return workflow;
  const byId = new Map(workflow.nodes.map(node => [node.id, node]));
  const [trigger, stories, eachStory, storyAssurance, generation, caseAssurance, automation, output] =
    ['request', 'sprint-stories', 'each-story', 'story-assurance', 'test-case-generation', 'test-case-assurance', 'automation-engineer', 'sprint-output'].map(id => byId.get(id));
  const exact = (source, target, sourceHandle, targetHandle) => workflow.edges.some(edge => edge.source === source && edge.target === target
    && (edge.sourceHandle || null) === (sourceHandle || null) && (edge.targetHandle || null) === (targetHandle || null));
  if ([trigger, stories, eachStory, storyAssurance, generation, caseAssurance, automation, output].some(node => !node)
    || trigger.data?.kind !== 'trigger' || stories.data?.kind !== 'apiTool' || stories.data?.apiResource !== 'sprintStories'
    || eachStory.data?.kind !== 'loop' || eachStory.data?.loopAction !== 'workflow'
    || storyAssurance.data?.artifactTask !== 'story-assurance' || generation.data?.artifactTask !== 'test-case-generation'
    || caseAssurance.data?.artifactTask !== 'test-case-assurance' || automation.data?.artifactTask !== 'automation-engineer'
    || output.data?.kind !== 'output'
    || !exact(trigger.id, stories.id) || !exact(stories.id, eachStory.id)
    || !exact(eachStory.id, storyAssurance.id, 'loop') || !exact(storyAssurance.id, generation.id)
    || !exact(generation.id, caseAssurance.id) || !exact(caseAssurance.id, automation.id)
    || !exact(automation.id, eachStory.id, null, 'continue') || !exact(eachStory.id, output.id, 'done')) return workflow;

  const profile = TASKS['test-data-generator'];
  const caseLoop = { id: 'each-test-case', type: 'agenticStep', position: { x: 1740, y: 140 }, data: {
    kind: 'loop', label: 'For each Test Case', loopAction: 'workflow', loopSourceKey: 'input.0.cases',
    loopMaxIterations: '10', loopBatchSize: '1', timeoutMs: String(workflow.settings.maxDurationMs || 3600000), outputKey: 'case_automation'
  } };
  const dataNode = { id: 'test-data-generator', type: 'agenticStep', position: { x: 2050, y: 140 }, data: {
    kind: 'artifactTask', artifactTask: 'test-data-generator', label: profile.label, summary: profile.description,
    task: profile.task, instructions: profile.instructions, guardrails: profile.guardrails,
    testDataSource: 'synthetic', testDataSetId: '', outputKey: 'test_data'
  } };
  const edges = workflow.edges.filter(edge => !(edge.source === caseAssurance.id && edge.target === automation.id)
    && !(edge.source === automation.id && edge.target === eachStory.id && edge.targetHandle === 'continue'));
  edges.push(
    { id: `${caseAssurance.id}-each-test-case`, source: caseAssurance.id, target: caseLoop.id },
    { id: `${caseLoop.id}-test-data-loop`, source: caseLoop.id, target: dataNode.id, sourceHandle: 'loop' },
    { id: `${dataNode.id}-${automation.id}`, source: dataNode.id, target: automation.id },
    { id: `${automation.id}-${caseLoop.id}-continue`, source: automation.id, target: caseLoop.id, targetHandle: 'continue' },
    { id: `${caseLoop.id}-${eachStory.id}-continue`, source: caseLoop.id, target: eachStory.id, sourceHandle: 'done', targetHandle: 'continue' }
  );
  return { ...workflow, nodes: [...workflow.nodes, caseLoop, dataNode], edges,
    settings: { ...workflow.settings, template_version: 3 } };
}

function upgradeSprintWorkflow(workflow) {
  const connected = upgradeSprintCaseLoop(upgradeLegacySprintWorkflow(workflow));
  const perCase = upgradeSprintItemFailurePolicy(upgradeSprintPerCaseAssurance(connected));
  const coverage = upgradeSprintGenerationCoverage(perCase);
  return upgradeSprintJourney(upgradeConnectedSprint(coverage));
}

function upgradeSprintJourney(workflow) {
  const generator = canonicalSprintNodes(workflow, 8, WORKSPACE_SPRINT_STORIES)?.get('test-case-generation');
  if (!generator) return workflow;
  const profile = TASKS['test-case-generation'];
  const data = { ...generator.data };
  for (const [key, value] of Object.entries(profile.sprintJourneyCoverage)) {
    if (data[key] == null || data[key] === profile.sprintConnectedCoverage[key]) data[key] = value;
  }
  // A saved limit, old trigger override and explicit browser mode are operator configuration.
  // Newly accepted plans with neither case limit use the v9 default.
  return { ...workflow, nodes: workflow.nodes.map(node => node === generator ? { ...node, data } : node),
    settings: { ...workflow.settings, template_version: SPRINT_JOURNEY_TEMPLATE_VERSION } };
}

function upgradeConnectedSprint(workflow) {
  const generator = canonicalSprintNodes(workflow, 7, WORKSPACE_SPRINT_STORIES)?.get('test-case-generation');
  if (!generator) return workflow;
  const profile = TASKS['test-case-generation'];
  const data = { ...generator.data };
  for (const [key, value] of Object.entries(profile.sprintConnectedCoverage)) {
    if (data[key] == null || data[key] === profile.sprintCoverage[key]) data[key] = value;
  }
  return { ...workflow, nodes: workflow.nodes.map(node => node === generator ? { ...node, data } : node),
    settings: { ...workflow.settings, template_version: 8 } };
}

function upgradeSprintItemFailurePolicy(workflow) {
  if (!canonicalSprintNodes(workflow, 4, 'sprintStories')) return workflow;
  return {...workflow,nodes:workflow.nodes.map(node=>SPRINT_LOOP_IDS.includes(node.id) && node.data.loopItemFailure == null
    ? {...node,data:{...node.data,loopItemFailure:'continue'}} : node),settings:{...workflow.settings,template_version:5}};
}

function upgradeSprintGenerationCoverage(workflow) {
  const generator = canonicalSprintNodes(workflow, 6, WORKSPACE_SPRINT_STORIES)?.get('test-case-generation');
  if (!generator) return workflow;
  const profile = TASKS['test-case-generation'];
  const data = generator.data;
  if (['task', 'instructions', 'guardrails'].some(key => data[key] != null && data[key] !== profile[key])
    || [data.prompt, data.generationInstructions, data.reviewCriteria].some(value => value != null && String(value).trim())) return workflow;
  const { task, instructions, summary } = profile.sprintCoverage;
  return { ...workflow, nodes: workflow.nodes.map(node => node === generator ? { ...node, data: {
    ...data, task, instructions,
    ...(data.summary == null || data.summary === profile.description ? { summary } : {})
  } } : node), settings: { ...workflow.settings, template_version: 7 } };
}

function upgradeSprintPerCaseAssurance(workflow) {
  if (workflow?.settings?.template_id !== 'sprint-automator' || Number(workflow.settings.template_version) !== 3
    || !Array.isArray(workflow.nodes) || workflow.nodes.length !== 10 || !Array.isArray(workflow.edges) || workflow.edges.length !== 11) return workflow;
  const byId = new Map(workflow.nodes.map(node => [node.id, node]));
  const request = byId.get('request'), stories = byId.get('sprint-stories'), storyLoop = byId.get('each-story');
  const storyAssurance = byId.get('story-assurance'), generation = byId.get('test-case-generation');
  const assurance = byId.get('test-case-assurance'), loop = byId.get('each-test-case'), data = byId.get('test-data-generator');
  const automation = byId.get('automation-engineer'), output = byId.get('sprint-output');
  const exact = (source, target, sourceHandle, targetHandle) => workflow.edges.some(edge => edge.source === source && edge.target === target
    && (edge.sourceHandle || null) === (sourceHandle || null) && (edge.targetHandle || null) === (targetHandle || null));
  const canonicalEdges = [
    ['request', 'sprint-stories'], ['sprint-stories', 'each-story'], ['each-story', 'story-assurance', 'loop'],
    ['story-assurance', 'test-case-generation'], ['test-case-generation', 'test-case-assurance'],
    ['test-case-assurance', 'each-test-case'], ['each-test-case', 'test-data-generator', 'loop'],
    ['test-data-generator', 'automation-engineer'], ['automation-engineer', 'each-test-case', null, 'continue'],
    ['each-test-case', 'each-story', 'done', 'continue'], ['each-story', 'sprint-output', 'done']
  ];
  if (request?.data?.kind !== 'trigger' || stories?.data?.kind !== 'apiTool' || stories.data.apiResource !== 'sprintStories'
    || storyLoop?.data?.kind !== 'loop' || storyLoop.data.loopAction !== 'workflow'
    || storyAssurance?.data?.artifactTask !== 'story-assurance' || generation?.data?.artifactTask !== 'test-case-generation'
    || assurance?.data?.artifactTask !== 'test-case-assurance' || loop?.data?.kind !== 'loop' || loop.data.loopAction !== 'workflow'
    || data?.data?.artifactTask !== 'test-data-generator' || automation?.data?.artifactTask !== 'automation-engineer'
    || output?.data?.kind !== 'output'
    || canonicalEdges.some(([source, target, sourceHandle, targetHandle]) => !exact(source, target, sourceHandle, targetHandle))) return workflow;
  const edges = workflow.edges.filter(edge => !(edge.source === generation.id && edge.target === assurance.id)
    && !(edge.source === assurance.id && edge.target === loop.id)
    && !(edge.source === loop.id && edge.target === 'test-data-generator' && edge.sourceHandle === 'loop'));
  edges.push(
    { id: `${generation.id}-${loop.id}`, source: generation.id, target: loop.id },
    { id: `${loop.id}-${assurance.id}-loop`, source: loop.id, target: assurance.id, sourceHandle: 'loop' },
    { id: `${assurance.id}-test-data-generator`, source: assurance.id, target: 'test-data-generator' }
  );
  return { ...workflow, edges, settings: { ...workflow.settings, template_version: 4 } };
}
module.exports = { canonicalSprintNodes, canonicalConnectedSprintNodes, upgradeSprintWorkflow, upgradeLegacySprintWorkflow, upgradeSprintCaseLoop, upgradeSprintPerCaseAssurance };
