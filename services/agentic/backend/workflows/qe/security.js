'use strict';
/**
 * Security governance gate (legacy QE stage 9).
 *
 * A deterministic scan of what the workflow generated for one Test Case: the case text and steps, its parameter values, its
 * test data and the automation (step code, API requests, headers, bodies, authentication). Nothing here calls a model, so a
 * gate decision can always be reproduced from the artefacts.
 *
 *   SECRET_RISK / PII_RISK   a real-looking credential or personal value  → gate FAILED, publication withheld
 *   REVIEW_REQUIRED          cannot be classified automatically            → PASSED_WITH_WARNINGS, human sign-off
 *   otherwise                                                              → PASSED
 *
 * Safe forms are recognised the way HelloTest writes them: `@t.name` / `@r.name` / `@s.name` references (the value is bound
 * at run time and never stored in the case), `${ENV}` placeholders, `{{generator}}` templates, `[missing: …]` markers and
 * reserved test domains. A finding never carries the raw value; it carries a masked form and its location.
 */
const GATES = Object.freeze({ PASSED: 'PASSED', PASSED_WITH_WARNINGS: 'PASSED_WITH_WARNINGS', FAILED: 'FAILED' });
const CLASSES = Object.freeze({ SECRET: 'SECRET_RISK', PII: 'PII_RISK', REVIEW: 'REVIEW_REQUIRED' });

const PLACEHOLDER = /^(?:\$\{[^}]+\}|\$\{\{[^}]+\}\}|@(?:[tsr]\.)?[A-Za-z][\w.\[\]-]*|\{\{[^}]+\}\}|\[(?:missing|required)\s*:[^\]]*\]|<[^>]+>|TEST_[A-Z0-9_]+|\[private parameter value\])$/;
const CONTAINS_REFERENCE = /(?:\$\{[^}]+\}|(?<![\w.])@(?:[tsr]\.)?[A-Za-z][\w.-]*|\{\{[^}]+\}\})/;
const SAFE_DOMAIN = /(?:^|\.)(?:invalid|test|example|localhost|local)$|^(?:example\.(?:com|org|net)|test\.com)$/i;
const SECRET_KEY = /(?:^|[._\-\s])(pass(?:word|wd|phrase|code)?|secret|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|token|auth(?:orization)?|credential|session|cookie|csrf|xsrf|bearer)(?:$|[._\-\s]|\b)/i;
const NAME_KEY = /(first|last|full|sur|given|family|middle|display)[_\s-]?name|^name$|customer_?name|contact_?name/i;
const PHONE_KEY = /phone|mobile|tel(?:ephone)?|msisdn|fax/i;
const DOB_KEY = /dob|birth/i;
const ADDRESS_KEY = /address|street|postcode|postal|zip/i;
const ACCOUNT_KEY = /iban|bic|swift|sort[_\s-]?code|account[_\s-]?(?:no|number|num)|routing/i;
const NATIONAL_KEY = /ssn|national[_\s-]?(?:id|insurance)|nino|passport|tax[_\s-]?id/i;
const APPROVED_CARD = '4000000000000000';
const KNOWN_TEST_CARDS = new Set(['4111111111111111', '4242424242424242', '4000056655665556', '5555555555554444', '5105105105105100', '378282246310005', '6011111111111117']);

const digits = value => String(value).replace(/\D/g, '');
function luhn(number) {
  let sum = 0, flip = false;
  for (let index = number.length - 1; index >= 0; index--) {
    let digit = Number(number[index]);
    if (flip) { digit *= 2; if (digit > 9) digit -= 9; }
    sum += digit; flip = !flip;
  }
  return sum % 10 === 0;
}
function ibanValid(value) {
  const compact = value.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compact)) return false;
  const moved = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const char of moved) remainder = Number(`${remainder}${/\d/.test(char) ? char : char.charCodeAt(0) - 55}`) % 97;
  return remainder === 1;
}
/** `ab…yz` plus the length: enough to find the value, never enough to reuse it. */
const mask = value => { const raw = String(value); return raw.length <= 6 ? '•'.repeat(raw.length) : `${raw.slice(0, 2)}…${raw.slice(-2)} (${raw.length} chars)`; };
const isPlaceholder = value => PLACEHOLDER.test(String(value).trim());

