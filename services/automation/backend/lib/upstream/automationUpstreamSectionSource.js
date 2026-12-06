const {parse}=require('acorn');
const {mapPlaywrightInstructions,prepareSteps,validateMappingResponse,RESPONSE_SCHEMA}=require("../build/automationInstructionMapping");
const {assertGeneratedBrowserSourceQuality,assertionContracts,hasExecutableAssertion,preserveGeneratedAssertions}=require('../build/automationGeneratedProgram');
const {bindUpstreamSourceParameters}=require("./automationUpstreamSourceBindings");
const {restoreSectionLocatorAliases,assertRelativeLocatorFilters}=require('./automationUpstreamSourceAliases');
const {auditAuthoredInputWrites,authoredFixedInputs}=require("./automationUpstreamInputWrites");
const { authoredOutcomeRequirements, assertAuthoredOutcomes, completeDirectNavigationOutcomes, strengthenScopedButtonAssertions, strengthenScopedVisibleTextAssertions, scopeConfirmedFieldAssertions,
 missingAuthoredOutcomes, selectedOptionLabelSource, selectedControlHasInvalidLabelCheck, editableTextOutcomeSource, editableControlHasValueCheck,
 availableOptionOutcomes, availableOptionSource, availableOptionHasVisibilityCheck, groupedFormContract,
 signInControlSource, signInSourceUsesUnsupportedControl,
 authoredNavigationContract, preserveAuthoredNavigation } = require("./automationUpstreamOutcome");
const { authoredActionRequirements, countAuthoredActionsFromSource, assertAuthoredActionSource } = require('./automationUpstreamAuthoredActions');
const fail=(message,code='AUTOMATION_UPSTREAM_BUILD_INCOMPLETE')=>Object.assign(new Error(message),{code,statusCode:422,nonRetryable:true});
const json=value=>typeof value==='string'?JSON.parse(value.replace(/^\s*```(?:json)?\s*/i,'').replace(/\s*```\s*$/,'')):value;
const gapText=(value,redact,limit)=>String(require('@hellotest/platform/backend/src/utils/llmTraceCapture').sanitize({text:redact(String(value))}).payload.text||'').slice(0,limit);
const sourceResponseContract='Return exactly one result. Use {automation_code:"the executable section"} when the requirements and available evidence support source. If specific required input is missing, use {input_required:{reason:"what is missing and why",required_context:["specific missing fixture, locator context or setup"],required_parameters:["exact configured parameter name"]}}. A missing-input response must provide at least one concrete item the user can resolve. Do not include source code in that response.';
const assertionResponseContract=sourceResponseContract.replace('automation_code:"the executable section"','assertions_code:"the executable assertions after the captured actions"');

const { CREDENTIAL_NEED, OPEN_CHOICE, isUiDiscoverable } = require('./automationInputPolicy');
const canonicalParameter = name => String(name || '').trim().replace(/^@/, '').toLowerCase();

/**
 * The model may report missing input, but only a real gap stops a build. A parameter the case never references is not
 * a gap, a parameter that already has a value is not a gap, and a project, date, name, list item or option the case
 * leaves open is a choice for the agent, not something a person must supply. What remains is a referenced value with no
 * source, or a credential the application demands.
 */
function admitInputRequired(input, step, redact, known) {
  const items=(value, count, limit)=>[...new Set((Array.isArray(value)?value:[])
   .filter(item=>typeof item==='string'&&item.trim()).slice(0,count).map(item=>gapText(item.trim(),redact,limit)).filter(Boolean))];
  const context=items(input.required_context,10,300), parameters=items(input.required_parameters,20,100);
  const referenced=new Set((step.parameter_references||[]).map(canonicalParameter));
  const supplied=new Set((known?.supplied||[]).map(canonicalParameter));
  // A referenced parameter that has no value is a gap. An unreferenced name is the model's own invention and a supplied value is no gap.
  const gaps=parameters.filter(name=>referenced.has(canonicalParameter(name))&&!supplied.has(canonicalParameter(name)));
  const needsCredentials=[...context,...parameters.filter(name=>!referenced.has(canonicalParameter(name)))].some(item=>CREDENTIAL_NEED.test(item));
  const configured=['r.username','r.password'].filter(name=>supplied.has(name));
  const credentialGuidance=!needsCredentials?[]:configured.length===2
    ? ['The application shows a sign-in page and this case has no sign-in step. Add steps that sign in with @r.username and @r.password before this section; the Test Environment already provides them.']
    : ['The application requires sign-in. Add the variables username and password (password as a protected value) to the selected Test Environment, then add sign-in steps that use @r.username and @r.password, or select an environment with an authenticated storage state.'];
  // Which control opens a screen, its name, the route and the heading that proves arrival are read off the page, never requested.
  const fixtures=context.filter(item=>!CREDENTIAL_NEED.test(item)&&!OPEN_CHOICE.test(item)&&!isUiDiscoverable(item));
  const required_context=[...credentialGuidance,...fixtures].slice(0,10);
  const required_parameters=[...new Set([...gaps,...(needsCredentials&&configured.length<2?['r.username','r.password'].filter(name=>!supplied.has(name)):[])])].slice(0,20);
  return required_context.length||required_parameters.length?{required_context,required_parameters}:null;
}

