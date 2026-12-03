const {parameterReference,referenceKey}=require("../parameters/automationBrowserParameters");
const {supersedingInputAction}=require("./automationRecorderActions");
const {recordedLocatorSource}=require("../browser/automationRecordedProgram");

const inputField=action=>action?.type==='navigation'?'url':action?.type==='press'?(action.text?'text':'value'):['fill','change','select','upload'].includes(action?.type)?'value':null;
const privateName=/password|secret|token|credential|api.?key|passcode|(?:^|[._ -])pin(?:$|[._ -])|otp|verification.?code|one.?time.?code/i;
const parseUrl = value => { try { return new URL(value); } catch { return null; } };
const hashParameters = url => new URLSearchParams(url.hash.slice(1).split('?').at(-1));
const privateTarget=action=>{
  if (action?.type === 'navigation') {
    const url = parseUrl(action.url);
    return Boolean(url && (url.username || url.password || [...url.searchParams, ...hashParameters(url)].some(([key, value]) => value && privateName.test(key))));
  }
  return ['fill','change','select'].includes(action?.type)
    && (action.private_input === true || privateName.test(`${action.locator || ''} ${action.text || ''}`));
};
const needsPrivateBinding = (action, value, resolver) => action.type !== 'press' && value !== ''
  && (privateTarget(action) || resolver.projectPrivateText(value) !== value);
const privateMask = '[private recorded input]';

function capturedPrivateValues(actions, resolver) {
  const values = new Set();
  for (const action of actions) {
    const value = String(action[inputField(action)] ?? '');
    if (!value || !needsPrivateBinding(action, value, resolver)) continue;
    values.add(value);
    if (action.type !== 'navigation') continue;
    const url = parseUrl(value);
    if (url) {
      const tokens = [...url.searchParams, ...hashParameters(url)].filter(([key]) => privateName.test(key)).map(([, token]) => token);
      for (const token of [url.username, url.password, ...tokens]) if (token) values.add(token);
    }
  }
  // Redirects and query parameters can echo a typed private value in encoded form.
  for (const value of [...values]) {
    try { values.add(encodeURIComponent(value)); } catch { /* Keep the original text. */ }
    values.add(new URLSearchParams({ value }).toString().slice('value='.length));
  }
  return [...values].sort((left, right) => right.length - left.length);
}

const containsPrivateValue = (value, known) => known.some(secret => value === secret || (secret.length >= 4 && value.includes(secret)));

function safeRecorderStartUrl(value) {
  const url = parseUrl(value);
  if (!url || !privateTarget({ type: 'navigation', url: value })) return value;
  url.username = '';
  url.password = '';
  for (const [key] of [...url.searchParams]) if (privateName.test(key)) url.searchParams.delete(key);
  if ([...hashParameters(url)].some(([key, token]) => token && privateName.test(key))) url.hash = '';
  return url.href;
}

/** Bind explicitly selected references or references in the mapped source action.
 * Equal values elsewhere in the case cannot grant a binding. Rebuild the
 * host-owned candidate from the symbolic action; never rewrite source text. */
