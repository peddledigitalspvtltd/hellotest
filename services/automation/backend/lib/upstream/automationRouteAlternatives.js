'use strict';
/**
 * Route alternatives: what a tester does when the next control is not on the page.
 *
 * A manual step such as "Open the project's Sprint list" assumes the tester can find the way. When the current page shows no
 * Sprint control, a person does not stop and ask: they open the navigation group that most plausibly contains it, look,
 * and try the next most plausible one. This module ranks those routes from what the Playwright snapshot actually shows, so the
 * build agent can try the best three before giving up, with or without a model call.
 *
 * Everything here is a pure function of the observed controls and the authored text. A route is always an observed,
 * enabled control; destructive, opposite and sign-out controls are never routes.
 */

const MAX_ALTERNATIVES = 3;
const ROUTE_ROLES = new Set(['link', 'button', 'tab', 'menuitem', 'treeitem']);
const HUB_ROLES = new Set(['tab', 'menuitem', 'treeitem']);
const NAVIGATION_CONTEXT = /\b(?:navigation|nav|menu|sidebar|side bar|main menu|tabs?|toolbar)\b/i;

// Words that describe how to act or what a screen is, not what to look for.
const STOP = new Set(('a an and are as at be by can click clicks clicked control controls created current displayed display displays do does done each enter ' +
  'entered field fields for from go has have if in into is it its list lists log new of on one open opened opens or page pages perform press ' +
  'record records section select selected selects set show shown shows step steps submit that the their then there this to use user using view views ' +
  'visible when where which will with without your project projects application app screen button link menu').split(/\s+/));
const SYNONYMS = new Map([
  ['sprint', ['iteration', 'cycle']], ['iteration', ['sprint']], ['defect', ['bug', 'issue']], ['bug', ['defect', 'issue']],
  ['story', ['requirement', 'ticket']], ['requirement', ['story']], ['run', ['execution']], ['execution', ['run']],
  ['member', ['user', 'people']], ['user', ['member', 'people']], ['role', ['permission']], ['permission', ['role']],
  ['setting', ['preference', 'configuration']], ['report', ['dashboard', 'insight']], ['release', ['version']]
]);
// Names of controls that group other controls; a collapsed one is worth opening when nothing names the target.
const HUB_WORDS = new Set(['management', 'manage', 'plan', 'planning', 'settings', 'administration', 'admin', 'more', 'menu', 'workspace', 'configuration',
  'tools', 'library', 'repository', 'quality', 'testing', 'tests', 'test', 'product', 'delivery', 'reports', 'organization', 'agile', 'work', 'projects']);
