const cases = require('@hellotest/testing/backend/services/testCase.service');
const scopes = require('@hellotest/testing/backend/services/testCaseScope.service');
const steps = require('@hellotest/testing/backend/services/testStep.service');
const { fail } = require('./connections');
const inputs = require('./automationNodeInputs');
const testData = require('./testDataGenerator');
const { failureInfo } = require('./runtimeEvents');
const { needsExecutionReview, incompleteAutomation } = require('./automationResult');
const { createBuildProgress } = require('./automationBuildProgress');

async function loadSource({run,node,user,access,automationSteps}) {
  await access(user, run.project_id, ['testcase.view', 'automation.ai', 'automation.build', 'automation.code.view']);
  const reference = inputs.checkManualInput(run,node);
  let source;
  try { source = await cases.getTestCase(reference); }
  catch (error) {
    if (error.message !== 'Test case not found') throw error;
  }
  if (!source || source.app_type_id !== run.app_type_id) throw Object.assign(fail('The selected manual Test Case is unavailable in this workflow application.', 404), {code:'AUTOMATION_MANUAL_CASE_UNAVAILABLE'});
  const projects = await scopes.resolveTestCaseProjectIds(source.id);
  if (projects.length !== 1 || projects[0] !== run.project_id) throw fail('The selected manual Test Case must belong to the workflow project.', 403);
  if (source.automated === 'yes') throw Object.assign(fail('Select a manual Test Case as the source.', 422), {code:'AUTOMATION_MANUAL_CASE_REQUIRED'});
  if (source.authoring_mode === 'gherkin' && (typeof source.gherkin_document !== 'string' || !source.gherkin_document.trim())) {
    throw Object.assign(fail('Supply the saved Gherkin document before building automation.', 422), {code:'AUTOMATION_CASE_STEPS_INVALID'});
  }
  const authored = source.authoring_mode === 'gherkin' && source.gherkin_document ? [] : await steps.getTestSteps({test_case_id:source.id});
  const hooks = source.execution_hooks || [];
  if (hooks.some(hook => hook.target_kind === 'suite')) await access(user,run.project_id,['suite.view']);
  const draft = { title:source.title, description:source.description, authoring_mode:source.authoring_mode,
    gherkin_document:source.gherkin_document, manual_test_case_ids:[source.id], parameter_values:source.parameter_values || {},
    test_data_options:source.test_data_options || {}, test_data_set_ids:source.test_data_set_ids || [],
    ...(hooks.length ? {execution_hooks:hooks} : {}),
    steps:authored.map(step => ({id:step.id, step_order:step.step_order, action:step.action, expected_result:step.expected_result,
      step_type:step.step_type, api_request:step.api_request, ...(step.group_id ? {group_id:step.group_id} : {}),
      group_kind:step.group_kind === 'reusable' ? 'local' : step.group_kind, group_name:step.group_name})) };
  if (draft.test_data_set_ids.length) await access(user,run.project_id,['data.view']);
  draft.steps = await automationSteps(draft);
  if (draft.steps.length > 200) throw Object.assign(fail('The manual Test Case may have at most 200 authored or expanded Gherkin steps.', 422), {code:'AUTOMATION_CASE_STEPS_INVALID'});
  const appTypeKind = source.app_type_kind || (draft.steps.length ? 'web' : null);
  const runtime = inputs.caseRuntime(draft, appTypeKind, inputs.validateNodeOptions(node.data), {allowBrief:true});
  const startUrlFallback = source.automation_start_url || inputs.authoredBrowserStartUrl(runtime.briefRuntime === 'web'
    ? [{step_type:'web',action:draft.description}] : runtime.nativeSteps);
  // The full case runner resolves and authorizes linked setup and cleanup.
  // The authoring browser can inspect the entry without running a partial case.
  return {source,draft,appTypeKind,startUrlFallback,...runtime,
    ...(hooks.length ? {interactive:false,verificationMode:'generate_only',verificationDriver:'native'} : {})};
}

