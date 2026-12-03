const { parseExpressionAt } = require('acorn');
const { validFramePath, framePathKey } = require('../browser/automationFrameScope');
const { validRecordedFramePath, parseScopedRepositoryLocator, recordedLocatorSource } = require('../browser/automationRecordedProgram');
const { canonicalAutomationTabUrl, TAB_IDENTITY_SCHEMA } = require('../upstream/automationUpstreamTabs');
const { maskParameterReferences } = require('../parameters/automationBrowserParameters');

const invalid = message => Object.assign(new Error(`${message} Existing instructions were retained. Review the recording or use Automation Engineer to author this flow.`), { code: 'AUTOMATION_RECORDER_REPLAY_UNSUPPORTED', statusCode: 422 });
const kind = action => String(action?.type || '').toLowerCase();
const lifecycle = action => kind(action) === 'tab' && (action.locator === 'browser.tab' || action.source === 'browser' && /^Tab (?:opened|closed)$/i.test(action.text || ''));
const recordedTabCommand = action => lifecycle(action) && action.source === 'remote-control' && action.locator === 'browser.tab'
  ? { 'Tab activated': 'switch', 'Tab closed': 'close' }[action.text] : undefined;
const observedNavigation = action => kind(action) === 'navigation' && ['browser', 'page-recorder'].includes(action.source);
const samePage = (left, right) => !left?.page_id || !right?.page_id || left.page_id === right.page_id;
const sameScope = (left, right) => samePage(left, right) && framePathKey(left?.frame_path) === framePathKey(right?.frame_path);
const mutation = action => ['click','dblclick','rightclick','fill','change','upload','select','check','uncheck','press','tab'].includes(kind(action)) && !lifecycle(action);
const present = (object, name) => Object.prototype.hasOwnProperty.call(object, name);
const nonElement = new Set(['body','keyboard','viewport','location','browser.tab']);
const frameActionWithTarget = new Set(['click','dblclick','rightclick','fill','change','upload','select','check','uncheck','press','tab']);
const popupTriggers = new Set(['click','dblclick','rightclick','press']);
const maximumRecordedLocatorCandidates = 4;
const nativeExactMethods = new Set(['getByRole', 'getByLabel', 'getByPlaceholder', 'getByText', 'getByTestId', 'getByTitle', 'getByAltText']);
const durableCssAttributes = new Set(['data-test', 'data-testid', 'data-test-id', 'data-qa', 'data-cy', 'data-pw', 'id', 'name', 'aria-label', 'aria-labelledby', 'aria-description', 'href', 'placeholder']);
const durableAutocomplete = new Set(['username', 'email', 'current-password', 'new-password', 'one-time-code']);
const cssIdentityTokens = /\[\s*(?<attribute>[\w-]+)\s*=\s*(?<value>"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[\w-]+)\s*\]|(?<exactText>:text-is)\s*\(\s*(?:"(?:\\.|[^"\\])+"|'(?:\\.|[^'\\])+')\s*\)|(?<id>#(?:\\.|[\p{L}\p{N}_-])+)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\./giu;

function recordedLocatorAlternatives(primary, values) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.slice(0, maximumRecordedLocatorCandidates - 1)
    .filter(value => typeof value === 'string' && value.length <= 1_000 && !/[\u0000-\u001f\u007f]/.test(value))
    .map(value => value.trim())
    .filter(value => value && value !== primary && !nonElement.has(value)))];
}

