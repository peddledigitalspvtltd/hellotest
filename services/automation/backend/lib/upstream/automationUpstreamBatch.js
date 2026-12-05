const { nativeActionTargets } = require('./automationUpstreamNextActions');

const controls = new Set([
  'button', 'link', 'textbox', 'searchbox', 'spinbutton', 'combobox', 'listbox', 'option', 'checkbox',
  'radio', 'switch', 'slider', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'treeitem',
  'summary', 'dialog', 'alertdialog', 'iframe',
]);
const textboxRoles = new Set(['textbox', 'searchbox', 'spinbutton']);
const refPattern = /^(?:f\d+)?e\d+$/;

function nativeTextFormFields(request) {
  const fields = request?.arguments?.fields;
  return request?.name === 'browser_fill_form' && Array.isArray(fields) && fields.every(field => field?.type === 'textbox')
    ? fields : [];
}

function formBatchIssue(fields, current, complete) {
  const unique = new Set();
  for (const field of fields) {
    const ref = field.target ?? field.ref;
    if (!refPattern.test(ref) || unique.has(ref)) return 'invalid';
    unique.add(ref);
  }
  const targets = nativeActionTargets(current, { fields });
  if (targets.length !== fields.length) return 'refresh';
  if (targets.some(target => target.disabled || !textboxRoles.has(target.role))) return 'unavailable';
  const authoritative = new Map(complete.map(node => [node.ref, controlIdentity(node)]));
  if (authoritative.size && targets.some(target => authoritative.get(target.ref) !== controlIdentity(target))) return 'refresh';
}

function controlIdentity(node) {
  return JSON.stringify([node.role, node.name, node.context, node.in_frame || false]);
}

function controlState(node) {
  return JSON.stringify([controlIdentity(node), Boolean(node.disabled), node.expanded, Boolean(node.selected), node.choice_owner ?? null]);
}

/** Compare only interactive controls from two complete MCP observations.
 * Cursor movement and ordinary text updates leave an independent suffix usable. */
function formControlChanges(before, after) {
  if (!before || !after) return null;
  const inventory = nodes => {
    const result = new Map();
    const counts = new Map();
    for (const node of nodes) {
      if (node.ref && controls.has(node.role)) result.set(node.ref, node);
      else if (node.role === 'option' && node.choice_owner && node.name) {
        const identity = JSON.stringify([node.choice_owner, node.name]);
        const count = (counts.get(identity) ?? 0) + 1;
        counts.set(identity, count);
        result.set(`${identity}#${count}`, node);
      }
    }
    return result;
  };
  const prior = inventory(before);
  const current = inventory(after);
  const added = [...current].filter(([ref, node]) => !prior.has(ref) || controlIdentity(prior.get(ref)) !== controlIdentity(node)).map(([, node]) => node);
  const removed = [...prior].filter(([ref, node]) => !current.has(ref) || controlIdentity(current.get(ref)) !== controlIdentity(node)).map(([, node]) => node);
  const changed = [...current].filter(([ref, node]) => prior.has(ref) && controlIdentity(prior.get(ref)) === controlIdentity(node)
    && controlState(prior.get(ref)) !== controlState(node)).map(([, node]) => node);
  return { added, removed, changed };
}

module.exports = { nativeTextFormFields, formBatchIssue, formControlChanges };
