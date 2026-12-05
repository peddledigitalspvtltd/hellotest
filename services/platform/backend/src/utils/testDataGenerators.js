const { randomBytes } = require("crypto");
const { normalizeParameterLayer } = require("./stepParameterResolution");

const GENERATOR_TOKEN_PATTERN = /\{\{\s*(randomNumber|randomString|aiData|oneOf|yopmail|date)\s*(?::([^}]*))?\s*\}\}/gi;
const GENERATOR_ALIAS_PATTERN = /(?<![A-Za-z0-9_])@(?:t\.)?(random|string|randomString|randomNumber|yopmail|today|timestamp)\b/gi;
const GENERATOR_ALIAS_TEMPLATES = {
  random: "{{randomString:3}}",
  string: "{{randomString:8}}",
  randomstring: "{{randomString:8}}",
  randomnumber: "{{randomNumber:6}}",
  yopmail: "{{yopmail}}",
  today: "{{date:YYYY-MM-DD}}",
  timestamp: "{{date:ISO}}"
};
const SAFE_AUTOMATION_SAMPLE_TEMPLATES = Object.freeze({
  'r.synthetic_label': 'QA Record {{randomString:10}}',
  'r.synthetic_name': 'QA Sample',
  'r.synthetic_note': 'Sample note for functional testing',
  'r.synthetic_email': 'qa-{{randomString:12}}@example.invalid'
});
const SAFE_AUTOMATION_SAMPLE_REFERENCE = /(?<![A-Za-z0-9_])@(r\.synthetic_(?:label|name|note|email))(?![A-Za-z0-9_-])/gi;
const safeAutomationSampleTemplate = key => Object.hasOwn(SAFE_AUTOMATION_SAMPLE_TEMPLATES,key) ? SAFE_AUTOMATION_SAMPLE_TEMPLATES[key] : undefined;
function isSafeSyntheticAlias(key,value) {
  const template = safeAutomationSampleTemplate(key);
  if (!template || typeof value !== 'string') return false;
  const sample = /^(.*)\{\{randomString:(\d+)\}\}(.*)$/.exec(template);
  if (!sample) return value === template;
  const [,prefix,length,suffix] = sample;
  const random = value.slice(prefix.length,value.length-suffix.length);
  return value.startsWith(prefix) && value.endsWith(suffix) && random.length === Number(length) && /^[A-Za-z0-9]+$/.test(random);
}

const clampLength = (value, fallback, maximum) => {
  const numeric = Number.parseInt(String(value || ""), 10);
  return Math.max(1, Math.min(maximum, Number.isFinite(numeric) ? numeric : fallback));
};

const randomFromAlphabet = (length, alphabet) => {
  const bytes = randomBytes(length);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
};

const generateRandomNumber = (option) =>
  randomFromAlphabet(clampLength(option, 6, 12), "0123456789");

const generateRandomString = (option) =>
  randomFromAlphabet(clampLength(option, 8, 32), "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789");

const resolveDate = (rawOption, now) => {
  const [rawFormat, rawOffset] = String(rawOption || "YYYY-MM-DD").split("|").map((item) => item.trim());
  const format = rawFormat || "YYYY-MM-DD";
  const date = new Date(now.getTime());
  const offsetMatch = rawOffset?.match(/^([+-]\d+)\s*([dwmy])$/i);

  if (offsetMatch) {
    const amount = Number(offsetMatch[1]);
    const unit = offsetMatch[2].toLowerCase().trim();
    if (unit === "d") date.setUTCDate(date.getUTCDate() + amount);
    if (unit === "w") date.setUTCDate(date.getUTCDate() + amount * 7);
    if (unit === "m") date.setUTCMonth(date.getUTCMonth() + amount);
    if (unit === "y") date.setUTCFullYear(date.getUTCFullYear() + amount);
  }

  if (format.toLowerCase() === "iso") {
    return date.toISOString();
  }

  const replacements = {
    YYYY: String(date.getUTCFullYear()),
    MM: String(date.getUTCMonth() + 1).padStart(2, "0"),
    DD: String(date.getUTCDate()).padStart(2, "0"),
    HH: String(date.getUTCHours()).padStart(2, "0"),
    mm: String(date.getUTCMinutes()).padStart(2, "0"),
    ss: String(date.getUTCSeconds()).padStart(2, "0")
  };

  return format.replace(/YYYY|MM|DD|HH|mm|ss/g, (token) => replacements[token]);
};

