const { authoredActionClauses, targetMatches } = require('./automationUpstreamAuthoredActions');
const { authoredFixedInputs } = require('./automationUpstreamInputWrites');
const { maskParameterReferences } = require('../parameters/automationBrowserParameters');

const snapshotHeader = /(?:^|\n)### Snapshot[^\S\n]*\n/;
const findHeader = /(?:^|\n)### (?:Result|Find results)[^\S\n]*\n/;
const nativeNode = /^(\s*)-\s+([a-z][a-z0-9-]*)(?:\s+("(?:[^"\\]|\\.)*"))?((?:\s+\[[^\]\r\n]+\])*)(?=\s*(?::|$))/;
const nativeRef = /\[ref=((?:f\d+)?e\d+)\]/g;
const actionableRef = /^(?:f\d+)?e\d+$/;
const scopedRoles = new Set(['dialog','iframe','region','row','form','group','table','menu']);

function targetContext(ancestors) {
  const parents=ancestors.filter(parent=>parent.name);
  const context=new Set(parents.slice(-3));
  const retainedRoles=new Set();
  for(let index=parents.length-1;index>=0;index--){
    const parent=parents[index];
    if(!scopedRoles.has(parent.role)||retainedRoles.has(parent.role))continue;
    retainedRoles.add(parent.role);context.add(parent);
  }
  return parents.filter(parent=>context.has(parent)).map(({role,name})=>({role,name}));
}

function nativeSnapshotTargets(result, { states = false, options = false, source = 'snapshot', dialogInventory = false } = {}) {
  if (!result || result.isError) return [];
  const nodes = [], seen = new Map(), duplicates = new Set();
  for (const block of result.content || []) {
    if (block.type !== 'text' || typeof block.text !== 'string') continue;
    const header = (source === 'find' ? findHeader : snapshotHeader).exec(block.text);
    if (!header) continue;
    const ancestors = [];
    const lines = block.text.slice(header.index + header[0].length).split(/\r?\n/);
    if (/^```(?:yaml|yml)?\s*$/i.test(lines[0])) lines.shift();
    if (source === 'find' && !/^Found \d+ match(?:es)? for [^\r\n]+:\s*$/.test(lines.shift() || '')) continue;
    for (const line of lines) {
      if (/^(?:```|### )/.test(line)) break;
      if (/^\[\d+ native page lines omitted/.test(line) || source === 'find' && /^\s*----\s*$/.test(line)) ancestors.length = 0;
      if (source === 'find' && /^\s*\.\.\.\s*$/.test(line)) {
        const omittedIndent = /^\s*/.exec(line)[0].length;
        while (ancestors.at(-1)?.indent >= omittedIndent) ancestors.pop();
      }
      // Playwright quotes YAML list keys when their accessible name contains a colon.
      const plainNode = line.replace(/^(\s*-\s+)'((?:[^']|'')*)'(\s*:.*|\s*)$/, (_, prefix, key, suffix) =>
        prefix + key.replaceAll("''", "'") + suffix);
      const node = nativeNode.exec(plainNode);
      if (!node) continue;
      const [, indent, role, quotedName, attributes] = node;
      let name = '';
      if (quotedName) {
        try { name = JSON.parse(quotedName); }
        catch { continue; }
      }
      while (ancestors.at(-1)?.indent >= indent.length) ancestors.pop();
      const refs = [...attributes.matchAll(nativeRef)];
      const ref = refs.length === 1 ? refs[0][1] : null;
      const dialogSubject = dialogInventory && ['dialog', 'button'].includes(role);
      const regionSubject = options && ['region', 'heading', 'combobox'].includes(role);
      if (ref || options && role === 'option' && name || dialogSubject || regionSubject) {
        const insideFrame = ancestors.some(parent => parent.role === 'iframe');
        const authScopes = options && source === 'snapshot' && ['textbox', 'button'].includes(role)
          ? ancestors.filter(parent => parent.ref && ['form', 'dialog', 'main', 'generic'].includes(parent.role))
            .map(({ role, ref }) => ({ role, ref })) : [];
        const entry = { ref, role, name, disabled: /\[disabled\]/.test(attributes),
          ...(states ? { expanded: /\[expanded(?:=true)?\]/.test(attributes) ? true : /\[expanded=false\]/.test(attributes) ? false : undefined,
            selected: /\[selected(?:=true)?\]/.test(attributes) } : {}),
          ...(options ? { choice_owner: ancestors.findLast(parent => ['combobox', 'listbox'].includes(parent.role))?.ref || null } : {}),
          ...(insideFrame ? { in_frame: true } : {}),
          ...(dialogSubject ? { dialog_refs: ancestors.filter(parent => parent.role === 'dialog').map(parent => parent.ref).filter(Boolean) } : {}),
          ...(regionSubject ? { region_refs: ancestors.filter(parent => parent.role === 'region').map(parent => parent.ref) } : {}),
          ...(authScopes.length ? { auth_scopes: authScopes } : {}),
          context: targetContext(ancestors) };
        if (ref) {
          if (seen.has(ref)) {
            if (source !== 'find' || JSON.stringify(seen.get(ref)) !== JSON.stringify(entry)) duplicates.add(ref);
          } else {
            seen.set(ref, entry);
            nodes.push(entry);
          }
        } else {
          nodes.push(entry);
        }
      }
      // Main-document refs also gain a frame sequence after document
      // navigation. Only actual iframe ancestry identifies nested content.
      if (name || role === 'iframe' || dialogInventory && role === 'dialog'
        || options && ['combobox', 'listbox', 'region', 'form', 'dialog', 'main', 'generic'].includes(role)) ancestors.push({ indent: indent.length, role, name, ref });
    }
  }
  if (dialogInventory && duplicates.size) return [];
  return nodes.filter(node => !duplicates.has(node.ref));
}

