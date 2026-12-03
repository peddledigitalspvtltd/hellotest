const { parseExpressionAt } = require('acorn');
const { recordedLocatorSource, validRecordedFramePath } = require("../browser/automationRecordedProgram");

const syntax = value => Array.isArray(value) ? value.map(syntax) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).filter(([key]) => !['start', 'end', 'raw', 'loc'].includes(key)).map(([key, item]) => [key,
    key === 'properties' && value.type === 'ObjectExpression'
      ? [...item].sort((left, right) => String(left.key.name ?? left.key.value).localeCompare(String(right.key.name ?? right.key.value))).map(syntax)
      : syntax(item)])) : value;

/** Equivalent spellings of the closed native locator grammar only. This does
 * not equate an ID and a label, fuzzy and exact names, different indices or
 * different DOM nodes. Page/application/observed-route scope is a caller's
 * independent requirement, never inferred from a selector. */
function recordedLocatorIdentity(locator) {
  const expression = typeof locator === 'string' ? locator.trim() : '';
  let source;
  if (/^(?:page\.)?frameLocator\s*\(/.test(expression)) {
    let terminal = expression.replace(/^page\./, '');
    const ownerSelectors = [];
    while (/^frameLocator\s*\(/.test(terminal) && ownerSelectors.length < 3) {
      const open = terminal.indexOf('(');
      try {
        const selector = parseExpressionAt(terminal, open + 1, { ecmaVersion: 'latest' });
        const tail = terminal.slice(selector.end).match(/^\s*\)\s*\.\s*/);
        if (selector.type !== 'Literal' || typeof selector.value !== 'string' || !tail) return null;
        ownerSelectors.push(selector.value);
        terminal = terminal.slice(selector.end + tail[0].length);
      } catch { return null; }
    }
    if (!validRecordedFramePath(ownerSelectors) || !/^(?:getBy\w+|locator)\s*\(/.test(terminal)) return null;
    source = recordedLocatorSource(terminal, ownerSelectors);
  } else source = recordedLocatorSource(expression);
  return source ? JSON.stringify(syntax(parseExpressionAt(source, 0, { ecmaVersion: 'latest' }))) : null;
}
function sameRecordedLocator(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  if (left === right) return true;
  const identity = recordedLocatorIdentity(left);
  return Boolean(identity && identity === recordedLocatorIdentity(right));
}

module.exports = { recordedLocatorIdentity, sameRecordedLocator };
