'use strict';
/**
 * Business rule discovery (legacy QE stage 4).
 *
 * The model derives rules, test obligations and ambiguities from the story, the reviewed contract and existing evidence.
 * The host owns the discipline the legacy stage only asked for:
 *
 *   - identifier grammar (`BR-JIRA|ARCH|ENTITY|CODE-nnn`, `OBL-<category>-nnn`, `AMB-nnn`) and uniqueness;
 *   - an obligation must be confirmed and must cite evidence that exists; behaviour that is only likely is an ambiguity;
 *   - an obligation may not rest on an unresolved contract ambiguity;
 *   - every one of the nine obligation categories is either covered or marked not applicable with a reason, so no
 *     category can be dropped silently;
 *   - no scenario identifiers (those belong to scenario design).
 *
 * All problems are reported together so a single repair request can fix them.
 */
const RULE_SOURCES = Object.freeze(['JIRA', 'ARCH', 'ENTITY', 'CODE']);
const CATEGORIES = Object.freeze(['FIELD', 'ENUM', 'REL', 'IDEMP', 'DUP', 'COLL', 'DEL', 'ISO', 'ERR']);
const CATEGORY_LABELS = Object.freeze({ FIELD: 'Field validation', ENUM: 'Enumeration and defaults', REL: 'Identifier and relationship', IDEMP: 'Idempotency',
  DUP: 'Duplicate resource', COLL: 'Collection states', DEL: 'Delete behaviour', ISO: 'Isolation', ERR: 'Error assertion' });
const SEVERITIES = Object.freeze(['INFO', 'WARNING', 'HIGH']);
const LIMITS = Object.freeze({ rules: 80, obligations: 120, ambiguities: 40, risks: 20 });

const text = (value, limit) => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, limit) : '';
const list = value => Array.isArray(value) ? value : [];

function failure(errors) {
  const message = `The business rule review did not meet its contract: ${errors.slice(0, 6).join(' ')}`;
  return Object.assign(new Error(message), { code: 'QE_RULES_INVALID', statusCode: 502, publicMessage: message, validation_errors: errors.slice(0, 20) });
}

/**
 * @param value        the model output
 * @param allowedRefs  Set of evidence references the model may cite (acceptance criteria, contract endpoints, …)
 * @param blockedRefs  Set of references that are unresolved ambiguities (an obligation may not cite them)
 */
