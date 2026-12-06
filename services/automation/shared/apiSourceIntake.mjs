import { parse as parseYaml } from 'yaml';
import { parse as parseScript } from 'acorn';
import { inferOpenApiLinks, linkOpenApiSteps, openApiJsonResponseValidation, openApiRequestExample } from './openApiResponseContract.mjs';
import { inferHarResponseBindings } from './harResponseBindings.mjs';
import { observedResponseValidations } from './apiResponseInference.mjs';
import { API_HAR_ARCHIVE_LIMITS, readHarArchive } from './apiSourceArchive.mjs';

export const API_SOURCE_LIMITS = Object.freeze({ maxBytes:2 * 1024 * 1024, maxRequests:200, maxDepth:40, ...API_HAR_ARCHIVE_LIMITS });

export async function readApiSourceFile(file) {
  if (/\.zip$/i.test(file.name)) {
    if (file.size > API_SOURCE_LIMITS.maxArchiveBytes) fail('HAR ZIP archives are limited to 20 MB. Split the source or extract the HAR file.');
    return readHarArchive(await file.arrayBuffer(),API_SOURCE_LIMITS);
  }
  if (file.size > API_SOURCE_LIMITS.maxBytes) fail('API sources are limited to 2 MB. Split this source into smaller cases.');
  return file.text();
}
const METHODS = new Set(['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS']);
const PRIVATE_KEY = /(?:^|[_\s-])(?:password|passwd|secret|token|credential|api[_-]?key|access[_-]?key|auth|jwt|csrf|authorization|cookie|session)(?:$|[_\s-])/i;
const fail = message => { throw new Error(message); };
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const list = value => Array.isArray(value) ? value : [];
const text = value => value == null ? '' : String(value);
const bytes = value => new TextEncoder().encode(value).length;
const inputReference = /@[tsr]\.(?:[A-Za-z][A-Za-z0-9_-]*|\[(?:\\.|[^\]\\\r\n])+\])/gi;
const variableReference = /\{\{\s*([^{}]+?)\s*\}\}|\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;
const postmanReference = /\{\{\s*([^{}]+?)\s*\}\}/g;
const literalDollar = '\ue000';
const encodeInput = (value, format='postman') => {
  const source = text(value);
  const variables = format==='curl' ? variableReference : postmanReference;
  const references = [...source.matchAll(variables),...source.matchAll(inputReference)].sort((a,b)=>a.index-b.index);
  let cursor=0, encoded='';
  for (const match of references) if (match.index >= cursor) {
    encoded += encodeURIComponent(source.slice(cursor,match.index))+match[0];
    cursor = match.index+match[0].length;
  }
  const result = encoded+encodeURIComponent(source.slice(cursor));
  return format==='curl' ? result.replaceAll(encodeURIComponent(literalDollar),'%24') : result;
};
const privateName = key => PRIVATE_KEY.test(String(key).replace(/([a-z])([A-Z])/g,'$1_$2')) || /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key)$/i.test(key);

function boundedTree(value, depth = 0, budget = { nodes: 0 }) {
  if (depth > API_SOURCE_LIMITS.maxDepth || ++budget.nodes > 60_000) fail('This API source is too deeply nested or contains too many fields. Split it into smaller sources.');
  if (value && typeof value === 'object') for (const [key,item] of Object.entries(value)) {
    if (['__proto__','prototype','constructor'].includes(key)) fail('This API source contains an unsupported object key.');
    boundedTree(item, depth + 1, budget);
  }
}

function context(format) {
  const warnings = new Set(), parameters = {}, privateParameters = new Set(), privateKeys = new Set(), names = new Map();
  const nameFor = (key,identity = key) => {
    const original = text(key).trim();
    if (names.has(identity)) return names.get(identity);
    let name = original.toLowerCase().replace(/[^a-z0-9_-]/g,'_').replace(/^_+|_+$/g,'') || 'parameter';
    if (!/^[a-z]/.test(name)) name = `input_${name}`;
    const stem = name; let index = 1;
    while ([...names.values()].includes(name)) name = `${stem}_${++index}`;
    names.set(identity,name); return name;
  };
  const reference = (key, value = '', secret = false) => {
    if(secret)privateKeys.add(key);
    const hidden = privateKeys.has(key) || privateName(key);
    // Postman folder scopes may redefine a public variable. Keep those values
    // separate rather than making both requests use the first folder's value.
    const name = nameFor(key,JSON.stringify([key,hidden?'':text(value),hidden]));
    if (hidden || privateParameters.has(`t.${name}`)) {
      privateParameters.add(`t.${name}`); parameters[name] = '';
      warnings.add('Credential values were removed. Set the listed private Test parameters before running this case.');
    } else if (!Object.hasOwn(parameters,name) || !parameters[name]) parameters[name] = text(value);
    return `@t.${name}`;
  };
  const variables = (value, defaults = {}) => {
    const source = text(value);
    if (format!=='curl' && format!=='postman') return source;
    const pattern = format==='curl' ? variableReference : postmanReference;
    const resolved = source.replace(pattern, (_, postman, brace, shell) => {
      const key = format==='postman' ? postman : postman || brace || shell;
      return reference(key, Object.hasOwn(defaults,key) ? defaults[key] : '', privateName(key));
    });
    return format==='curl' ? resolved.replaceAll(literalDollar,'$') : resolved;
  };
  const protectValue = (key,value,defaults) => {
    const normalized = variables(value, defaults);
    if(!privateName(key)||!normalized)return normalized;
    return protectPrivateValue(normalized,key);
  };
  const protectPrivateValue = (value,key) => {
    // A reviewed scoped reference names an existing binding; it is not a
    // credential value and must retain its original scope and spelling.
    if (/^(?:(?:Bearer|Basic)\s+)?@[tsr]\.(?:[A-Za-z][A-Za-z0-9_-]*|\[(?:\\.|[^\]\\\r\n])+\])$/i.test(value)) {
      for (const match of value.matchAll(/@t\.([A-Za-z][A-Za-z0-9_-]*)/g)) if (Object.hasOwn(parameters, match[1])) {
        privateParameters.add(`t.${match[1]}`); parameters[match[1]] = '';
        warnings.add('Credential values were removed. Set the listed private Test parameters before running this case.');
      }
      return value;
    }
    return reference(`imported_${key}`,'',true);
  };
  return { warnings,parameters,privateParameters,reference,variables,protectValue,protectPrivateValue };
}

function appendQuery(url, query) {
  if (!query) return url;
  const fragment = url.indexOf('#');
  const address = fragment < 0 ? url : url.slice(0,fragment);
  return `${address}${address.includes('?') ? '&' : '?'}${query}${fragment < 0 ? '' : url.slice(fragment)}`;
}

