'use strict';
// A single-page application can answer a navigation before it has drawn anything. The snapshot is then an empty YAML block:
// no form, no heading, no refs. A decision made from it is a guess, and the guess is usually "blocked". The host therefore
// waits and looks again before the model sees the page, remembers how long this application needed, and says so plainly when
// the page is still empty.

const DEFAULT_SETTLE_DELAYS_MS = [1200, 2500, 4000];
const MAX_LEARNED_SETTLE_MS = 3000;
const SIGN_IN_URL = /\/(?:log-?in|sign-?in|signin|auth|sso|session)(?:[/?#]|$)/i;

const textOf = result => (result?.content || []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n');

/** True when a native snapshot result carries a snapshot section with no content in it. */
function isBlankSnapshot(result) {
  if (!result || result.isError) return false;
  const text = textOf(result);
  if (!/###\s*Snapshot/i.test(text)) return false;
  const fenced = /###\s*Snapshot\s*```[a-z]*\s*([\s\S]*?)```/i.exec(text);
  if (fenced) return !fenced[1].trim();
  return !text.slice(text.search(/###\s*Snapshot/i)).replace(/###\s*Snapshot/i, '').trim();
}

const pageUrlOf = result => /(?:^|\n)-\s*Page URL:\s*(\S+)/.exec(textOf(result))?.[1] || '';
const looksLikeSignInUrl = url => SIGN_IN_URL.test(String((() => { try { return new URL(url).pathname; } catch { return url || ''; } })()));

module.exports = { DEFAULT_SETTLE_DELAYS_MS, MAX_LEARNED_SETTLE_MS, isBlankSnapshot, pageUrlOf, looksLikeSignInUrl };