const generateYopmailAddress = (option, now) => {
  const prefix = String(option || "hellotest")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "hellotest";
  const stamp = resolveDate("YYYYMMDDHHmmss", now);
  return `${prefix}-${stamp}-${randomFromAlphabet(6, "abcdefghijklmnopqrstuvwxyz0123456789")}@yopmail.com`;
};

const decodeGeneratedValuePool = (rawValue) => {
  try {
    const values = JSON.parse(Buffer.from(String(rawValue || ""), "base64url").toString("utf8"));
    return Array.isArray(values)
      ? values.map((value) => String(value ?? "").trim()).filter(Boolean).slice(0, 20)
      : [];
  } catch {
    return [];
  }
};

const hasGeneratorTemplate = (value) => {
  GENERATOR_TOKEN_PATTERN.lastIndex = 0;
  GENERATOR_ALIAS_PATTERN.lastIndex = 0;
  const source = String(value ?? "");
  return GENERATOR_TOKEN_PATTERN.test(source) || GENERATOR_ALIAS_PATTERN.test(source);
};

const materializeTemplateToken = (_, kind, rawOption, now) => {
    const option = String(rawOption || "").trim();
    if (kind.toLowerCase() === "randomnumber") return generateRandomNumber(option);
    if (kind.toLowerCase() === "randomstring") return generateRandomString(option);
    if (kind.toLowerCase() === "aidata") {
      throw Object.assign(new Error("Generate the AI data value in the data utility before running the test."), {
        statusCode: 422, code: "TEST_DATA_AI_GENERATION_REQUIRED"
      });
    }
    if (kind.toLowerCase() === "oneof") {
      const pool = decodeGeneratedValuePool(option);
      return pool.length ? pool[Math.floor(Math.random() * pool.length)] : "";
    }
    if (kind.toLowerCase() === "yopmail") return generateYopmailAddress(option, now);
    return resolveDate(option, now);
};

const materializeTemplateValue = (value, now = new Date()) =>
  String(value ?? "")
    .replace(GENERATOR_TOKEN_PATTERN, (match, kind, rawOption) => materializeTemplateToken(match, kind, rawOption, now))
    .replace(GENERATOR_ALIAS_PATTERN, (match, alias) =>
      materializeTemplateValue(GENERATOR_ALIAS_TEMPLATES[String(alias || "").toLowerCase()] || match, now)
    );

const materializeParameterValues = (values = {}, now = new Date()) =>
  Object.entries(values || {}).reduce((next, [key, value]) => {
    next[key] = materializeTemplateValue(value, now);
    return next;
  }, {});

const materializeVariableSnapshot = (snapshot, now = new Date()) => {
  if (!snapshot) return null;
  const templates = Array.isArray(snapshot.template_variables) ? snapshot.template_variables : snapshot.variables || [];
  return {
    ...snapshot,
    template_variables: templates.map((entry) => ({ ...entry })),
    variables: templates.map((entry) => ({ ...entry, value: materializeTemplateValue(entry.value, now) })),
    generated_at: now.toISOString()
  };
};

