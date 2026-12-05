const {normalizeParameterKey} = require('@hellotest/platform/backend/src/utils/stepParameterResolution');
const {tokenFor} = require('@hellotest/platform/backend/src/utils/parameterNames');
const {parameterTemplateParts} = require("../parameters/automationParameterTemplates");
const {parseNativeSourceAliases}=require("./automationUpstreamSourceAliases");
const {authoredActionClauses}=require('./automationUpstreamAuthoredActions');

const inputScopePrefix = /^(?:in|inside|within|on)\s+the\s+([\p{L}\p{N}][\p{L}\p{N} _/-]{0,100}\s+(?:details|dialog|form|panel|page|section|region|tab|drawer|editor|settings)),\s*(?=(?:fill|type|enter|select|choose|set)\b)/iu;
const setScopePrefix = /^(?:in|inside|within|on)\s+(?:the\s+)?([\p{L}\p{N}][\p{L}\p{N} _/-]{0,100}\s+(?:details|dialog|form|panel|page|section|region|tab|drawer|editor|settings))\s*,?\s*(?=set\b)/iu;
const scopedReference = '@[tsr]\\.(?:\\[(?:\\\\.|[^\\\\\\]\\r\\n])+\\]|[A-Za-z][A-Za-z0-9_-]*)';
const setTarget = `(?:${scopedReference}|"[^"\\r\\n]+"|“[^”\\r\\n]+”|'[^'\\r\\n]+'|\\x60[^\\x60\\r\\n]+\\x60|[\\p{L}\\p{N}][\\p{L}\\p{N} _/-]{0,100}?)`;
const setEntry = new RegExp(`^(set\\s+)?(?:the\\s+)?(?:(?:field|textbox|input)\\s+(?:labelled|labeled|named)\\s+)?(${setTarget})\\s+to\\s+(${scopedReference})(?=$|[\\s,;.(])`, 'iu');
const formEntryHeader = /^complete\s+(?:the\s+)?(?:form\s+(?:entries|fields)|field\s+values|(?:[\p{L}\p{N}][\p{L}\p{N} _/-]{0,100}\s+)?form)\s*:\s*(?=set\b)/iu;
const retainState = /^\(\s*((?:retain|keep|leave)\s+[\p{L}\p{N}][\p{L}\p{N} _/—-]{0,100})\s*\)$/iu;

function matchedInputScope(clause, prefix) {
 const scope=prefix.exec(clause);
 return scope&&!/\b(?:case|event|presence|absence)\s+of\b/i.test(scope[1])?scope:null;
}

function withoutScope(clause, prefix) {
 const scope=matchedInputScope(clause,prefix);
 return scope?clause.slice(scope[0].length):clause;
}

function authoredInputClauses(action) {
 return authoredActionClauses(action).map(clause=>withoutScope(clause,inputScopePrefix));
}

/** A self-contained Set list names text fields and their bound values. Keep
 * scoped field labels separate from values and leave unknown prose to the
 * model. A later authored retention clause does not supply a write value. */
