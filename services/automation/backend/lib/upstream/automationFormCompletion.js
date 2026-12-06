'use strict';
/**
 * Form completion: what a tester does when a submit control stays disabled.
 *
 * The case authored two dates; the dialog also wants a name. A person looks at the dialog, sees the empty field, makes up a
 * sensible value and carries on. This module reads the open dialog (or form) from the Playwright snapshot, lists the fields
 * that are still empty, ranks them (required first, then the fields a form cannot do without), and names the disabled
 * controls, so the build agent can be told exactly what to fill instead of reporting "additional input is required".
 *
 * It only reads the snapshot text. It never writes, never invents a value and never touches a credential-like field.
 */

const MAX_FIELDS = 6;
const FIELD_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'listbox']);
// A form blocker reads like "the Create button is disabled", "required fields are empty", "additional input is needed".
const FORM_BLOCKER = /\b(?:disabled|not enabled|greyed|grayed|unavailable|cannot be (?:submitted|saved|clicked|selected|created)|can(?:no|')t (?:submit|save|create)|required|mandatory|additional (?:input|inputs|fields?|data|values?)|missing (?:field|value|input)s?|validation|incomplete)\b/i;
const NEEDED = /\b(?:name|title|summary|subject|label|key|code|email|date|start|end|from|to|type|status|priority|owner|project|environment)\b/i;
const OPTIONAL = /\b(?:description|notes?|comments?|details?|goal|remarks?|search|filter|optional|tags?)\b/i;
const SECRET = /\b(?:pass(?:word|code)?|secret|token|api[ -]?key|credential|otp|one[- ]time|cvv|card number)\b/i;
const PLACEHOLDER = /^(?:select|choose|pick|none|-+|—|please select|select an option)\b/i;

const node = /^(\s*)-\s+([a-z][a-z0-9-]*)(?:\s+("(?:[^"\\]|\\.)*"))?((?:\s+\[[^\]\r\n]+\])*)(?:\s*:\s*(.*))?\s*$/;

function snapshotLines(result) {
  const lines = [];
  for (const block of result?.content || []) {
    if (block?.type !== 'text' || typeof block.text !== 'string') continue;
    const header = /(?:^|\n)### Snapshot[^\S\n]*\n/.exec(block.text);
    if (!header) continue;
    const body = block.text.slice(header.index + header[0].length).split(/\r?\n/);
    if (/^```(?:yaml|yml)?\s*$/i.test(body[0] || '')) body.shift();
    for (const line of body) {
      if (/^(?:```|### )/.test(line)) break;
      lines.push(line);
    }
  }
  return lines;
}

function parseNodes(lines) {
  const nodes = [];
  for (const line of lines) {
    const match = node.exec(line);
    if (!match) continue;
    const [, indent, role, quoted, attributes = '', value] = match;
    let name = '';
    if (quoted) { try { name = JSON.parse(quoted); } catch { continue; } }
    nodes.push({
      indent: indent.length, role, name, ref: /\[ref=((?:f\d+)?e\d+)\]/.exec(attributes)?.[1] || null,
      required: /\[required\]/.test(attributes), disabled: /\[disabled\]/.test(attributes),
      value: typeof value === 'string' ? value.trim().replace(/^["']|["']$/g, '') : ''
    });
  }
  return nodes;
}

/** The nodes inside the last open dialog; failing that the last form; failing that the whole page. */
function formScope(nodes) {
  for (const role of ['dialog', 'form']) {
    const start = nodes.map(item => item.role).lastIndexOf(role);
    if (start < 0) continue;
    const end = nodes.findIndex((item, index) => index > start && item.indent <= nodes[start].indent);
    return { scope: role, nodes: nodes.slice(start + 1, end < 0 ? undefined : end) };
  }
  return { scope: 'page', nodes };
}

const rank = field => (field.required ? 100 : 0) + (NEEDED.test(field.name) ? 10 : 0) - (OPTIONAL.test(field.name) ? 20 : 0);

/**
 * @returns {{scope: string, disabled_controls: string[], unfilled_fields: Array<{rank:number, role:string, name:string, ref:string, required:boolean}>}}
 *          or null when the page shows no open form with an empty field and a disabled control.
 */
function unfilledFormFields(result) {
  const { scope, nodes } = formScope(parseNodes(snapshotLines(result)));
  const fields = nodes
    .filter(item => FIELD_ROLES.has(item.role) && item.ref && item.name.trim() && !item.disabled && !SECRET.test(item.name)
      && (!item.value || PLACEHOLDER.test(item.value)))
    .map(item => ({ role: item.role, name: item.name, ref: item.ref, required: item.required, _rank: rank(item) }))
    .sort((a, b) => b._rank - a._rank || a.name.localeCompare(b.name)).slice(0, MAX_FIELDS)
    .map(({ _rank, ...field }, index) => ({ rank: index + 1, ...field }));
  const disabled = nodes.filter(item => item.disabled && ['button', 'link', 'menuitem'].includes(item.role) && item.name.trim()).map(item => item.name).slice(0, 4);
  // An incomplete form only blocks when it is what keeps a control disabled; empty fields beside an enabled control are the case's own choice.
  if (!fields.length || !disabled.length) return null;
  return { scope, disabled_controls: disabled, unfilled_fields: fields };
}

/** Whether a blocker report describes an incomplete form rather than a missing page or a server fault. */
const looksLikeIncompleteForm = reason => FORM_BLOCKER.test(String(reason || ''));

module.exports = { MAX_FIELDS, unfilledFormFields, looksLikeIncompleteForm, parseNodes };