function checkSourceResponse(proposal, step, redact, assertionOnly, known) {
 const codeKey=assertionOnly?'assertions_code':'automation_code';
 const code=proposal?.[codeKey], input=proposal?.input_required;
 const competingCode=proposal?.[assertionOnly?'automation_code':'assertions_code'];
 if(competingCode!==undefined)throw fail(`Return only ${codeKey} or a concrete input_required response for this source proposal.`,'AUTOMATION_UPSTREAM_SOURCE_RESPONSE_INVALID');
 if (typeof code==='string'&&code.trim()&&input===undefined) return code;
 if (code===undefined&&input&&typeof input==='object'&&!Array.isArray(input)&&typeof input.reason==='string'&&input.reason.trim()) {
  const admitted=admitInputRequired(input,step,redact,known);
  if(admitted) throw Object.assign(fail('The draft needs the missing application or test-input contract before executable source can be generated.','AUTOMATION_DEPENDENCY_MISSING'),{
   blocked_steps:[{step_id:step.id,reason:gapText(input.reason,redact,500),...admitted}]
  });
  // Not a real gap: the section is authored from the supplied values and the observed or likely controls, as an unverified draft.
  const concrete=(Array.isArray(input.required_context)&&input.required_context.some(item=>typeof item==='string'&&item.trim()))||(Array.isArray(input.required_parameters)&&input.required_parameters.some(item=>typeof item==='string'&&item.trim()));
  if(concrete)throw fail('That is not missing input. Which control opens a screen, its accessible name, the route and the heading that proves arrival are yours to work out from the authored step, the browser observations so far, the steps already performed and the manual case: write the best-supported locator from the authored wording and mark nothing as missing. A project, date, name, list item or option the case leaves open is yours to choose: use the scoped parameter values already supplied, select an observed or typical enabled option, and write the section. Only a referenced parameter with no value, or a credential the application demands, is missing input.','AUTOMATION_UPSTREAM_SOURCE_RESPONSE_INVALID');
 }
 throw fail(`Return either one executable ${codeKey} string or one input_required response with a concrete missing context item or scoped parameter.`,'AUTOMATION_UPSTREAM_SOURCE_RESPONSE_INVALID');
}

/** Present a closed straight-line grammar while preserving source identity.
 * Complex programs continue through the configured mapping model. */