function parseSetList(clause) {
 let remaining=clause.replace(/^(?:(?:given|when|then|and|i|the user|user)\s+)*/i,'')
  .replace(formEntryHeader,'').replace(/\s*[,.;!]$/,'');
 const entries=[];
 let scope;
 while(remaining){
  const namedScope=matchedInputScope(remaining,setScopePrefix);
  if(namedScope){
   scope=namedScope[1];
   remaining=remaining.slice(namedScope[0].length);
  }
  const entry=setEntry.exec(remaining);
  if(!entry||!entry[1]&&!entries.length)return null;
  const rawTarget=entry[2];
  if(!/^["“'`]/.test(rawTarget)&&/^(?:(?:only|then|also)\s+)?(?:if|when|unless|provided|after|before|while|once|verify|assert|confirm|click|choose|select|inspect|retain|keep|leave)\b/i.test(rawTarget))return null;
  const target=rawTarget.replace(/^["“'`]|["”'`]$/g,'');
  if(/\b(?:drop[ -]?down|combo[ -]?box|select field|list[ -]?box|checkbox|switch|radio button|toggle)\b/i.test(target))return null;
  entries.push({kind:'text',expression:entry[3],literal:false,...(!parameterTemplateParts(target)?{target}:{}),...(scope?{scope}:{})});
  remaining=remaining.slice(entry[0].length).trim();
  if(!remaining)return {entries};
  const retained=retainState.exec(remaining);
  if(retained)return {entries,retain:retained[1]};
  const separator=/^(?:[,;]\s*(?:and\s+)?|and\s+)/i.exec(remaining);
  if(!separator)return null;
  remaining=remaining.slice(separator[0].length);
 }
 return null;
}

function authoredSetInputs(action) {
 return authoredInputClauses(action).flatMap(clause=>(parseSetList(clause)?.entries||[]).map(entry=>{
  const {scope,...input}=entry;
  return input;
 }));
}

function authoredSetFormContract(action) {
 const parsed=parseSetList(action.trim());
 return parsed?{fields:parsed.entries,retained:parsed.retain?[parsed.retain]:[]}:null;
}

/** Only enforce inputs with an unambiguous authored value. Free-form fixture
 * preparation can still use observed data; the existing source audit covers
 * compound parameter writes that cannot be reduced to one exact expression. */
function authoredFixedInputs(action){
 const fixed=authoredSetInputs(action),flexibleKinds=new Set();
 for(const clause of authoredInputClauses(action)){
  const command=/^(?:(?:given|when|then|and|i|the user|user)\s+)*(fill|type|enter|select|choose|pick)\s+([\s\S]+)$/i.exec(clause);
  if(!command)continue;
  const verb=command[1].toLowerCase(), text=command[2].replace(/[.!?]\s*$/,'');
  const choice=['select','choose','pick'].includes(verb),kind=choice?'option':'text';
  const candidate=choice?/^(.+?)\s+(?:from|in|on|for)\s+[^,;.]*\b(?:drop[ -]?down|combo[ -]?box|select field|list[ -]?box)\b/i.exec(text)?.[1]
   :verb==='fill'?/\s+with\s+(.+)$/i.exec(text)?.[1]:/^(.+?)\s+(?:into|in|to|onto)\s+/.exec(text)?.[1];
  if(typeof candidate!=='string'||candidate.length>500){flexibleKinds.add(kind);continue;}
  const quoted=/^(?:"([^"\r\n]*)"|'([^'\r\n]*)'|“([^”\r\n]*)”|`([^`\r\n]*)`)$/.exec(candidate.trim());
  const expression=quoted?quoted.slice(1).find(part=>part!==undefined):candidate.trim();
  const parts=parameterTemplateParts(expression);
  if(quoted||parts?.length===1&&parts[0].key){fixed.push({kind,expression,literal:!parts?.some(part=>part.key)});continue;}
  // A named dropdown option is commonly authored without quotes. Keep fixture
  // choices such as “any active plan” flexible and never infer a fixed value.
  const named=expression.replace(/^the\s+/i,'').replace(/\s+option$/i,'');
  if(choice&&/^[\p{L}\p{N}][\p{L}\p{N} /_+-]{0,100}$/u.test(named)
   &&!/[\r\n]|\b(?:a|an|any|valid|available|enabled|appropriate|applicable|first|current|configured|matching|default|existing|random)\b/i.test(named))fixed.push({kind,expression:named,literal:true});
  else flexibleKinds.add(kind);
 }
 return fixed.filter(input=>!flexibleKinds.has(input.kind));
}

function mismatchedFixedInput({inputs,name,args,targets,resolve}){
 const selected=targets.find(target=>target.ref===(args.target??args.ref));
 let writes;
 if(name==='browser_type')writes=[['text',args.text,selected]];
 else if(name==='browser_fill_form')writes=(args.fields||[]).flatMap(field=>field.type==='combobox'?[['option',field.value]]
  :field.type==='textbox'?[['text',field.value,targets.find(target=>target.ref===(field.target??field.ref))]]:[]);
 else if(name==='browser_select_option')writes=(args.values||[]).map(value=>['option',value]);
 else if(name==='browser_click'&&selected?.role==='option')writes=[['option',selected.name]];
 if(!writes?.length)return null;
 for(const [kind,value,target] of writes){
  const values=inputs.filter(input=>input.kind===kind);
  const named=target?.name&&values.filter(input=>input.target?.toLowerCase()===target.name.toLowerCase());
  const candidates=named?.length?named:values;
  if(!candidates.length)continue;
  if(candidates.some(input=>resolve(input.expression,kind)===value))continue;
  return {kind};
 }
 return null;
}

function allowsObservedOption(action){
 return authoredActionClauses(action).some(clause=>{
  const choice=/^(?:(?:given|when|then|and|i|the user|user)\s+)*(?:select|choose|pick)\s+(?:any|an?\s+(?:valid|available|enabled|applicable))\b[^;]*\s+\b(?:from|in|on)\b[^;]*\b(?:drop[ -]?down|combo[ -]?box|select field|list[ -]?box)\b/i.test(clause);
  return choice&&!(parameterTemplateParts(clause)||[]).some(part=>part.key);
 });
}

function requiresFixtureWrite(action){
 return authoredActionClauses(action).some(clause=>/^(?:(?:given|when|then|and|i|the user|user)\s+)*(?:fill\s+(?:out\s+)?|populate\s+|complete\s+)(?:the\s+)?(?:(?:required|known|requested|remaining|visible|mandatory)\s+)?(?:form|fields|details)\b(?!\s+submission\b)/i.test(clause));
}

const selectableOption=item=>item.role==='option'&&!item.disabled&&item.name.trim()
 &&!/^(?:[-–—\s]*(?:please\s+)?(?:select|choose|pick)(?:\b.*)?[-–—\s]*|[-–—\s]+)$/i.test(item.name.trim());

function observedSelectableOptions(nodes, owner) {
 const options=nodes.filter(item=>item.choice_owner===owner&&item.role==='option');
 const counts=new Map();
 for(const item of options)counts.set(item.name,(counts.get(item.name)||0)+1);
 return options.filter(item=>counts.get(item.name)===1&&selectableOption(item));
}

function unobservedOptionProposal({name,args,nodes}){
 const target=nodes.find(item=>item.ref===(args.target??args.ref));
 if(name==='browser_click'&&target?.role==='option')return !selectableOption(target);
 const field=name==='browser_fill_form'&&args.fields?.find(item=>item.type==='combobox');
 if(name!=='browser_select_option'&&!field)return false;
 const owner=field?field.target??field.ref:args.target??args.ref;
 const values=field?[field.value]:args.values;
 if(typeof owner!=='string'||!Array.isArray(values)||!values.length)return true;
 const observed=observedSelectableOptions(nodes,owner);
 return values.some(value=>!observed.some(item=>item.name===value));
}

function inputValueReferencesForClause(action){
 const command=/^(?:(?:given|when|then|and|i|the user|user)\s+)*(fill|type|enter)\b\s*([\s\S]*)$/i.exec(action);
 if(!command)return [];
 // These explicit prose forms identify which references are written values:
 // Fill <target> with <value>, or Type/Enter <value> into/in/to <target>.
 // Unknown phrasing retains all references instead of guessing a value role.
 const clauses=(`${command[1]} ${command[2]}`).split(/(?:[.;]|\b(?:and(?:\s+then)?|then))\s+(?=(?:(?:i|the user|user)\s+)?(?:fill|type|enter)\b)/i);
 const required=new Set();
 const valuesBeforeTargets=text=>{
  // Keep reference spans opaque while locating prose separators. A repeated
  // pair starts after a conjunction/comma in the preceding target phrase;
  // its complete value phrase can itself contain several references.
  const parts=parameterTemplateParts(text),prose=parts?parts.map(part=>part.key?'x'.repeat(part.reference.length):part.literal).join(''):text;
  const targets=[...prose.matchAll(/\s+(?:into|in|to|onto)\s+/gi)];
  if(!targets.length)return [text];
  const values=[text.slice(0,targets[0].index)];
  for(let index=1;index<targets.length;index++){
   const start=targets[index-1].index+targets[index-1][0].length,between=prose.slice(start,targets[index].index);
   const separator=/\s+(?:and(?:\s+then)?|then)\s+|,\s*/i.exec(between);
   if(!separator)return [text]; // Unknown prose retains every reference.
   values.push(text.slice(start+separator.index+separator[0].length,targets[index].index));
  }
  const tailStart=targets.at(-1).index+targets.at(-1)[0].length,tail=text.slice(tailStart);
  const unpaired=/\s+(?:and(?:\s+then)?|then)\s+|,\s*/i.exec(prose.slice(tailStart));
  if(unpaired&&parameterTemplateParts(tail.slice(unpaired.index+unpaired[0].length)))return [text];
  return values;
 };
 for(const clause of clauses){
  const write=/^(?:(?:i|the user|user)\s+)*(fill|type|enter)\b\s*([\s\S]*)$/i.exec(clause);
  if(!write)continue;
  let value=write[2].split(/\s+(?:and(?:\s+then)?|then)\s+(?:click|tap|press|select|verify|assert|check|inspect|open|navigate)\b/i)[0];
  const withValue=/\s+with\s+([\s\S]*)$/i.exec(value);
  const values=write[1].toLowerCase()==='fill'&&withValue?[withValue[1]]:valuesBeforeTargets(value);
  for(const input of values)for(const part of parameterTemplateParts(input)||[])if(part.key)required.add(part.key);
 }
 return [...required];
}

function optionValueReferencesForClause(action){
 const command=/^(?:(?:given|when|then|and|i|the user|user)\s+)*(?:select|choose|pick)\s+([\s\S]+)$/i.exec(action);
 if(!command)return [];
 const parts=parameterTemplateParts(command[1]);
 if(!parts)return [];
 // Keep the parameter syntax opaque while identifying the option/control
 // separator. A label parameter to its right identifies a control, not data.
 const prose=parts.map(part=>part.key?'x'.repeat(part.reference.length):part.literal).join('');
 const separator=/\s+(?:from|in|on|for)\s+[^,;.]*\b(?:drop[ -]?down|combo[ -]?box|select field|list[ -]?box)\b/i.exec(prose);
 if(!separator)return [];
 return [...new Set((parameterTemplateParts(command[1].slice(0,separator.index))||[]).flatMap(part=>part.key?[part.key]:[]))];
}

function authoredInputValueReferences(action){
 return [...new Set([...authoredInputClauses(action).flatMap(inputValueReferencesForClause),
  ...authoredSetInputs(action).map(input=>normalizeParameterKey(input.expression))])];
}

function authoredOptionValueReferences(action){
 return [...new Set(authoredInputClauses(action).flatMap(optionValueReferencesForClause))];
}

/** Prove explicit, parameterized text/option writes from unconditional
 * awaited native Playwright statements. Assertions cannot establish writes. */
function auditAuthoredInputWrites({step = {}, source = ';'} = {}) {
  const action = String(step.action || '').replace(/<[^>]*>/g, ' ').trim();
 const textReferences = authoredInputValueReferences(action);
 const optionReferences = authoredOptionValueReferences(action);
 const literalInputs=authoredFixedInputs(action).filter(input=>input.literal);
 const fixtureWrite=requiresFixtureWrite(action);
 const result = {
  required_parameter_references: [...textReferences, ...optionReferences].map(tokenFor),
  missing_parameter_references: [], text_write_count: 0, option_write_count: 0
 };
 if (!result.required_parameter_references.length&&!literalInputs.length&&!fixtureWrite) return result;
  const tree = parseNativeSourceAliases(source);
  const member = node => node?.type === 'MemberExpression' ? node.computed ? node.property?.value : node.property?.name : null;
  const root = node => node?.type === 'Identifier' ? node.name : node?.type === 'CallExpression' ? root(node.callee)
    : node?.type === 'MemberExpression' ? root(node.object) : null;
  const walk = (node, visit) => {
    if (!node || typeof node !== 'object') return;
    visit(node);
    for (const value of Object.values(node)) if (Array.isArray(value)) value.forEach(child => walk(child, visit));
    else if (value && typeof value === 'object') walk(value, visit);
  };
  const playwrightNames = new Set(['page', 'playwrightPage']);
  const declarations = tree.body.filter(node => node.type === 'VariableDeclaration').flatMap(node => node.declarations);
  for (let pass = 0; pass < declarations.length + 1; pass++) {
    for (const declaration of declarations) if (declaration.id?.type === 'Identifier' && playwrightNames.has(root(declaration.init))) playwrightNames.add(declaration.id.name);
  }
 const textMethods = new Set(['fill', 'type', 'pressSequentially', 'insertText']);
 const choiceName = locator => {
  if (locator?.type !== 'CallExpression') return null;
  if (member(locator.callee) === 'getByRole' && locator.arguments[0]?.value === 'option') {
   return locator.arguments[1]?.properties?.find(property => !property.computed && (property.key?.name ?? property.key?.value) === 'name')?.value;
  }
  return choiceName(locator.callee.object);
 };
 const writeType = node => {
  if (node?.type !== 'CallExpression' || !playwrightNames.has(root(node.callee))) return null;
  const method = member(node.callee);
  if (textMethods.has(method)) return 'text';
  if (method === 'selectOption' || method === 'click' && choiceName(node.callee.object)) return 'option';
  return null;
 };
  // Count every emitted write, including an unsupported conditional/computed
  // shape. Missing proof after any such write must stop instead of replaying it.
 walk(tree, node => {
  const type = writeType(node);
  if (type) result[`${type}_write_count`]++;
 });
 const written = {text:new Set(),option:new Set()};
 const literalWrites={text:new Set(),option:new Set()};
 let completedWrite=false;
 const optionValues = value => {
  if(value?.type==='ArrayExpression')return value.elements.flatMap(optionValues);
  if(value?.type==='ObjectExpression')return value.properties.filter(property=>!property.computed&&['label','value'].includes(property.key?.name??property.key?.value)).map(property=>property.value);
  return [value];
 };
  for (const statement of tree.body) {
    const call = statement.type === 'ExpressionStatement' && statement.expression?.type === 'AwaitExpression' ? statement.expression.argument : null;
    const type = writeType(call);
    if(call?.type==='CallExpression'&&playwrightNames.has(root(call.callee))&&['check','uncheck','setChecked'].includes(member(call.callee)))completedWrite=true;
    if (!type) continue;
    completedWrite=true;
    const method = member(call.callee);
    const direct = ['page', 'playwrightPage'].includes(call.callee.object?.name) && ['fill', 'type', 'selectOption'].includes(method);
    const value = method === 'click' ? choiceName(call.callee.object) : call.arguments[direct ? 1 : 0];
    for(const input of type==='option'?optionValues(value):[value]){
     if(input?.type==='Literal'&&typeof input.value==='string')literalWrites[type].add(input.value);
     if(input?.type==='TemplateLiteral'&&!input.expressions.length)literalWrites[type].add(input.quasis[0].value.cooked);
     walk(input, node => {
      if (node.type === 'Literal' && typeof node.value === 'string') for (const part of parameterTemplateParts(node.value) || []) if (part.key) written[type].add(part.key);
      if (node.type === 'MemberExpression' && node.object?.type === 'Identifier' && node.object.name === 'params') {
        const key = normalizeParameterKey(node.computed ? node.property?.value : node.property?.name, 't');
        if (key) written[type].add(key);
      }
     });
    }
  }
 result.missing_parameter_references = [
  ...textReferences.filter(key => !written.text.has(key)),
  ...optionReferences.filter(key => !written.option.has(key))
 ].map(tokenFor);
 if(optionReferences.length)result.input_kind='option';
 if(literalInputs.length)result.missing_fixed_literal_count=literalInputs.filter(input=>!literalWrites[input.kind].has(input.expression)).length;
 if(fixtureWrite)result.fixture_write_missing=!completedWrite;
  return result;
}

module.exports = {auditAuthoredInputWrites,authoredInputValueReferences,authoredOptionValueReferences,authoredFixedInputs,authoredSetFormContract,mismatchedFixedInput,allowsObservedOption,observedSelectableOptions,unobservedOptionProposal};