const referencedParameterGeneratorTemplates = (snapshot, steps = []) => {
  const existing = normalizeParameterLayer(snapshot.parameter_values);
  const templates = {};
  const sources = [snapshot.test_case_title, ...steps.flatMap((step) => [step.action, step.expected_result, step.automation_code, JSON.stringify(step.api_request || {})])];
  for (const source of sources) {
    for (const match of String(source || "").matchAll(new RegExp(GENERATOR_ALIAS_PATTERN.source, "gi"))) {
      const alias = match[1].toLowerCase();
      const key = `${/^@t\./i.test(match[0]) ? "t" : "r"}.${alias}`;
      if (!Object.hasOwn(existing, key)) templates[key] = GENERATOR_ALIAS_TEMPLATES[alias];
    }
    for (const match of String(source || '').matchAll(SAFE_AUTOMATION_SAMPLE_REFERENCE)) {
      const key = match[1].toLowerCase();
      if (!Object.hasOwn(existing, key)) templates[key] = safeAutomationSampleTemplate(key);
    }
  }
  return templates;
};

const freezeReferencedParameterGenerators = (snapshot, steps = [], now = new Date()) => {
  const templates = referencedParameterGeneratorTemplates(snapshot, steps);
  return {
    parameter_template_values: { ...snapshot.parameter_template_values, ...templates },
    parameter_values: { ...snapshot.parameter_values, ...materializeParameterValues(templates, now) }
  };
};

const materializeDataSetSnapshot = (snapshot, now = new Date()) => {
  if (!snapshot) {
    return null;
  }

  if (snapshot.parameter_data_layers) {
    snapshot = { ...snapshot, parameter_data_layers: Object.fromEntries(Object.entries(snapshot.parameter_data_layers).map(([name, layer]) => [name, layer ? materializeDataSetSnapshot({ ...layer, mode: 'table' }, now) : null])) };
  }
  if (snapshot.data_scope_policy?.version === 2 && snapshot.parameter_data_layers) {
    const resolve = require('./stepParameterResolution').resolveParameterLayers;
    const rows = Array.from({ length: Math.max(1, snapshot.rows?.length || 1) }, (_, rowIndex) => resolve({ dataSet: snapshot, rowIndex }));
    return { ...snapshot, rows, generated_at: now.toISOString() };
  }
  if (Array.isArray(snapshot.shared_rows)) {
    const shared = materializeDataSetSnapshot({ mode: 'table', columns: [], rows: snapshot.shared_rows, template_rows: snapshot.shared_template_rows }, now);
    snapshot = { ...snapshot, shared_rows: shared.rows, shared_template_rows: shared.template_rows };
  }

  const sourceRows = Array.isArray(snapshot.template_rows)
    ? snapshot.template_rows
    : Array.isArray(snapshot.rows) ? snapshot.rows : [];
  const templateRows = sourceRows.map((row) => ({ ...(row || {}) }));
  let generatedFieldCount = 0;
  // Key-value rows also carry binding identity and explicit secrecy metadata.
  // Only the value cell has generator semantics.
  const isValueCell = key => snapshot.mode !== 'key_value' || key === 'value';
  const hasGenerators = templateRows.some((row) =>
    Object.entries(row || {}).some(([key, value]) => isValueCell(key) && hasGeneratorTemplate(value))
  );

  if (!hasGenerators) {
    return {
      ...snapshot,
      columns: Array.isArray(snapshot.columns) ? [...snapshot.columns] : [],
      rows: templateRows
    };
  }

  const rows = templateRows.map((row) =>
    Object.entries(row || {}).reduce((next, [key, value]) => {
      if (isValueCell(key) && hasGeneratorTemplate(value)) {
        generatedFieldCount += 1;
      }
      next[key] = isValueCell(key) ? materializeTemplateValue(value, now) : value;
      return next;
    }, {})
  );

  return {
    ...snapshot,
    columns: Array.isArray(snapshot.columns) ? [...snapshot.columns] : [],
    template_rows: templateRows,
    rows,
    generated_at: now.toISOString(),
    generated_field_count: generatedFieldCount
  };
};

module.exports = {
  hasGeneratorTemplate,
  materializeDataSetSnapshot,
  materializeParameterValues,
  materializeVariableSnapshot,
  freezeReferencedParameterGenerators,
  referencedParameterGeneratorTemplates,
  safeAutomationSampleTemplate,
  isSafeSyntheticAlias,
  materializeTemplateValue
};