function* walk(value, path = '', key = '', depth = 0) {
  if (depth > 12 || value == null) return;
  if (typeof value === 'string') { yield { path, key, value }; return; }
  if (typeof value === 'number' || typeof value === 'boolean') { yield { path, key, value: String(value) }; return; }
  if (Array.isArray(value)) { for (let index = 0; index < Math.min(value.length, 500); index++) yield* walk(value[index], `${path}[${index}]`, key, depth + 1); return; }
  if (typeof value === 'object') {
    // Header and parameter rows are {key, value} pairs; the pair's key governs how its value is read.
    const named = typeof value.key === 'string' && 'value' in value ? value.key : typeof value.name === 'string' && 'value' in value ? value.name : null;
    if (named) { yield* walk(value.value, `${path}.${named}`, named, depth + 1); return; }
    for (const [childKey, child] of Object.entries(value).slice(0, 200)) yield* walk(child, path ? `${path}.${childKey}` : childKey, childKey, depth + 1);
  }
}

const VALUE_RULES = [
  { id: 'private-key', test: value => /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value), klass: CLASSES.SECRET, category: 'Private key', fix: 'Remove it; keys must never appear in a case.' },
  { id: 'jwt', test: value => /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/.test(value), klass: CLASSES.SECRET, category: 'Auth token (JWT)', fix: 'Replace with a run parameter such as @r.token.' },
  { id: 'bearer', test: value => /Bearer\s+(?!\$\{|@|\{\{)[A-Za-z0-9._~+/=-]{16,}/.test(value), klass: CLASSES.SECRET, category: 'Bearer token', fix: 'Replace with a run parameter such as @r.token.' },
  { id: 'aws', test: value => /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/.test(value), klass: CLASSES.SECRET, category: 'Cloud access key', fix: 'Remove; use the environment’s secret store.' },
  { id: 'cloud-key', test: value => /\bAIza[0-9A-Za-z_-]{35}\b|\bxox[baprs]-[0-9A-Za-z-]{10,}\b|\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bsk_(?:live|test)_[0-9A-Za-z]{16,}\b/.test(value), klass: CLASSES.SECRET, category: 'Provider API key', fix: 'Remove; reference an environment variable.' },
  { id: 'connection-string', test: value => /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqps?|mssql):\/\/[^\s'"/:@]+:[^\s'"@]+@/i.test(value), klass: CLASSES.SECRET, category: 'Database connection string', fix: 'Remove; infrastructure details do not belong in a case.' },
  { id: 'ssn', test: value => /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/.test(value), klass: CLASSES.PII, category: 'National ID (SSN)', fix: 'Use a clearly synthetic value such as TEST_NI_001.' },
  { id: 'ni', test: value => /\b[A-CEGHJ-PR-TW-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/.test(value) && !/^(?:BG|GB|NK|KN|TN|NT|ZZ)/.test(value.trim()), klass: CLASSES.PII, category: 'National insurance number', fix: 'Use a clearly synthetic value such as TEST_NI_001.' }
];

function classifyValue({ path, key, value }) {
  const raw = String(value).trim();
  if (!raw || isPlaceholder(raw)) return [];
  const findings = [];
  const add = (klass, category, fix, literal = raw) => findings.push({ location: path || key, class: klass, category, masked: mask(literal), required_replacement: fix });
  const withoutReferences = CONTAINS_REFERENCE.test(raw) ? raw.replace(new RegExp(CONTAINS_REFERENCE.source, 'g'), '').trim() : raw;
  for (const rule of VALUE_RULES) if (rule.test(raw)) add(rule.klass, rule.category, rule.fix);
  // A secret-named field holding a literal value. Short or reference-bearing values are not credentials.
  if (SECRET_KEY.test(key || '') && withoutReferences.length >= 4 && !CONTAINS_REFERENCE.test(raw)
      && !/^(?:true|false|null|none|n\/a|bearer|basic|digest|oauth2?|api[_-]?key|header|query|\*+|•+)$/i.test(raw) && !/^(?:application|text)\//i.test(raw)) {
    add(CLASSES.SECRET, 'Literal credential', 'Replace with a run parameter such as @r.password or an environment variable.');
  }
  for (const match of raw.matchAll(/[A-Z0-9._%+-]+@([A-Z0-9.-]+\.[A-Z]{2,})/gi)) {
    if (!SAFE_DOMAIN.test(match[1])) add(CLASSES.PII, 'Email address', 'Use a reserved test address such as test-user@test.invalid.', match[0]);
  }
  const compactDigits = digits(raw);
  if (compactDigits.length >= 13 && compactDigits.length <= 19 && /^[\d\s-]+$/.test(raw) && luhn(compactDigits)) {
    if (compactDigits === APPROVED_CARD) { /* the approved test card */ }
    else if (KNOWN_TEST_CARDS.has(compactDigits)) add(CLASSES.REVIEW, 'Payment card (public test number)', 'Confirm the payment provider documents this as a test card, or use 4000000000000000.');
    else add(CLASSES.PII, 'Payment card number', 'Use the approved test card 4000000000000000.');
  }
  for (const match of raw.matchAll(/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/g)) {
    if (ibanValid(match[0]) && !/^TEST/i.test(match[0])) add(CLASSES.PII, 'IBAN', 'Use TEST_IBAN_001.', match[0]);
  }
  if (PHONE_KEY.test(key || '') && /\d{7,}/.test(digits(raw)) && !/^\d{0,3}0{7,}$/.test(digits(raw)) && !/^(\d)\1+$/.test(digits(raw)) && !/555[-\s.]?01\d\d/.test(raw)) {
    add(CLASSES.PII, 'Phone number', 'Use a clearly synthetic number such as +440000000000.');
  }
  if (DOB_KEY.test(key || '') && /\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/.test(raw) && !/^1900-01-01$/.test(raw)) add(CLASSES.PII, 'Date of birth', 'Use 1900-01-01.');
  if (NATIONAL_KEY.test(key || '') && /[A-Z0-9]{6,}/i.test(raw) && !/^TEST_/i.test(raw)) add(CLASSES.PII, 'National identifier', 'Use TEST_NI_001.');
  if (ACCOUNT_KEY.test(key || '') && /\d{6,}/.test(digits(raw)) && !/^TEST_/i.test(raw)) add(CLASSES.PII, 'Bank account detail', 'Use TEST_ACCT_001 or TEST_SORT_001.');
  if (ADDRESS_KEY.test(key || '') && raw.length > 4 && !/^TEST_/i.test(raw) && /\d/.test(raw)) add(CLASSES.REVIEW, 'Physical address', 'Confirm the address is fictional, or use TEST_ADDRESS_001.');
  if (NAME_KEY.test(key || '') && raw.length > 1 && !/^(?:TEST_|QA\b|Sample\b|Alex\b|Morgan\b)/i.test(raw) && !/^[0-9]+$/.test(raw) && /^[A-Za-z][A-Za-z' .-]{1,}$/.test(raw)) {
    add(CLASSES.REVIEW, 'Personal name', 'Confirm the name is fictional, or use TEST_FIRST / TEST_LAST.');
  }
  for (const match of raw.matchAll(/(?<!\d)(?:\d{1,3}\.){3}\d{1,3}(?!\d)/g)) {
    if (!/^(?:127\.|0\.0\.0\.0|255\.)/.test(match[0]) && match[0].split('.').every(part => Number(part) <= 255)) add(CLASSES.REVIEW, 'IP address', 'Use 127.0.0.1 or an environment variable.', match[0]);
  }
  return findings;
}

/**
 * @param documents [{file, type, content}] — content is text or a JSON-compatible value
 * @returns {{gate_status, findings, files_scanned, summary, requires_sign_off, publication}}
 */
function scanDocuments(documents) {
  const findings = [];
  const files = [];
  let counter = { PII: 0, SEC: 0, REV: 0 };
  for (const document of documents) {
    let scanned = 0;
    const content = document.content;
    const entries = typeof content === 'string' ? content.split('\n').map((line, index) => ({ path: `line ${index + 1}`, key: '', value: line })) : [...walk(content)];
    for (const entry of entries) {
      scanned += 1;
      for (const finding of classifyValue(entry)) {
        const prefix = finding.class === CLASSES.SECRET ? 'SEC' : finding.class === CLASSES.PII ? 'PII' : 'REV';
        counter[prefix] += 1;
        findings.push({ id: `${prefix}-${String(counter[prefix]).padStart(3, '0')}`, file: document.file, ...finding,
          severity: finding.class === CLASSES.REVIEW ? 'WARNING' : 'BLOCKER' });
      }
    }
    files.push({ file: document.file, type: document.type, items_scanned: scanned });
  }
  // The same literal repeated in one field is one finding to fix, not many.
  const unique = [];
  const seen = new Set();
  for (const finding of findings) {
    const key = `${finding.file}|${finding.location}|${finding.category}|${finding.masked}`;
    if (!seen.has(key)) { seen.add(key); unique.push(finding); }
  }
  // A header holding a bearer token is one problem to fix, not a specific finding plus a generic "literal credential" one.
  const specific = new Set(unique.filter(item => item.class === CLASSES.SECRET && item.category !== 'Literal credential').map(item => `${item.file}|${item.location}`));
  for (let index = unique.length - 1; index >= 0; index--) if (unique[index].category === 'Literal credential' && specific.has(`${unique[index].file}|${unique[index].location}`)) unique.splice(index, 1);
  const blockers = unique.filter(item => item.severity === 'BLOCKER').length, warnings = unique.length - blockers;
  const gate_status = blockers ? GATES.FAILED : warnings ? GATES.PASSED_WITH_WARNINGS : GATES.PASSED;
  return {
    gate_status, findings: unique, files_scanned: files,
    summary: { files: files.length, items_scanned: files.reduce((total, item) => total + item.items_scanned, 0), blockers, warnings },
    requires_sign_off: gate_status === GATES.PASSED_WITH_WARNINGS,
    // A failed gate withholds the draft from the Library until the finding is fixed; warnings wait for a person.
    publication: gate_status === GATES.FAILED ? 'withheld' : gate_status === GATES.PASSED_WITH_WARNINGS ? 'review_required' : 'allowed'
  };
}

/** The artefacts the workflow produced for one case, as documents. */
function caseDocuments({ draft, testData, automation }) {
  const documents = [];
  if (draft) {
    const { steps, parameter_values, gherkin_document, ...rest } = draft;
    documents.push({ file: 'test-case', type: 'case', content: { title: rest.title, description: rest.description, preconditions: rest.preconditions } });
    if (Array.isArray(steps)) documents.push({ file: 'test-case steps', type: 'case', content: steps.map(step => ({ action: step.action, expected_result: step.expected_result })) });
    if (gherkin_document) documents.push({ file: 'test-case gherkin', type: 'case', content: String(gherkin_document) });
    if (parameter_values && typeof parameter_values === 'object') documents.push({ file: 'test-case parameters', type: 'data', content: parameter_values });
  }
  if (testData?.parameter_values && typeof testData.parameter_values === 'object') documents.push({ file: 'test data', type: 'data', content: testData.parameter_values });
  if (automation) {
    if (automation.parameter_values && typeof automation.parameter_values === 'object') documents.push({ file: 'automation parameters', type: 'data', content: automation.parameter_values });
    (Array.isArray(automation.steps) ? automation.steps : []).forEach((step, index) => {
      if (step.api_request) documents.push({ file: `automation step ${index + 1} request`, type: 'api', content: step.api_request });
      if (typeof step.automation_code === 'string' && step.automation_code.trim()) documents.push({ file: `automation step ${index + 1} code`, type: 'automation', content: step.automation_code });
    });
  }
  return documents;
}

const scanCase = input => scanDocuments(caseDocuments(input));

/**
 * The publication decision for one case. A failed gate withholds it (with findings and where to fix them); a gate with
 * warnings publishes it as the review draft it already is, and records that a person should confirm the flagged values.
 */
function publicationGate({ packet, draft, automated, caseIndex, kind }) {
  const scan = scanCase({ draft, testData: packet.test_data_by_case?.[draft.client_id], automation: automated });
  const ref = { story_id: packet.story_id, case_index: caseIndex, client_id: draft.client_id, title: draft.title };
  if (scan.gate_status === GATES.FAILED) {
    return { publish: false, withheld: { ...ref, kind, blockers: scan.summary.blockers,
      findings: scan.findings.map(({ id, category, file, location, required_replacement }) => ({ id, category, file, location, required_replacement })) } };
  }
  return { publish: true, ...(scan.gate_status === GATES.PASSED_WITH_WARNINGS ? { warning: { ...ref, warnings: scan.summary.warnings } } : {}) };
}

module.exports = { scanDocuments, scanCase, publicationGate, caseDocuments, classifyValue, GATES, CLASSES, mask, isPlaceholder };