function normalizeBusinessRules(value, { allowedRefs = new Set(), blockedRefs = new Set() } = {}) {
  const errors = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure(['The response must be one JSON object.']);
  if (/\bSCN-\d/i.test(JSON.stringify(value))) errors.push('Scenario identifiers (SCN-) belong to scenario design; remove them.');
  const seen = new Set();
  const unique = (id, label) => { if (seen.has(id)) errors.push(`${label} ${id} is used more than once.`); seen.add(id); };

  const rules = list(value.rules).slice(0, LIMITS.rules).map((item, index) => {
    const source = String(item?.source || '').toUpperCase();
    const id = text(item?.id, 40);
    if (!RULE_SOURCES.includes(source)) errors.push(`Rule ${index + 1} needs a source of ${RULE_SOURCES.join(', ')}.`);
    if (!new RegExp(`^BR-${source}-\\d{3}$`).test(id)) errors.push(`Rule ${index + 1} must use an id like BR-${source || 'JIRA'}-001 matching its source.`);
    unique(id, 'Rule');
    const statement = text(item?.statement, 500);
    if (!statement) errors.push(`Rule ${id || index + 1} needs a statement.`);
    const evidence = list(item?.evidence).map(ref => text(ref, 80)).filter(Boolean);
    if (!evidence.length) errors.push(`Rule ${id || index + 1} must cite evidence.`);
    evidence.filter(ref => !allowedRefs.has(ref)).forEach(ref => errors.push(`Rule ${id || index + 1} cites ${ref}, which is not in the supplied evidence.`));
    const testable = item?.testable === 'out_of_scope' ? 'out_of_scope' : item?.testable === false ? false : true;
    return { id, source, statement, testable, evidence, ...(text(item?.notes, 300) ? { notes: text(item.notes, 300) } : {}) };
  });
  const ruleIds = new Set(rules.map(rule => rule.id));

  const obligations = list(value.obligations).slice(0, LIMITS.obligations).map((item, index) => {
    const category = String(item?.category || '').toUpperCase();
    const id = text(item?.id, 40);
    if (!CATEGORIES.includes(category)) errors.push(`Obligation ${index + 1} needs a category of ${CATEGORIES.join(', ')}.`);
    if (!new RegExp(`^OBL-${category}-\\d{3}$`).test(id)) errors.push(`Obligation ${index + 1} must use an id like OBL-${category || 'FIELD'}-001 matching its category.`);
    unique(id, 'Obligation');
    if (item?.confirmed !== true) errors.push(`${id || `Obligation ${index + 1}`} is not confirmed. Behaviour that is only likely belongs in ambiguities, not obligations.`);
    const condition = text(item?.condition, 400);
    if (!condition) errors.push(`${id || `Obligation ${index + 1}`} needs a condition.`);
    const expected = text(item?.expected, 400);
    if (!expected) errors.push(`${id || `Obligation ${index + 1}`} needs an expected behaviour.`);
    const evidence = list(item?.evidence).map(ref => text(ref, 80)).filter(Boolean);
    if (!evidence.length) errors.push(`${id || `Obligation ${index + 1}`} must cite evidence.`);
    for (const ref of evidence) {
      if (blockedRefs.has(ref)) errors.push(`${id || `Obligation ${index + 1}`} rests on ${ref}, an unresolved ambiguity. Record the behaviour as an ambiguity instead.`);
      else if (!allowedRefs.has(ref) && !ruleIds.has(ref)) errors.push(`${id || `Obligation ${index + 1}`} cites ${ref}, which is neither supplied evidence nor a rule in this review.`);
    }
    const http_status = Number.isInteger(item?.http_status) && item.http_status >= 100 && item.http_status <= 599 ? item.http_status : null;
    return { id, category, condition, expected, http_status, error_code: text(item?.error_code, 120) || null, confirmed: true, evidence };
  });

  const ambiguities = list(value.ambiguities).slice(0, LIMITS.ambiguities).map((item, index) => {
    const id = text(item?.id, 40);
    if (!/^AMB-[A-Z]?\d{3}$/.test(id)) errors.push(`Ambiguity ${index + 1} must use an id like AMB-001.`);
    unique(id, 'Ambiguity');
    const unknown = text(item?.unknown, 400), confirmation = text(item?.required_confirmation, 300);
    if (!unknown || !confirmation) errors.push(`Ambiguity ${id || index + 1} needs the unknown behaviour and the confirmation required.`);
    return { id, area: text(item?.area, 160), unknown, required_confirmation: confirmation };
  });

  const risk_areas = list(value.risk_areas).slice(0, LIMITS.risks).map((item, index) => {
    const severity = String(item?.severity || '').toUpperCase();
    if (!SEVERITIES.includes(severity)) errors.push(`Risk ${index + 1} needs a severity of ${SEVERITIES.join(', ')}.`);
    return { risk: text(item?.risk, 300), severity, impact: text(item?.impact, 300) };
  });

  // No category may be dropped silently: covered by an obligation, or not applicable with a stated reason.
  const given = new Map(list(value.category_status).map(item => [String(item?.category || '').toUpperCase(), item]));
  const category_status = CATEGORIES.map(category => {
    const count = obligations.filter(item => item.category === category).length;
    if (count) return { category, label: CATEGORY_LABELS[category], status: 'covered', obligations: count };
    const reason = text(given.get(category)?.reason, 300);
    if (given.get(category)?.status !== 'not_applicable' || reason.length < 8) {
      errors.push(`Category ${category} (${CATEGORY_LABELS[category]}) has no obligation. Add one, or mark it not_applicable with a specific reason.`);
    }
    return { category, label: CATEGORY_LABELS[category], status: 'not_applicable', obligations: 0, reason };
  });
  if (!rules.length) errors.push('Report at least one rule.');
  if (errors.length) throw failure([...new Set(errors)]);
  return { rules, obligations, ambiguities, risk_areas, category_status,
    summary: { rules: rules.length, obligations: obligations.length, ambiguities: ambiguities.length, categories_covered: category_status.filter(item => item.status === 'covered').length } };
}

module.exports = { normalizeBusinessRules, CATEGORIES, CATEGORY_LABELS, RULE_SOURCES };