function hasDurableCssIdentity(selector) {
  // Consume quoted values as tokens so an arbitrary class/type value does not
  // look like a deliberate ID or text selector.
  for (const { groups } of selector.matchAll(cssIdentityTokens)) {
    if (groups.id || groups.exactText) return true;
    const attribute = groups.attribute?.toLowerCase();
    const value = groups.value?.replace(/^['"]|['"]$/g, '').trim();
    if (!value) continue;
    if (durableCssAttributes.has(attribute)
      || attribute === 'autocomplete' && value.toLowerCase().split(/\s+/).some(token => durableAutocomplete.has(token))) return true;
  }
  return false;
}

/** Only exact, literal native locators can participate in automatic lookup.
 * Keep the existing single-selector compiler for older recordings. */
function recordedLocatorCandidateSource(selector, frame, requireDurableCss = false) {
  if (typeof selector !== 'string') return null;
  const source = recordedLocatorSource(selector);
  if (!source || maskParameterReferences(source) !== source) return null;
  if (parseScopedRepositoryLocator(selector)) return frame ? recordedLocatorSource(selector, frame) : source;
  const node = parseExpressionAt(source, 0, { ecmaVersion: 'latest' });
  if (node.type !== 'CallExpression' || node.end !== source.length || node.callee.type !== 'MemberExpression'
    || node.callee.object.name !== 'page' || node.arguments[0]?.type !== 'Literal' || !node.arguments[0].value) return null;
  const method = node.callee.property.name;
  if (method === 'locator') {
    const css = node.arguments[0].value.trim();
    if (/>>|^\(?\/|^[\w:-]+=|:(?:has-text|text)\s*\(|:(?:nth-[\w-]+|(?:first|last|only)-(?:child|of-type))\b/i.test(css)) return null;
    if (requireDurableCss && !hasDurableCssIdentity(css)) return null;
  } else {
    if (!nativeExactMethods.has(method)) return null;
    if (method !== 'getByTestId') {
      const options = node.arguments[1]?.properties || [];
      if (!options.some(property => property.key.value === 'exact' && property.value.value === true)
        || method === 'getByRole' && !options.some(property => property.key.value === 'name' && property.value.value)) return null;
    }
  }
  return frame ? recordedLocatorSource(selector, frame) : source;
}

function recordedTargetCandidateSources(primary, alternatives, frame) {
  const secondary = recordedLocatorAlternatives(primary, alternatives);
  if (!secondary.length) return [];
  const preferred = recordedLocatorCandidateSource(primary, frame);
  if (!preferred) return [];
  const candidates = [...new Set([preferred, ...secondary.map(selector => recordedLocatorCandidateSource(selector, frame, true)).filter(Boolean)])];
  return candidates.length > 1 ? candidates : [];
}

function captureOrigin(value) {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.origin;
  } catch { /* Malformed or unknown capture origin. */ }
}

function recorderFramePath(action) {
  if (action.unverified_target) throw invalid('A recorded element target could not be verified uniquely. Record it again with a stable locator.');
  if (action.frame_scope !== 'child' && !action.frame_url && action.frame_path == null) return;
  const pageOrigin = captureOrigin(action.url);
  if (action.frame_scope !== 'child' || !pageOrigin || captureOrigin(action.frame_url) !== pageOrigin
    || !validFramePath(action.frame_path) || !validRecordedFramePath(action.frame_path)
    || action.frame_path.some(selector => /^(?:xpath|text|role|internal:[\w-]+)=|^\(?\/|>>/.test(selector.trim()))) {
    throw invalid('This embedded-frame interaction has no verified same-origin frame locator.');
  }
  if (frameActionWithTarget.has(kind(action)) && (!action.locator || nonElement.has(action.locator)
    || !recordedLocatorSource(action.locator, action.frame_path))) {
    throw invalid('This embedded-frame interaction has no replayable element locator.');
  }
  return action.frame_path;
}

/** Record only owned popups. A browser lifecycle event supplies opener
 * provenance; replay still verifies the actual popup and its exact URL. */
function recorderTabs(actions, pages) {
  if (pages.size < 2) return;
  const root = actions.find(action => !lifecycle(action) && action.page_id)?.page_id;
  const origin = actions.filter(action => action.page_id === root).map(action => captureOrigin(action.url)).find(Boolean);
  const opened = new Map();
  for (const action of actions) {
    if (lifecycle(action) && action.source === 'browser' && action.text === 'Tab opened' && action.page_id !== root
      && action.opener_page_id && action.opener_page_id !== action.page_id && !opened.has(action.page_id)) {
      opened.set(action.page_id, action.opener_page_id);
    }
  }
  if (!root || !origin || [...pages].some(page => page !== root && (!opened.has(page) || !pages.has(opened.get(page))))
    || actions.some(action => !lifecycle(action) && (!action.page_id || !Number.isSafeInteger(action.index)))
    || new Set(actions.map(action => action.index)).size !== actions.length) {
    throw invalid('This recording contains a tab with no verified opener or unique recorded actions.');
  }

  return {
    root,
    addSwitches(prepared) {
      const byIndex = new Map(prepared.map(action => [action.index, action]));
      const addresses = new Map(), entered = new Set([root]), closed = new Set();
      const explicitlyClosed = new Set(actions.filter(action => recordedTabCommand(action) === 'close').map(action => action.page_id));
      const openedByAction = new Set(), latestInput = new Map();
      const ordered = [];
      let active = root, lastMutation;
      const uniqueIdentity = (pageId, address) => {
        if (!address || captureOrigin(address) !== origin || closed.has(pageId)
          || [...addresses].some(([otherId, other]) => otherId !== pageId && !closed.has(otherId) && other === address)) {
          throw invalid('The recorded browser tab has no unique same-origin URL identity.');
        }
        return { identity: { schema: TAB_IDENTITY_SCHEMA, url: address } };
      };
      for (const event of actions) {
        const pageId = event.page_id;
        const address = canonicalAutomationTabUrl(event.url);
        if (lifecycle(event) && event.source === 'browser' && event.text === 'Tab opened'
          && opened.get(pageId) && popupTriggers.has(kind(latestInput.get(opened.get(pageId))))) openedByAction.add(pageId);
        const action = byIndex.get(event.index);
        if (!action && lifecycle(event) && event.source === 'browser' && event.text === 'Tab closed' && !explicitlyClosed.has(pageId)) {
          if (active === pageId && pageId !== root && entered.has(pageId) && lastMutation?.page_id === pageId) {
            ordered.push({ ...event, replay_browser_command: 'wait_closed' });
          }
          closed.add(pageId);
          if (active === pageId) active = undefined;
          continue;
        }
        if (mutation(event)) latestInput.set(pageId, event);
        const command = action?.replay_browser_command;
        if (action && (pageId !== active || command)) {
          const firstSwitch = !entered.has(pageId);
          const identity = kind(action) === 'navigation' && !observedNavigation(action) ? addresses.get(pageId) : address;
          action.replay_tab = uniqueIdentity(pageId, identity);
          if (firstSwitch) {
            const opener = opened.get(pageId);
            if (!openedByAction.has(pageId) || !entered.has(opener) || closed.has(opener)) {
              throw invalid('This popup has no captured opening action on its verified opener tab.');
            }
            if (opener !== active) action.replay_tab_opener = uniqueIdentity(opener, addresses.get(opener));
            action.replay_tab.opener = 'current';
          }
          if (command === 'close') {
            closed.add(pageId);
            if (active === pageId || action.replay_tab_opener) active = undefined;
          } else {
            entered.add(pageId);
            active = pageId;
          }
        }
        if (action && mutation(action)) lastMutation = action;
        if (address && !closed.has(pageId)) addresses.set(pageId, address);
        if (action) ordered.push(action);
      }
      return ordered;
    }
  };
}

function scrollPosition(action) {
  let payload;
  try { payload = JSON.parse(action.value || ''); } catch { throw invalid('A recorded scroll has no valid position or wheel delta.'); }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw invalid('A recorded scroll has no valid position or wheel delta.');
  const absolute = present(payload, 'x') || present(payload, 'y');
  const fields = absolute ? ['x','y'] : ['delta_x','delta_y'];
  if (!fields.some(name => present(payload, name))) throw invalid('A recorded scroll has no valid position or wheel delta.');
  const values = fields.map(name => present(payload, name) ? payload[name] : 0);
  if (values.some(value => typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 100000000)) throw invalid('Recorded scroll coordinates must be finite numbers.');
  return { absolute, x: values[0], y: values[1], element: absolute && payload.target === 'element' };
}

/** Capture events are observations, not permission to invent another action.
 * This compiler retains chronology and source indexes, drops
 * only known duplicate physical events, and rejects context it cannot replay. */
function prepareRecorderReplayActions(actions = []) {
  const pages = new Set(actions.map(action => action.page_id).filter(Boolean));
  const tabs = recorderTabs(actions, pages);
  const inputId = action => JSON.stringify([action.page_id || '', action.remote_input_id]);
  const pointerAction = action => ['click', 'dblclick', 'rightclick'].includes(kind(action));
  const pointerId = action => `${kind(action)}:${inputId(action)}`;
  const observedPointerIds = new Set(actions.filter(action => pointerAction(action) && action.source === 'page-recorder'
    && action.remote_input_id && (action.locator || action.unverified_target)).map(pointerId));
  const remoteDoubleIds = new Set(actions.filter(action => action.source === 'remote-control'
    && kind(action) === 'dblclick' && action.click_count === 2 && action.remote_input_id).map(inputId));
  const domKeys = new Set(), hostKeys = new Map();
  for (const action of actions) {
    if (!['press', 'tab'].includes(kind(action)) || !action.remote_input_id) continue;
    if (action.source === 'page-recorder') domKeys.add(inputId(action));
    if (action.source === 'remote-control') hostKeys.set(inputId(action), action.text || action.value);
  }
  const output = [];
  let lastMutation = null, hasNavigation = false, activePage = tabs?.root;
  for (let index = 0; index < actions.length; index++) {
    let action = actions[index], type = kind(action);
    if (lifecycle(action)) {
      const command = recordedTabCommand(action);
      if (command) {
        if (!tabs) throw invalid('A browser tab command has no verified tab identity.');
        output.push({ ...action, replay_browser_command: command });
        if (command === 'switch') activePage = action.page_id;
      }
      continue;
    }
    if (pointerAction(action) && action.source === 'remote-control' && observedPointerIds.has(pointerId(action))) continue;
    if (type === 'click' && action.source === 'page-recorder' && action.click_count === 2 && remoteDoubleIds.has(inputId(action))) continue;
    if (['press','tab'].includes(type) && action.remote_input_id) {
      if (action.source === 'remote-control' && domKeys.has(inputId(action))) continue;
      const chord = hostKeys.get(inputId(action));
      if (action.source === 'page-recorder' && chord && (action.text || action.value) !== chord) {
        // The DOM reports the base key; the host reports the actual chord.
        action = { ...action, type: 'press', text: chord, value: null };
        type = 'press';
      }
    }
    const frame = recorderFramePath(action);
    // Frame route changes are observations. A following scoped locator waits for its
    // frame and target under the native same-origin guard.
    if (frame && type === 'navigation' || tabs && observedNavigation(action) && action.page_id !== activePage) continue;
    if (['drag','drop'].includes(type)) throw invalid('Drag-and-drop recording does not yet contain both replayable source and destination locators.');
    if (!['navigation','click','dblclick','rightclick','fill','change','upload','select','check','uncheck','submit','press','tab','scroll'].includes(type)) throw invalid('The recording contains an unsupported browser action.');
    if (type === 'click' && action.click_count === 0 && action.keyboard_activation_id && action.source === 'page-recorder'
      && output.some(previous => kind(previous) === 'press' && previous.keyboard_activation_id === action.keyboard_activation_id
        && /(?:^|\+)(?:Enter|Space)$/.test(previous.text || previous.value || '') && sameScope(previous, action))) continue;
    if (type === 'submit') {
      // A DOM submit event is the result of the captured button/Enter action.
      if (lastMutation && sameScope(lastMutation, action) && (['click','dblclick'].includes(kind(lastMutation)) || kind(lastMutation) === 'press' && /(?:^|\+)(?:Enter|Return|Space)$/i.test(lastMutation.text || lastMutation.value || ''))) continue;
      throw invalid('A recorded form submission has no captured button, Enter or Space action to replay.');
    }
    if (type === 'tab' && !/^Tab$/i.test(action.text || action.value || '')) throw invalid('A recorded tab event cannot be identified as a keyboard Tab press.');
    const hasElementLocator = action.locator && !nonElement.has(action.locator);
    if (type === 'click' && !hasElementLocator && ![action.x, action.y].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)) throw invalid('A recorded click has neither a locator nor valid viewport coordinates.');
    if (type === 'press' && !String(action.text || action.value || '').trim()) throw invalid('A recorded keyboard action is missing its original key.');
    if (['fill','change','upload','select','check','uncheck','dblclick','rightclick'].includes(type) && !hasElementLocator) throw invalid('A recorded input or pointer action has no replayable element locator.');
    if (type === 'dblclick' && action.click_count === 2) {
      const second = output.at(-1);
      const pairedRemoteClicks = remoteDoubleIds.has(inputId(action));
      const observedSecond = kind(second) === 'click' && second.click_count === 2 && second.locator === action.locator && sameScope(second, action);
      if (observedSecond) output.pop();
      if (observedSecond || pairedRemoteClicks) {
        const first = output.at(-1);
        if (kind(first) === 'click' && first.click_count === 1 && first.locator === action.locator && sameScope(first, action)) output.pop();
        else if (pairedRemoteClicks) throw invalid('The two clicks in a recorded double-click did not identify the same control.');
      }
    }
    if (type === 'scroll') {
      const position = scrollPosition(action);
      if (position.element && !action.locator) throw invalid('A recorded element scroll is missing its original locator.');
      if (frame && (!position.absolute || position.element && (nonElement.has(action.locator) || !recordedLocatorSource(action.locator, frame)))) {
        throw invalid('This embedded-frame scroll has no replayable viewport or element position.');
      }
      let previous = output.at(-1);
      while (position.absolute && previous?.source === 'remote-control' && kind(previous) === 'scroll' && samePage(previous, action) && !scrollPosition(previous).absolute) {
        output.pop(); previous = output.at(-1);
      }
      output.push({ ...action, replay_scroll: position });
      activePage = action.page_id || activePage;
      continue;
    }
    if (type === 'navigation') {
      if (!action.url || action.url === 'about:blank') continue;
      const observed = observedNavigation(action);
      const dependent = observed && Boolean(lastMutation) && samePage(lastMutation, action);
      if (observed && hasNavigation && !dependent) {
        const previous = output.at(-1);
        if (kind(previous) === 'navigation' && previous.url === action.url) continue;
        if (!previous || kind(previous) !== 'navigation') throw invalid('A browser navigation has no captured navigation action. Use the recorder URL control for explicit navigation.');
      }
      const next = { ...action, replay_navigation: dependent || observed && hasNavigation ? 'observed' : 'action' };
      const previous = output.at(-1);
      // Redirect observations before the next authored action establish only
      // the final route, which may already have passed intermediate URLs.
      if (next.replay_navigation === 'observed' && previous?.replay_navigation === 'observed' && samePage(previous, next)) output.pop();
      if (next.replay_navigation === 'observed' && kind(output.at(-1)) === 'navigation' && output.at(-1).url === next.url) continue;
      output.push(next); hasNavigation = true; activePage = action.page_id || activePage;
      continue;
    }
    output.push(action);
    activePage = action.page_id || activePage;
    if (mutation(action)) lastMutation = action;
  }
  return tabs ? tabs.addSwitches(output.map(action => ({ ...action }))) : output;
}

module.exports = { prepareRecorderReplayActions, scrollPosition, recorderFramePath, recordedLocatorAlternatives, recordedTargetCandidateSources };