function normalizedRequest(input, ctx, defaults = {}) {
  const method = text(input.method || 'GET').toUpperCase();
  if (!METHODS.has(method)) fail(`HTTP method ${method} is not supported. No requests were imported.`);
  let url = ctx.variables(input.url, defaults).trim();
  if (!url) fail('Every imported request needs a URL. No requests were imported.');
  const inspectUrl=url.replace(inputReference,'parameter');
  if (/\s|[\u0000-\u001f\u007f]/.test(inspectUrl)) fail('Encode spaces and remove control characters from imported API URLs.');
  if (/^[a-z][a-z0-9+.-]*:/i.test(inspectUrl) && !/^https?:\/\//i.test(inspectUrl)) fail('Only HTTP and HTTPS API URLs are supported.');
  if (/^https?:\/\/[^/]*@/i.test(inspectUrl)) fail('Remove credentials embedded in the API URL; use a private Authorization header instead.');
  if(/^https?:\/\//i.test(inspectUrl)){try{new URL(inspectUrl);}catch{fail('An imported API URL is invalid. Correct it before importing.');}}
  // Keep URL encoding and ordering; redact sensitive literal query values in place.
  url = url.replace(/([?&])([^=&#]+)=([^&#]*)/g, (full, separator, key, value) => {
    let decoded = key; try { decoded = decodeURIComponent(key); } catch { /* retain malformed source spelling */ }
    return privateName(decoded) && value ? `${separator}${key}=${ctx.protectPrivateValue(value,`query_${decoded}`)}` : full;
  });
  const headers = list(input.headers).map(row => {
    const key = text(row.key ?? row.name).trim(), value = ctx.protectValue(key,row.value,defaults);
    if (!key || /[\r\n]/.test(key + value)) fail('Imported headers must have names and may not contain newlines.');
    return { key,value };
  });
  const bodyMode = input.body_mode || (input.body ? 'text' : 'none');
  let body = ctx.variables(input.body ?? '',defaults);
  if (bodyMode === 'json' && body) {
    let parsed; try { parsed = JSON.parse(body); } catch { fail('An imported JSON request body is invalid. Correct it before importing.'); }
    const protect = value => {
      if (Array.isArray(value)) return value.map(protect);
      if (!value || typeof value !== 'object') return value;
      return Object.fromEntries(Object.entries(value).map(([key,item]) => [key, privateName(key) && item != null && item !== '' ? ctx.protectPrivateValue(text(item),`body_${key}`) : protect(item)]));
    };
    const protectedBody = protect(parsed);
    if (JSON.stringify(protectedBody) !== JSON.stringify(parsed)) body = JSON.stringify(protectedBody,null,2);
  } else if (bodyMode === 'form' && body) {
    body = body.split('&').map(pair => {
      const at = pair.indexOf('='); if (at < 0) return pair;
      const key = pair.slice(0,at); let decoded = key; try { decoded = decodeURIComponent(key.replace(/\+/g,' ')); } catch {}
      return privateName(decoded) ? `${key}=${ctx.protectPrivateValue(pair.slice(at+1),`body_${decoded}`)}` : pair;
    }).join('&');
  } else if (body && /(?:password|passwd|secret|token|credential|api[_-]?key)\s*[=:]/i.test(body)) {
    body = ctx.reference('request_body','',true);
    ctx.warnings.add('A free-text body contains credential-like fields. Supply its complete value as the private request_body parameter.');
  }
  if (body && ['GET','HEAD'].includes(method)) fail(`${method} request bodies need manual setup. This draft runner does not send them.`);
  const pairs = (rows, prefix) => list(rows).map(row => {
    const key = text(row.key ?? row.name);
    const value = ctx.variables(row.value,defaults);
    if (!key.trim() || /[\r\n\x00]/.test(key+value)) fail('Imported query and cookie rows need valid names and values.');
    return {key,value:prefix === 'cookie' || privateName(key) ? ctx.protectPrivateValue(value,`${prefix}_${key}`) : value};
  });
  const query_params = pairs(input.query_params,'query'), cookies = pairs(input.cookies,'cookie');
  const validations = list(input.validations).map(item => ({...item}));
  if (!validations.length) ctx.warnings.add('Some requests have no declared response assertion. Review their expected results and add assertions before relying on a passing run.');
  return { method,url,headers,body_mode:bodyMode,body:bodyMode === 'none' ? null : body,validations,captures:list(input.captures),
    ...(input.auth ? {auth:input.auth} : {}), ...(query_params.length ? {query_params} : {}), ...(cookies.length ? {cookies} : {}),
    timeout_ms:input.timeout_ms ?? 30_000,follow_redirects:input.follow_redirects === true };
}

const describeResponseCapture = item => `Capture ${item.path.startsWith('header:') ? 'response header '+item.path.slice(7) : item.path} as ${item.parameter.startsWith('@') ? item.parameter : '@'+item.parameter}.`;

function addStep(steps, ctx, request, title, description, defaults = {}) {
  if (steps.length >= API_SOURCE_LIMITS.maxRequests) fail(`This source exceeds ${API_SOURCE_LIMITS.maxRequests} requests. Split it into smaller cases; no partial import was applied.`);
  const api_request = normalizedRequest(request,ctx,defaults);
  const declaredStatus = api_request.validations.find(item=>item.kind === 'status')?.expected;
  const evidence = api_request.validations.flatMap(item=>({
    json_path:item.target ? [`Verify JSONPath ${item.target} using the imported comparison.`] : [],
    json_schema:['Verify the documented response JSON Schema.'],
    header_present:item.target ? [`Verify response header ${item.target} is present.`] : [],
    header:item.target ? [`Verify response header ${item.target} using the imported comparison.`] : [],
    body_contains:['Verify the imported response body contains check.'],
    body_not_contains:['Verify the imported response body exclusion check.']
  })[item.kind] || []);
  const capture = api_request.captures.map(describeResponseCapture);
  const route=api_request.url.replace(/^(?:https?:\/\/[^/?#]+|@[tsr]\.[\w-]+)/i,'').split(/[?#]/,1)[0];
  const resource=route.split('/').find(segment=>/^[a-z][a-z_-]{1,30}$/.test(segment)&&segment!=='api'&&!privateName(segment));
  const verb={GET:'Read',HEAD:'Check',POST:'Submit',PUT:'Replace',PATCH:'Update',DELETE:'Delete',OPTIONS:'Check'}[api_request.method];
  const fallback=resource?`${verb} ${resource.replace(/[_-]+/g,' ')}`:`Send ${api_request.method} request ${steps.length+1}`;
  steps.push({ step_order:steps.length+1,step_type:'api',action:text(title).trim() || fallback,
    expected_result:[...(declaredStatus ? [`The response status is ${declaredStatus}.`] : []),...evidence,...capture].join(' ') || description || '',api_request });
}

function postmanAddress(value) {
  if (typeof value === 'string') return {url:value};
  const url = object(value);
  const host = Array.isArray(url.host) ? url.host.join('.') : text(url.host);
  const path = Array.isArray(url.path) ? url.path.join('/') : text(url.path);
  let address = text(url.raw) || `${url.protocol ? `${url.protocol}://` : ''}${host}${url.port ? `:${url.port}` : ''}${path ? `/${path.replace(/^\//,'')}` : ''}`;
  const pathValues = new Set(list(url.variable).filter(row=>!row.disabled&&row.key).map(row=>row.key));
  address = address.replace(/\/:([A-Za-z_][\w-]*)(?=[/?#]|$)/g,(part,key)=>pathValues.has(key)?`/{{${key}}}`:part);
  if (!list(url.query).length) return {url:address};
  // Structured Postman rows retain repeated and disabled entries even when
  // `raw` has become stale. The HTTP runner encodes reviewed values once.
  const query_params = url.query.filter(row=>!row.disabled&&row.key).map(row=>({key:row.key,value:text(row.value)}));
  const hash = address.indexOf('#');
  const untilHash = hash < 0 ? address : address.slice(0,hash);
  return {url:untilHash.split('?',1)[0]+(hash < 0 ? '' : address.slice(hash)),query_params};
}
function postmanAuth(auth, headers, ctx, defaults) {
  const value = object(auth);
  if (!value.type || value.type === 'noauth' || headers.some(row=>/^authorization$/i.test(row.key))) return;
  const fields = Object.fromEntries(list(value[value.type]).map(item=>[item.key,item.value]));
  if (value.type === 'bearer') headers.push({key:'Authorization',value:ctx.protectPrivateValue(`Bearer ${ctx.variables(fields.token,defaults)}`,'authorization')});
  else if (value.type === 'basic') headers.push({key:'Authorization',value:ctx.reference('authorization','',true)});
  else if (value.type === 'apikey' && fields.in === 'query') return {key:text(fields.key)||'api_key',value:ctx.protectPrivateValue(ctx.variables(fields.value,defaults),text(fields.key)||'api_key')};
  else if (value.type === 'apikey') headers.push({key:text(fields.key)||'X-API-Key',value:ctx.protectPrivateValue(ctx.variables(fields.value,defaults),text(fields.key)||'api_key')});
  else fail(`Postman ${value.type} authentication cannot be imported faithfully. Configure a private request header or query parameter before importing.`);
}
function postmanChecks(events,ctx,defaults) {
  const statuses=new Set(),captures=new Map(),assertions=[];let unsupported=false,hasStatusChecks=false;
  const memberPath=node=>node?.type==='Identifier'?node.name:node?.type==='MemberExpression'&&!node.optional
    ? `${memberPath(node.object)}.${node.computed?node.property?.value:node.property?.name}` : '';
  for(const event of list(events)){
    if(event.listen!=='test'){unsupported=true;continue;}
    const lines=event.script?.exec;
    if(!Array.isArray(lines)){unsupported=true;continue;}
    const source=lines.join('\n');if(bytes(source)>64*1024){unsupported=true;continue;}
    let tree;try{tree=parseScript(source,{ecmaVersion:'latest'});}catch{unsupported=true;continue;}
    const forbidden=node=>{
      if(!node||typeof node!=='object')return false;
      if(['AssignmentExpression','UpdateExpression','IfStatement','SwitchStatement','ForStatement','ForInStatement','ForOfStatement','WhileStatement','DoWhileStatement','TryStatement','ConditionalExpression','FunctionDeclaration','WithStatement'].includes(node.type))return true;
      return Object.values(node).some(value=>Array.isArray(value)?value.some(forbidden):value&&typeof value==='object'&&forbidden(value));
    };
    if(forbidden(tree)){unsupported=true;continue;}
    const scriptStatuses=new Set(),scriptCaptures=new Map(),scriptAssertions=[];let scriptUnsupported=false;
    const responsePath=(node,aliases)=>{
      if(node?.type==='CallExpression'&&memberPath(node.callee)==='pm.response.json'&&node.arguments.length===0)return '$';
      if(node?.type==='Identifier')return aliases.get(node.name);
      if(node?.type==='MemberExpression'&&!node.optional){const parent=responsePath(node.object,aliases);const key=node.computed?node.property?.value:node.property?.name;
        if(parent&&typeof key==='number'&&Number.isInteger(key)&&key>=0)return `${parent}[${key}]`;
        if(parent&&typeof key==='string'&&!['__proto__','prototype','constructor'].includes(key))return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)?`${parent}.${key}`:`${parent}[${JSON.stringify(key)}]`;
      }
      return null;
    };
    const expectation = member => {
      if(member?.type!=='MemberExpression'||member.computed||member.optional)return null;
      let subject=member.object, negative=false;
      while (subject?.type === 'MemberExpression') {
        const modifier=subject.property?.name;
        if (subject.computed || subject.optional || !['to','be','deep','not'].includes(modifier) || modifier==='not' && negative) return null;
        if(modifier==='not')negative=true;
        subject = subject.object;
      }
      if (subject?.type !== 'CallExpression' || memberPath(subject.callee) !== 'pm.expect' || subject.arguments.length !== 1) return null;
      return { subject:subject.arguments[0],negative,matcher:member.property?.name };
    };
    const jsonValidation=(path,expected,negative) => {
      const field = path.split(/[.\[\]$]/).filter(Boolean).at(-1) || '';
      const value = typeof expected === 'string' && privateName(field) && !/^(?:is_secret|has_stored_value)$/i.test(field) ? ctx.protectPrivateValue(expected,field) : typeof expected === 'string' && !/^(?:true|false|null|[+-]?\d|["{\[])/.test(expected) ? expected : JSON.stringify(expected);
      return { kind:'json_path',target:path,operator:negative?'ne':'eq',expected:value };
    };
    const walk=(node,aliases)=>{
      if(!node)return;
      if(node.type==='Program'||node.type==='BlockStatement'){node.body.forEach(child=>walk(child,aliases));return;}
      if(node.type==='VariableDeclaration'){
        for(const declaration of node.declarations){const path=responsePath(declaration.init,aliases);if(node.kind==='const'&&declaration.id?.type==='Identifier'&&path)aliases.set(declaration.id.name,path);else scriptUnsupported=true;}
        return;
      }
      if(node.type==='ExpressionStatement'){walk(node.expression,aliases);return;}
      if(node.type==='MemberExpression'){
        const check=expectation(node),path=responsePath(check?.subject,aliases);
        if(path&&['true','false','null'].includes(check.matcher))scriptAssertions.push(()=>jsonValidation(path,JSON.parse(check.matcher),check.negative));
        else scriptUnsupported=true;
        return;
      }
      if(node.type!=='CallExpression'){scriptUnsupported=true;return;}
      const name=memberPath(node.callee),check=expectation(node.callee),expected=node.arguments[0];
      const literal=node.arguments.length===1&&expected?.type==='Literal'&&!expected.regex;
      const equality=check&&['eql','equal','equals'].includes(check.matcher);
      if(name==='pm.response.to.have.status'||equality&&memberPath(check.subject)==='pm.response.code'){
        hasStatusChecks=true;
        if(literal&&!check?.negative&&Number.isInteger(expected.value)&&expected.value>=100&&expected.value<=599)scriptStatuses.add(String(expected.value));
        else scriptUnsupported=true;
        return;
      }
      const path=responsePath(check?.subject,aliases);
      if(path&&equality&&literal&&(['string','number','boolean'].includes(typeof expected.value)||expected.value===null)){scriptAssertions.push(()=>jsonValidation(path,expected.value,check.negative));return;}
      if(name==='pm.response.to.have.header'&&literal&&typeof expected.value==='string'&&expected.value){
        scriptAssertions.push(()=>({kind:'header_present',target:expected.value}));return;
      }
      const subject=check?.subject;
      const header=subject?.arguments?.[0];
      if(equality&&literal&&typeof expected.value==='string'&&memberPath(subject?.callee)==='pm.response.headers.get'&&subject.arguments.length===1&&header?.type==='Literal'&&typeof header.value==='string'&&header.value){
        scriptAssertions.push(()=>({kind:'header',operator:check.negative?'ne':'eq',target:header.value,expected:ctx.protectValue(header.value,expected.value,defaults)}));return;
      }
      if(check&&['include','contain','contains'].includes(check.matcher)&&literal&&typeof expected.value==='string'&&expected.value&&memberPath(subject?.callee)==='pm.response.text'&&subject.arguments.length===0){
        if (/(?:bearer\s+|password|secret|token|api[_-]?key)\s*[=:]?\s*\S+/i.test(expected.value)) {scriptUnsupported=true;return;}
        scriptAssertions.push(()=>({kind:check.negative?'body_not_contains':'body_contains',expected:expected.value}));return;
      }
      if(name==='pm.test'){
        const callback=node.arguments[1];if(node.arguments.length===2&&expected?.type==='Literal'&&typeof expected.value==='string'&&callback&&['FunctionExpression','ArrowFunctionExpression'].includes(callback.type)&&!callback.async&&!callback.generator&&callback.params.length===0)walk(callback.body,new Map(aliases));else scriptUnsupported=true;return;
      }
      if(/^pm\.(?:environment|collectionVariables|globals|variables)\.set$/.test(name)){
        const key=node.arguments[0]?.value,outputPath=responsePath(node.arguments[1],aliases);
        if(node.arguments.length===2&&expected?.type==='Literal'&&typeof key==='string'&&key.trim()&&outputPath){scriptCaptures.set(key,outputPath);}
        else scriptUnsupported=true;
        return;
      }
      scriptUnsupported=true;
    };
    walk(tree,new Map());
    if(scriptUnsupported){unsupported=true;continue;}
    assertions.push(...scriptAssertions.map(assertion=>assertion()));
    for(const status of scriptStatuses)statuses.add(status);
    for(const [key,path] of scriptCaptures){
      const parameter=ctx.reference(key,Object.hasOwn(defaults,key)?defaults[key]:'',privateName(key)||privateName(path)).slice(1);
      captures.set(parameter,{path,parameter});
    }
  }
  if(statuses.size>1){statuses.clear();ctx.warnings.add('Postman tests declare conflicting response statuses. Review their conditions and choose an explicit assertion.');}
  if(unsupported)ctx.warnings.add('Only supported unconditional Postman checks were translated, including status, literal JSON equality, header and body checks, and response-variable captures. Review other scripts, conditions and pre-request behavior manually; scripts are never executed.');
  return {validations:[...[...statuses].map(expected=>({kind:'status',expected})),...assertions],captures:[...captures.values()],hasStatusChecks,unsupported};
}
function fromPostman(document,ctx) {
  const steps=[];
  const defaults = variables => Object.fromEntries(list(variables).filter(row=>row.key||row.id).map(row=>[text(row.key||row.id),row.value]));
  const visit=(items,inherited={},inheritedAuth,inheritedEvents=[])=>{
    for (const item of list(items)) {
      const local={...inherited,...defaults(item.variable)}, auth=item.auth ?? inheritedAuth;
      const events=[...inheritedEvents,...list(item.event)];
      if (Array.isArray(item.item)) { visit(item.item,local,auth,events); continue; }
      const request=typeof item.request==='string'?{url:item.request}:object(item.request);
      if (!Object.keys(request).length) fail('A Postman item has no request. No requests were imported.');
      const scoped={...local,...defaults(request.url?.variable)};
      const headers=list(request.header).filter(row=>!row.disabled).map(row=>({key:row.key,value:row.value}));
      const authQuery=postmanAuth(request.auth ?? auth,headers,ctx,scoped);
      const {url,query_params=[]}=postmanAddress(request.url);
      if(authQuery)query_params.push(authQuery);
      const mode=request.body?.mode; let body='',body_mode='none';
      if(mode==='raw') {body=text(request.body.raw);body_mode=request.body.options?.raw?.language==='json'||headers.some(row=>/content-type/i.test(row.key)&&/json/i.test(row.value))?'json':request.body.options?.raw?.language==='xml'?'xml':'text';}
      else if(mode==='urlencoded') {body=list(request.body.urlencoded).filter(row=>!row.disabled).map(row=>`${encodeURIComponent(row.key)}=${encodeInput(row.value)}`).join('&');body_mode='form';}
      else if(mode&&mode!=='none') fail(`Postman ${mode} bodies need manual file/binary setup. No requests were imported.`);
      // Saved example statuses are observations, not generic assumptions. Multiple examples need explicit review.
      const statuses=[...new Set(list(item.response).map(row=>Number(row.code)).filter(code=>code>=100&&code<=599))];
      if(statuses.length>1)ctx.warnings.add('A Postman request has multiple example statuses. No single expected status was chosen for it.');
      const checks=postmanChecks(events,ctx,scoped);
      const validations=[...checks.validations];
      if(!checks.hasStatusChecks&&!checks.unsupported&&statuses.length===1){
        validations.unshift({kind:'status',expected:String(statuses[0])});
        // A single saved example also shows the response shape, but only when the collection's own tests assert nothing about it.
        const example=list(item.response).find(row=>Number(row.code)===statuses[0]);
        if(example&&!checks.validations.length){
          const shape=observedResponseValidations({status:statuses[0],contentType:list(example.header).find(row=>/^content-type$/i.test(row.key))?.value||(example._postman_previewlanguage==='json'?'application/json':''),body:typeof example.body==='string'?example.body:undefined});
          validations.push(...shape.filter(check=>check.kind!=='status'));
        }
      }
      addStep(steps,ctx,{method:request.method,url,headers,query_params,body_mode,body,captures:checks.captures,validations},item.name,undefined,scoped);
    }
  };
  visit(document.item,defaults(document.variable),document.auth,list(document.event));
  return {title:document.info?.name||'Imported API collection',steps};
}

function fromHar(document,ctx) {
  const steps=[],entries=list(document.log?.entries);
  for(const entry of entries) {
    const request=object(entry.request),post=object(request.postData);
    const headers=list(request.headers).filter(row=>!row.name?.startsWith(':')&&!/^(host|content-length|connection|accept-encoding|transfer-encoding)$/i.test(row.name)).map(row=>({key:row.name,value:row.value}));
    const contentType=text(post.mimeType || headers.find(row=>/^content-type$/i.test(row.key))?.value);
    const mime=contentType.toLowerCase();
    const fields=list(post.params);
    if(fields.some(row=>row.fileName))fail('HAR file upload requests need manual file setup. No requests were imported.');
    if(post._file && post.text == null)fail('This HAR references an attached request body. Upload the original HAR ZIP to include it.');
    if((post.text != null || fields.length) && (post.encoding==='base64'||/octet-stream|multipart\/form-data/.test(mime)))fail('HAR binary and multipart bodies require manual setup. No requests were imported.');
    const body=post.text ?? fields.map(row=>`${encodeURIComponent(text(row.name))}=${encodeURIComponent(text(row.value))}`).join('&');
    if(body && contentType && !headers.some(row=>/^content-type$/i.test(row.key)))headers.push({key:'Content-Type',value:contentType});
    // A raw URL records actual encoding and repeated keys. The separate HAR
    // query list fills in structured-only captures without duplicating that URL.
    const query_params = text(request.url).split('#',1)[0].includes('?') ? [] : list(request.queryString);
    const cookies = headers.some(row=>/^cookie$/i.test(row.key)) ? [] : list(request.cookies);
    const response=object(entry.response),content=object(response.content);
    const responseType=text(content.mimeType||list(response.headers).find(row=>/^content-type$/i.test(row.name))?.value);
    // The observed status, media type and response SHAPE (field names and types, never values) become the assertions.
    const validations=observedResponseValidations({status:response.status,contentType:responseType,body:content.encoding?undefined:content.text});
    addStep(steps,ctx,{method:request.method,url:request.url,headers,query_params,cookies,body_mode:!body?'none':mime.includes('json')?'json':mime.includes('x-www-form-urlencoded')||fields.length?'form':mime.includes('xml')?'xml':'text',body,validations});
  }
  if(inferHarResponseBindings(steps,entries)){
    for(const step of steps)step.expected_result=[step.expected_result,...step.api_request.captures.map(describeResponseCapture)].filter(Boolean).join(' ');
    ctx.warnings.add('Unique response identifiers were linked to later requests on the same API. Review the generated captures and bindings alongside the observed statuses.');
  }
  ctx.warnings.add('HAR requests are imported as recorded. Each response became a status, media-type and JSON-shape check (field names and types, never values). Review volatile IDs, request order, authentication and expected behavior before running.');
  return {title:'Imported HAR API journey',steps};
}

function tokenizeCurl(source) {
  const commands=[];let args=[],value='',quote='',active=false;
  const flush=()=>{if(active){args.push(value);value='';active=false;}};
  const escapeCodes = {n:'\n',r:'\r',t:'\t',b:'\b',f:'\f',v:'\v',a:'\x07',e:'\x1b',"'":"'",'"':'"','\\':'\\'};
  for(let i=0;i<source.length;i++){
    const char=source[i];
    if(char==='#'&&!quote&&!active&&!args.length){while(i<source.length&&!/[\r\n]/.test(source[i]))i++;continue;}
    if(char==='\\'&&quote==="$'") {
      const code=source[++i];
      if(Object.hasOwn(escapeCodes,code))value+=escapeCodes[code];
      else {
        const length=({x:2,u:4,U:8})[code];
        const digits=length ? source.slice(i+1,i+length+1) : '';
        if(!digits || digits.length!==length || !/^[\da-f]+$/i.test(digits) || parseInt(digits,16)>0x10ffff)fail('An ANSI-quoted cURL value contains an unsupported escape.');
        value+=String.fromCodePoint(parseInt(digits,16)).replaceAll('$',literalDollar);i+=length;
      }
      active=true;continue;
    }
    if(char==='\\'&&quote!=="'") {
      const next=source[i+1];
      if(next==='\n'){i++;continue;}
      if(next==='\r'&&source[i+2]==='\n'){i+=2;continue;}
      if(next===undefined)fail('The cURL source ends with an incomplete escape.');
      if(!quote||['$','`','"','\\'].includes(next)){value+=next==='$'?literalDollar:next;i++;active=true;continue;}
    }
    if(quote==="$'"&&char==="'"){quote='';active=true;continue;}
    if(quote){if(char===quote)quote='';else value+=char==='$'&&quote!=='"'?literalDollar:char;active=true;continue;}
    if(char==='$'&&source[i+1]==="'"){quote="$'";i++;active=true;continue;}
    if(char==='"'||char==="'"){quote=char;active=true;continue;}
    if(/[\s]/.test(char)){flush();if((char==='\n'||char==='\r')&&args.length){commands.push(args);args=[];}continue;}
    if(char===';'||(char==='&'&&source[i+1]==='&')){flush();if(args.length)commands.push(args);args=[];if(char==='&')i++;continue;}
    if('|<>`'.includes(char)||char==='&')fail('Only cURL request commands can be imported. Remove pipes, redirections and shell operators.');
    value+=char;active=true;
  }
  if(quote)fail('The cURL source has an unclosed quote.');flush();if(args.length)commands.push(args);return commands;
}
function fromCurl(source,ctx) {
  if(source.includes(literalDollar))fail('This cURL source contains an unsupported private-use character.');
  if(/\$\(|`/.test(source))fail('Shell substitutions cannot be imported. Paste literal cURL requests with parameter placeholders.');
  const steps=[];
  for(const tokens of tokenizeCurl(source)){
    if(tokens.shift()!=='curl')fail('Every command must start with curl; other shell commands are not executed.');
    let method='',url='',headers=[],parts=[],body_mode='none',get=false,head=false,timeout_ms,follow_redirects=false,auth;
    const take=flag=>{if(!tokens.length)fail(`${flag} needs a value.`);return tokens.shift();};
    while(tokens.length){
      let arg=tokens.shift();
      const longValue=/^(--[^=]+)=(.*)$/.exec(arg);
      const shortValue=/^(-[XHdbuAm])(.*)$/.exec(arg);
      if(longValue){arg=longValue[1];tokens.unshift(longValue[2]);}
      else if(shortValue&&shortValue[2]){arg=shortValue[1];tokens.unshift(shortValue[2]);}
      else if(/^-[sSLIG]{2,}$/.test(arg)){tokens.unshift(...arg.slice(1).split('').map(flag=>`-${flag}`));continue;}
      if(arg==='--'){if(tokens.length!==1||url)fail('Use one URL per cURL command.');url=tokens.shift();continue;}
      if(arg==='-X'||arg==='--request')method=take(arg);
      else if(arg==='--url'){if(url)fail('Use one URL per cURL command.');url=take(arg);}
      else if(arg==='-H'||arg==='--header'){const header=take(arg),at=header.indexOf(':');if(at<1)fail('Each cURL header needs a name and colon.');headers.push({key:header.slice(0,at),value:header.slice(at+1).trim()});}
      else if(['-d','--data','--data-raw','--data-binary','--data-ascii','--data-urlencode','--json'].includes(arg)){
        const value=take(arg);if(value.startsWith('@')&&arg!=='--data-raw')fail('cURL file bodies need manual setup; local files are never read.');
        if(arg==='--data-urlencode'){
          const at=value.indexOf('=');if(at<1)fail('Use name=value for --data-urlencode.');
          const key=value.slice(0,at),input=value.slice(at+1);
          parts.push({kind:'encoded',key,input,value:`${encodeURIComponent(key)}=${encodeInput(input,'curl')}`});
        }else parts.push({kind:arg==='--json'?'json':'raw',value});
      } else if(arg==='-G'||arg==='--get')get=true;
      else if(arg==='-I'||arg==='--head')head=true;
      else if(arg==='-L'||arg==='--location'||arg==='--no-location')follow_redirects=arg!=='--no-location';
      else if(['--fail','--fail-with-body','-f'].includes(arg))ctx.warnings.add('cURL exit-status handling is separate from response assertions. Review the expected HTTP status before running.');
      else if(['-s','--silent','-S','--show-error','--compressed'].includes(arg))continue;
      else if(arg==='-m'||arg==='--max-time'){
        const value=take(arg);const seconds=Number(value);
        if(!/^\d+(?:\.\d+)?$/.test(value)||seconds<1||seconds>120)fail('The API runner supports request timeouts from 1 to 120 seconds. Adjust --max-time before importing.');
        timeout_ms=Math.round(seconds*1000);
      }
      else if(arg==='-b'||arg==='--cookie'){
        const cookie=take(arg);if(cookie && !cookie.includes('='))fail('cURL cookie files need manual setup. Supply explicit Cookie values or parameter references as a request header.');
        if(cookie)headers.push({key:'Cookie',value:cookie});
      }
      else if(arg==='-u'||arg==='--user'||arg==='--oauth2-bearer'){
        const kind=arg==='--oauth2-bearer'?'bearer':'basic';
        auth={type:kind,credential_reference:ctx.protectPrivateValue(ctx.variables(take(arg)),`${kind}_credential`)};
        ctx.warnings.add(kind==='basic'?'Basic credentials use a private input. Supply the base64-encoded username and password value.':'The bearer token uses a private input. Supply the token value before running.');
      }
      else if(arg==='-A'||arg==='--user-agent')headers.push({key:'User-Agent',value:take(arg)});
      else if(arg.startsWith('-'))fail(`Unsupported cURL option ${arg}. Remove it or configure its behavior manually before importing.`);
      else if(url)fail('Use one URL per cURL command. Put additional requests in separate curl commands.');
      else url=arg;
    }
    const json=parts.some(part=>part.kind==='json');
    if(json&&parts.some(part=>part.kind!=='json'))fail('Mixing --json with other cURL body options requires manual review.');
    if(json){
      if(!headers.some(row=>/^content-type$/i.test(row.key)))headers.push({key:'Content-Type',value:'application/json'});
      if(!headers.some(row=>/^accept$/i.test(row.key)))headers.push({key:'Accept',value:'application/json'});
    }
    const dynamic=parts.some(part=>part.kind==='encoded'&&([...part.input.matchAll(variableReference)].length||[...part.input.matchAll(inputReference)].length));
    let body=parts.map(part=>part.value).join(json?'':'&'),query_params;
    if(get&&body){
      if(dynamic){
        if(parts.some(part=>part.kind!=='encoded'))fail('Use name=value --data-urlencode rows consistently when a cURL query includes parameter bindings.');
        query_params=parts.map(part=>({key:part.key,value:part.input}));
      }else url=appendQuery(url,body);
      body='';
    }else if(dynamic)ctx.warnings.add('Encode substituted values for variable form inputs before running to retain cURL form encoding.');
    const mime=headers.find(row=>/^content-type$/i.test(row.key))?.value || '';
    if (body) body_mode=json||/json/i.test(mime)?'json':/xml/i.test(mime)?'xml':mime&&!/x-www-form-urlencoded/i.test(mime)?'text':'form';
    if(!body)body_mode='none';
    if(follow_redirects)ctx.warnings.add('cURL requested redirect following. Review the destination policy before running.');
    if(auth&&headers.some(row=>/^authorization$/i.test(row.key)))fail('This cURL request supplies both an Authorization header and a credential option. Choose the intended authentication source before importing.');
    addStep(steps,ctx,{method:method||(head?'HEAD':get?'GET':body?'POST':'GET'),url,headers,query_params,auth,timeout_ms,follow_redirects,body_mode,body});
  }
  return {title:'Imported cURL API journey',steps};
}

function fromOpenApi(document,ctx) {
  const steps=[], operations=[];
  const resolve=(value,seen=new Set())=>{
    if(!value?.$ref)return value;
    if(typeof value.$ref!=='string'||!value.$ref.startsWith('#/'))fail('External OpenAPI references are not fetched. Inline or bundle the referenced document first.');
    if(seen.has(value.$ref)||seen.size>20)fail('Circular OpenAPI references need an explicit request example.');
    seen.add(value.$ref);let result=document;
    for(const key of value.$ref.slice(2).split('/').map(part=>part.replace(/~1/g,'/').replace(/~0/g,'~')))result=result?.[key];
    if(!result)fail('An OpenAPI reference could not be resolved.');return resolve(result,seen);
  };
  const example=(value)=>{
    const target=resolve(value)||{};
    if(Object.hasOwn(target,'example'))return target.example;
    const examples=Object.values(object(target.examples));if(examples.length){if(examples.length>1)ctx.warnings.add('An operation has multiple request examples. The first declared example was prepared for review.');const selected=resolve(examples[0]);if(selected.externalValue)fail('External OpenAPI examples are not fetched. Inline the example value before importing.');if(Object.hasOwn(selected,'value'))return selected.value;}
    const schema=resolve(target.schema);return schema&&Object.hasOwn(schema,'example')?schema.example:undefined;
  };
  const swagger=String(document.swagger||'').startsWith('2.');
  for(const [path,rawPath] of Object.entries(object(document.paths))){
    const pathItem=resolve(rawPath);
    for(const [verb,rawOperation] of Object.entries(pathItem||{})){
      const method=verb.toUpperCase();
      if(['TRACE','CONNECT'].includes(method))fail(`HTTP method ${method} is not supported. No requests were imported.`);
      if(!METHODS.has(method))continue;
      const operation=resolve(rawOperation),servers=operation.servers||pathItem.servers||document.servers;
      if(!swagger&&servers?.length>1)ctx.warnings.add('The document offers multiple servers. The first declared server was prepared for review.');
      let base=swagger?`${document.schemes?.[0]||'https'}://${document.host||''}${document.basePath||''}`:text(servers?.[0]?.url);
      if(!base||swagger&&!document.host){base=ctx.reference('base_url');ctx.warnings.add('The document has no API server URL. Set the base_url Test parameter before running.');}
      if(!swagger&&servers?.[0]?.variables)for(const [name,configuration] of Object.entries(servers[0].variables))base=base.replaceAll(`{${name}}`,text(configuration.default??ctx.reference(name)));
      let url=base.replace(/\/$/,'')+path,headers=[],body='',body_mode='none',query=[];
      const parameters=new Map([...list(pathItem.parameters),...list(operation.parameters)].map(value=>{const p=resolve(value);return [`${p.in}:${p.name}`,p];}));
      const bindings=[], pathSegments=path.split('/');
      for(const parameter of parameters.values()){
        let value=example(parameter);if(value===undefined&&parameter.schema&&Object.hasOwn(resolve(parameter.schema),'default'))value=resolve(parameter.schema).default;
        if(value===undefined&&Object.hasOwn(parameter,'default'))value=parameter.default;
        if(parameter.in==='body'){
          const media=list(operation.consumes||document.consumes)[0]||'application/json';
          body_mode=media.includes('json')?'json':media.includes('xml')?'xml':'text';
          if(value===undefined&&body_mode==='json')value=openApiRequestExample(parameter.schema,resolve);
          if(value===undefined){body=ctx.reference(`request_body_${steps.length+1}`);body_mode='text';ctx.warnings.add('An operation has no body example. Set its complete request_body Test parameter before running; schema fields were not invented.');}
          else body=body_mode==='json'?JSON.stringify(value):text(value);
          headers.push({key:'Content-Type',value:media});continue;
        }
        if(value===undefined)value=ctx.reference(parameter.name);
        if(typeof value==='object')fail(`OpenAPI parameter ${parameter.name} needs manual serialization; only scalar request parameters are imported.`);
        value=ctx.variables(text(value));
        if(parameter.in==='path'){
          const placeholder=`{${parameter.name}}`;
          const indices=pathSegments.flatMap((segment,index)=>segment===placeholder?[pathSegments.length-1-index]:[]);
          if(indices.length&&!privateName(parameter.name))bindings.push({name:parameter.name,in:'path',indices});
          url=url.replaceAll(placeholder,value);
        } else if(parameter.in==='query'){
          query.push(`${encodeURIComponent(parameter.name)}=${value.startsWith('@t.')?value:encodeURIComponent(value)}`);
          if(!privateName(parameter.name))bindings.push({name:parameter.name,in:'query'});
        } else if(parameter.in==='header'){
          headers.push({key:parameter.name,value});
          if(!privateName(parameter.name))bindings.push({name:parameter.name,in:'header'});
        }
        else if(parameter.in==='cookie')headers.push({key:'Cookie',value:ctx.reference('cookie','',true)});
        else if(parameter.in==='formData')fail('Swagger form/file parameters require manual body setup. No requests were imported.');
      }
      url=url.replace(/\{([^{}]+)\}/g,(_,name)=>ctx.reference(name));
      if(query.length)url+=`${url.includes('?')?'&':'?'}${query.join('&')}`;
      if(!swagger&&operation.requestBody){
        const requestBody=resolve(operation.requestBody),contents=Object.entries(object(requestBody.content));
        if(!contents.length)fail('An OpenAPI request body has no media-type contract.');
        const [media,contract]=contents.find(([type])=>type==='application/json')||contents[0];
        if(contents.length>1)ctx.warnings.add('An operation has multiple request media types. One declared representation was prepared; review its Content-Type and body.');
        if(/multipart|octet-stream/.test(media))fail('OpenAPI multipart/binary bodies need manual file setup. No requests were imported.');
        body_mode=media.includes('json')?'json':media.includes('x-www-form-urlencoded')?'form':media.includes('xml')?'xml':'text';
        const documentedExample=example(contract);
        const supplied=documentedExample===undefined&&body_mode==='json'?openApiRequestExample(contract?.schema,resolve):documentedExample;
        if(supplied===undefined){body=ctx.reference(`request_body_${steps.length+1}`);body_mode='text';ctx.warnings.add('An operation has no body example. Set its complete request_body Test parameter and verify its Content-Type; schema fields were not invented.');}
        else if(body_mode==='json')body=JSON.stringify(supplied);
        else body=typeof supplied==='string'?supplied:JSON.stringify(supplied);
        headers.push({key:'Content-Type',value:media});
      }
      const security=operation.security??document.security;
      if(list(security).length&&!security.some(item=>Object.keys(object(item)).length===0)){
        if(security.length>1)ctx.warnings.add('This operation offers alternative security schemes. The first declared scheme was prepared; review it before running.');
        for(const name of Object.keys(object(security[0]))){
          const schemes=swagger?document.securityDefinitions:document.components?.securitySchemes;
          const scheme=resolve(schemes?.[name]);
          if(!scheme)fail(`OpenAPI security scheme ${name} could not be resolved.`);
          if(scheme.type==='apiKey'){
            const key=text(scheme.name);if(!key)fail('An OpenAPI API key security scheme has no parameter name.');
            const value=ctx.reference(`auth_${key}`,'',true);
            if(scheme.in==='query')url+=`${url.includes('?')?'&':'?'}${encodeURIComponent(key)}=${value}`;
            else if(scheme.in==='header')headers.push({key,value});
            else if(scheme.in==='cookie')headers.push({key:'Cookie',value:ctx.reference('cookie','',true)});
            else fail('The API key security location is not supported.');
          }else if(['basic','oauth2','openIdConnect'].includes(scheme.type)||scheme.type==='http'&&['basic','bearer'].includes(text(scheme.scheme).toLowerCase())){
            headers.push({key:'Authorization',value:ctx.reference(`authorization_${name}`,'',true)});
          }else fail(`OpenAPI ${scheme.type||'unknown'} authentication needs managed client configuration before import.`);
        }
        ctx.warnings.add('Documented credentials were replaced with private inputs. Supply complete Authorization/Cookie header values where requested before running.');
      }
      const statuses=Object.keys(object(operation.responses)).filter(code=>/^\d{3}$/.test(code)&&Number(code)>=100&&Number(code)<=599);
      const success=statuses.filter(code=>Number(code)<300&&Number(code)>=200);
      const status=success.length===1?success[0]:statuses.length===1?statuses[0]:null;
      if(statuses.length&&!status)ctx.warnings.add('An operation documents multiple response outcomes; no single status assertion was chosen.');
      const response=status?resolve(operation.responses[status]):undefined;
      if(!status&&Object.values(object(operation.responses)).some(value=>Object.keys(object(value?.links)).length))ctx.warnings.add('A response Link needs a single selected status before it can bind a later request.');
      const schema=openApiJsonResponseValidation(response,resolve,ctx.warnings);
      const validations=[...(status?[{kind:'status',expected:status}]:[]),...(schema?[schema]:[])];
      const operationName=text(operation.operationId).replace(/([a-z\d])([A-Z])/g,'$1 $2').replace(/[_-]+/g,' ').trim();
      const title=operation.summary||(operationName?operationName[0].toUpperCase()+operationName.slice(1):`${method} ${path}`);
      addStep(steps,ctx,{method,url,headers,body_mode,body,validations},title);
      const step=steps.at(-1), request=step.api_request;
      const parts=() => {
        const hash=request.url.indexOf('#');
        const fragment=hash<0?'':request.url.slice(hash);
        const withoutFragment=hash<0?request.url:request.url.slice(0,hash);
        const separator=withoutFragment.indexOf('?');
        return { route:separator<0?withoutFragment:withoutFragment.slice(0,separator), query:separator<0?[]:withoutFragment.slice(separator+1).split('&'),fragment };
      };
      const matchesQuery=(pair,name)=>pair.split('=',1)[0]===encodeURIComponent(name);
      const reviewedBindings=bindings.filter(binding=>binding.in==='path'
        || binding.in==='query'&&parts().query.filter(pair=>matchesQuery(pair,binding.name)).length===1
        || binding.in==='header'&&request.headers.filter(row=>row.key.toLowerCase()===binding.name.toLowerCase()).length===1);
      operations.push({path,method,operationId:operation.operationId,step,response,bindings:reviewedBindings,index:steps.length,apply(binding,parameter){
        if(binding.in==='header'){
          request.headers.find(row=>row.key.toLowerCase()===binding.name.toLowerCase()).value=parameter;
          return;
        }
        const { route,query,fragment }=parts();
        const segments=route.split('/');
        if(binding.in==='path')for(const index of binding.indices)segments[segments.length-1-index]=`{${parameter}}`;
        const retained=binding.in==='query'?query.filter(pair=>!matchesQuery(pair,binding.name)):query;
        if(binding.in==='query') (request.query_params ||= []).push({key:binding.name,value:parameter});
        request.url=segments.join('/')+(retained.length?'?'+retained.join('&'):'')+fragment;
      }});
    }
  }
  if(inferOpenApiLinks(operations,resolve))ctx.warnings.add('A created resource id was linked to the later requests on that resource, read from the routes and the documented response. Review the generated captures.');
  const linkedSteps=linkOpenApiSteps(operations,resolve,()=>ctx.warnings.add('An OpenAPI response Link needs review. Only unambiguous response values with a documented request parameter can be wired automatically.'));
  for(const step of linkedSteps)if(step.api_request.captures.length)step.expected_result=[step.expected_result,...step.api_request.captures.map(describeResponseCapture)].filter(Boolean).join(' ');
  const referenced=new Set([...JSON.stringify(linkedSteps).matchAll(/@t\.([a-z][\w-]*)/gi)].map(match=>match[1]));
  for(const name of Object.keys(ctx.parameters))if(!referenced.has(name)){delete ctx.parameters[name];ctx.privateParameters.delete(`t.${name}`);}
  ctx.warnings.add('OpenAPI operations follow their declared response links and document order. Review the business journey and prerequisites before execution.');
  return {title:document.info?.title||'Imported API document',steps:linkedSteps};
}

export function parseApiSourceIntake(source, { format = 'auto' } = {}) {
  if(typeof source!=='string'||!source.trim())fail('Paste an API source or choose a source file.');
  if(bytes(source)>API_SOURCE_LIMITS.maxBytes)fail('API sources are limited to 2 MB. Split this source into smaller cases.');
  let ctx,document,result,resolved=format;
  if(format==='curl'||format==='auto'&&/^\s*(?:#[^\r\n]*[\r\n]\s*)*curl(?:\s|$)/.test(source)){resolved='curl';ctx=context(resolved);result=fromCurl(source,ctx);}
  else{
    try{document=JSON.parse(source);}catch{
      try{document=parseYaml(source,{maxAliasCount:0,uniqueKeys:true,merge:false});}catch{fail('This source is not valid JSON or YAML. Correct the document before importing.');}
    }
    boundedTree(document);
    if(!document||typeof document!=='object'||Array.isArray(document))fail('Choose a Postman collection, HAR file or OpenAPI document.');
    if(format==='postman'||format==='auto'&&Array.isArray(document.item)){resolved='postman';ctx=context(resolved);result=fromPostman(document,ctx);}
    else if(format==='har'||format==='auto'&&Array.isArray(document.log?.entries)){resolved='har';ctx=context(resolved);result=fromHar(document,ctx);}
    else if(format==='openapi'||format==='auto'&&(document.openapi||document.swagger)){resolved='openapi';ctx=context(resolved);result=fromOpenApi(document,ctx);}
    else fail('This document is not a supported Postman collection, HAR file or OpenAPI document. For prose API documentation, supply an OpenAPI export or explicit cURL requests.');
  }
  if(!result.steps.length)fail('No API requests were found. No draft steps were changed.');
  const serialized=JSON.stringify(result.steps);
  if(bytes(serialized)>API_SOURCE_LIMITS.maxBytes)fail('The expanded requests exceed the 2 MB draft limit. Split the source into smaller cases.');
  return { title:text(result.title).slice(0,255),description:`Prepared from ${resolved === 'openapi' ? 'an OpenAPI document' : resolved === 'postman' ? 'a Postman collection' : resolved === 'har' ? 'a HAR capture' : 'cURL requests'}. Review all requests and assertions before running.`,source_format:resolved,steps:result.steps,parameter_values:ctx.parameters,private_parameter_names:[...ctx.privateParameters],warnings:[...ctx.warnings] };
}