function deterministicSectionInstructions(step,source){
 try{
  const prepared=prepareSteps([{...step,automation_code:source}]),entry=prepared[0];
  const tree=parse(source,{ecmaVersion:'latest',allowAwaitOutsideFunction:true});
  const statements=tree.body.filter(node=>node.type!=='EmptyStatement');
  if(statements.length!==entry.operations.length)return null;
  const aliases=new Map(),descriptions=new Map(),reserved=new Set(['page','playwrightPage','web','expect','params','String','Number','Boolean']);
  const member=node=>node?.type==='MemberExpression'&&!node.computed&&!node.optional?node.property?.name:null;
  const raw=node=>source.slice(node.start,node.end);
  const call=node=>node?.type==='CallExpression'&&!node.optional;
  const page=node=>node?.type==='Identifier'&&['page','playwrightPage'].includes(node.name);
  const value=(node,depth=0)=>{
   if(!node||depth>16)return false;
   if(node.type==='Literal')return true;
   if(node.type==='Identifier')return node.name==='undefined'||aliases.get(node.name)==='value';
   if(node.type==='MemberExpression')return !node.optional&&node.computed&&node.object?.name==='params'&&node.property?.type==='Literal'&&typeof node.property.value==='string';
   if(node.type==='TemplateLiteral')return node.expressions.every(item=>value(item,depth+1));
   if(node.type==='UnaryExpression')return ['!','+','-','~','typeof'].includes(node.operator)&&value(node.argument,depth+1);
   if(node.type==='BinaryExpression'||node.type==='LogicalExpression')return value(node.left,depth+1)&&value(node.right,depth+1);
   if(node.type==='ArrayExpression')return node.elements.every(item=>value(item,depth+1));
   if(node.type==='ObjectExpression')return node.properties.every(property=>property.type==='Property'&&property.kind==='init'&&!property.computed&&!property.method&&!property.shorthand
    &&(value(property.value,depth+1)||locator(property.value,depth+1)));
   return call(node)&&node.callee?.type==='Identifier'&&['String','Number','Boolean'].includes(node.callee.name)&&node.arguments.length===1&&value(node.arguments[0],depth+1);
  };
  const locator=(node,depth=0)=>{
   if(!node||depth>16)return false;
   if(node.type==='Identifier')return aliases.get(node.name)==='locator';
   return call(node)&&['locator','getByRole','getByLabel','getByText','getByPlaceholder','getByTitle','getByAltText','getByTestId','frameLocator','first','last','nth','filter'].includes(member(node.callee))
    &&(page(node.callee.object)||locator(node.callee.object,depth+1))&&node.arguments.every(item=>value(item,depth+1));
  };
  const propertyName=property=>property.key.name??property.key.value;
  const option=(node,name)=>node?.type==='ObjectExpression'?node.properties.find(property=>propertyName(property)===name)?.value:undefined;
  const describe=node=>{
   if(!node)return '';
   if(node.type==='Literal')return node.regex?'matching pattern '+node.regex.pattern:node.value===null?'null':String(node.value);
   if(node.type==='Identifier')return descriptions.get(node.name)||(page(node)?'Page':node.name);
   if(node.type==='MemberExpression'&&node.object?.name==='params'&&typeof node.property?.value==='string'){
    const {normalizeParameterKey}=require('@hellotest/platform/backend/src/utils/stepParameterResolution');
    return require('@hellotest/platform/backend/src/utils/parameterNames').tokenFor(normalizeParameterKey(node.property.value));
   }
   if(node.type==='ArrayExpression')return node.elements.map(describe).join(', ');
   if(node.type==='ObjectExpression')return node.properties.map(property=>{
    const name=propertyName(property);
    const label=name==='waitUntil'?'wait until':name==='index'?'tab index':name;
    const summary=describe(property.value);
    return label+' '+summary+(name==='timeout'&&property.value?.type==='Literal'&&typeof property.value.value==='number'?' ms':'');
   }).join(', ');
   if(call(node)&&node.callee?.type==='Identifier'&&['String','Number','Boolean'].includes(node.callee.name))return describe(node.arguments[0]);
   if(call(node)&&locator(node)){
    const method=member(node.callee), receiver=node.callee.object;
    const first=describe(node.arguments[0]);
    const prefix=page(receiver)?'':describe(receiver)+' → ';
    switch(method){
     case 'getByRole': return prefix+[describe(option(node.arguments[1],'name')),first].filter(Boolean).join(' ');
     case 'getByLabel':case 'getByPlaceholder':return prefix+first+' field';
     case 'getByText': return prefix+'Text '+first;
     case 'getByTestId':return prefix+'Test ID '+first;
     case 'getByTitle':return prefix+'Title '+first;
     case 'getByAltText':return prefix+'Image '+first;
     case 'frameLocator':return prefix+'iframe '+first;
     case 'nth':return describe(receiver)+' item '+(node.arguments[0]?.type==='Literal'&&typeof node.arguments[0].value==='number'?node.arguments[0].value+1:first);
     case 'first':case 'last':return describe(receiver)+' '+method+' item';
     case 'filter':return describe(receiver)+' filtered by '+first;
     default:return prefix+first;
    }
   }
   return 'calculated value';
  };
  const labels={goto:'Open URL',goBack:'Go back',goForward:'Go forward',reload:'Reload page',click:'Click',dblclick:'Double click',fill:'Type',type:'Type',pressSequentially:'Type',press:'Press',selectOption:'Select',check:'Check',uncheck:'Uncheck',setChecked:'Set checked',hover:'Hover',focus:'Focus',scrollIntoViewIfNeeded:'Scroll to',waitFor:'Wait for element',waitForURL:'Wait for URL',waitForTimeout:'Wait',waitForLoadState:'Wait for page',waitForSelector:'Wait for element',setInputFiles:'Upload file'};
  const keyboardLabels={press:'Press key',type:'Type using keyboard',insertText:'Insert text using keyboard',down:'Hold key',up:'Release key'};
  const webLabels={switchTab:'Switch tab',waitForCurrentTabClosed:'Wait for popup to close',waitForRecordedReadiness:'Wait for recorded page readiness',waitForRecordedTarget:'Wait for recorded target readiness'};
  const instructions=[];
  for(const [index,node] of statements.entries()){
   const operation=entry.operations[index];
   if(operation.start!==node.start||operation.end!==node.end||operation.depth!==0||raw(node).length>2000)return null;
   let label,args,kind;
   if(node.type==='VariableDeclaration'&&node.kind==='const'){
    for(const declaration of node.declarations){
     if(declaration.id?.type!=='Identifier'||reserved.has(declaration.id.name)||aliases.has(declaration.id.name))return null;
     const type=locator(declaration.init)?'locator':value(declaration.init)?'value':null;
     if(!type)return null;
     descriptions.set(declaration.id.name,describe(declaration.init));
     aliases.set(declaration.id.name,type);
    }
    label=node.declarations.length===1&&aliases.get(node.declarations[0].id.name)==='locator'?'Find field':'Set value';
    args=node.declarations.map(declaration=>declaration.id.name+' = '+descriptions.get(declaration.id.name));kind='setup';
   }else{
    if(node.type!=='ExpressionStatement'||node.expression?.type!=='AwaitExpression'||!call(node.expression.argument))return null;
    const expression=node.expression.argument,method=member(expression.callee),receiver=expression.callee.object;
    let expectation=receiver,negated=false;
    if(member(expectation)==='not'){negated=true;expectation=expectation.object;}
    const soft=call(expectation)&&member(expectation.callee)==='soft'&&expectation.callee.object?.name==='expect';
    if(call(expectation)&&(expectation.callee?.name==='expect'||soft)){
     if(!hasExecutableAssertion(raw(node))||expectation.arguments.length<1||expectation.arguments.length>2
      ||!(page(expectation.arguments[0])||locator(expectation.arguments[0])||value(expectation.arguments[0]))
      ||!expectation.arguments.slice(1).every(item=>value(item))||!expression.arguments.every(item=>value(item)))return null;
     label=`Verify ${method.replace(/^to(?:Be|Have)?/,'').replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase()}${soft?' (soft)':''}${negated?' (not)':''}`;
     args=[describe(expectation.arguments[0]),...expression.arguments.map(describe),...expectation.arguments.slice(1).map(item=>'message '+describe(item))];kind='assertion';
    }else{
     const isLocator=locator(receiver),isKeyboard=member(receiver)==='keyboard'&&page(receiver.object);
     const methods=page(receiver)||isLocator?labels:isKeyboard?keyboardLabels:receiver?.name==='web'?webLabels:null;
     if(!methods||!Object.hasOwn(methods,method)||!expression.arguments.every((item,index)=>value(item)||methods===webLabels&&method==='waitForRecordedTarget'&&index===0&&locator(item)))return null;
     label=methods[method];args=[...(isLocator?[describe(receiver)]:[]),...expression.arguments.map(describe)];kind='action';
    }
   }
   if(operation.kind!==kind||args.length>12||args.some(argument=>argument.length>2000))return null;
   instructions.push({operation_id:operation.operation_id,kind:operation.kind,depth:operation.depth,label,args:args.filter(Boolean)});
  }
  return validateMappingResponse({schema:RESPONSE_SCHEMA,steps:[{step_id:entry.step_id,source_sha256:entry.source_sha256,instructions}]},prepared);
 }catch{return null;}
}

