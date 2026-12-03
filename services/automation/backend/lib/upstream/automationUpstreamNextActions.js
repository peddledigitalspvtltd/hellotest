const { authoredActionClauses, targetMatches } = require('./automationUpstreamAuthoredActions');

const snapshotHeader = /(?:^|\n)### Snapshot[^\S\n]*\n/;
const findHeader = /(?:^|\n)### (?:Result|Find results)[^\S\n]*\n/;
const nativeNode = /^(\s*)-\s+([a-z][a-z0-9-]*)(?:\s+("(?:[^"\\]|\\.)*"))?((?:\s+\[[^\]\r\n]+\])*)(?=\s*(?::|$))/;
const nativeRef = /\[ref=((?:f\d+)?e\d+)\]/g;

function nativeSnapshotTargets(result, { states = false, options = false, source = 'snapshot' } = {}) {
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
      if (ref || options && role === 'option' && name) {
        const entry = { ref, role, name, disabled: /\[disabled\]/.test(attributes),
          ...(states ? { expanded: /\[expanded(?:=true)?\]/.test(attributes) ? true : /\[expanded=false\]/.test(attributes) ? false : undefined,
            selected: /\[selected(?:=true)?\]/.test(attributes) } : {}),
          ...(options ? { choice_owner: ancestors.findLast(parent => ['combobox', 'listbox'].includes(parent.role))?.ref || null } : {}),
          context: ancestors.slice(-3).map(({ role, name }) => ({ role, name })) };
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
      if (name || options && ['combobox', 'listbox'].includes(role)) ancestors.push({ indent: indent.length, role, name, ref });
    }
  }
  return nodes.filter(node => !duplicates.has(node.ref));
}

function nativeActionTargets(nodes = [], args) {
  const fields = Array.isArray(args.fields) ? args.fields : [];
  const refs = new Set([args.target, args.ref, args.startTarget, args.endTarget,
    ...fields.flatMap(field => [field?.target, field?.ref])]);
  return nodes.filter(node => refs.has(node.ref));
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
const terms = value => [...new Set(String(value || '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])].filter(term => !ignoredTerms.has(term));
const plain = value => String(value || '').replace(/<[^>]*>/g, ' ').trim();
function subjectScore(node, goal, action) {
  const subject = terms(node.name), scope = terms(node.context.map(parent => parent.name).join(' '));
  const matches = subject.filter(term => goal.includes(term)).length;
  if (!matches || (action && matches < subject.length && !goal.every(term => subject.includes(term)))) return 0;
  return matches * 10 + (matches === subject.length ? 5 : 0) + scope.filter(term => goal.includes(term)).length;
}

function rankNativeNextActions({ snapshot, targets, step, catalog, confirmedActions = [], verificationOnly = false, nextAuthoredAction }) {
  const nodes = targets ?? nativeSnapshotTargets(snapshot);
  if (nextAuthoredAction && !verificationOnly) {
    const { tool } = nextAuthoredAction;
    if (!catalog.has(tool)) return [];
    return nodes.filter(node => !node.disabled && targetMatches(nextAuthoredAction,node)).slice(0, 5)
      .map(({ ref, role, name }) => ({ ref, role, name, tool_hint: tool }));
  }
  const confirmed = [...confirmedActions];
  const clauses = authoredActionClauses(step.action);
  let remaining, verificationSubject;
  for (const clause of verificationOnly ? [] : clauses) {
    const intent = explicitIntent.exec(clause);
    if (!intent) continue;
    const verb = intent[1].toLowerCase();
    const subject = terms(clause.slice(intent[0].length));
    if (readVerbs.has(verb)) { verificationSubject = subject; break; }
    const tools = intentTools[verb];
    const receipt = confirmed.findIndex(action => tools.includes(action.name) && action.targets.some(target => {
      const observed = terms([target.name, ...target.context.map(parent => parent.name)].join(' '));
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
    if (['check', 'uncheck'].includes(remaining?.verb) && !checkRoles.has(node.role)) return [];
    const tool = tools.find(name => !toolRoles[name] || toolRoles[name].has(node.role));
    if (!tool) return [];
    const score = subjectScore(node, goal, Boolean(remaining));
    if (!score) return [];
    return [{ ref: node.ref, role: node.role, name: node.name, tool_hint: tool, score }];
  }).sort((left, right) => right.score - left.score).slice(0, 5).map(({ score, ...hint }) => hint);
}

module.exports = { nativeSnapshotTargets, nativeActionTargets, rankNativeNextActions };
