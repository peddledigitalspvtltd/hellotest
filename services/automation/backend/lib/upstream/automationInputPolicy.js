'use strict';
const { looksLikeSignInUrl } = require('./automationPageReadiness');
// What counts as missing input. A person must supply a credential, a protected value, a fixture that has to exist, or an
// exact value the case fixes. A project, date, name, list item, dropdown, radio button or checkbox the case leaves open is
// the agent's choice: it picks an observed, enabled option or uses the synthetic value the Test Data step prepared.

const CREDENTIAL_NEED = /\b(?:credentials?|passwords?|pass ?codes?|sign[- ]?in|log[- ]?in|authenticat\w*|session token|api[- ]?key|secret|storage state|one[- ]time)\b/i;
const FIXTURE_NEED = /\b(?:fixtures?|tenant|token|licen[cs]e|upload|attachment|existing (?:record|account|user)|already exists?)\b/i;
// Wording for a choice the case leaves to the agent.
const OPEN_CHOICE = /\b(?:(?:selected|which|any|target|specific) projects?|project (?:name|identity|id|context|selection)|any (?:story|item|option|name|date|record)|(?:a|any) (?:valid )?(?:date|name)|date range|drop-?down|list item|radio|check ?box|navigation path|entry url|path to|menu path|where to (?:click|navigate))\b/i;
const OPEN_VALUE_WORDS = /\b(?:dates?|names?|projects?|stor(?:y|ies)|drop-?down|lists?|options?|check ?box(?:es)?|radio|choose|select(?:ion)?|which|any|value to)\b/i;

const signInVisible = targets => (targets || []).some(target => target?.role === 'textbox' && /pass(?:word|code)/i.test(String(target.name || '')));

/**
 * Whether a `missing_input` report is really an open choice. A sign-in form, a credential, a fixture or an explicit
 * parameter makes it a genuine gap; anything about choosing a project, date, name, list item or option is not.
 */
// What only a person or another system can provide: a mailbox, a one-time code, a seeded fixture, a third-party service.
const EXTERNAL_NEED = /\b(?:mailbox|inbox|e-?mail (?:message|link|verification)|sms|text message|otp|one[- ]time|webhook|third[- ]party|vpn|licen[cs]e|tenant|seed(?:ed)?|fixtures?|pre-?existing|already exists?|credentials?|passwords?|secrets?|api[- ]?keys?)\b/i;
// What the agent finds out by looking: which control opens a screen, its accessible name, the route, the heading that proves arrival.
const UI_DISCOVERABLE = /\b(?:ui|control|button|link|field|input|checkbox|radio|drop-?down|selector|locator|accessible name|role|label|element|heading|region|menu|navigation|nav|tab|page|screen|dialog|modal|route|url|path|redirect|visible|displayed?|text|state|assert\w*|identif\w+|exact|target)\b/i;
/**
 * Whether a request for "context" asks for something the agent can read off the page. The agent derives controls, labels,
 * routes and visible targets from the Playwright observations, the authored step and the manual case; it never asks for them.
 */
const isUiDiscoverable = text => UI_DISCOVERABLE.test(String(text || '')) && !EXTERNAL_NEED.test(String(text || ''));

function isOpenChoiceBlocker(reason, targets) {
  const text = String(reason || '');
  if (!text.trim() || signInVisible(targets) || CREDENTIAL_NEED.test(text) || FIXTURE_NEED.test(text)) return false;
  return OPEN_CHOICE.test(text) || OPEN_VALUE_WORDS.test(text);
}

const OPEN_CHOICE_FEEDBACK = 'The case leaves this choice open, so it is not missing input. Select an enabled, observed, non-placeholder option (for a list, dropdown, radio group or checkbox group choose a suitable item), or use the supplied synthetic value for a date or name, and continue. Say which one you chose. Report missing input only for credentials, protected values, a fixture that must already exist, or an exact value the case fixes that was not supplied.';

const SIGN_IN_AVAILABLE_FEEDBACK = 'The selected Test Environment supplies the sign-in credentials and this section is authorized to use them (see sign_in_setup and private_parameter_tokens). Credentials are not missing. Sign in first: type the username and the password token into the sign-in form, submit it, inspect the page, then continue with the authored work.';

const BLANK_PAGE_FEEDBACK = 'The latest snapshot is empty: the page has drawn nothing, so nothing observed supports a blocker. Wait with browser_wait_for for text you expect, or take another browser_snapshot, then decide from what is on the page. A sign-in address with an empty page usually means the form is still loading.';

module.exports = { BLANK_PAGE_FEEDBACK, SIGN_IN_AVAILABLE_FEEDBACK, CREDENTIAL_NEED, FIXTURE_NEED, OPEN_CHOICE, isOpenChoiceBlocker, signInVisible, OPEN_CHOICE_FEEDBACK, isUiDiscoverable };

const CREDENTIAL_NAMES = ['r.username', 'r.password'];
const keyOf = name => String(name || '').trim().replace(/^@/, '').toLowerCase();

/**
 * What the decision model may assume exists, so it chooses among real options instead of reporting a gap. Names, kinds and
 * whether a value is protected; never a protected value. `scope` says whether this section may use it.
 */
function inputInventory({ bindings = {}, privateScope = {}, step = {} } = {}) {
  const allowed = new Set([...(privateScope.allowed || [])].map(keyOf));
  const privateKeys = new Set([...(privateScope.privateKeys || [])].map(keyOf));
  const names = new Set([...Object.keys(bindings.parameterValues || {}), ...Object.values(bindings.secretBindings || {})].map(keyOf).filter(Boolean));
  const referenced = new Set((step.parameter_references || []).map(keyOf));
  return [...names].sort().slice(0, 40).map(name => ({
    name, kind: name.startsWith('r.') ? 'environment' : name.startsWith('s.') ? 'suite data' : 'test data',
    protected: privateKeys.has(name), scope: !privateScope.restricted || allowed.has(name) || referenced.has(name) ? 'this section' : 'other sections'
  }));
}

/** Whether the first section may sign in with environment credentials: a sign-in wall, credentials configured, and no authored sign-in. */
function signInWallDecision({ steps = [], firstBrowserStep, bindings = {}, targets = [], authoredSignIn = false, pageUrl = '', blank = false } = {}) {
  // A password field proves the wall. So does a sign-in address when the page has drawn nothing yet: the form is coming.
  const wall = signInVisible(targets) || (blank || !targets.length) && looksLikeSignInUrl(pageUrl);
  if (!firstBrowserStep || authoredSignIn || !wall) return { authorize: false };
  const configured = new Set([...Object.keys(bindings.parameterValues || {}), ...Object.values(bindings.secretBindings || {})].map(keyOf));
  const references = new Set(steps.flatMap(step => step.parameter_references || []).map(keyOf));
  const credentials = CREDENTIAL_NAMES.every(name => configured.has(name));
  // An authored reference to the credentials already authorizes them where the case uses them.
  return { authorize: credentials && !CREDENTIAL_NAMES.some(name => references.has(name)), credentials };
}

module.exports.CREDENTIAL_NAMES = CREDENTIAL_NAMES;
module.exports.inputInventory = inputInventory;
module.exports.signInWallDecision = signInWallDecision;