const UTILITY = /\b(?:help|support|notifications?|profile|account|language|theme|feedback|what'?s new|collapse|close|dismiss|cancel|skip|back|sign out|log out|logout|sign in|log in)\b/i;
const DESTRUCTIVE = /\b(?:delete|remove|destroy|erase|purge|reset|revoke|terminate|deactivate|archive|pay|purchase|buy|transfer|withdraw)\b/i;

const stripMarkup = value => String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
const normalize = value => stripMarkup(value).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const stem = word => word.length > 4 ? word.replace(/(?:ies)$/, 'y').replace(/(?:es|s)$/, '') : word.replace(/s$/, '');
const wordsOf = value => normalize(value).split(' ').filter(Boolean);

/** What the section needs to find: meaningful nouns from its wording and from the discrepancy the agent reported. */
function needTerms({ step, discrepancy = '', requirements = [] } = {}) {
  const text = [step?.action, step?.expected_result, discrepancy, ...requirements.map(item => item?.target)].map(value => stripMarkup(value)
    .replace(/@[tsr]\.[\w.-]+/gi, ' ')).join(' ');
  const terms = new Map();
  for (const word of wordsOf(text)) {
    if (word.length < 3 || STOP.has(word) || /^\d+$/.test(word)) continue;
    const root = stem(word);
    if (!STOP.has(root) && !terms.has(root)) terms.set(root, word);
  }
  return [...terms.keys()].slice(0, 12);
}

function termVariants(term) {
  return new Set([term, ...(SYNONYMS.get(term) || []).map(stem)]);
}

const routeKey = target => `${target.role || ''}|${normalize(target.name)}`;

/**
 * Ranked routes to try, best first (at most three by default).
 * @param tried keys (role|name) of routes already attempted in this section; they are never offered again
 */
function rankRoutes({ step, discrepancy, targets = [], requirements = [], tried = new Set(), limit = MAX_ALTERNATIVES } = {}) {
  const terms = needTerms({ step, discrepancy, requirements });
  const scored = new Map();
  for (const target of targets) {
    if (!target?.ref || typeof target.name !== 'string' || !target.name.trim() || target.disabled === true) continue;
    if (!ROUTE_ROLES.has(target.role) || tried.has(routeKey(target))) continue;
    if (UTILITY.test(target.name) || DESTRUCTIVE.test(target.name)) continue;
    const nameWords = new Set(wordsOf(target.name).map(stem));
    const contextText = (Array.isArray(target.context) ? target.context : []).map(item => item?.name).filter(Boolean).join(' ');
    const contextWords = new Set(wordsOf(contextText).map(stem));
    let score = 0;
    const reasons = [];
    const named = terms.filter(term => [...termVariants(term)].some(variant => nameWords.has(variant)));
    if (named.length) { score += Math.min(1, 0.6 + 0.2 * named.length); reasons.push(`its name mentions ${named.map(term => `"${term}"`).join(', ')}`); }
    const grouped = terms.filter(term => [...termVariants(term)].some(variant => contextWords.has(variant)));
    if (grouped.length && !named.length) { score += 0.3; reasons.push(`it sits under a group that mentions ${grouped.map(term => `"${term}"`).join(', ')}`); }
    if (target.expanded === false) { score += 0.35; reasons.push('it is a collapsed group that may contain it'); }
    if ([...nameWords].some(word => HUB_WORDS.has(word))) { score += 0.2; if (!reasons.length) reasons.push('it is a navigation area that may lead to it'); }
    if (HUB_ROLES.has(target.role)) score += 0.1;
    if (NAVIGATION_CONTEXT.test(contextText) || target.role === 'tab' || target.role === 'menuitem') score += 0.15;
    if (score <= 0.1) continue;
    const entry = {
      ref: target.ref, role: target.role, name: target.name, score: Number(score.toFixed(2)),
      action: target.expanded === false || HUB_ROLES.has(target.role) && !named.length ? 'expand' : 'open',
      rationale: `${reasons[0] ? reasons.join('; ') : 'a plausible navigation control'}`.replace(/^./, first => first.toUpperCase()),
      source: 'host'
    };
    const key = routeKey(target), previous = scored.get(key);
    if (!previous || previous.score < entry.score) scored.set(key, entry);
  }
  return [...scored.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, limit)
    .map((entry, index) => ({ ...entry, rank: index + 1 }));
}

/** The same route on a later snapshot: refs change after every action, names and roles do not. */
function locateRoute(route, targets = []) {
  const wanted = normalize(route?.name);
  return targets.find(target => target?.ref && target.disabled !== true && normalize(target.name) === wanted && (!route.role || target.role === route.role)) || null;
}

/** A model's ranked proposals, kept only when they name an observed, safe control; then padded with the host's own ranking. */
function mergeRoutes(proposed = [], hostRanked = [], { tried = new Set(), targets = [], limit = MAX_ALTERNATIVES } = {}) {
  const byRef = new Map(targets.filter(target => target?.ref).map(target => [target.ref, target]));
  const seen = new Set(tried);
  const merged = [];
  const add = route => {
    const key = routeKey(route);
    if (seen.has(key) || merged.length >= limit) return;
    seen.add(key);
    merged.push(route);
  };
  for (const item of proposed) {
    const target = byRef.get(item?.ref);
    if (!target || target.disabled === true || !ROUTE_ROLES.has(target.role) || DESTRUCTIVE.test(target.name) || UTILITY.test(target.name)) continue;
    add({ ref: target.ref, role: target.role, name: target.name, action: ['expand', 'open', 'click'].includes(item.action) ? (item.action === 'click' ? 'open' : item.action) : target.expanded === false ? 'expand' : 'open',
      rationale: stripMarkup(item.rationale).slice(0, 240) || 'Proposed as the most likely route.', source: 'model', score: 1 });
  }
  for (const route of hostRanked) add({ ...route, source: 'host' });
  return merged.map((route, index) => ({ ...route, rank: index + 1 }));
}

module.exports = { MAX_ALTERNATIVES, needTerms, rankRoutes, locateRoute, mergeRoutes, routeKey };
