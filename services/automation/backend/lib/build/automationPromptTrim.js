'use strict';
// Static weight the decision model re-reads on every turn, and the safe ways to carry less of it.

const SENTENCE = /^[\s\S]{20,110}?[.!?](?=\s|$)/;
const trimText = (value, limit) => {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (text.length <= limit) return text;
  return SENTENCE.exec(text)?.[0] || `${text.slice(0, limit - 1).trimEnd()}…`;
};

/**
 * A tool definition with the same name, parameters, types, enums, defaults and required list, and shorter prose. The model
 * picks a tool by name and fills arguments by schema; paragraphs of per-property explanation are repeated tokens.
 */
function compactToolSchema(schema, limit = 110) {
  if (Array.isArray(schema)) return schema.map(item => compactToolSchema(item, limit));
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === '$schema') continue;
    if (key === 'description' && typeof value === 'string') out.description = trimText(value, limit);
    else if (key === 'properties' && value && typeof value === 'object') out.properties = Object.fromEntries(Object.entries(value).map(([name, property]) => [name, compactToolSchema(property, limit)]));
    else out[key] = compactToolSchema(value, limit);
  }
  return out;
}
const compactToolDefinition = tool => {
  const compact = { ...tool, ...(tool.description ? { description: trimText(tool.description, 220) } : {}), inputSchema: compactToolSchema(tool.inputSchema) };
  // A definition that is already short is passed through untouched, so callers can rely on identity.
  return JSON.stringify(compact) === JSON.stringify(tool) ? tool : compact;
};

/** The story, case and scope without the long story text, for turns after the first within a section. */
function digestBrief(brief, limit = 1600) {
  let packet;
  try { packet = JSON.parse(brief); } catch { return String(brief || '').slice(0, limit); }
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) return String(brief || '').slice(0, limit);
  const story = packet.selected_story;
  const digest = {
    ...(packet.workflow_scope ? { workflow_scope: packet.workflow_scope } : {}),
    ...(story ? { selected_story: { ref: story.ref, story_revision: story.story_revision, title: story.content?.title, display_id: story.content?.display_id } } : {}),
    ...(packet.selected_case ? { selected_case: { title: packet.selected_case.title } } : {}),
    ...(packet.upstream_automation_readiness ? { upstream_automation_readiness: trimText(JSON.stringify(packet.upstream_automation_readiness), 400) } : {}),
    ...(packet.readiness_resolved_since ? { readiness_resolved_since: packet.readiness_resolved_since } : {}),
    brief_digest: 'The full Story and case text was delivered with the first decision of this section. Decide from current_section, authored_flow and the page.'
  };
  const text = JSON.stringify(digest);
  return text.length > limit ? text.slice(0, limit) : text;
}

// Tools the model rarely needs. Each is shown when the section's own wording calls for it or when the situation does: a
// failed or empty observation, or a host correction. Once shown in a section a tool stays, so the prefix stays stable.
const SITUATIONAL = {
  browser_tabs: /\b(?:tabs?|windows?|pop-?ups?|new window)\b/i,
  browser_handle_dialog: /\b(?:dialogs?|alerts?|confirm(?:ation)?|prompts?|pop-?ups?)\b/i,
  browser_drag: /\b(?:drag|drop|reorder|re-order|move (?:the )?(?:card|item|row))\b/i
};
const DIAGNOSTIC = ['browser_console_messages', 'browser_network_requests', 'browser_take_screenshot'];
const DIAGNOSTIC_WORDS = /\b(?:error|fail(?:s|ed|ure)?|network|request|console|slow|loading|spinner|screenshot|visual|image|layout|color|colour)\b/i;

/** The tool names to show the model this turn. `exposed` carries what the section already revealed. */
function toolNamesForTurn({ names, sectionText = '', troubled = false, exposed = new Set() }) {
  const wanted = new Set(exposed);
  for (const [name, pattern] of Object.entries(SITUATIONAL)) if (pattern.test(sectionText)) wanted.add(name);
  if (troubled || DIAGNOSTIC_WORDS.test(sectionText)) DIAGNOSTIC.forEach(name => wanted.add(name));
  const hidden = new Set([...Object.keys(SITUATIONAL), ...DIAGNOSTIC].filter(name => !wanted.has(name)));
  const shown = names.filter(name => !hidden.has(name));
  shown.forEach(name => { if (name in SITUATIONAL || DIAGNOSTIC.includes(name)) exposed.add(name); });
  return shown;
}

module.exports = { toolNamesForTurn, compactToolSchema, compactToolDefinition, digestBrief, trimText };
