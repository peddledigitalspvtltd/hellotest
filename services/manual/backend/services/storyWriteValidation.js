const { normalizeExecutionDates } = require("@hellotest/platform/backend/src/utils/executionDates");
const normalizeText = value => typeof value === "string" ? value.trim() || null : null;

const normalizeStoryTitle = (value) => {
  const title = normalizeText(value);
  if (!title || title.length < 2) throw Object.assign(new Error("Story title must contain at least two characters."), { statusCode: 400 });
  return title;
};

const normalizeDeliveryDate = (value, label) => {
  const normalized = normalizeText(value);
  if (!normalized) return null;
  const date = normalized.match(/^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/)?.[1];
  const parsed = new Date(normalized);
  if (!date || !Number.isFinite(parsed.getTime())) throw Object.assign(new Error(`${label} must be a valid calendar date.`), { statusCode: 400 });
  try { normalizeExecutionDates({ start_date: date }); }
  catch { throw Object.assign(new Error(`${label} must be a valid calendar date.`), { statusCode: 400 }); }
  parsed.setUTCHours(0, 0, 0, 0);
  const iso = parsed.toISOString();
  if (date < "1900-01-01" || parsed.getUTCFullYear() < 1900 || parsed.getUTCFullYear() > 9999) {
    throw Object.assign(new Error(`${label} must be between 1900-01-01 and 9999-12-31.`), { statusCode: 400 });
  }
  return iso;
};

const normalizeDeliveryTargets = (input, existing = {}) => {
  const dev = input.dev_completion_target_date === undefined ? existing.dev_completion_target_date ?? null : normalizeDeliveryDate(input.dev_completion_target_date, "Dev Completion Target Date");
  const qa = input.qa_completion_target_date === undefined ? existing.qa_completion_target_date ?? null : normalizeDeliveryDate(input.qa_completion_target_date, "QA Completion Target Date");
  if ((input.dev_completion_target_date !== undefined || input.qa_completion_target_date !== undefined) && dev && qa && new Date(dev) > new Date(qa)) {
    throw Object.assign(new Error("QA Completion Target Date must be on or after Dev Completion Target Date."), { statusCode: 400 });
  }
  return { dev, qa };
};

module.exports = { normalizeStoryTitle, normalizeDeliveryTargets };