/** Display-only mapping of validated source. Native execution and offline
 * previews share its bounded retry and source-preserving custom fallback. */
async function mapGeneratedSectionInstructions({step,source,complete,guard=async()=>{},onProgress=async()=>{},identity=id=>({step_id:id,active_step_id:id}),onStage=()=>{},signal}){
 let mapping,mappingFeedback,mappingWarning;
 onStage('mapping');
 await onProgress({phase:'automation.agent.instructions.started',message:`Mapping section ${step.step_order} to readable instructions.`,details:{...identity(step.id),step_order:step.step_order}});
 signal?.throwIfAborted();await guard();signal?.throwIfAborted();
 mapping=deterministicSectionInstructions(step,source);
 if(mapping)return {automation_instructions:mapping.steps[0]};
 for(let attempt=0;attempt<2;attempt++){
  try{mapping=await mapPlaywrightInstructions({steps:[{...step,automation_code:source}],signal,validationFeedback:mappingFeedback,complete:input=>complete({phase:'upstream_instruction_mapping',step,prompt:[input.systemPrompt,input.prompt].join('\n\n')})});break;}
  catch(error){
   if(require("../build/automationProgressDiagnostics").isCriticalAutomationError(error))throw error;
   const mappingRejection=['AUTOMATION_INSTRUCTION_MAPPING_INVALID','AI_INVALID_JSON','AI_OUTPUT_SCHEMA_VIOLATION'].includes(error.code);
   const providerFailure=error.code==='AI_OUTPUT_TRUNCATED'
    || /^(?:LLM_|MODEL_|DEPENDENCY_)/.test(error.code||'')&&!/CANCELLED|REQUEST_CLOSED/.test(error.code||'');
   if(!mappingRejection&&!providerFailure)throw error;
   await guard();
   signal?.throwIfAborted();
   mappingFeedback={code:error.code,...(error.validation_feedback?{validation_feedback:error.validation_feedback}:{})};
   if(attempt===1||!mappingRejection){
    // Display conversion must not discard an already validated executable
    // section. Preserve exact source identity and every operation, including
    // custom callbacks and control flow, without claiming a semantic mapping.
    const prepared=prepareSteps([{...step,automation_code:source}]);
    mapping=validateMappingResponse({schema:RESPONSE_SCHEMA,steps:prepared.map(entry=>({
     step_id:entry.step_id,source_sha256:entry.source_sha256,instructions:entry.operations.map(operation=>({
      operation_id:operation.operation_id,kind:operation.kind,depth:operation.depth,label:'Run custom code',args:[],
      detail:'Executes the unchanged source for this operation. Review Source for its complete behavior.'
     }))
    }))},prepared);
    mappingWarning={error_code:error.code||'AUTOMATION_INSTRUCTION_MAPPING_UNAVAILABLE',status:'fallback',display_mode:'custom_source',attempts:attempt+1};
    await onProgress({phase:'automation.agent.instructions.fallback',level:'warning',message:`Section ${step.step_order} retains its executable source as custom instructions because display mapping is unavailable.`,details:{...identity(step.id),...mappingWarning}});
    break;
   }
  }
 }
 return {...(mapping?{automation_instructions:mapping.steps[0]}:{}),...(mappingWarning?{instruction_mapping_warning:mappingWarning}:{})};
}

function validateAuthoredSource(source, step, {
 actions = authoredActionRequirements(step.action),
 outcomes = authoredOutcomeRequirements(step),
 retainedSource = ''
} = {}) {
 if (actions.length) assertAuthoredActionSource(source, actions, retainedSource);
 assertAuthoredOutcomes(source, outcomes);
 const inputAudit = auditAuthoredInputWrites({ step, source });
 if (inputAudit.fixture_write_missing) throw fail('The executable section must include an awaited native input or selection for the authored form action. Use the configured values and observed controls, or report the unresolved input.', 'AUTOMATION_UPSTREAM_AUTHORED_INPUT_REQUIRED');
 if (inputAudit.missing_fixed_literal_count) throw fail('The executable section must retain the exact authored text or dropdown option as an awaited write. An observed alternative or matching default cannot substitute for the fixed input.', 'AUTOMATION_UPSTREAM_AUTHORED_INPUT_REQUIRED');
 if (inputAudit.missing_parameter_references.length) throw fail(inputAudit.input_kind === 'option'
  ? 'The executable section must select the explicitly configured option using its scoped parameter. Use selectOption for a native select or an observed role=option locator for a custom control. A default value or assertion cannot replace the selection.'
  : 'The executable section must perform its explicitly authored Fill/Type/Enter action with the scoped input parameter. A default value or assertion cannot replace that write.', 'AUTOMATION_UPSTREAM_AUTHORED_INPUT_REQUIRED');
}