function bindRecorderParameterCandidates({candidates=[],mappings=[],actions=[],resolver,rebuildCandidate,parameterBindings=[],reservedParameterNames=[]}){
  const actionByIndex=new Map(actions.map(action=>[Number(action.index),action]));
  const bindingFailure=()=>Object.assign(new Error('A recorded input parameter selection is invalid or unavailable. Choose an existing scoped parameter for that recorded input and save again. Existing instructions were retained.'),{code:'AUTOMATION_RECORDER_PARAMETER_BINDING_INVALID',statusCode:422});
  if(!Array.isArray(parameterBindings)||parameterBindings.length>actions.length)throw bindingFailure();
  const explicit=new Map();
  for(const binding of parameterBindings){
    const index=binding?.source_action_index,reference=binding?.parameter_reference;
    if(!Number.isSafeInteger(index)||!actionByIndex.has(index)||!inputField(actionByIndex.get(index))||typeof reference!=='string'||!/^@[tsr]\./i.test(reference)||explicit.has(index))throw bindingFailure();
    const key=referenceKey(reference);if(!key)throw bindingFailure();
    try{resolver.resolve('browser_fill',{value:parameterReference(key)});}catch{throw bindingFailure();}
    explicit.set(index,key);
  }
  // A choice made on an early keystroke follows the same input burst to the
  // final compiled fill. A later explicit choice takes precedence.
  const effective=new Map(explicit);
  for(let index=actions.length-1;index>=0;index--){
    const action=actions[index];if(!explicit.has(Number(action.index)))continue;
    let current=action,position=index,next;
    while((next=supersedingInputAction(current,actions,position))){current=next;position++;}
    if(!effective.has(Number(current.index)))effective.set(Number(current.index),explicit.get(Number(action.index)));
  }
  const sourceByIndex=new Map();
  for(const mapping of mappings)for(const candidate of mapping.candidates||[]){
    const index=Number(candidate.source_action_index);
    if(sourceByIndex.has(index)&&sourceByIndex.get(index)!==mapping.step)throw Object.assign(new Error('A recorded action maps to more than one source step. Review its mapping before saving.'),{code:'AUTOMATION_RECORDER_PARAMETER_MAPPING_INVALID',statusCode:422});
    sourceByIndex.set(index,mapping.step);
  }
  const byIndex=new Map();
  const unavailableNames = new Set([...(resolver.availableParameterNames || []), ...(resolver.privateParameterNames || []), ...reservedParameterNames]);
  const capturedSecrets = capturedPrivateValues(actions, resolver);
  const privateParameterNames = new Set();
  const requiredPrivateParameterNames = [];
  const projectPrompt = recorderPromptProjector({ actions, resolver });
  for(const candidate of candidates){
    const action=actionByIndex.get(Number(candidate.source_action_index)),field=inputField(action);
    if(!field){byIndex.set(Number(candidate.source_action_index),candidate);continue;}
    const value=String(action[field]??''),step=sourceByIndex.get(Number(candidate.source_action_index));
    const names=step?resolver.referencedParameterNames([{action:step.action||'',expected_result:''}]):[];
    const selected=effective.get(Number(candidate.source_action_index));
    const matches=selected?[selected]:action.type === 'press' ? [] : names.filter(name=>{
      try{return String(resolver.resolve('browser_fill',{value:parameterReference(name)}).value)===value;}
      catch{return false;}
    });
    let key = matches.length === 1 ? matches[0] : null;
    let deferred = false;
    if (!key && action.type === 'upload' && (action.source === 'page-recorder' || !value)) {
      throw Object.assign(new Error('Bind this upload to a configured file parameter before saving. Choose a Test, Suite or Run Param for the file on the runner and save the retained recording again. Existing instructions were retained.'), {
        code: 'AUTOMATION_RECORDER_UPLOAD_BINDING_REQUIRED', statusCode: 422, step_id: step?.id || null
      });
    }
    const isPrivate = needsPrivateBinding(action, value, resolver)
      || (action.type !== 'press' && containsPrivateValue(value, capturedSecrets));
    if (!key && isPrivate) {
      const baseName = `r.recorded_secret_${Number(action.index)}`;
      key = baseName;
      for (let suffix = 2; unavailableNames.has(key); suffix++) key = `${baseName}_${suffix}`;
      unavailableNames.add(key);
      requiredPrivateParameterNames.push(key);
      deferred = true;
    }
    if(key){
      const reference=parameterReference(key);
      if (isPrivate) privateParameterNames.add(key);
      const text = action.type === 'select' && isPrivate ? 'Private input' : projectPrompt(action.text);
      const next=rebuildCandidate({...action,text,[field]:reference},candidate.step_order);
      if(!next)throw Object.assign(new Error('The recorded parameter input could not be rebuilt. Existing sections were retained.'),{code:'AUTOMATION_RECORDER_PARAMETER_MAPPING_INVALID',statusCode:422});
      if(!String(next.action||'').includes(reference))next.action=`${next.action} using ${reference}`;
      // Legacy workers turn an unconfigured interpolation into an empty string.
      // Check the actual runtime map before a browser receives a private value.
      if (deferred) next.automation_code = `if (!Object.hasOwn(params, ${JSON.stringify(key)})) throw new Error(${JSON.stringify(`Set the private Run Param ${reference} before running.`)});\n${next.automation_code}`;
      byIndex.set(Number(candidate.source_action_index),next);
      continue;
    }
    byIndex.set(Number(candidate.source_action_index),candidate);
  }
  return {candidates:candidates.map(candidate=>byIndex.get(Number(candidate.source_action_index))),mappings:mappings.map(mapping=>({...mapping,candidates:mapping.candidates.map(candidate=>byIndex.get(Number(candidate.source_action_index)))})),requiredPrivateParameterNames,privateParameterNames:[...privateParameterNames]};
}