/** Scope proof requires an inline, complete main-document inventory. */
function nativeDialogAssertionTargets(result) {
  const blocks = (result?.content || []).filter(block => block.type === 'text' && snapshotHeader.test(block.text));
  if (blocks.length !== 1 || result.text_truncated) return [];
  const snapshot = blocks[0].text;
  if (!/^\s*-\s+'?dialog(?:\s|:|$)/m.test(snapshot)
    || /(?:^|\n)\s*(?:\[\d+ (?:native )?(?:page )?lines omitted|\.\.\.\s*(?:\n|$))/i.test(snapshot)) return [];
  return nativeSnapshotTargets(result, { dialogInventory: true }).filter(node => Array.isArray(node.dialog_refs) && !node.in_frame);
}

function nativeActionTargets(nodes = [], args) {
  const fields = Array.isArray(args.fields) ? args.fields : [];
  const refs = new Set([args.target, args.ref, args.startTarget, args.endTarget,
    ...fields.flatMap(field => [field?.target, field?.ref])]);
  return nodes.filter(node => refs.has(node.ref));
}

function focusedAuthoredChoiceTarget(step, currentTargets, fullTargets = []) {
  const choice = authoredActionClauses(step.action).find(clause => /^(?:(?:given|when|then|and|i|the user|user)\s+)*(?:select|choose|pick)\b/i.test(clause));
  if (!choice) return null;
  const matches = node => {
    if (!node.ref || !['combobox', 'listbox'].includes(node.role) || !node.name || node.disabled) return false;
    const name = node.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{N}_])${name}(?![\\p{L}\\p{N}_])`, 'iu').test(choice);
  };
  const candidates = currentTargets.filter(matches);
  if (candidates.length !== 1 || fullTargets.filter(matches).length > 1) return null;
  return candidates[0];
}

const verbs = 'double[ -]click|click|tap|open|expand|submit|choose|select|check|uncheck|fill|type|enter|press|hover|drag|verify|assert|confirm|observe|inspect|validate|wait';
const explicitIntent = new RegExp(`^(?:(?:given|when|then|and|i|the user|user)\\s+)*(${verbs})\\b`, 'i');
const readTools = ['browser_verify_element_visible', 'browser_verify_text_visible', 'browser_find', 'browser_snapshot'];
const readVerbs = new Set(['verify', 'assert', 'confirm', 'observe', 'inspect', 'validate', 'wait']);
const intentTools = {
  click: ['browser_click'], tap: ['browser_click'], open: ['browser_click'], expand: ['browser_click'], submit: ['browser_click'],
  choose: ['browser_select_option', 'browser_fill_form', 'browser_click'], select: ['browser_select_option', 'browser_fill_form', 'browser_click'],
  check: ['browser_fill_form', 'browser_click'], uncheck: ['browser_fill_form', 'browser_click'],
  fill: ['browser_fill_form', 'browser_type'], type: ['browser_type', 'browser_fill_form'], enter: ['browser_fill_form', 'browser_type'],
  hover: ['browser_hover'], drag: ['browser_drag'], press: ['browser_click', 'browser_press_key'],
  'double click': ['browser_click'], 'double-click': ['browser_click']
};
const toolRoles = {
  browser_type: new Set(['textbox', 'searchbox', 'spinbutton']),
  browser_fill_form: new Set(['textbox', 'searchbox', 'spinbutton', 'combobox', 'checkbox', 'radio', 'slider']),
  browser_select_option: new Set(['combobox', 'listbox']),
  browser_click: new Set(['button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'option', 'checkbox', 'radio', 'switch', 'combobox', 'treeitem', 'summary'])
};
const checkRoles = new Set(['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio']);
const ignoredTerms = new Set(['a', 'an', 'the', 'in', 'on', 'of', 'to', 'is', 'this', 'that', 'it', 'be', 'with', 'and', 'then',
  'button', 'link', 'field', 'checkbox', 'radio', 'element', 'control', 'input', 'form', 'section', 'page', 'visible', 'shown', 'displayed', 'enabled', 'disabled']);
const terms = value => [...new Set(maskParameterReferences(String(value || '')).normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])].filter(term => !ignoredTerms.has(term));
const plain = value => String(value || '').replace(/<[^>]*>/g, ' ').trim();
const nameKey = value => String(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
const contextNames = node => (node.context || []).map(parent => parent.name);
const hint = ({ref,role,name},tool) => ({ref,role,name,tool_hint:tool});
function subjectScore(node, goal, action) {
  const subject = terms(node.name), scope = terms(contextNames(node).join(' '));
  const matches = subject.filter(term => goal.includes(term)).length;
  if (!matches || (action && matches < subject.length && !goal.every(term => subject.includes(term)))) return 0;
  return matches * 10 + (matches === subject.length ? 5 : 0) + scope.filter(term => goal.includes(term)).length;
}

function namedFormHints({ clause, nodes, fullTargets, catalog, confirmedActions, confirmedFields, verificationOnly }) {
  if(!clause)return null;
  const fields=authoredFixedInputs(clause).filter(input=>input.kind==='text'&&input.target&&!input.literal);
  if(!fields.length)return null;
  const remaining=fields.filter(field=>!confirmedFields.some(confirmed=>nameKey(confirmed.control)===nameKey(field.target)&&confirmed.reference===field.expression));
  if(!remaining.length)return null;
  const textTool=['browser_fill_form','browser_type'].find(tool=>catalog.has(tool));
  const canCheck=catalog.has('browser_verify_value');
  return remaining.flatMap(field=>{
    const sameField=node=>toolRoles.browser_type.has(node.role)&&nameKey(node.name)===nameKey(field.target);
    const matches=nodes.filter(sameField);
    if(matches.length!==1||fullTargets.filter(sameField).length>1)return [];
    const [node]=matches;
    const written=confirmedActions.some(action=>['browser_fill_form','browser_type'].includes(action.name)
      &&action.targets?.some(target=>sameField(target)&&node.role===target.role&&Boolean(node.in_frame)===Boolean(target.in_frame)
      &&JSON.stringify(node.context||[])===JSON.stringify(target.context||[])));
    const tool=written?(canCheck?'browser_verify_value':null):!verificationOnly&&!node.disabled?textTool:null;
    return tool?[{...hint(node,tool),parameter_reference:field.expression}]:[];
  }).slice(0,5);
}

function rankNativeNextActions({ snapshot, targets, fullTargets = [], step, catalog, confirmedActions = [], confirmedFields = [], verificationOnly = false, nextAuthoredAction }) {
  const candidates=(targets??nativeSnapshotTargets(snapshot)).filter(node=>actionableRef.test(node.ref)&&typeof node.name==='string'&&node.name.length<=160);
  const refs=new Map();
  for(const node of candidates)refs.set(node.ref,(refs.get(node.ref)||0)+1);
  const nodes=candidates.filter(node=>refs.get(node.ref)===1);
  if (nextAuthoredAction && !verificationOnly) {
    const { tool } = nextAuthoredAction;
    if (!catalog.has(tool)) return [];
    const matches=nodes.filter(node=>targetMatches(nextAuthoredAction,node));
    if(matches.length!==1||matches[0].disabled||fullTargets.filter(node=>targetMatches(nextAuthoredAction,node)).length>1)return [];
    return [hint(matches[0],tool)];
  }
  const clauses = authoredActionClauses(step.action);
  const formHints=namedFormHints({clause:clauses[0],nodes,fullTargets,catalog,confirmedActions,confirmedFields,verificationOnly});
  if(formHints)return formHints;
  const confirmed = [...confirmedActions];
  let remaining, verificationSubject;
  for (const clause of verificationOnly ? [] : clauses) {
    const intent = explicitIntent.exec(clause);
    if (!intent) continue;
    const verb = intent[1].toLowerCase();
    const subject = terms(clause.slice(intent[0].length));
    if (readVerbs.has(verb)) { verificationSubject = subject; break; }
    const tools = intentTools[verb];
    const receipt = confirmed.findIndex(action => tools.includes(action.name) && action.targets.some(target => {
      const observed = terms([target.name, ...contextNames(target)].join(' '));
      return subjectScore(target, subject, true) && subject.every(term => observed.includes(term));
    }));
    if (receipt === -1) { remaining = { verb, tools, subject }; break; }
    confirmed.splice(0, receipt + 1);
  }
  const tools = (remaining?.tools || readTools).filter(name => catalog.has(name));
  const goal = remaining?.subject || verificationSubject || terms(plain(step.expected_result) || clauses[0]?.replace(explicitIntent, ''));
  if (!tools.length || !goal.length) return [];
  return nodes.flatMap(node => {
    if (!node.name || node.name.length > 160 || (remaining && node.disabled)) return [];
    if (!remaining&&toolRoles.browser_type.has(node.role)&&confirmedFields.some(field=>nameKey(field.control)===nameKey(node.name))) return [];
    if (['check', 'uncheck'].includes(remaining?.verb) && !checkRoles.has(node.role)) return [];
    const tool = tools.find(name => !toolRoles[name] || toolRoles[name].has(node.role));
    if (!tool) return [];
    const score = subjectScore(node, goal, Boolean(remaining));
    if (!score) return [];
    return [{...hint(node,tool),score}];
  }).sort((left, right) => right.score - left.score).slice(0, 5).map(({ score, ...hint }) => hint);
}

module.exports = { nativeSnapshotTargets, nativeDialogAssertionTargets, nativeActionTargets, focusedAuthoredChoiceTarget, rankNativeNextActions };