/** Source/model work only. Native execution and persistence belong to callers. */
async function generateUpstreamSectionSource({suppliedParameterNames=[],step,startUrl,emitted,lockedNativeActions='',brief='',taskContext,sourceContext,sourceBindings,privateScope,completed=[],interactive=true,authoringOnly=false,authoredActionReceipts,retainSavedAssertions=true,referenceImages=[],sourceOutcomes,dialogAssertionTargets,selectedLabel,availableOption,editableTexts=[],complete,validate,guard=async()=>{},redact=value=>value,onProgress=async()=>{},identity=id=>({step_id:id,active_step_id:id}),onStage=()=>{},signal}){
 const {validateSectionSource,preserveNativeActions}=require("./automationUpstreamEngineer");
 const outcomes = [...(sourceOutcomes||authoredOutcomeRequirements(step))];
 const signInOutcomes = outcomes.filter(outcome=>outcome.kind==='sign-in control');
 if(selectedLabel)outcomes.push(selectedLabel);
 const availabilityOutcomes=availableOptionOutcomes(availableOption);
 outcomes.push(...editableTexts,...availabilityOutcomes);
 const navigation = authoredNavigationContract(step,startUrl,emitted);
 const fixedInputs=authoredFixedInputs(step.action).filter(input=>input.literal);
 const fixedInputLiterals={text:fixedInputs.filter(input=>input.kind==='text').map(input=>input.expression),option:fixedInputs.filter(input=>input.kind==='option').map(input=>input.expression)};
 const actions = authoredActionRequirements(redact(String(step.action || '')));
 const confirmedActionCount = interactive ? Number.isSafeInteger(authoredActionReceipts) && authoredActionReceipts >= 0 && authoredActionReceipts <= actions.length
  ? authoredActionReceipts : countAuthoredActionsFromSource(emitted,actions) : 0;
 const actionContract = actions.length ? {
  authored_actions: actions, confirmed_authored_actions: confirmedActionCount,
  authored_action_contract: 'Keep the listed named controls in order. For actions that did not run live, use an awaited native action against the exact named control or report the missing observed locator contract. Preserve the confirmed native prefix.'
 } : {};
 const outcomeContract = outcomes.length ? {
  authored_outcomes: outcomes,
  authored_outcome_contract: "Include an awaited assertion for each recognized outcome on its named control or current page after the final action. If an outcome has an observed_role, use getByRole with that role, its exact observed target name, and exact: true. A matcher prefixed with ! uses .not. Keep exact authored literals fixed and compare scoped data through the corresponding params key. Also retain any other outcomes described in the full authored expected result."
 } : {};
 outcomeContract.scoped_button_assertion_contract = 'For a named button in a dialog, scope the assertion to the observed dialog and use the full observed button name with exact:true. Close and information buttons can share a part of the submit label. Keep explicitly authored partial-name and pattern checks as written. Preserve every native action locator.';
 outcomeContract.scoped_text_assertion_contract = 'For a visible exact text value, use the observed named dialog, region, or record scope. A collapsed editor can retain hidden DOM copies, so apply filter({ visible: true }) to the exact text query used by toBeVisible. Keep distinct visible matches strict. A platform label in another row cannot establish the platform in the authored row.';
 outcomeContract.parameterized_record_locator_contract = 'Use exact:true for a data-dependent getByRole name or getByText label that identifies the required saved record. Match the complete user-facing label, including any observed prefix or suffix. For example, a heading whose full name is the configured data uses getByRole("heading", {name:params["t.name"], exact:true}). Never index repeated candidate records.';
 outcomeContract.section_binding_contract = 'The browser carries its current page into this section. Every section runs in a fresh JavaScript body, so declare every locator and helper variable in the current source. Previous source provides context about the prior actions and observed targets. Use its applicable locator expression on the supplied page, and do not copy the earlier action.';
 if(selectedLabel)outcomeContract.selected_option_label_assertion = {
  source: selectedOptionLabelSource(selectedLabel),
  instruction: 'The live snapshot confirmed the visible label under this combobox. Verify the selected option text after the action. The submitted value and the static selected HTML attribute do not establish this visible selection.'
 };
 const groupedScope=groupedFormContract(step,selectedLabel)?.outstanding;
 if(groupedScope?.length)outcomeContract.authored_form_scope = {
  requirements:groupedScope.map(item=>Object.fromEntries(Object.entries(item).map(([key,value])=>[key,redact(value)]))),
  instruction:'Preserve the live action locators. Verify each listed scope or retained state using the current observed container and related controls. Scope any field result to its authored container and assert the retained state on the same row when the authored result relates them. A confirmed field value alone does not establish either requirement.'
 };
 if(editableTexts.length)outcomeContract.rich_text_assertions = {
  source: editableTexts.map(editableTextOutcomeSource),
  instruction: 'These observed rich text controls need exact scoped text assertions in TestEngine. Preserve plain input value checks. Do not assert a DOM value for a rich text control or substitute a page-wide text locator.'
 };
 if(signInOutcomes.length)outcomeContract.sign_in_control_assertions = {
  source:signInOutcomes.map(signInControlSource),
  instruction:'Use the confirmed sign-in controls with their exact observed native role and accessible name. Keep configured identity data under the original parameter binding.'
 };
 if(availableOption)outcomeContract.available_option_assertions = {
  source: availabilityOutcomes.map(availableOptionSource),
  instruction: 'Assert one exact, enabled option inside the named native dropdown. It need not be selected or visible as page text. Preserve the current selection.'
 };
 const fixedAssertions = {};
 if(navigation) fixedAssertions.goto = [navigation.route.href, navigation.entry?.href].filter(Boolean);
 const fixedOutcomeNames = outcomes.flatMap(outcome=>[outcome.target,outcome.option_label,outcome.region?.name].filter(Boolean));
 for (const { expected, required_matchers } of outcomes) if (Object.hasOwn(expected || {}, "literal")) {
  (fixedAssertions[required_matchers[0]] ||= []).push(expected.literal);
 }
 const retainedAssertions = retainSavedAssertions ? assertionContracts(step.automation_code, { coalesceAdjacent: true }) : [];
 const retainedOracleContext = retainedAssertions.length ? {
  retained_assertion_contract: 'Preserve these saved assertion matchers, polarity, scoped expected values and awaited execution. Use the current observed target. Add newly authored checks without deleting or weakening the existing assertions.',
  retained_assertions: retainedAssertions.map(assertion => redact(assertion))
 } : {};
 const secretsByParameter = Object.fromEntries(Object.entries(sourceBindings.secretBindings || {}).map(([environmentKey, parameter]) => [parameter, sourceBindings.secrets?.[environmentKey]]));
 const preservationOptions = {
  parameters: { ...sourceBindings.parameterValues, ...secretsByParameter },
  resolveParameter: key => Object.hasOwn(secretsByParameter, key) ? secretsByParameter[key] : sourceBindings.parameterValues?.[key]
 };
 const previousSources=completed.filter(item=>typeof item.automation_code==='string').map(item=>item.automation_code);
   let source,feedback,assertionOnly=false;
   const reportSourceCorrection = async (attempt, code) => {
    if (attempt >= 2) return;
    await onProgress({ phase: 'automation.agent.source.correction', level: 'warning',
     message: `Revising the executable source for section ${step.step_order} using the retained browser evidence.`,
     details: { ...identity(step.id), step_order: step.step_order, attempt: attempt + 1, retry_attempt: attempt + 2,
      retry_scope: 'source_only', error_code: code } });
   };
   onStage('source');
   for(let attempt=0;attempt<3;attempt++){
    await guard();
    await onProgress({phase:'automation.agent.source.started',message:`Generating executable Playwright instructions for section ${step.step_order}.`,details:{...identity(step.id),step_order:step.step_order,attempt:attempt+1}});
    let proposal;
    try{
     const sourcePrompt={task:'Save this section as executable Playwright JavaScript. Use native MCP emitted mutations as the action authority, preserve those performed mutations exactly once and in order, and include executable expect assertions for every authored expected UI state based on actual observed evidence. For example, visible and enabled requires both toBeVisible and toBeEnabled; verify focus with toBeFocused and editability with toBeEditable when authored. A later click or actionability check does not replace this section’s explicit state assertions. A trusted task_context.browser_context receipt with applies_to_current_section_setup=true establishes only the initial owned fresh-context fixture before first navigation. Verify the authored application guest state separately; never assert cookies remain empty after loading, invent a context reset, or use a constant assertion to simulate lifecycle proof. Historical receipts do not establish later fresh-session actions, and future external/attach execution requires its own declared fixture. task_context is prompt evidence, not a runtime variable: do not invent lifecycle bindings/helpers or assert receipt constants. Retain actual native guest UI assertions; context creation belongs to the declared runner fixture. Use page and expect supplied by HelloTest; preserve any exact host-issued web.switchTab selection receipt after its native popup-opening action. The page binding follows this reviewed selection for assertions in this section and later sections. Tab receipts identify an existing native-observed tab by both index and URL; never invent, remove or alter them. Do not create or close tabs. No imports, exports, test wrappers, process, require, eval, arbitrary network calls, custom fixtures or new browser contexts. Native emitted secret process.env accesses must be retained for host parameter binding. Do not copy refs as CSS locators. Use direct getByRole/getByLabel chains, native generated locators, and frameLocator for observed iframes. Preserve completed sections: this source executes immediately after them, never navigate back or redo previous actions. Do not replay the browser to correct source. This is a native expression program: use params["r.name"] for every configured data binding, including direct arguments, URL concatenation and template fragments. Never compose @scope token strings or depend on runtime string interpolation. Keep ordinary literal content literal; the host adds the versioned binding marker and normalizes native public samples and secret expressions without changing the native action authority. For read-only preview synthesize an unverified plan from observed controls and supplied requirements. If a section only verifies the current state, save assertions rather than inventing a click. An authored Fill, Type or Enter command must retain its input write with the exact scoped parameter; matching defaults or assertions cannot replace it. Playwright actions and expect assertions auto-wait for their conditions, so do not add duplicate visible waits before actions. When observed evidence shows a delayed element or loading overlay, add an awaited locator.waitFor({state:"visible"|"hidden"}) or retrying expect check before dependent work and use the configured assertion timeout. Do not add fixed sleeps or wait for networkidle as a generic readiness check. Keep navigation readiness separate from the final outcome assertions.',response_contract:sourceResponseContract,navigation_wait_contract:'This contract applies to native saved Playwright source, not typed MCP or recorded-ledger operations. Never invent an unsupported typed wait tool or discard an explicit wait while lowering source. When the authored final outcome includes a URL or route transition, including a hash or History API SPA route after a successful submission, preserve the action exactly once and await page.waitForURL with the identical expected URL or regex and {waitUntil:"commit"} before retaining the original exact URL and business-result assertions. Omit the wait timeout to inherit the configured engine navigation budget; preserve any explicitly authored wait or assertion timeout. Do not increase an expect timeout, substitute a successful API response for the final route or business assertions, repeat the submission, or add a route wait to an action with no grounded route postcondition.',native_locator_contract:'For an observed iframe table, prefer a row filtered by full parameterized identity with hasText for portability, then assert cells within that row. If using has/hasNot, outer and inner locators must share the identical native frame prefix; equivalent but differently written iframe selectors can fail. Use exact:true for named record links and named metadata cells so a type such as Onboarding does not also match the record-name cell. getByRole options do not include hasText/has/hasNot; append .filter({hasText: fullParameterizedIdentity}) to getByRole("row") instead of passing filter fields into getByRole.',runner_assertion_contract:'This native step runner supplies page and expect without Playwright Test testInfo or snapshot baseline state. Do not emit toMatchAriaSnapshot, toHaveScreenshot or toMatchSnapshot, even with inline text. Upstream browser_verify_list_visible can emit a main-body ARIA snapshot while its actual observed target was inside an iframe; that generated assertion cannot execute here and does not establish main-page body contents. Preserve native actions exactly, choose the actual observed iframe/locator, and cover every authored item with supported awaited toBeVisible, toHaveText or toHaveCount assertions. Correct source without replaying browser actions.',native_assertion_contract:'Native emitted assertions are evidence, not mandatory source statements. Replace unsupported, ambiguous or unnecessary intermediate assertions with supported checks for the authored final expected result. Native mutations must remain exactly once and in order.',expected_result_contract:'For a named-record expectation, use the full authored composite identity: template text plus the configured first name and last name where authored. Do not replace it with a broad template prefix or choose .first() to hide ambiguous matches. Keep authored final-result assertions after the final authored action. For table records, select the unique row using the full parameterized identity and assert type, status and other authored metadata within that same row. Never use table-wide metadata cells or index them with .first(), .last() or .nth(). For a named details panel, use the observed visible region or dialog and scope its record fields there. A visually hidden heading can label that region without being a suitable visibility assertion. An intermediate-state assertion does not establish the final outcome. Preserve successful native actions without replay.',authoring_contract:authoringOnly?'Live validation is blocked. Do not call browser tools or claim this plan executed. Retain every confirmed native mutation as the exact ordered prefix, then append only the remaining authored actions as an unverified plan. Preserve fixed expected values even when the observed application contradicts them. Use observed controls and explicit authored requirements; never invent working credentials, existing fixtures or unsupported selectors. Earlier generated-but-unexecuted sections describe planned state, not current live page evidence. If a necessary executable contract cannot be grounded, return {input_required:{reason:"specific missing contract",required_context:[],required_parameters:[]}} instead of inventing it.':undefined,live_validation:sourceContext.live_validation,authoring_only:authoringOnly,interactive,brief,task_context:taskContext,step:{id:step.id,step_order:step.step_order,action:step.action,expected_result:step.expected_result},parameters:sourceBindings.parameterValues,private_parameter_tokens:privateScope.references,private_parameter_availability:privateScope.availability,native_emitted_code:redact(emitted),final_observation:sourceContext.latest_observation,current_page_snapshot:sourceContext.current_page_snapshot,observations:sourceContext.observations,observation_delivery:sourceContext.delivery,previous_source:completed.slice(-2).map(item=>item.automation_code),...retainedOracleContext,...actionContract,...outcomeContract,feedback};
     const prompt=JSON.stringify(assertionOnly?{
      ...sourcePrompt,
      task:'Write only the executable Playwright assertions that follow the captured actions. The host adds those actions unchanged and in order. Use the current observed page, scoped locators, params expressions and supported awaited expect matchers. A locator declaration for an assertion is allowed. Preserve every authored expected result and any saved assertions. Do not include browser actions or repeat the native prefix. If a required outcome cannot be grounded, report the precise missing context.',
      response_contract:assertionResponseContract,
      authoring_contract:authoringOnly?'The browser is no longer being driven. Use the last live observation and keep the section unverified.':undefined,
      authored_action_contract:undefined,
      native_emitted_code:redact(lockedNativeActions),
      previous_source:undefined
     }:sourcePrompt);
     // Validate the complete serialized phase prompt with the shared transport
     // policy. Primary Story, authored requirements and native action source
     // remain intact; oversized inputs fail explicitly instead of being sliced.
     require('@hellotest/platform/backend/src/utils/llmRequestPolicy').assertInputBudget({messages:[{role:'user',content:prompt}]});
     proposal=json(await complete({phase:'upstream_source',step,prompt,referenceImages}));
    }
    catch(error){
     if(!(error instanceof SyntaxError)&&!['AI_INVALID_JSON','AI_OUTPUT_TRUNCATED'].includes(error.code))throw error;
     // Correct only the buffered source response. Native actions are already
     // retained and must never be repeated to repair a serialization error.
     feedback=assertionOnly
       ? 'Return valid compact JSON with one assertions_code string containing just the required post-action checks.'
       : error.code==='AI_OUTPUT_TRUNCATED'
       ? 'The response exceeded its output budget. Return only a compact automation_code JSON string with the current section’s required statements. Omit comments, earlier sections, optional checks and explanation. Keep every authored action and assertion.'
       : 'Return valid JSON with one automation_code string containing the retained native Playwright statements and supported authored assertions. No browser actions were replayed.';
     if(attempt===2)throw fail('The source model did not return valid executable-section JSON after three proposals. No browser actions were replayed.',error.code||'AI_INVALID_JSON');
     await reportSourceCorrection(attempt,error.code||'AI_INVALID_JSON');
     continue;
    }
    try{
     const generated=checkSourceResponse(proposal,step,redact,assertionOnly,{supplied:[...suppliedParameterNames,...Object.keys(sourceBindings?.parameterValues||{}).filter(name=>String(sourceBindings.parameterValues[name]??'').trim()&&!/^\[(?:Required|Missing):/i.test(String(sourceBindings.parameterValues[name]))),...Object.values(sourceBindings?.secretBindings||{})]});
     if(assertionOnly){
      const operations=deterministicSectionInstructions(step,generated)?.steps[0].operations||[];
      if(!operations.some(operation=>operation.kind==='assertion')||operations.some(operation=>!['setup','assertion'].includes(operation.kind))){
       throw fail('Return only supported awaited expect checks and their immutable locator or value declarations after the confirmed actions.','AUTOMATION_UPSTREAM_SOURCE_RESPONSE_INVALID');
      }
     }
     const proposedSource=restoreSectionLocatorAliases(assertionOnly?`${lockedNativeActions}\n${generated}`:generated,previousSources);
     privateScope.assertSource(proposedSource);
     const navigatedSource=preserveAuthoredNavigation(proposedSource,navigation,{repair:!interactive&&!authoringOnly});
     const completedSource=!interactive&&!authoringOnly
      ? completeDirectNavigationOutcomes(navigatedSource,step,outcomes,emitted) : navigatedSource;
     if(selectedLabel&&selectedControlHasInvalidLabelCheck(completedSource,selectedLabel))throw fail(
      'This authored outcome checks the visible selected option. Assert its option:checked text instead of the combobox machine value or the static selected attribute.',
      'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE');
     if(editableTexts.some(outcome=>editableControlHasValueCheck(completedSource,outcome)))throw fail(
      'This rich text control has no scalar DOM value. Use the exact scoped text assertion and preserve separate plain input checks.',
      'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE');
     if(availableOption&&availableOptionHasVisibilityCheck(completedSource,availableOption))throw fail(
      'The authored dropdown outcome is option availability. Assert one exact enabled option inside the named control without requiring popup visibility or selection.',
      'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE');
     if(signInOutcomes.length&&signInSourceUsesUnsupportedControl(completedSource,signInOutcomes))throw fail(
      'Use the supplied exact native role and accessible-name locators for the confirmed sign-in controls. Functional names in the case identify the credential roles.',
      'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE');
     const confirmedFields=outcomes.filter(outcome=>outcome.kind==='observed exact field value');
     const scopedOutcomes=[...(selectedLabel?[selectedLabel]:[]),...editableTexts,...availabilityOutcomes,...confirmedFields,...signInOutcomes];
     const bound=bindUpstreamSourceParameters({source:completedSource,parameterValues:sourceBindings.parameterValues,privateNames:Object.values(sourceBindings.secretBindings||{}),secretBindings:sourceBindings.secretBindings,parameterExpressions:true,fixedAssertions,fixedOutcomeNames,fixedInputLiterals});
     const scopedSource=scopeConfirmedFieldAssertions(bound.source,confirmedFields);
     const additions=missingAuthoredOutcomes(scopedSource,scopedOutcomes)
      .map(outcome=>outcome.kind==='editable text'||outcome.kind==='observed exact field value'?editableTextOutcomeSource(outcome):
       outcome.kind==='sign-in control'?signInControlSource(outcome):
       outcome.kind==='available option'?availableOptionSource(outcome):selectedOptionLabelSource(outcome));
     const labeledSource=additions.length?[scopedSource,...additions].join('\n'):scopedSource;
     const exactSource=strengthenScopedVisibleTextAssertions(strengthenScopedButtonAssertions(labeledSource,dialogAssertionTargets));
     privateScope.assertSource(exactSource);
     source=validateSectionSource(exactSource,step,validate);
     preserveAuthoredNavigation(source,navigation);
     assertGeneratedBrowserSourceQuality(source, { expectedResult: step.expected_result });
     assertRelativeLocatorFilters(source);
     preserveNativeActions(source,emitted,{...sourceBindings,fixedInputLiterals},interactive,{allowPlannedSuffix:authoringOnly&&!assertionOnly});
     validateAuthoredSource(source, step, {
       actions: !interactive || authoringOnly ? actions.slice(confirmedActionCount) : [],
       outcomes, retainedSource: authoringOnly ? emitted : ''
     });
     if (retainedAssertions.length) preserveGeneratedAssertions(step.automation_code, source, preservationOptions);
     break;
    }catch(error){
     if(error.code==='AUTOMATION_DEPENDENCY_MISSING'||attempt===2)throw error;
     if(!assertionOnly&&interactive&&lockedNativeActions&&error.code==='AUTOMATION_UPSTREAM_SOURCE_CHANGED'){
      assertionOnly=true;
      feedback='The preceding proposal rewrote a confirmed browser action. The host will retain the captured actions. Return only the post-action assertions.';
     }else feedback=redact(error.message);
     await reportSourceCorrection(attempt,error.code||'AUTOMATION_UPSTREAM_SOURCE_INVALID');
    }
   }
   if(redact(source)!==source)throw fail('Generated source contains a private literal. Rebuild with scoped parameters.','AUTOMATION_PRIVATE_VALUE_IN_SOURCE');
   // The second LLM stage is display-only and cannot mutate executable source.
   const mapping=await mapGeneratedSectionInstructions({step,source,complete,guard,onProgress,identity,onStage,signal});
 return {step,step_type:'web',automation_code:source,api_request:null,...mapping};
}
module.exports={generateUpstreamSectionSource,mapGeneratedSectionInstructions,deterministicSectionInstructions,validateAuthoredSource};