/** Input values are unnecessary for repository naming and step alignment.
 * Known case secrets use the common projector; additional recorded private
 * fields are removed even before a valid symbolic binding has been selected. */
function recorderPromptProjector({actions=[],resolver}){
  const values = capturedPrivateValues(actions, resolver);
  return input=>{
    let output=resolver.projectPrivateText(String(input??''),{preserveReferences:true});
    for(const value of values){
      if (output === value) return privateMask;
      output=output.split(JSON.stringify(value)).join(JSON.stringify(privateMask));
      if(value.length>=4)output=output.split(value).join(privateMask);
    }
    return output;
  };
}

function projectRecorderActions({ actions, resolver }) {
  const projectPrompt = recorderPromptProjector({ actions, resolver });
  const capturedSecrets = capturedPrivateValues(actions, resolver);
  const hasPrivateSelector = selector => containsPrivateValue(selector, capturedSecrets) || projectPrompt(selector) !== selector;
  const forCompilation = actions.map(action => {
    const selectors = [String(action.locator ?? ''), ...(action.frame_path || [])];
    if (selectors.some(hasPrivateSelector)) {
      throw Object.assign(new Error('A recorded locator contains a private value. Use a stable label, ID or test ID and record the interaction again. Existing instructions were retained.'), {
        code: 'AUTOMATION_RECORDER_PRIVATE_LOCATOR', statusCode: 422
      });
    }
    const tabUrls = [action.replay_tab?.identity?.url, action.replay_tab_opener?.identity?.url].filter(Boolean);
    if (tabUrls.some(url => privateTarget({ type: 'navigation', url }) || projectPrompt(url) !== url)) {
      throw Object.assign(new Error('The recorded tab URL contains a private value. Record a tab with a stable public URL. Existing instructions were retained.'), {
        code: 'AUTOMATION_RECORDER_PRIVATE_TAB', statusCode: 422
      });
    }
    const { locator_alternatives, ...projection } = action;
    const alternatives = Array.isArray(locator_alternatives) ? locator_alternatives.filter(selector => !hasPrivateSelector(selector)) : [];
    const safeLocators = alternatives.length ? { locator_alternatives: alternatives } : {};
    if (['press', 'tab'].includes(action.type)) return { ...projection, ...safeLocators };
    const text = action.type === 'select' && privateTarget(action) ? 'Private input' : projectPrompt(action.text);
    return { ...projection, ...safeLocators, text, ...(privateTarget(action) ? { private_input: true } : {}) };
  });
  const popupPages = new Set(forCompilation.filter(action => action.type === 'tab' && (action.opener_page_id || action.replay_tab?.opener === 'current')).map(action => action.page_id).filter(Boolean));
  const forLearning = forCompilation.flatMap(({ locator_alternatives, ...action }) => {
    const url = safeRecorderStartUrl(action.url);
    const locator = action.frame_path ? recordedLocatorSource(action.locator, action.frame_path) : action.locator;
    const popup = popupPages.has(action.page_id);
    if (action.frame_path && !locator || popup && (!url || projectPrompt(url) !== url)) return [];
    const candidates = locator_alternatives?.flatMap(candidate => {
      const source = recordedLocatorSource(candidate, action.frame_path);
      return source ? [action.frame_path ? source : candidate] : [];
    });
    const value = action.value && projectPrompt(action.value) !== action.value ? null : action.value;
    return [{ ...action, locator, ...(candidates?.length ? { repository_locator_candidates: candidates } : {}), ...(popup ? { repository_page_scope: 'popup' } : {}), value, text: projectPrompt(action.text), url: !url || projectPrompt(url) !== url ? null : url, page_title: projectPrompt(action.page_title) }];
  });
  return { projectPrompt, forCompilation, forLearning };
}

module.exports={bindRecorderParameterCandidates,recorderPromptProjector,projectRecorderActions,safeRecorderStartUrl};