async function prepareInputs({run,node,user,access,draft,resolved,briefRuntime,signal,authoredIntentMode = 'inspect'}) {
  const configured = testData.configuredInputs(resolved);
  const dataSteps = briefRuntime ? [{step_order:1,step_type:briefRuntime,action:draft.description}] : draft.steps;
  const protectedEnvironmentNames = new Set((resolved.environmentCredentialParameterNames || []).flatMap(name => [name, `t.${name.slice(2)}`]));
  const preparedData = await testData.prepareCase({run,node,user,access,draft,steps:dataSteps,configured,protectedEnvironmentNames,signal,authoredIntentMode});
  const bound = testData.automationDraftWithData({...draft,steps:dataSteps},preparedData,{omitUnresolvedAiTemplates:true});
  const supplied = inputs.caseInputs(bound,bound.steps,resolved);
  const inputSteps = supplied.draft.steps;
  if (briefRuntime) supplied.draft = {...supplied.draft, automation_case_type:briefRuntime, description:inputSteps[0].action, steps:[]};
  return { preparedData, supplied, inputSteps, availableNames:[...supplied.availableParameterNames,
    ...Object.values(preparedData.parameter_bindings || {}),...preparedData.pending_authored_intents || []] };
}

async function execute({run,node,user,signal,onProgress,access,automationSteps,fingerprint,taskGuidance,hardAutomationInputGap,deferredInputGaps,generateCase,manualAutomationBuildIssue,agentPresentation}) {
  const loaded = await loadSource({run,node,user,access,automationSteps});
  const {source,draft,appTypeKind,startUrlFallback,nativeSteps,briefRuntime,inspectBrowser,interactive,verificationMode,verificationDriver,requestedVerification} = loaded;
  const sourceFingerprint = fingerprint(draft);
  const manualCase = {id:source.id, display_id:source.display_id, title:source.title, revision:source.revision, source_fingerprint:sourceFingerprint};
  const resolved = await inputs.resolveNodeInputs({run,node,user,access,startUrlFallback,signal});
  const prepared = await prepareInputs({run,node,user,access,draft,resolved,briefRuntime,signal});
  const { supplied } = prepared;
  let { preparedData } = prepared;
  const findInputGap = input => hardAutomationInputGap(input.preparedData,input.supplied,input.inputSteps,draft,source.id,0,input.availableNames);
  const findDeferredGaps = input => deferredInputGaps(input.preparedData,input.supplied,input.inputSteps,draft,source.id,0,input.availableNames);
  const inputGap = findInputGap(prepared);
  const wrap = (data, status) => {
    const output = {artifact_task:'automation-engineer',generation_mode:'native',publication_status:'proposal',requires_human_review:true,
      ...(incompleteAutomation(data.automation) ? {outcome:data.automation.completion_status === 'partial' ? 'automation_partial' : 'automation_input_required'} : {}),
      processed:1,verification:{status,limitation:'Build validation checks the generated source. Application execution has its own verification receipt.'},
      data:{manual_case:manualCase,test_data:preparedData,...data}};
    return {__workflow_result:{output,context:output}};
  };
  if (inputGap) return wrap({automation_input_required:inputGap},'needs_input');
  const buildProgress = createBuildProgress(nativeSteps, supplied.project);
  const progress = async event => {
    const { automation_progress, ...reported } = buildProgress(event);
    await onProgress({ ...reported, current_item: 1, total_items: 1, automation_progress: {
      ...automation_progress, total: 1, processed: 0
    } });
  };
  const publishProgress = agentPresentation?.progress === false ? undefined : progress;
  await publishProgress?.({ phase: 'automation.agent.case.started', message: 'Preparing the authored Test Case for automation.',
    details: { step_order: nativeSteps[0]?.step_order } });
  let generated;
  try {
    generated = await generateCase({run,node,user,signal,interactive,briefRuntime,requestedVerification,identity:{manual_test_case_id:source.id,source_fingerprint:sourceFingerprint,browser_mode:resolved.browserMode,
      ...(briefRuntime ? {brief_runtime:briefRuntime} : {}),
      ...(resolved.environmentRevision ? {test_environment_revision:resolved.environmentRevision} : {}),
      ...(preparedData.test_data_set_revision ? {test_data_set_revision:preparedData.test_data_set_revision} : {})},
      iterationPath:['manual_case',source.id],supplied,inputGaps:findDeferredGaps(prepared),
      ...(preparedData.pending_authored_intents?.length ? { prepareBuildInputs: async () => {
        const input = await prepareInputs({run,node,user,access,draft,resolved,briefRuntime,signal,authoredIntentMode:'execute'});
        return { ...input, inputGap:findInputGap(input), inputGaps:findDeferredGaps(input) };
      } } : {}), builderInput:{
        project_id:run.project_id,app_type_id:run.app_type_id,app_type_kind:appTypeKind || briefRuntime,user_id:user.id,
        integration_id:node.data.llmIntegrationId || run.input_payload.integration_id || undefined,
        inspect_browser:inspectBrowser,allow_browser_actions:interactive,verification_mode:verificationMode,verification_driver:verificationDriver,
        test_environment_id:resolved.testEnvironmentId || undefined,test_data_set_id:preparedData.test_data_set_id,
        expected_test_environment_revision:resolved.environmentRevision,expected_test_data_set_revision:preparedData.test_data_set_revision,
        additional_context:briefRuntime ? undefined : taskGuidance(node),
        onProgress:publishProgress
      }});
  } catch (error) {
    if (error.systemic_failure || error.outcome_unknown || error.transactionOutcomeUnknown || signal?.aborted
        || (interactive && error.effect_dispatched !== false)) throw error;
    const issue = manualAutomationBuildIssue(error,draft,source.id);
    if (issue) return wrap(issue,'needs_input');
    if (interactive && [400,422].includes(error.statusCode)) return wrap({automation_failure:failureInfo(error)},'needs_input');
    throw error;
  }
  signal?.throwIfAborted();
  const { build_test_data, build_input_gap, ...automation } = generated;
  if (build_test_data) preparedData = build_test_data;
  if (build_input_gap) return wrap({automation_input_required:build_input_gap},'needs_input');
  if (automation.case_failure) return wrap(manualAutomationBuildIssue(null,draft,source.id,automation.case_failure),'needs_input');
  const current = await loadSource({run,node,user,access,automationSteps});
  if (fingerprint(current.draft) !== sourceFingerprint || current.source.revision !== source.revision) {
    throw Object.assign(fail('The manual Test Case changed during generation. Inspect the earlier browser execution before building its current revision.', 409), {code:'AUTOMATION_MANUAL_CASE_CHANGED'});
  }
  if (draft.execution_hooks?.length) {
    if (automation.draft) delete automation.draft.execution_hooks;
    const requiresFullRunner = resolved.browserMode === 'perform_steps' || requestedVerification !== 'generate_only';
    automation.execution_evidence = {
      ...automation.execution_evidence,
      ...(requiresFullRunner ? {verification:'unsupported'} : {}),
      limitation:'Run the saved automation case in a Test Run to execute its linked Before/After cases with the main sections.'
    };
    automation.verification_status = 'unverified';
  }
  const needsReview = needsExecutionReview(automation);
  const incomplete = incompleteAutomation(automation);
  await onProgress({percent:100,current_item:1,total_items:1,automation_progress:{completed:incomplete ? 0 : 1,total:1,processed:1,
    ...(incomplete ? {completed_sections:automation.completed_sections,total_sections:automation.total_sections,
      ...(automation.completion_status === 'partial' ? {partial:1} : {needs_input:1})} : {})}});
  return wrap({automation},needsReview ? 'needs_input' : 'passed');
}

module.exports = {loadSource,prepareInputs,execute};
