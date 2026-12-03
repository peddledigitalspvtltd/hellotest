// Generated artifact fields remain strings so existing editors and API clients
// can edit them directly. Keep Markdown list markers separate from the facts.
const LIST_MARKER = /^(?:[-*+•]|\d+[.)])(?:\s+|$)/;

function aiBulletItems(value) {
  if (typeof value !== "string") return [];

  return value
    .trim()
    .replace(/^```(?:markdown|md|text|html)?[^\S\n]*\r?\n([\s\S]*?)\r?\n```$/, "$1")
    .replace(/<(script|style|iframe|object|embed|template|svg|math)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<br\s*\/?\s*>|<\/(?:li|p|blockquote|div|h[1-6])\s*>/gi, "\n")
    .replace(/<\/?(?:ul|ol|li|p|blockquote|div|h[1-6]|strong|em|code|b|i)(?:\s[^>]*)?>/gi, "")
    .replace(/&(?:nbsp|#160|#xa0);/gi, " ")
    .split(/\r\n?|\n/)
    .map(line => line.trim().replace(LIST_MARKER, "").trim())
    .filter(line => line && !/^[-*+•]+$/.test(line));
}

function formatAiBulletText(value, { maxLength = Infinity, multipleOnly = false } = {}) {
  const items = aiBulletItems(value);
  if (!items.length) return "";
  if (multipleOnly && items.length === 1 && !LIST_MARKER.test(value.trim())) return value.trim();
  return items.map(item => `- ${item}`).join("\n").slice(0, maxLength).replace(/(?:^|\n)-\s*$/, "").trimEnd();
}

module.exports = { aiBulletItems, formatAiBulletText };
