const assert = require('node:assert/strict');
const http = require('node:http');
const { randomUUID } = require('node:crypto');

// This fixture uses the real native services, HTTP transport, Settings credential
// encryption, API-key authorization and PostgreSQL writes. Only model responses
// are deterministic local-provider fixtures; no application-under-test is called.
module.exports = async function nativePipeline({ app, db, projectId, appId, user, headers }) {
  assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/agent_verify_sprint_automator_\d+$/);
  const runtime = require('../../../../agentic/backend/services/agenticWorkflowExecution.service');
  const nativeTasks = require('../../../../agentic/backend/workflows/artifactTasks');
  const settings = require('../../../../agentic/backend/workflows/connectionSettings');
  const calls = [], failures = [];
  let ambiguousResponse = false;
  let incompleteReadiness = false;
  let expectAutomaticPublication = false;
  let multiCaseMode = false;
  let connectedMode = false, connectedGenerated = 0;
  let connectedDataSetMode = false;
  let assuranceFailureMode = '';
  const assuranceAttempts = new Map();
  const providerCredential = 'disposable-native-provider-credential';
  const invoiceExpectedResult = 'Response status equals 200 and JSON field $.amount equals 10';
  const invoiceOutcomeEvidence = { evidence_ref: 'AC1', source_excerpt: 'JSON field $.amount' };
  const withInvoiceAmount = name => `Response status equals 200 and JSON field $.amount equals @t.${name}`;
  const fixtureAmounts = ['860027.13', '590045.39'];
  const provider = http.createServer(async (req, res) => {
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const request = JSON.parse(raw), contents = (request.messages || []).flatMap(item => typeof item.content === 'string' ? [item.content]
        : Array.isArray(item.content) ? item.content.filter(part => part?.type === 'text').map(part => part.text || '') : []);
      const text = contents.join('\n');
      // Match the provider's JSON-mode precondition rather than accepting any
      // serialized task/schema. Every real Sprint AI adapter crosses this gate.
      if (request.response_format?.type === 'json_object' && !/json/i.test(text)) {
        failures.push('JSON mode was dispatched without a textual JSON instruction.');
        res.statusCode=400;res.end(JSON.stringify({error:{code:null,type:'invalid_request_error',param:'messages',message:"'messages' must contain the word 'json' in some form, to use 'response_format' of type 'json_object'."}}));return;
      }
      const payloads = contents.flatMap(content => { try { return [JSON.parse(content)]; } catch { return []; } });
      assert.equal(req.headers.authorization, `Bearer ${providerCredential}`);
      assert.equal(req.url, '/v1/chat/completions');
      let result, kind;
      const validation = payloads.find(value => value.evidence_available !== undefined && value.feature === 'ai.test_case.design');
      const design = payloads.find(value => value.application_contract?.max_cases && Array.isArray(value.stories));
      const intent = payloads.find(value => value.question && value.scope);
      const draftRef = text.match(/draft:(story|test-case):[\w:-]+/)?.[0];
      if (validation) {
        kind = 'authoring-validation';
        result = { decision:'accept', explanation:'The supplied objective authors invoice Test Cases.', suggestions:[] };
      } else if (design) {
        kind = 'test-case-generation';
        assert.equal(design.stories.length, 1);
        const source = design.stories[0], color = source.title.includes('blue') ? 'blue' : 'red';
        if (multiCaseMode) assert.equal(design.application_contract.max_cases,3,'The saved generation node limit overrides the legacy trigger limit');
        const expectedResult = ambiguousResponse && color === 'blue' ? 'Response status equals 200 and amount equals 10' : invoiceExpectedResult;
        const caseCount = connectedDataSetMode ? 2 : multiCaseMode ? 3 : 1;
        const firstStory = connectedGenerated === 0;
        if (connectedMode) connectedGenerated += caseCount;
        if (connectedDataSetMode) {
          assert.equal(design.application_contract.max_cases, caseCount);
          assert.match(text, /\[Required: Test Data\]/, 'Case authoring directs the model to declare unresolved dataset-backed case parameters.');
          assert.ok(design.application_contract.output_schema.properties.testCases.items.required.includes('story_outcome'));
          assert.equal(design.story_journey.selected_story, source.ref);
          assert.deepEqual(design.story_journey.evidence.find(item => item.ref === invoiceOutcomeEvidence.evidence_ref),
            { ref: invoiceOutcomeEvidence.evidence_ref, excerpt: invoiceExpectedResult });
          assert.deepEqual(design.story_journey.configured_input_references, { runtime_parameters: [], dataset_parameters: [
            { reference: '@r.expected_invoice_amount', binding: 'configured' },
            { reference: '@r.reviewed_invoice_amount', binding: 'configured' }
          ] });
        }
        result = { testCases: Array.from({ length: caseCount }, (_, index) => {
          const missing = connectedDataSetMode && firstStory && index === 0;
          const amount = missing ? 'missing_invoice_amount' : index === 0 ? 'expected_invoice_amount' : 'reviewed_invoice_amount';
          return {
            title: `Read ${color} invoice${caseCount > 1 ? ` variant ${index + 1}` : ''}`,
            description: `Read the saved ${color} invoice and compare its response.`, priority: 2,
            test_case_type: 'functional', authoring_mode: 'structured', requirement_refs: [source.ref],
            ...(connectedDataSetMode ? { story_outcome: invoiceOutcomeEvidence } : {}),
            parameter_values: connectedDataSetMode ? { [amount]: '[Required: Test Data]' } : {},
            steps: [{ step_type: 'api', action: `GET https://invoices.example/pipeline-${color}`,
              expected_result: connectedDataSetMode ? withInvoiceAmount(amount) : expectedResult }]
          };
        }) };
      } else if (intent) {
        kind = 'knowledge-intent';
        result = { search_queries:[String(intent.question).slice(0,700)], source_kinds:['requirement'], information_needs:['Recorded invoice acceptance behavior'], stop_if_sufficient:true };
      } else if (/draft-step-1/.test(text) && /native api_request/.test(text)) {
        kind = 'automation';
        const color = text.includes('/pipeline-blue') ? 'blue' : 'red';
        const variant = Number(text.match(/Read (?:red|blue) invoice variant (\d)/)?.[1]);
        let amount = '10';
        if (connectedDataSetMode) {
          assert.doesNotMatch(text, /missing_invoice_amount/, 'A missing selected dataset column must block this case before model dispatch.');
          assert.ok([1, 2].includes(variant), 'Automation sees the exact current case.');
          amount = variant === 1 ? '@r.expected_invoice_amount' : '@r.reviewed_invoice_amount';
          const contextLine = contents.flatMap(content => content.split('\n')).find(line => line.startsWith('{') && line.includes('"sprint_case":'));
          assert.ok(contextLine, 'The Sprint case metadata reaches the actual Build model request.');
          const context = JSON.parse(contextLine).sprint_case;
          assert.equal(context.case_client_id, `draft-${variant}`);
          assert.equal(context.build_mode, 'request_contract');
          assert.equal(context.data_source, 'dataset');
          assert.match(context.intent, /exact ordered manual case/);
          assert.deepEqual(context.parameter_bindings, [{ reference: amount, source: 'selected_dataset', available: true, protected: true }]);
          assert.ok(fixtureAmounts.every(value => !text.includes(value)), 'Dataset values stay out of the Build request.');
        }
        result = multiCaseMode && color==='red' && variant===2 ? {summary:'This middle case has incomplete generated instructions.',steps:[]}
          : { summary:`Generated the ${color} invoice native API request.`, steps:[{step_id:'draft-step-1',step_type:'api',api_request:{method:'GET',url:`https://invoices.example/pipeline-${color}`,body_mode:'none',headers:[],validations:[{kind:'status',expected:'200'},{kind:'json_path',target:'$.amount',operator:'eq',expected:amount}]}}], learned_locators:[], manual_coverage:[] };
      } else if (draftRef) {
        kind = draftRef.startsWith('draft:story:') ? 'story-assurance' : 'test-case-assurance';
        const ids = kind === 'story-assurance' ? ['industry-standards','usefulness','design-maturity','market-patterns'] : ['scenario-coverage','execution-clarity','data-reliability','trace-maintainability'];
        result = { summary:`Reviewed ${draftRef} against its supplied native evidence.`, dimensions:ids.map(id=>({id,explanation:'The supplied invoice behavior has an observable status and saved amount.',evidence:[draftRef],recommendation:'Review the declared fixture data before executing.'})), insights:[], limitations:['Native review does not establish execution success.'] };
        if (kind === 'test-case-assurance') {
          if (assuranceFailureMode) {
            const attempt=(assuranceAttempts.get(draftRef)||0)+1;assuranceAttempts.set(draftRef,attempt);
            const invalid=assuranceFailureMode==='persistent'||attempt===1;
            result.insights=[{id:'assertion-gap',priority:'medium',kind:invalid?'data_reliability':'artifact_quality',
              title:'Name the exact amount field',explanation:'The amount assertion needs its exact response field.',evidence:[draftRef],
              affected_fields:['steps'],step_refs:['step:1'],recommendation:'Name the response amount field and compare it with the recorded fixture value.'}];
            if(attempt>1)assert.match(text,/\/insights\/0\/kind/,'The bounded repair receives the precise schema failure.');
          }
          if (expectAutomaticPublication) {
            const generated = await db.prepare("SELECT COUNT(*)::integer AS count FROM test_cases WHERE app_type_id=? AND source_idempotency_key LIKE ? AND automated='no'")
              .get(appId, `workflow-draft:${runningId}:%`);
            assert.equal(generated.count, connectedMode ? connectedGenerated : multiCaseMode?6:2, 'Generated Library cases must already exist before assurance or automation starts');
          }
          const productRef=text.match(/"ref"\s*:\s*"(requirement:[0-9a-f-]+)"/i)?.[1];
          assert.ok(productRef,'Native readiness must cite the supplied product Story, not only its generated case.');
          if (!incompleteReadiness) result.automation_readiness = {status:'ready',summary:'The selected Story supplies its reviewed GET endpoint, fixture response status and amount.',evidence_refs:[productRef],missing_context:[]};
          else if (text.includes('/pipeline-red')) result.automation_readiness = {status:'needs_input',summary:'The fixture needs a reviewed authentication contract.',evidence_refs:[productRef],missing_context:[{kind:'authentication',reason:'Supply the authorized authentication request contract before generating automation.',evidence_refs:[productRef],step_refs:['step:1']}]};
          // The blue response deliberately omits readiness. The real native
          // assurance service must retain its review while marking it unknown.
        }
      } else throw new Error('The local provider received an unsupported model operation.');
      const supportingEvidenceLine = contents.flatMap(content => content.split('\n')).find(line => line.startsWith('{"workflow_sources":'));
      const supportingEvidence = design?.supporting_evidence || (supportingEvidenceLine ? JSON.parse(supportingEvidenceLine) : null);
      calls.push({kind,model:request.model,text,supportingEvidence,json_mode:request.response_format?.type==='json_object',
        trusted_json_guidance:(request.messages||[]).some(message=>['system','developer'].includes(message.role)&&typeof message.content==='string'&&/\bjson\b/i.test(message.content))});
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({id:`fixture-${calls.length}`,model:request.model,choices:[{message:{role:'assistant',content:JSON.stringify(result)},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:100,total_tokens:200}}));
    } catch (error) {
      failures.push(error.message);
      res.statusCode=500;res.end(JSON.stringify({error:{message:error.message}}));
    }
  });
  await new Promise(resolve => provider.listen(0,'127.0.0.1',resolve));
  let runningId;
  try {
    await db.prepare("INSERT INTO role_permissions(role_id,permission_id) SELECT member.role_id,permission.id FROM project_members member CROSS JOIN permissions permission WHERE member.project_id=? AND member.user_id=? AND permission.code IN ('automation.ai','automation.build','data.ai','data.view','knowledge.view','requirement.view','testcase.view') ON CONFLICT DO NOTHING").run(projectId,user.id);
    const integrationId = (await require('../../../../integration/backend/services/integration.service').createIntegration({type:'llm',name:'Disposable native HTTP provider',base_url:`http://127.0.0.1:${provider.address().port}/v1`,api_key:providerCredential,model:'native-http-fixture',config:{project_id:projectId},is_active:true})).id;
    const sprintId=randomUUID(), storyIds=[randomUUID(),randomUUID()];
    await db.prepare("INSERT INTO requirement_iterations(id,project_id,name,state,created_by) VALUES(?,?,?,'active',?)").run(sprintId,projectId,'Native HTTP pipeline Sprint',user.id);
    for (const [index,color] of ['red','blue'].entries()) await db.prepare('INSERT INTO requirements(id,project_id,title,description,additional_fields,iteration_id,revision) VALUES(?,?,?,?,?,?,1)').run(storyIds[index],projectId,`Read ${color} invoice`,`GET https://invoices.example/pipeline-${color} reads a saved invoice.`,{acceptance_criteria:[invoiceExpectedResult,'When comparing fixture amounts, use the selected Test Data Set value for JSON field $.amount.']},sprintId);
    await app.listen({port:0,host:'127.0.0.1'});
    const apiKey=await require('../../services/apiKey.service').createApiKey({user_id:user.id,name:'Disposable Sprint Story reader',scope:'read'});
    const saved=await app.inject({method:'POST',url:'/agentic-workflows/admin/connections',headers,payload:{project_id:projectId,name:'Disposable native Story HTTP',kind:'http',url:`http://127.0.0.1:${app.server.address().port}`,methods:['GET'],authType:'header',header:'X-API-Key',secret:apiKey.key,allowPrivateNetwork:true,timeoutMs:70000}});
    assert.equal(saved.statusCode,200,saved.body);
    const connection=saved.json();
    const stored=await settings.get(connection.id,projectId);
    assert.ok(stored.encryptedSecret?.ciphertext);
    assert.equal(settings.credential(stored),apiKey.key);
    assert.doesNotMatch(saved.body,new RegExp(apiKey.key));
    const node=(id,kind,data={})=>({id,type:'agenticStep',data:{label:id,kind,...data}});
    const nodes=[node('request','trigger'),node('stories','apiTool',{connectionId:connection.id,apiResource:'sprintStories',apiMethod:'GET',timeoutMs:70000}),node('each','loop',{loopAction:'storyPackets',loopSourceKey:'input.items',loopMaxIterations:100}),...['story-assurance','test-case-generation','test-case-assurance','automation-engineer'].map(task=>node(task,'artifactTask',{artifactTask:task,timeoutMs:1800000,aiConfiguration:{context:{mode:'none',token_budget:1200,max_items:4,required:false,focus:''}}})),node('finish','output')];
    const workflows=require('../../../../agentic/backend/services/agenticWorkflow.service');
    const created=await workflows.createWorkflow({project_id:projectId,app_type_id:appId,name:'Disposable native pipeline',trigger_kind:'manual',status:'draft',settings:{maxDurationMs:3600000},nodes,edges:nodes.slice(1).map((item,index)=>({source:nodes[index].id,target:item.id}))},user.id);
    for (const node of created.nodes.filter(node=>node.data.kind==='artifactTask')) {
      assert.ok(node.data.task?.trim());assert.ok(node.data.instructions?.trim());assert.ok(node.data.guardrails?.trim());
    }
    const customInstructions='Use only the selected invoice Story and make its saved amount assertion explicit.';
    const workflow=await workflows.updateWorkflow(created.id,{nodes:created.nodes.map(node=>node.id==='story-assurance'?{...node,data:{...node.data,instructions:customInstructions,guardrails:''}}:node)},user.id);
    const persisted=(await db.prepare('SELECT nodes FROM agentic_workflows WHERE id=?').get(workflow.id)).nodes.find(node=>node.id==='story-assurance').data;
    assert.equal(persisted.instructions,customInstructions);assert.equal(persisted.guardrails,'');
    const input={request_id:randomUUID(),input_payload:{sprint_id:sprintId,integration_id:integrationId,max_cases_per_story:1,generation_instructions:'Draft native invoice Test Cases using the selected Story only.'}};
    const strictReadinessWorkflow={...workflow,nodes:workflow.nodes.map(node=>node.data.artifactTask==='automation-engineer'?{...node,data:{...node.data,readinessPolicy:'require-ready'}}:node)};
    const automaticWorkflow = { ...strictReadinessWorkflow, id: randomUUID(), settings: { ...workflow.settings,
      template_id: 'sprint-automator', library_publication_mode: 'automatic', requires_human_review: false } };
    // The shipped Sprint template now executes the full native chain per Story.
    // Verify the same real HTTP/model/database services through explicit Loop,
    // Continue and Done edges, including receipts from earlier batches.
    connectedMode = true;
    expectAutomaticPublication = true;
    const nodeIds={request:'request',stories:'sprint-stories',each:'each-story',finish:'sprint-output'};
    const versionTwoTemplate={...automaticWorkflow,id:randomUUID(),settings:{...automaticWorkflow.settings,template_version:2},
      nodes:automaticWorkflow.nodes.map(node=>({...node,id:nodeIds[node.id]||node.id,
        ...(node.id==='each'?{data:{...node.data,loopAction:'workflow',loopSourceKey:'input.items',loopBatchSize:'1'}}:{})})),
      edges:[
        {source:'request',target:'sprint-stories'}, {source:'sprint-stories',target:'each-story'},
        {source:'each-story',target:'story-assurance',sourceHandle:'loop'},
        {source:'story-assurance',target:'test-case-generation'}, {source:'test-case-generation',target:'test-case-assurance'},
        {source:'test-case-assurance',target:'automation-engineer'},
        {source:'automation-engineer',target:'each-story',targetHandle:'continue'},
        {source:'each-story',target:'sprint-output',sourceHandle:'done'}
      ]};
    const sprintMigration = require('../../../../agentic/backend/workflows/sprintWorkflowMigration');
    const connectedWorkflow = sprintMigration.upgradeSprintWorkflow(versionTwoTemplate);
    assert.equal(connectedWorkflow.nodes.length,10,'A persisted v2 Sprint graph migrates to the nested case loop and Test Data Generator.');
    const { id: dataSetId } = await require('../../../../testing/backend/services/testDataSet.service').createTestDataSet({
      project_id: projectId, app_type_id: appId, name: 'Reviewed invoice comparison data', mode: 'table',
      columns: ['expected_invoice_amount', 'reviewed_invoice_amount'],
      rows: fixtureAmounts.map(amount => ({ expected_invoice_amount: amount, reviewed_invoice_amount: amount }))
    });
    // Run the current first-party Sprint graph with two cases per Story. The
    // first case has no selected dataset binding; all later cases must run.
    const dataWorkflow = { ...connectedWorkflow, id: randomUUID(), settings: { ...connectedWorkflow.settings, template_version: 9 },
      nodes: connectedWorkflow.nodes.map(item => {
        if (item.id === 'sprint-stories') return { ...item, data: { ...item.data, apiResource: 'workspaceSprintStories', connectionId: '', apiUrl: '', apiPagination: 'cursor' } };
        if (item.id === 'test-case-generation') return { ...item, data: { ...item.data, maxCasesPerStory: 2 } };
        if (item.id === 'test-data-generator') return { ...item, data: { ...item.data, testDataSource: 'dataset', testDataSetId: dataSetId } };
        return item;
      }) };
    assert.ok(sprintMigration.canonicalSprintNodes(dataWorkflow, 9, 'workspaceSprintStories'), 'The dataset test uses the canonical Sprint v9 journey.');
    connectedDataSetMode = true;
    const connectedInput={...input,request_id:randomUUID()};
    const connectedCallStart=calls.length;
    const connectedStart=await runtime.start(dataWorkflow,connectedInput,user);runningId=connectedStart.id;
    await runtime._internals.active.get(connectedStart.id)?.promise;
    const connectedRun=await runtime._internals.store.get(connectedStart.id);
    assert.equal(connectedRun.status,'needs_review',JSON.stringify({output:connectedRun.output_payload,errors:connectedRun.node_results.filter(row=>row.error).map(row=>({id:row.node_id,error:row.error})),failures}));
    const connectedLoop=connectedRun.node_results.find(row=>row.node_id==='each-story');
    const nodeResult = id => connectedRun.node_results.find(row => row.node_id === id);
    const generatedIterations = nodeResult('test-case-generation').iterations;
    assert.ok(generatedIterations.every(row => row.output?.data?.[0]?.cases?.length === 2), JSON.stringify({
      failures, generation: generatedIterations.map(row => ({
        status: row.status, code: row.error_details?.code, error: row.error,
        caseCount: row.output?.data?.[0]?.cases?.length, failure: row.output?.data?.[0]?.test_case_generation?.failure,
        verification: row.output?.verification
      }))
    }));
    for (const iteration of generatedIterations) {
      const [packet] = iteration.output.data;
      assert.ok(packet.test_case_generation.verification.checks.includes('story_outcome_evidence'));
      for (const draft of packet.cases) assert.deepEqual(draft.story_outcome, invoiceOutcomeEvidence);
    }
    const connectedCallsByStage = calls.slice(connectedCallStart).filter(call=>['story-assurance','test-case-generation','test-case-assurance','automation'].includes(call.kind));
    assert.deepEqual(connectedCallsByStage.map(call=>call.kind), [
      'story-assurance','test-case-generation','test-case-assurance','test-case-assurance','automation',
      'story-assurance','test-case-generation','test-case-assurance','automation','test-case-assurance','automation'
    ], 'Every Story processes all of its own cases before the next Story starts.');
    assert.ok(connectedCallsByStage.every(call => fixtureAmounts.every(value => !call.text.includes(value))), 'Selected dataset values stay behind runtime references.');
    assert.equal(connectedLoop.output.total_batches, 2);
    assert.equal(connectedLoop.progress.completed_batches, 2);
    assert.deepEqual([...new Set(connectedLoop.output.data.map(packet => packet.story_id))].sort(), [...storyIds].sort());
    assert.deepEqual(nodeResult('each-test-case').iterations.map(row => row.progress.completed_batches), [2, 2],
      'Each inner loop reports the count for its own Story.');
    for (const task of ['story-assurance','test-case-generation']) {
      const record = nodeResult(task);
      assert.equal(record.iterations.length, 2, task);
      assert.ok(record.iterations.every(iteration => iteration.status === 'completed' && iteration.input.input.length === 1));
      assert.equal(new Set(record.iterations.map(iteration => iteration.output.data[0].story_id)).size, 2);
    }
    const paths = [0, 1].flatMap(storyIndex => [0, 1].map(caseIndex => ['each-story', storyIndex, 'each-test-case', caseIndex]));
    const caseStages = ['test-case-assurance', 'test-data-generator', 'automation-engineer'];
    for (const task of caseStages) {
      assert.deepEqual(nodeResult(task).iterations.map(row => row.iteration_path), paths, task);
      assert.ok(nodeResult(task).iterations.every(row => row.status === 'completed' && row.input.input.length === 1), task);
    }
    const [assessed, prepared, built] = caseStages.map(task => nodeResult(task).iterations.map(iteration => iteration.output.data[0]));
    const identities = rows => rows.map(row => [row.story_id, row.case_index, row.client_id]);
    assert.deepEqual(identities(assessed), identities(prepared));
    assert.deepEqual(identities(prepared), identities(built));
    assert.equal(new Set(identities(built).map(row => JSON.stringify(row))).size, 4);
    assert.ok(assessed.every(row => row.case_assurance.verification.status === 'passed'));
    assert.deepEqual(prepared.map(row => row.test_data.status), ['needs_input', 'ready', 'ready', 'ready']);
    assert.ok(prepared.every(row => row.test_data.source === 'dataset' && row.test_data.test_data_set_id === dataSetId
      && row.test_data.dataset_row_count === fixtureAmounts.length));
    assert.deepEqual(prepared[0].test_data.missing_parameters, ['t.missing_invoice_amount']);
    assert.deepEqual(prepared.slice(1).map(row => row.test_data.parameter_bindings), [
      { 't.reviewed_invoice_amount': 'r.reviewed_invoice_amount' },
      { 't.expected_invoice_amount': 'r.expected_invoice_amount' },
      { 't.reviewed_invoice_amount': 'r.reviewed_invoice_amount' }
    ]);
    const buildIterations = nodeResult('automation-engineer').iterations;
    assert.ok(buildIterations.every(iteration => iteration.output.format === 'automation-scripts-v1'));
    assert.ok(built.every(row => !Object.hasOwn(row, 'test_data')));
    assert.deepEqual(built[0].automation, [null]);
    assert.equal(buildIterations[0].output.verification.status, 'needs_input');
    assert.equal(built[0].automation_input_required[0].code, 'AUTOMATION_DEPENDENCY_MISSING');
    for (const [index, row] of built.slice(1).entries()) {
      const [script] = row.automation;
      const [step] = script.steps;
      const [binding] = Object.values(prepared[index + 1].test_data.parameter_bindings);
      assert.equal(script.validation.status, 'passed');
      assert.equal(script.verification_status, 'unverified');
      assert.equal(typeof script.executable.code, 'string');
      assert.deepEqual(step.api_request.validations.map(({ kind, target, expected }) => [kind, target || null, expected]), [
        ['status', null, '200'], ['json_path', '$.amount', `@${binding}`]
      ]);
      assert.ok(fixtureAmounts.every(value => !script.executable.code.includes(value)));
    }
    const coverage = {
      stories_selected: 2, stories_processed: 2, stories_with_cases: 2, cases_generated: 4,
      cases_assessed: 4, cases_data_ready: 3, cases_data_needing_input: 1, cases_build_reached: 4
    };
    const sprintOutput = nodeResult('sprint-output').output;
    const reportedCoverage = sprintOutput.sprint_coverage;
    assert.deepEqual(Object.fromEntries(Object.keys(coverage).map(key => [key, reportedCoverage[key]])), coverage);
    assert.deepEqual(identities(sprintOutput.data), identities(built));
    assert.deepEqual(sprintOutput.automation_counts, { verified: 0, unverified: 3, failed: 0, needs_input: 1 });
    const publications = await db.prepare(`SELECT tc.automated, tc.automation_status, tc.review_status, tc.ai_generation_review_status,
      links.manual_test_case_id, data.test_data_set_id
      FROM test_cases tc LEFT JOIN automation_case_links links ON links.automation_test_case_id=tc.id
      LEFT JOIN test_case_data_sets data ON data.test_case_id=tc.id WHERE tc.source_idempotency_key LIKE ?`)
      .all(`workflow-draft:${connectedStart.id}:%`);
    assert.equal(publications.length, 7);
    assert.ok(publications.filter(row => row.automated !== 'yes').every(row => row.test_data_set_id === dataSetId),
      'Saved manual cases retain the reviewed dataset for a later case-scoped build.');
    const scriptedCases = publications.filter(row => row.automated === 'yes');
    assert.equal(scriptedCases.length, 3);
    assert.ok(scriptedCases.every(row => row.manual_test_case_id && row.test_data_set_id === dataSetId),
      'Published automation keeps both its manual draft and selected Test Data Set.');
    assert.ok(scriptedCases.every(row => row.automation_status === 'ready' && row.review_status === 'pending'
      && row.ai_generation_review_status === 'pending'), 'Complete scripts are executable while review remains pending.');
    assert.match(connectedRun.output_payload.summary,/Saved 4 manual Test Cases/);
    assert.match(connectedRun.output_payload.summary,/Saved 3 automation Test Cases/);
    const firstAutomationIteration = buildIterations[0];
    assert.ok(storyIds.includes(firstAutomationIteration.output?.data?.[0]?.story_id));
    assert.deepEqual(firstAutomationIteration.iteration_path,['each-story',0,'each-test-case',0]);
    const acceptedHistory=await app.inject({method:'POST',url:`/agentic-workflow-runs/${connectedStart.id}/drafts/accept`,headers,
      payload:{node_id:'automation-engineer',story_index:0,case_index:0,kind:'manual',iteration_path:firstAutomationIteration.iteration_path}});
    assert.equal(acceptedHistory.statusCode,200,acceptedHistory.body);
    assert.equal(acceptedHistory.json().reused,true);
    const invalidHistory=await app.inject({method:'POST',url:`/agentic-workflow-runs/${connectedStart.id}/drafts/accept`,headers,
      payload:{node_id:'automation-engineer',story_index:0,case_index:0,kind:'manual',iteration_path:['foreign-loop',0]}});
    assert.equal(invalidHistory.statusCode,409,invalidHistory.body);
    const connectedCalls=calls.length;
    assert.equal((await runtime.start(dataWorkflow,connectedInput,user)).id,connectedStart.id);
    assert.equal(calls.length,connectedCalls);
    console.log(JSON.stringify({ connected_sprint_v9_verified: coverage, manual_cases_saved: 4, ready_automation_cases_saved: 3 }));
    connectedDataSetMode = false;
    connectedMode = false;
    connectedGenerated = 0;
    expectAutomaticPublication = false;

    const readiness=await runtime.checkReadiness(workflow,'',user,input.input_payload);
    assert.equal(readiness.ready,true,JSON.stringify(readiness.blockers));
    const before=(await db.prepare('SELECT count(*)::INTEGER AS count FROM test_cases WHERE app_type_id=?').get(appId)).count;
    const baselineCallStart = calls.length;
    const started=await runtime.start(workflow,input,user);runningId=started.id;
    await runtime._internals.active.get(started.id)?.promise;
    const completed=await runtime._internals.store.get(started.id);
    assert.equal(completed.status,'completed',JSON.stringify({project_id:projectId,app_type_id:appId,output:completed.output_payload,failures:completed.node_results.filter(row=>row.status==='failed').map(row=>({id:row.node_id,error:row.error,logs:row.logs?.slice(-2)})),provider_failures:failures}));
    const finalNode=completed.node_results.find(row=>row.node_id==='automation-engineer');
    assert.equal(finalNode.output.data[0].story_assurance,undefined,'Public automation output contains only its own stage');
    const final=finalNode.execution_context;
    assert.deepEqual(final.data.map(packet=>packet.story_id).sort(),storyIds.sort());
    for(const packet of final.data) {
      assert.equal(packet.story_assurance.integration.id,integrationId);
      assert.equal(packet.case_assurance[0].integration.id,integrationId);
      assert.equal(packet.automation[0].integration.id,integrationId);
      assert.equal(packet.automation[0].validation.status,'passed');
      assert.equal(packet.automation[0].verification_status,'unverified');
      const [requestStep] = packet.automation[0].steps;
      assert.equal(requestStep.expected_result, invoiceExpectedResult);
      assert.deepEqual(requestStep.api_request.validations.map(({ kind, target, expected }) => [kind, target || null, expected]), [
        ['status', null, '200'], ['json_path', '$.amount', '10']
      ]);
      assert.deepEqual(packet.automation[0].side_effects,{cases_saved:0,target_requests:0,browser_actions:0});
      assert.equal(packet.case_assurance[0].case_fingerprint,nativeTasks.fingerprint(packet.cases[0]));
      assert.equal(packet.case_assurance[0].assurance_review.automation_readiness.status,'ready');
    }
    assert.equal((await db.prepare('SELECT count(*)::INTEGER AS count FROM test_cases WHERE app_type_id=?').get(appId)).count,before,'Native pipeline stages return drafts without saving library records');
    const callCount=calls.length;
    const replay=await runtime.start(workflow,input,user);
    assert.equal(replay.id,started.id);assert.equal(calls.length,callCount,'Replaying the request ID must not dispatch another model call');
    const baselineCalls = calls.slice(baselineCallStart, callCount);
    for(const kind of ['story-assurance','test-case-generation','test-case-assurance','automation']) assert.equal(baselineCalls.filter(call=>call.kind===kind).length,2,kind);
    for(const call of baselineCalls.filter(call=>['test-case-generation','test-case-assurance','automation'].includes(call.kind))) assert.equal(storyIds.filter(id=>call.text.includes(id)).length,1,'Every downstream model call is limited to its one selected Story');
    assert.ok(calls.every(call=>call.model==='native-http-fixture'));
    assert.ok(calls.filter(call=>call.json_mode).every(call=>call.trusted_json_guidance),'Every Sprint JSON-mode adapter retains trusted output guidance when workflow instructions replace feature defaults.');
    assert.ok(calls.every(call=>!call.text.includes(apiKey.key)),'Settings API credentials must never reach the model');
    assert.deepEqual(failures,[]);
    assert.ok(calls.filter(call=>call.kind==='story-assurance').every(call=>call.text.includes(customInstructions)),'The persisted node instructions must reach its real provider request.');
    const manual=await app.inject({method:'POST',url:`/agentic-workflow-runs/${started.id}/drafts/accept`,headers,payload:{node_id:'automation-engineer',story_index:0,case_index:0,kind:'manual'}});
    assert.equal(manual.statusCode,200,manual.body);
    const automated=await app.inject({method:'POST',url:`/agentic-workflow-runs/${started.id}/drafts/accept`,headers,payload:{node_id:'automation-engineer',story_index:0,case_index:0,kind:'automation'}});
    assert.equal(automated.statusCode,200,automated.body);
    assert.equal(automated.json().verification_status,'unverified');
    assert.equal((await db.prepare('SELECT count(*)::INTEGER AS count FROM automation_case_links WHERE automation_test_case_id=? AND manual_test_case_id=?').get(automated.json().id,manual.json().id)).count,1);
    // A grounded endpoint alone cannot make an ambiguous manual outcome executable.
    ambiguousResponse = true;
    const blockedCallStart = calls.length;
    const beforeBlocked=(await db.prepare('SELECT count(*)::INTEGER AS count FROM test_cases WHERE app_type_id=?').get(appId)).count;
    const blockedStart=await runtime.start(workflow,{...input,request_id:randomUUID()},user);runningId=blockedStart.id;
    await runtime._internals.active.get(blockedStart.id)?.promise;
    const blockedRun=await runtime._internals.store.get(blockedStart.id);
    assert.equal(blockedRun.status,'needs_review',JSON.stringify(blockedRun.output_payload));
    const blockedNode=blockedRun.node_results.find(row=>row.node_id==='automation-engineer');
    assert.equal(blockedNode.status,'completed');assert.equal(blockedNode.output.verification.status,'needs_input');
    const blockedIndex=blockedNode.output.data.findIndex(packet=>packet.automation[0]?.completion_status==='blocked');
    assert.ok(blockedIndex>=0, JSON.stringify(blockedNode.output.data));
    const blockedPacket=blockedNode.execution_context.data[blockedIndex];
    const [blockedDraft] = blockedPacket.automation;
    assert.equal(blockedDraft.validation.status,'blocked');
    assert.equal(blockedDraft.verification_status,'unverified');
    assert.deepEqual(blockedDraft.completed_step_ids,[]);
    assert.deepEqual(blockedDraft.pending_step_ids,['draft-step-1']);
    assert.equal(blockedDraft.executable,null);
    assert.match(blockedDraft.blocked_steps[0].required_context[0],/response field/);
    assert.equal(blockedNode.output.data[blockedIndex].automation[0].blocked_steps[0].step_id,'draft-step-1');
    assert.equal(blockedNode.output.data.find((_,index)=>index!==blockedIndex).automation[0].validation.status,'passed');
    const blockedRunAutomationCalls = calls.slice(blockedCallStart).filter(call=>call.kind==='automation');
    assert.equal(blockedRunAutomationCalls.length,1,'The host blocks ungrounded response assertions before drafting automation.');
    assert.match(blockedRunAutomationCalls[0].text,/\/pipeline-red/);
    assert.equal(blockedPacket.case_assurance[0].verification.status,'passed');
    assert.equal(blockedPacket.case_assurance[0].case_fingerprint,nativeTasks.fingerprint(blockedPacket.cases[0]));
    assert.equal((await db.prepare('SELECT count(*)::INTEGER AS count FROM test_cases WHERE app_type_id=?').get(appId)).count,beforeBlocked);
    const blockedManual=await app.inject({method:'POST',url:`/agentic-workflow-runs/${blockedStart.id}/drafts/accept`,headers,payload:{node_id:'automation-engineer',story_index:blockedIndex,case_index:0,kind:'manual'}});
    assert.equal(blockedManual.statusCode,200,blockedManual.body);
    const blockedAutomation=await app.inject({method:'POST',url:`/agentic-workflow-runs/${blockedStart.id}/drafts/accept`,headers,payload:{node_id:'automation-engineer',story_index:blockedIndex,case_index:0,kind:'automation'}});
    assert.equal(blockedAutomation.statusCode,409,blockedAutomation.body);
    assert.equal((await db.prepare('SELECT count(*)::INTEGER AS count FROM test_cases WHERE app_type_id=?').get(appId)).count,beforeBlocked+1);
    incompleteReadiness = true;
    const beforeReadiness=(await db.prepare('SELECT count(*)::INTEGER AS count FROM test_cases WHERE app_type_id=?').get(appId)).count;
    const automationCalls=calls.filter(call=>call.kind==='automation').length;
    const readinessStart=await runtime.start(strictReadinessWorkflow,{...input,request_id:randomUUID()},user);runningId=readinessStart.id;
    await runtime._internals.active.get(readinessStart.id)?.promise;
    const readinessRun=await runtime._internals.store.get(readinessStart.id);
    assert.equal(readinessRun.status,'needs_review',JSON.stringify(readinessRun.output_payload));
    const readinessNode=readinessRun.node_results.find(row=>row.node_id==='automation-engineer');
    assert.equal(readinessNode.status,'completed');assert.equal(readinessNode.output.verification.status,'needs_input');
    assert.deepEqual(readinessNode.execution_context.data.map(packet=>packet.case_assurance[0].assurance_review.automation_readiness.status).sort(),['needs_input','unknown']);
    assert.ok(readinessNode.execution_context.data.every(packet=>packet.automation[0]===null && packet.automation_input_required.length===1 && packet.case_assurance[0].case_fingerprint===nativeTasks.fingerprint(packet.cases[0])));
    assert.equal(calls.filter(call=>call.kind==='automation').length,automationCalls,'Unknown and needs_input assurance must never dispatch automation model requests.');
    const readinessManual=await app.inject({method:'POST',url:`/agentic-workflow-runs/${readinessStart.id}/drafts/accept`,headers,payload:{node_id:'automation-engineer',story_index:0,case_index:0,kind:'manual'}});
    assert.equal(readinessManual.statusCode,200,readinessManual.body);
    const readinessAutomation=await app.inject({method:'POST',url:`/agentic-workflow-runs/${readinessStart.id}/drafts/accept`,headers,payload:{node_id:'automation-engineer',story_index:0,case_index:0,kind:'automation'}});
    assert.equal(readinessAutomation.statusCode,409,readinessAutomation.body);
    assert.equal((await db.prepare('SELECT count(*)::INTEGER AS count FROM test_cases WHERE app_type_id=?').get(appId)).count,beforeReadiness+1);
    // Sprint Automator's explicit automatic policy publishes generated cases
    // before downstream work. Other workflows above keep manual acceptance.
    expectAutomaticPublication = true;
    const autoInput = { ...input, request_id: randomUUID() };
    const automationBefore = calls.filter(call=>call.kind==='automation').length;
    const autoBlocked = await runtime.start(automaticWorkflow, autoInput, user); runningId = autoBlocked.id;
    await runtime._internals.active.get(autoBlocked.id)?.promise;
    const autoBlockedRun = await runtime._internals.store.get(autoBlocked.id);
    assert.ok(['completed','needs_review'].includes(autoBlockedRun.status), JSON.stringify(autoBlockedRun.output_payload));
    const generatedPublication = autoBlockedRun.node_results.find(row=>row.node_id==='test-case-generation').output.library_publication;
    assert.equal(generatedPublication.manual_cases_saved, 2);
    assert.equal(generatedPublication.receipts.length, 2);
    for (const receipt of generatedPublication.receipts) {
      const saved = await db.prepare('SELECT status,automated,ai_generation_source,ai_generation_review_status,review_status,reviewer_id,created_by,source_idempotency_key,ai_generated_at FROM test_cases WHERE id=?').get(receipt.id);
      assert.equal(saved.status, 'draft'); assert.equal(saved.automated, 'no');
      assert.equal(saved.ai_generation_source, 'interactive'); assert.equal(saved.ai_generation_review_status, 'pending');
      assert.equal(saved.review_status, 'pending'); assert.equal(saved.reviewer_id, user.id); assert.equal(saved.created_by, user.id);
      assert.ok(saved.ai_generated_at); assert.ok(saved.source_idempotency_key.startsWith(`workflow-draft:${autoBlocked.id}:`));
      assert.equal(receipt.approved, undefined); assert.equal(receipt.requires_review, true);
    }
    assert.equal(calls.filter(call=>call.kind==='automation').length, automationBefore, 'Strict readiness gaps retain manual publication without dispatching automation');
    const autoCount = (await db.prepare('SELECT COUNT(*)::integer AS count FROM test_cases WHERE source_idempotency_key LIKE ?').get(`workflow-draft:${autoBlocked.id}:%`)).count;
    const callsBeforeReplay = calls.length;
    assert.equal((await runtime.start(automaticWorkflow, autoInput, user)).id, autoBlocked.id);
    assert.equal(calls.length, callsBeforeReplay);
    assert.equal(autoCount, 2);
    // A ready native draft can additionally publish its validated, unverified
    // automation while retaining its generated manual case relationship.
    incompleteReadiness = false; ambiguousResponse = false;
    const autoReady = await runtime.start(automaticWorkflow, { ...input, request_id: randomUUID() }, user); runningId = autoReady.id;
    await runtime._internals.active.get(autoReady.id)?.promise;
    const autoReadyRun = await runtime._internals.store.get(autoReady.id);
    assert.equal(autoReadyRun.status, 'completed', JSON.stringify(autoReadyRun.output_payload));
    const automatic = autoReadyRun.node_results.find(row=>row.node_id==='automation-engineer').output.library_publication;
    assert.equal(automatic.automation_cases_saved, 2);
    for (const receipt of automatic.receipts) {
      assert.equal(receipt.verification_status, 'unverified'); assert.equal(receipt.requires_test_run, true);
      const saved = await db.prepare('SELECT automation_status,review_status,ai_generation_review_status FROM test_cases WHERE id=?').get(receipt.id);
      assert.equal(saved.automation_status, 'incomplete'); assert.equal(saved.review_status, 'pending'); assert.equal(saved.ai_generation_review_status, 'pending');
      assert.equal((await db.prepare('SELECT COUNT(*)::integer AS count FROM automation_case_links WHERE automation_test_case_id=?').get(receipt.id)).count,1);
    }
    // Default successor behavior independently checks the pinned source. A
    // conservative or absent upstream readiness verdict cannot substitute for
    // the real builder's own executable contract validation.
    incompleteReadiness = true;
    const independentWorkflow={...automaticWorkflow,id:randomUUID(),nodes:automaticWorkflow.nodes.map(node=>node.data.artifactTask==='automation-engineer'?{...node,data:{...node.data,readinessPolicy:'verify-inputs'}}:node)};
    const independentStart=await runtime.start(independentWorkflow,{...input,request_id:randomUUID()},user);runningId=independentStart.id;
    await runtime._internals.active.get(independentStart.id)?.promise;
    const independentRun=await runtime._internals.store.get(independentStart.id);
    assert.equal(independentRun.status,'completed',JSON.stringify(independentRun.output_payload));
    const independentNode=independentRun.node_results.find(row=>row.node_id==='automation-engineer');
    assert.deepEqual(independentNode.execution_context.data.map(packet=>packet.case_assurance[0].assurance_review.automation_readiness.status).sort(),['needs_input','unknown']);
    assert.equal(independentNode.output.library_publication.automation_cases_saved,2);
    assert.ok(independentNode.output.data.every(packet=>packet.automation[0].validation.status==='passed'&&packet.automation[0].verification_status==='unverified'));
    // A case-specific generation failure preserves the earlier full case and
    // proceeds to the later case, including real native Library publication.
    // The pinned node limit deliberately differs from the legacy trigger.
    multiCaseMode=true;incompleteReadiness=false;
    const multipleWorkflow={...independentWorkflow,id:randomUUID(),nodes:independentWorkflow.nodes.map(node=>node.data.artifactTask==='test-case-generation'
      ? {...node,data:{...node.data,maxCasesPerStory:3,authoringMode:'structured',generationInstructions:''}}:node)};
    const multipleStart=await runtime.start(multipleWorkflow,{...input,request_id:randomUUID()},user);runningId=multipleStart.id;
    await runtime._internals.active.get(multipleStart.id)?.promise;
    const multipleRun=await runtime._internals.store.get(multipleStart.id);
    assert.equal(multipleRun.status,'needs_review',JSON.stringify(multipleRun.output_payload));
    const multipleNode=multipleRun.node_results.find(row=>row.node_id==='automation-engineer');
    assert.equal(multipleNode.status,'completed');assert.equal(multipleNode.output.outcome,'automation_partial');
    assert.equal(multipleNode.output.failed_case_count,1);
    const red=multipleNode.execution_context.data.find(packet=>packet.story.title.includes('red'));
    assert.deepEqual(red.automation.map(item=>Boolean(item)),[true,false,true]);
    assert.equal(red.automation_failures[0].case_index,1);assert.equal(red.automation_failures[0].code,'AUTOMATION_BUILD_INCOMPLETE');
    assert.deepEqual(red.automation_progress,{completed:2,failed:1,needs_input:0,processed:3,total:3});
    assert.equal(multipleRun.node_results.find(row=>row.node_id==='test-case-generation').output.library_publication.manual_cases_saved,6);
    assert.equal(multipleNode.output.library_publication.automation_cases_saved,5);
    const publicationReplay=await require('../../../../agentic/backend/workflows/acceptDraft').publishNodeArtifacts({run:multipleRun,node:{id:'automation-engineer'},user});
    assert.equal(publicationReplay.receipts.length,5);assert.ok(publicationReplay.receipts.every(receipt=>receipt.reused));
    assert.equal((await db.prepare('SELECT COUNT(*)::integer AS count FROM test_cases WHERE source_idempotency_key LIKE ?').get(`workflow-draft:${multipleRun.id}:%`)).count,11);
    // SpecToScript uses a native workspace Sprint read and waits for the two
    // independent source analyses before entering the existing nested loops.
    connectedMode = true;
    multiCaseMode = false;
    incompleteReadiness = false;
    ambiguousResponse = false;
    connectedGenerated = 0;
    const specCallStart = calls.length;
    const specWorkflow = { ...connectedWorkflow, id: randomUUID(),
      settings: { ...connectedWorkflow.settings, template_id: 'spec-to-script', template_version: 1,
        processing_mode: 'parallel', max_parallel_nodes: 3, source_evidence_nodes: { objects: 'repository-objects', api: 'repository-api', curator: 'repository-curator' } },
      nodes: [
        ...connectedWorkflow.nodes.map(step => step.id === 'sprint-stories'
          ? { ...step, data: { ...step.data, kind: 'apiTool', apiResource: 'workspaceSprintStories', connectionId: '', apiUrl: '' } }
          : step.id === 'each-story' ? { ...step, data: { ...step.data, loopSourceKey: 'input.0.items' } } : step),
        node('repository-objects', 'repositoryAgent', { repositoryAgentType: 'object_repository', repositoryOptional: true }),
        node('repository-api', 'repositoryAgent', { repositoryAgentType: 'api_tests', repositoryOptional: true }),
        node('repository-curator', 'agent', { agentId: 'repository-curator', repositoryOptional: true, prompt: 'Review scoped Invoice bindings.' }),
        node('repository-context', 'aggregator', { mergeMode: 'waitAllAppend' }),
        node('source-barrier', 'aggregator', { mergeMode: 'chooseInput', mergeChooseInput: '1' })
      ],
      edges: [...connectedWorkflow.edges.filter(edge => !(edge.source === 'sprint-stories' && edge.target === 'each-story')),
        { source: 'request', target: 'repository-objects' }, { source: 'request', target: 'repository-api' },
        { source: 'repository-objects', target: 'repository-curator' },
        { source: 'repository-curator', target: 'repository-context', targetHandle: 'input-1' },
        { source: 'repository-api', target: 'repository-context', targetHandle: 'input-2' },
        { source: 'sprint-stories', target: 'source-barrier', targetHandle: 'input-1' },
        { source: 'repository-context', target: 'source-barrier', targetHandle: 'input-2' },
        { source: 'source-barrier', target: 'each-story' }]
    };
    const workers = require('../../../../agentic/backend/agents/repositoryAgents.service');
    const assistant = require('../../../../agentic/backend/services/agenticAssistant.service');
    const stories = require('../../../../manual/backend/services/requirement.service');
    const original = { createRun: workers.createRun, getRun: workers.getRun, respond: assistant.respond, page: stories.getRequirementsPage };
    const scans = [];
    const entered = new Set();
    let releaseSources;
    const allSourcesStarted = new Promise(resolve => { releaseSources = resolve; });
    const startSource = async id => {
      entered.add(id);
      if (entered.size === 3) releaseSources();
      const timeout = AbortSignal.timeout(3000);
      await Promise.race([allSourcesStarted, new Promise((_, reject) => timeout.addEventListener('abort',
        () => reject(new Error('The Sprint read and both source branches must start together.')), { once: true }))]);
    };
    stories.getRequirementsPage = async options => {
      await startSource('sprint');
      return original.page(options);
    };
    workers.createRun = async ({agent_type}, _user, {requestKey}) => {
      scans.push({ type: agent_type, requestKey });
      await startSource(agent_type);
      return { id: agent_type + '-receipt' };
    };
    workers.getRun = async id => ({ status: 'completed', result: { findings: id.startsWith('api_tests') ? {
      test_cases: ['red','blue'].map(color => ({ id: color, title: `Read ${color} invoice`, method: 'GET',
        path: `/pipeline-${color}`, expected_status: 200, evidence: [{ path: 'invoice-routes.js', line: 1 }] }))
    } : { objects: [{ id: 'invoice', screen_name: 'Invoices', object_name: 'Invoice heading', locator: '#invoice',
      locator_kind: 'css', evidence: [{ path: 'invoice-page.tsx', line: 5 }] }] } } });
    assistant.respond = async args => args.agent_id === 'repository-curator'
      ? { transaction: { id: 'curator-session' }, provenance: { generation_mode: 'llm' },
          result: { response: 'Review invoice binding candidates.', readiness: { status: 'ready_for_review' } } }
      : original.respond(args);
    try {
      const specStart = await runtime.start(specWorkflow, { ...input, request_id: randomUUID(),
        input_payload: { ...input.input_payload, source: { type: 'github', repository_url: 'https://github.com/example/ordinary-qa-fixture' } } }, user);
      runningId = specStart.id;
      await runtime._internals.active.get(specStart.id)?.promise;
      const specRun = await runtime._internals.store.get(specStart.id);
      assert.equal(specRun.status, 'completed', JSON.stringify({ failures, nodeErrors: specRun.node_results.filter(item => item.error).map(item => item.error) }));
      assert.deepEqual([...entered].sort(), ['api_tests','object_repository','sprint']);
      assert.deepEqual(scans.map(item => item.type).sort(), ['api_tests', 'object_repository']);
      assert.ok(scans.every(item => item.requestKey.includes(specStart.id)));
      assert.equal(specRun.node_results.find(row => row.node_id === 'each-story').output.total_batches, 2);
      assert.equal(specRun.node_results.find(row => row.node_id === 'automation-engineer').iterations.length, 2);
      const caseCalls = calls.slice(specCallStart).filter(call => ['test-case-generation','automation'].includes(call.kind));
      assert.deepEqual(caseCalls.map(call => call.kind), ['test-case-generation','automation','test-case-generation','automation']);
      const loopPackets = specRun.node_results.find(row => row.node_id === 'each-story').output.data;
      for (const [index, packet] of loopPackets.entries()) {
        const color = packet.story?.title?.includes('red') ? 'red' : 'blue';
        for (const call of caseCalls.slice(index * 2, index * 2 + 2)) {
          assert.equal(call.supportingEvidence?.workflow_sources?.api?.attachment.id, 'api_tests-receipt');
          assert.deepEqual(call.supportingEvidence.workflow_sources.api.candidates.map(item => item.path), [`/pipeline-${color}`]);
        }
      }
      assert.equal((await db.prepare('SELECT COUNT(*)::integer AS count FROM test_cases WHERE source_idempotency_key LIKE ?')
        .get(`workflow-draft:${specStart.id}:%`)).count, 4);
    } finally {
      workers.createRun = original.createRun;
      workers.getRun = original.getRun;
      assistant.respond = original.respond;
      stories.getRequirementsPage = original.page;
    }
    // Exercise the reported failure through the real node, gateway, provider,
    // connected loop and persisted output, rather than mocking native assurance.
    assuranceFailureMode='repair-once';connectedGenerated=0;
    const repairInput={...input,request_id:randomUUID()},repairCallStart=calls.length;
    const repairStart=await runtime.start(connectedWorkflow,repairInput,user);runningId=repairStart.id;
    await runtime._internals.active.get(repairStart.id)?.promise;
    const repairedRun=await runtime._internals.store.get(repairStart.id);
    assert.equal(repairedRun.status,'completed',JSON.stringify(repairedRun.node_results.filter(row=>row.error).map(row=>row.error_details)));
    const repairedAssurance=repairedRun.node_results.find(row=>row.node_id==='test-case-assurance');
    assert.equal(repairedAssurance.iterations.length,2);
    assert.ok(repairedAssurance.iterations.every(row=>row.output.data[0].case_assurance.response_repaired===true));
    assert.equal(calls.slice(repairCallStart).filter(call=>call.kind==='test-case-assurance').length,4,'Each Story case receives exactly one bounded format repair.');
    assert.ok(repairedAssurance.iterations.every(row=>row.output.data[0].case_assurance.assurance_review.insights[0].kind==='artifact_quality'));
    assert.ok(repairedRun.node_results.find(row => row.node_id === 'test-data-generator').iterations
      .every(row => row.output.data[0].test_data.status === 'ready' && row.output.data[0].test_data.source === 'synthetic'));
    assuranceFailureMode='persistent';connectedGenerated=0;
    const failureInput={...input,request_id:randomUUID()},failureCallStart=calls.length;
    const failureStart=await runtime.start(connectedWorkflow,failureInput,user);runningId=failureStart.id;
    await runtime._internals.active.get(failureStart.id)?.promise;
    const failedRun=await runtime._internals.store.get(failureStart.id);
    assert.equal(failedRun.status,'needs_review',JSON.stringify(failedRun.output_payload));
    const failedAssurance=failedRun.node_results.find(row=>row.node_id==='test-case-assurance');
    assert.equal(failedAssurance.status,'completed');
    const failedAssurancePackets=failedAssurance.iterations.flatMap(iteration=>iteration.output.data);
    assert.equal(failedAssurancePackets.length,2);
    assert.ok(failedAssurancePackets.every(packet=>packet.case_assurance.failure.code==='AI_OUTPUT_SCHEMA_VIOLATION'
      && packet.case_assurance.verification.status==='needs_input'));
    assert.doesNotMatch(JSON.stringify(failedAssurancePackets),/model_candidate|Name the exact amount field/);
    const unavailableData=failedRun.node_results.find(row=>row.node_id==='test-data-generator').iterations.flatMap(iteration=>iteration.output.data);
    assert.equal(unavailableData.length,2);
    assert.ok(unavailableData.every(row=>row.test_data.status==='needs_input'),'An unassessed case is never given synthetic fixture data.');
    const incompleteAutomation=failedRun.node_results.find(row=>row.node_id==='automation-engineer');
    assert.equal(incompleteAutomation.status,'completed');
    const incompleteAutomationPackets=incompleteAutomation.iterations.flatMap(iteration=>iteration.output.data);
    assert.equal(incompleteAutomationPackets.length,2);
    assert.ok(incompleteAutomationPackets.every(packet=>packet.automation[0]===null
      && packet.automation_input_required[0].code==='AI_OUTPUT_SCHEMA_VIOLATION'));
    assert.equal(calls.slice(failureCallStart).filter(call=>call.kind==='test-case-assurance').length,4,
      'A failed case is retained while assurance continues on the remaining Story.');
    assert.equal(calls.slice(failureCallStart).filter(call=>call.kind==='automation').length,0);
    const failureDrafts=await db.prepare('SELECT automated,review_status,ai_generation_review_status FROM test_cases WHERE source_idempotency_key LIKE ?').all(`workflow-draft:${failureStart.id}:%`);
    assert.ok(failureDrafts.length>=2,'Failed case assurance retains every already saved manual draft for review.');
    assert.ok(failureDrafts.every(row=>row.automated==='no'&&row.review_status==='pending'&&row.ai_generation_review_status==='pending'),
      'Incomplete assurance never publishes automation and keeps manual cases pending review.');
    const callsAtFailure=calls.length;assert.equal((await runtime.start(connectedWorkflow,failureInput,user)).id,failureStart.id);assert.equal(calls.length,callsAtFailure);
    assert.deepEqual(failures, []);
    return {native_services_real:true,settings_credential_http_real:true,stories:final.data.length,model_provider:'local HTTP response fixture',model_calls:calls.length,request_replay_extra_calls:0,other_workflows_keep_manual_publication:true,native_acceptances:4,known_native_dependency_retains_assessed_manual_draft:true,strict_unknown_and_missing_readiness_extra_automation_calls:0,independent_native_generation_resolves_upstream_readiness:true,readiness_manual_acceptance_preserved:true,blocked_automation_acceptance_rejected:true,all_cases_attempted_after_middle_failure:true,partial_success_library_receipts_idempotent:true,node_generation_limit_overrides_legacy_trigger:true,connected_nested_case_loop_real_pipeline:true,connected_sprint_coverage:coverage,earlier_batch_receipts_and_acceptance_preserved:true,bounded_assurance_repair_in_nested_case_loop:true,incomplete_case_assurance_stays_reviewable_without_stopping_other_stories:true};
  } finally {
    const active=runningId&&runtime._internals.active.get(runningId);
    active?.controller.abort();await active?.promise;
    await new Promise(resolve=>provider.close(resolve));
  }
};
