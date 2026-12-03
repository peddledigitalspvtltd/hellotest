export type CapturedLocatorCandidate = {
  locator: string;
  strategy: string;
  confidenceScore: number;
  matchCount: number;
  stabilitySignals: string[];
  warning: string | null;
  recommended: boolean;
};

/** Chromium DevTools DOMPath uses escaped identifiers, sibling-relative CSS
 * indices, and optimization at a discriminating ancestor. Build paths against
 * the actual browser DOM, then verify each one through Playwright at capture. */
function captureStructuralDomPaths(
  element: Element,
  escapes: (value: string) => string,
  anchors: (element: Element) => string[],
  unique: (selector: string, element: Element) => boolean,
  durableId: (element: Element) => string
) {
  const document = element.ownerDocument;
  if (!document || !element.isConnected) return [];
  const path: { element: Element; withinParent: boolean }[] = [];
  for (let current: Element | null = element; current; ) {
    if (path.length >= 48) return [];
    const parent: Element | null = current.parentElement;
    const root = current.getRootNode();
    if (!parent && root !== document && (!(root instanceof ShadowRoot) || root.mode !== "open")) return [];
    path.push({ element: current, withinParent: Boolean(parent) });
    current = parent || (root instanceof ShadowRoot ? root.host : null);
  }

  const namesMatch = (left: Element, right: Element) => left.localName === right.localName && left.namespaceURI === right.namespaceURI;
  const cssStep = (node: Element) => {
    const tag = escapes(node.localName);
    const siblings = Array.from((node.parentNode as ParentNode | null)?.children || []);
    const peers = siblings.filter(peer => peer !== node && namesMatch(peer, node));
    if (!peers.length) return tag;
    const tokens = Array.from(node.classList).filter(token => token.length <= 64 && /[\p{L}]/u.test(token)
      && !/^(?:active|selected|disabled|enabled|hidden|focus|hover|loading|open|closed|(?:is|has)-)/i.test(token)
      && !/(?:^|[-_])(?:\d{3,}|[0-9a-f]{8,})(?:$|[-_])/i.test(token)).slice(0, 6);
    const different = tokens.find(token => peers.every(peer => !peer.classList.contains(token)));
    if (different) return `${tag}.${escapes(different)}`;
    if (tokens.length && peers.every(peer => tokens.some(token => !peer.classList.contains(token)))) return tag + tokens.map(token => `.${escapes(token)}`).join("");
    return `${tag}:nth-child(${siblings.indexOf(node) + 1})`;
  };
  const cssFrom = (level: number, prefix: string) => {
    let result = prefix;
    for (let child = level - 1; child >= 0; child--) result += (path[child].withinParent ? " > " : " ") + cssStep(path[child].element);
    return result;
  };
  const output: { locator: string; strategy: string; stabilitySignals: string[]; warning: string }[] = [];
  const add = (locator: string, strategy: string, stabilitySignals: string[], warning: string) => {
    if (locator.length <= 1_000 && !output.some(candidate => candidate.locator === locator)) output.push({ locator, strategy, stabilitySignals, warning });
  };
  for (const [level, entry] of path.entries()) {
    const anchor = anchors(entry.element).find(selector => unique(selector, entry.element));
    if (!anchor) continue;
    add(cssFrom(level, anchor), "optimized CSS", ["unique ancestor", "DOM path"], "The CSS path can change if its markup or sibling position changes.");
    break;
  }
  const root = path.at(-1)!;
  add(cssFrom(path.length - 1, cssStep(root.element)), "full CSS path", ["document-rooted path"], "Full CSS paths depend on the current DOM structure.");

  // XPath cannot pierce shadow roots. An iframe has its own document and the
  // caller will bind the resulting XPath to its verified frame-owner path.
  if (element.getRootNode() !== document || typeof document.evaluate !== "function") return output;
  const literal = (value: string) => !value.includes("'") ? `'${value}'` : !value.includes('"') ? `"${value}"`
    : `concat(${value.split("'").map(part => `'${part}'`).join(`, "'", `)})`;
  const xpathNode = (node: Element) => document.contentType === "text/html" && node.namespaceURI === "http://www.w3.org/1999/xhtml"
    ? node.localName : `*[local-name()=${literal(node.localName)} and namespace-uri()=${literal(node.namespaceURI || "")}]`;
  const xpathUnique = (selector: string, target: Element) => {
    try {
      const result = document.evaluate(selector, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE);
      return result.snapshotLength === 1 && result.snapshotItem(0) === target;
    } catch { return false; }
  };
  const steps = path.map(({ element: node }) => {
    const siblings = Array.from(node.parentElement?.children || []).filter(peer => namesMatch(peer, node));
    return xpathNode(node) + (siblings.length > 1 ? `[${siblings.indexOf(node) + 1}]` : "");
  });
  const xpathFrom = (level: number, prefix: string) => [prefix, ...steps.slice(0, level).reverse()].join("/");
  const xpathAnchors = path.flatMap(({ element: node }, level) => {
    const attributes = [durableId(node) ? "id" : "", "data-testid", "data-test", "data-qa", "data-cy", "data-test-id", "data-pw"];
    return attributes.flatMap(name => {
      const value = name ? node.getAttribute(name) : null;
      return value && value.length <= 160 && !/[\u0000-\u001f\u007f]/.test(value) ? [{ node, level, selector: `//*[@${name}=${literal(value)}]` }] : [];
    });
  });
  const anchor = xpathAnchors.find(({ selector, node }) => xpathUnique(selector, node))
    || path.map(({ element: node }, level) => ({ node, level, selector: `//${xpathNode(node)}` })).find(({ selector, node }) => xpathUnique(selector, node));
  if (anchor) {
    const selector = xpathFrom(anchor.level, anchor.selector);
    if (xpathUnique(selector, element)) add(`xpath=${selector}`, "relative XPath", ["verified ancestor or node"], "XPath is scoped to this document and can change with the markup.");
  }
  const absolute = `/${steps.slice().reverse().join("/")}`;
  if (xpathUnique(absolute, element)) add(`xpath=${absolute}`, "full XPath", ["document-rooted path"], "Full XPath depends on the current DOM structure.");
  return output;
}

// Installed in each captured document by both the browser recorder and repository inspector.
export const recorderLocatorCandidateScript = `
  const captureStructuralDomPaths = (${captureStructuralDomPaths.toString()});
  const clean = (value) => String(value || "").replace(/\\s+/g, " ").trim();
  const cssEscape = (value) => {
    if (window.CSS && typeof window.CSS.escape === "function") return window.CSS.escape(value);
    return String(value || "").replace(/[^A-Za-z0-9_-]/g, "\\\\$&");
  };
  const visibleText = (element) => clean(element?.innerText || element?.textContent || "").slice(0, 120);
  const attr = (element, name) => clean(element.getAttribute(name) || "");
  const testAttributes = ["data-testid", "data-test", "data-qa", "data-cy", "data-test-id", "data-pw"];
  const attributeSelector = (name, value) => "[" + name + '="' + cssEscape(value) + '"]';
  const tagOf = (element) => element.tagName.toLowerCase();
  const queryRoots = (start) => {
    const roots = [start];
    if (start.shadowRoot) roots.push(start.shadowRoot);
    for (const scope of roots) {
      if (typeof scope.querySelectorAll !== "function") continue;
      for (const node of scope.querySelectorAll("*")) if (node.shadowRoot) roots.push(node.shadowRoot);
    }
    return roots;
  };
  const find = (selector, roots) => roots.flatMap(root => Array.from(root.querySelectorAll(selector)));
  const identifies = (selector, element, roots) => {
    try {
      const matches = find(selector, roots);
      return matches.length === 1 && matches[0] === element;
    } catch {
      return false;
    }
  };
  const stableId = (element) => {
    const id = element.getAttribute("id");
    const generated = /^:|^_r_|^«r[a-z0-9]+»$|^(?:radix-|headlessui-|react-aria-|react-select-\\d|mui-\\d|ember\\d|__BVID__\\d|ext-gen\\d)|^(?:(?:cdk|mat)-[a-z-]+-|v-)\\d+(?:-|$)|(?:^|[-_])(?:[0-9]{4,}|[0-9a-f]{8,})(?:$|[-_])/i;
    return id && id.length <= 160 && !generated.test(id)
      ? "#" + cssEscape(id) : "";
  };
  const testSelectors = (element) => testAttributes.flatMap((key) => {
    const value = element.getAttribute(key);
    if (!value || value.length > 160) return [];
    const css = attributeSelector(key, value);
    return [{ attribute: key, css, source: key === "data-testid" ? "getByTestId(" + JSON.stringify(value) + ")" : css }];
  });
  const safeIdentityText = value => Boolean(value && value.length <= 120 && /\\p{L}/u.test(value)
    && !/[@\\u0000-\\u001f\\u007f]|:\\/\\/|\\d{7,}/.test(value));
  const formSelectors = (element) => {
    const tag = tagOf(element);
    if (!["input", "textarea", "select", "button"].includes(tag)) return [];
    const candidates = [];
    const add = (attribute, value) => {
      if (value?.length && value.length <= 160) candidates.push({ attribute, css: tag + attributeSelector(attribute, value) });
    };
    const name = element.getAttribute("name");
    add("name", name);
    const autocomplete = element.getAttribute("autocomplete");
    if (autocomplete && /^[a-z0-9][a-z0-9 -]*$/i.test(autocomplete) && !/^(?:on|off)$/i.test(autocomplete)) add("autocomplete", autocomplete);
    const type = element.getAttribute("type");
    if ((tag === "input" && /^(?:email|password|file|search|checkbox|radio|submit|tel|url)$/i.test(type))
      || (tag === "button" && /^submit$/i.test(type))) add("type", type);
    const action = tag === "button" || tag === "input" && /^(?:button|submit|reset)$/i.test(type)
      ? element.getAttribute("value") : "";
    if (name?.length && name.length <= 160) {
      const purpose = action?.length <= 160 && safeIdentityText(action)
        ? attributeSelector("value", action)
        : candidates.find(item => item.attribute === "autocomplete" || item.attribute === "type")?.css.slice(tag.length);
      if (purpose) candidates.push({ attribute: "name", css: tag + attributeSelector("name", name) + purpose });
    }
    return candidates;
  };
  const referencedLabels = (element) => {
    const reference = attr(element, "aria-labelledby");
    const root = element.getRootNode?.() || document;
    return reference && typeof root.getElementById === "function"
      ? reference.split(/\\s+/).map(id => root.getElementById(id)).filter(Boolean)
      : [];
  };
  const accessibleText = (node, referenced = false) => {
    if (!referenced && (node.hidden || node.getAttribute?.("aria-hidden") === "true")) return "";
    if (!node.childNodes) return node.innerText || node.textContent || "";
    return [...node.childNodes].map(child => child.nodeType === Node.ELEMENT_NODE ? accessibleText(child) : child.textContent || "").join("");
  };
  const roleName = (element) => {
    const labels = referencedLabels(element);
    if (labels.length) return clean(labels.map(label => accessibleText(label, true)).join(" "));
    const nativeLabels = Array.from(element.labels || []);
    // For button inputs, the markup value is the label. Never read the
    // live value of an editable field when constructing its locator.
    const buttonValue = tagOf(element) === "input" && /^(?:button|submit|reset)$/i.test(element.type)
      ? attr(element, "value") : "";
    const content = element.isContentEditable || /^(?:input|select|textarea)$/.test(tagOf(element)) ? "" : accessibleText(element);
    return clean(attr(element, "aria-label") || nativeLabels.map(label => accessibleText(label)).join(" ")
      || attr(element, "alt") || buttonValue || content || attr(element, "title"));
  };
  const labelText = (element) => {
    const labels = referencedLabels(element);
    const text = node => node.textContent || node.innerText || "";
    return clean(labels.length ? labels.map(text).join(" ") : attr(element, "aria-label") || Array.from(element.labels || []).map(text).join(" "));
  };
  const controls = "button,a[href],input,select,textarea,summary,option,img,dialog,[role],[aria-label],[aria-labelledby]";
  const roleFor = (element) => {
    const declared = attr(element, "role").split(" ")[0];
    if (declared) return declared;
    const tag = tagOf(element);
    const type = clean(element.type || element.getAttribute("type")).toLowerCase() || "text";
    if (tag === "button" || tag === "summary" || tag === "input" && ["button", "submit", "reset", "image"].includes(type)) return "button";
    if (tag === "a" && element.getAttribute("href")) return "link";
    if (tag === "select") return element.multiple || Number(element.size) > 1 ? "listbox" : "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "option") return "option";
    if (tag === "img") return "img";
    if (tag === "dialog") return "dialog";
    if (tag !== "input") return "";
    if (type === "number") return "spinbutton";
    if (["checkbox", "radio"].includes(type)) return type;
    if (!["text", "search", "email", "tel", "url"].includes(type)) return "";
    return element.getAttribute("list") ? "combobox" : type === "search" ? "searchbox" : "textbox";
  };
  const positionSelector = (element) => {
    const tag = tagOf(element);
    const siblings = Array.from(element.parentNode?.children || element.parentElement?.children || []).filter(sibling => sibling.tagName === element.tagName);
    return siblings.length > 1 ? tag + ":nth-of-type(" + (siblings.indexOf(element) + 1) + ")" : tag;
  };
  const composedParent = (element) => element.parentElement || element.getRootNode?.()?.host || null;
  const visibleRolePeer = element => {
    if (window.getComputedStyle?.(element).visibility === "hidden") return false;
    for (let node = element; node; node = composedParent(node)) {
      // aria-hidden suppresses a role even if the element itself is rendered.
      if (node.getAttribute("aria-hidden") === "true" || window.getComputedStyle?.(node).display === "none") return false;
    }
    return true;
  };
  const scopeAnchors = element => {
    const tag = tagOf(element);
    const name = element.getAttribute("name");
    const label = element.getAttribute("aria-label");
    const landmark = /^(?:form|fieldset|section|dialog|article|aside|nav|main|table|tr|li|menu|ul|ol)$/.test(tag)
      || /^(?:dialog|region|group|row|listitem|menu|list|form)$/.test(attr(element, "role"));
    const labelRef = landmark && element.getAttribute("aria-labelledby");
    const refs = labelRef && referencedLabels(element);
    return [...testSelectors(element).map(item => item.css), stableId(element),
      ["form", "fieldset"].includes(tag) && name?.length <= 160 && name && tag + attributeSelector("name", name),
      landmark && safeIdentityText(label) && tag + attributeSelector("aria-label", label),
      refs?.length && labelRef.length <= 160 && refs.every(stableId) && tag + attributeSelector("aria-labelledby", labelRef)].filter(Boolean);
  };
  const exactTextSelector = (element, name) => {
    const tag = tagOf(element);
    const exact = ":text-is(" + JSON.stringify(name) + ")";
    return Array.from(element.childNodes).some(node => node.nodeType === Node.TEXT_NODE && clean(node.textContent) === name)
      ? tag + exact : tag + ":has(" + exact + ")";
  };
  const collectionKey = (item, target, roots) => {
    const tag = tagOf(item);
    if (!["tr", "li"].includes(tag) || item.closest("form,thead,[data-private],[data-sensitive],[contenteditable]")) return "";
    const children = Array.from(item.children);
    const keyNodes = tag === "tr"
      ? children.filter(child => child.matches("th:not([scope=col]):not([scope=colgroup])")).concat(children[0]?.matches("td") ? [children[0]] : [])
      : children.filter(child => child.matches("h1,h2,h3,h4,h5,h6,strong,b,span,[role=heading]"));
    const sensitive = "input,select,textarea,button,[role=button],[data-private],[data-sensitive],[contenteditable]";
    const peers = keyNodes.length ? find(tag, roots) : [];
    for (const key of keyNodes.slice(0, 4)) {
      if (key.contains(target) || key.matches(sensitive) || key.querySelector(sensitive) || !visibleRolePeer(key)) continue;
      const value = clean(key.innerText);
      if (value !== clean(key.textContent) || !safeIdentityText(value)
        || /^(?:actions?|details|edit|item|name|none|n\\/a|status|active|pending|untitled)$/i.test(value)
        || /password|credential|secret|(?:access|auth)[- ]token|api[- ]?key|one[- ]time code/i.test(value)) continue;
      const duplicate = peers.some(peer => peer !== item && Array.from(peer.children).some(child => child.tagName === key.tagName
        && clean(child.textContent) === value));
      if (!duplicate) return tag + ":has(> " + exactTextSelector(key, value) + ")";
    }
    return "";
  };
  const scopedCandidateGroups = (element, targetSelectors, weakSelectors, name, roots) => {
    const path = [positionSelector(element)];
    const contracts = [];
    const descriptive = [];
    const fallback = [];
    let collection = "";
    const tag = tagOf(element);
    let depth = 0;
    for (let parent = composedParent(element); parent; parent = composedParent(parent)) {
      // Ancestor contracts should describe a nearby component rather than the
      // application root. Keep an independent structural fallback for simple DOM.
      const anchors = depth++ < 10 && contracts.length < 2 ? scopeAnchors(parent) : [];
      let children;
      for (const anchor of anchors) {
        if (!identifies(anchor, parent, roots)) continue;
        children ||= queryRoots(parent);
        // Playwright CSS combinators pierce open roots. The browser's own
        // querySelectorAll needs an explicit list of those scopes.
        const contract = targetSelectors.find(selector => identifies(selector, element, children));
        if (contract) contracts.push(anchor + " " + contract);
        if (!descriptive.length) {
          const comparable = name && find(tag, children).filter(candidate => clean(candidate.textContent) === name);
          if (comparable?.length === 1 && comparable[0] === element) {
            descriptive.push(anchor + " " + exactTextSelector(element, name));
          }
          const weak = weakSelectors.find(selector => identifies(selector, element, children));
          if (weak) descriptive.push(anchor + " " + weak);
        }
        const relative = path.join(" > ");
        if (!fallback.length && (identifies(relative, element, children) || element.getRootNode?.()?.host)) fallback.push(anchor + " > " + relative);
        if (contracts.length >= 2) break;
      }
      if (!collection && !contracts.length && depth <= 10 && (name || targetSelectors.length) && ["tr", "li"].includes(tagOf(parent))) {
        const key = collectionKey(parent, element, roots);
        if (key) {
          children ||= queryRoots(parent);
          const selector = targetSelectors.find(candidate => identifies(candidate, element, children));
          const comparable = name && find(tag, children).filter(candidate => clean(candidate.textContent) === name);
          if (selector || (comparable?.length === 1 && comparable[0] === element)) {
            collection = key + " " + (selector || exactTextSelector(element, name));
          }
        }
      }
      path.unshift(positionSelector(parent));
    }
    const structural = path.join(" > ");
    if (identifies(structural, element, roots) || element.getRootNode?.()?.host) fallback.push(structural);
    return { contracts, descriptive, collection, fallback };
  };
  const scopedSelectors = (element, targetSelectors, roots = queryRoots(document)) => {
    const { contracts, fallback } = scopedCandidateGroups(element, targetSelectors, [], "", roots);
    return contracts[0] || fallback[0] || "";
  };
  const scopedSemanticSelectors = (element, roots) => {
    const role = roleFor(element);
    const name = role && roleName(element);
    const label = labelText(element);
    if (!name && !label) return [];
    const selectors = [];
    let depth = 0;
    for (let parent = composedParent(element); parent && depth++ < 10; parent = composedParent(parent)) {
      if (["html", "body"].includes(tagOf(parent))) break;
      const [anchor, alternative] = scopeAnchors(parent).filter(selector => identifies(selector, parent, roots));
      if (!anchor) continue;
      const peers = find(controls, queryRoots(parent));
      const matchesRole = peer => roleFor(peer) === role && roleName(peer) === name && visibleRolePeer(peer);
      const roleSelector = name && name.length <= 120 && matchesRole(element) && !peers.some(peer => peer !== element && matchesRole(peer))
        ? "getByRole(" + JSON.stringify(role) + ", { name: " + JSON.stringify(name) + ", exact: true })" : null;
      const labelSelector = label && label.length <= 120 && !peers.some(peer => peer !== element && labelText(peer) === label)
        ? "getByLabel(" + JSON.stringify(label) + ", { exact: true })" : null;
      const descendant = roleSelector || labelSelector;
      if (!descendant) continue;
      const scoped = (owner, selector) => "locator(" + JSON.stringify(owner) + ")." + selector;
      selectors.push(scoped(anchor, descendant));
      if (alternative) selectors.push(scoped(alternative, descendant));
      if (roleSelector && labelSelector) selectors.push(scoped(anchor, labelSelector));
      if (selectors.length >= 3) break;
    }
    return selectors.slice(0, 3);
  };
  const collectLocatorCandidates = (element, includeAmbiguous = false) => {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return [];
    const roots = queryRoots(document);
    const contracts = testSelectors(element);
    const tag = tagOf(element);
    const forms = formSelectors(element);
    const candidates = [];
    const exact = (method, value) => method + "(" + JSON.stringify(value) + ", { exact: true })";
    const count = selector => {
      try { const matches = find(selector, roots); return matches.includes(element) ? matches.length : 0; }
      catch { return 0; }
    };
    const add = (locator, strategy, confidenceScore, stabilitySignals, matchCount, warning = null) => {
      if (!locator || locator.length > 1000 || (!includeAmbiguous && matchCount !== 1) || candidates.some(item => item.locator === locator)) return;
      candidates.push({ locator, strategy, confidenceScore, stabilitySignals, matchCount, warning,
        recommended: matchCount === 1 && confidenceScore >= 0.9 && !warning });
    };
    const id = stableId(element);
    add(id && tag + id, "stable id", 1, ["stable id", "element tag"], id && (typeof document.querySelectorAll !== "function" ? 1 : count(tag + id)));
    for (const candidate of contracts) add(candidate.source, candidate.attribute, 0.99, ["explicit test contract", candidate.attribute], count(candidate.css));
    const addFormAttribute = candidate => add(candidate.css, candidate.attribute + " attribute", candidate.attribute === "name" ? 0.98 : candidate.attribute === "autocomplete" ? 0.88 : 0.84,
      ["semantic form attribute", candidate.attribute], count(candidate.css));
    forms.filter(candidate => candidate.attribute === "name").forEach(addFormAttribute);

    const peers = typeof document.querySelectorAll === "function" ? find(controls, roots) : [element];
    const role = roleFor(element);
    const accessibleName = role && roleName(element);
    if (accessibleName && accessibleName.length <= 120) {
      const matching = peers.filter(candidate => roleFor(candidate) === role && roleName(candidate) === accessibleName && visibleRolePeer(candidate));
      add("getByRole(" + JSON.stringify(role) + ", { name: " + JSON.stringify(accessibleName) + ", exact: true })",
        "playwright role + name", 0.97, ["user-facing role", "accessible name"], matching.includes(element) ? matching.length : Number(!matching.length && !includeAmbiguous));
    }
    const label = labelText(element);
    if (label && label.length <= 120) add(exact("getByLabel", label), "playwright label", 0.95,
      ["form label", "user-facing"], peers.filter(candidate => labelText(candidate) === label).length);
    const placeholder = element.getAttribute("placeholder");
    const placeholderSelector = safeIdentityText(placeholder) && attributeSelector("placeholder", placeholder);
    const aria = element.getAttribute("aria-label");
    const ariaSelector = safeIdentityText(aria) && tag + attributeSelector("aria-label", aria);
    const alt = element.getAttribute("alt");
    const title = element.getAttribute("title");
    const description = element.getAttribute("aria-description");
    const descriptionSelector = safeIdentityText(description) && tag + attributeSelector("aria-description", description);
    const href = tag === "a" && element.getAttribute("href");
    const linkSelector = href && /^\\/[a-z][a-z-]*(?:\\/[a-z][a-z-]*)*\\/?$/i.test(href) && tag + attributeSelector("href", href);
    const text = /^(?:body|html|input|textarea|select|option)$/.test(tag) || element.isContentEditable
      || element.closest?.("[data-private],[data-sensitive],[contenteditable]:not([contenteditable=false])") ? "" : clean(element.textContent);
    const name = safeIdentityText(text) ? text : "";
    const strongScope = [id && tag + id, ...contracts.map(item => item.css), ...forms.filter(item => item.attribute === "name").map(item => item.css),
      ariaSelector, placeholderSelector, linkSelector].filter(Boolean);
    const weakScope = [...forms.filter(item => item.attribute !== "name").map(item => item.css), descriptionSelector].filter(Boolean);
    // A lone type can be present on another form later. Prefer a stable form
    // or component ancestor and an identifying relationship before a type.
    const scoped = scopedCandidateGroups(element, strongScope, weakScope, name, roots);
    for (const selector of scoped.contracts) add(selector, "scoped CSS", 0.94, ["unique ancestor", "target selector"], 1);
    for (const selector of scopedSemanticSelectors(element, roots)) add(selector,
      selector.includes(".getByRole(") ? "scoped Playwright role + name" : "scoped Playwright label", 0.92, ["unique ancestor", "exact accessible target"], 1);
    if (placeholderSelector) add(exact("getByPlaceholder", placeholder), "playwright placeholder", 0.91, ["user-facing placeholder"], count(placeholderSelector));
    if (ariaSelector) add(ariaSelector, "aria-label", 0.9, ["accessible name"], count(ariaSelector));
    for (const selector of scoped.descriptive) add(selector, "scoped CSS", 0.89, ["unique ancestor", "target attribute or text"], 1);
    if (safeIdentityText(alt)) add(exact("getByAltText", alt), "playwright alt text", 0.89, ["image alternative text"], count(attributeSelector("alt", alt)));
    if (safeIdentityText(title)) add(exact("getByTitle", title), "playwright title", 0.87, ["user-facing title"], count(attributeSelector("title", title)));
    if (linkSelector) add(linkSelector, "link path", 0.86, ["static route"], count(linkSelector));
    if (scoped.collection) add(scoped.collection, "record-scoped CSS", 0.86, ["named record", "target selector"], 1);
    if (descriptionSelector) add(descriptionSelector, "aria-description", 0.85, ["accessible description"], count(descriptionSelector));
    forms.filter(candidate => candidate.attribute !== "name").forEach(addFormAttribute);
    if (name) add(exact("getByText", name), "playwright text", 0.72, ["user-facing text"], find(tag, roots).filter(candidate => clean(candidate.textContent) === name).length,
      "Visible copy can change with content or localization.");
    const paths = captureStructuralDomPaths(element, cssEscape, scopeAnchors, (selector, node) => identifies(selector, node, roots), stableId);
    for (const { locator, strategy, stabilitySignals, warning } of paths) add(locator, strategy,
      ({ "optimized CSS": 0.66, "relative XPath": 0.59, "full CSS path": 0.55, "full XPath": 0.5 })[strategy], stabilitySignals, 1, warning);
    for (const selector of scoped.fallback) add(selector, "css", 0.53, ["DOM fallback"], 1, "Structural selectors are a last-resort fallback.");
    if (includeAmbiguous && !id) {
      const dynamicId = element.getAttribute("id");
      const dynamicSelector = dynamicId && dynamicId.length <= 160 && "#" + cssEscape(dynamicId);
      if (dynamicSelector) add(dynamicSelector, "dynamic id", 0.42, ["unique in current DOM"], count(dynamicSelector), "ID appears generated and may change between builds.");
    }
    return candidates.sort((left, right) => Number(right.matchCount === 1) - Number(left.matchCount === 1) || right.confidenceScore - left.confidenceScore);
  };
  const locatorFor = element => collectLocatorCandidates(element)[0]?.locator || null;
  const frameOwnerCandidates = (element) => {
    const tag = tagOf(element);
    if (!["iframe", "frame"].includes(tag)) return [];
    const attrs = ["name", "title"].map(key => ({ key, value: element.getAttribute(key) }));
    const src = element.getAttribute("src");
    if (src && !/[?#]/.test(src) && !/^(?:about:|data:|blob:|javascript:)/i.test(src)) attrs.push({ key: "src", value: src });
    const candidates = [...testSelectors(element).map(candidate => tag + candidate.css), stableId(element),
      ...attrs.filter(({ value }) => value && value.length <= 160).map(({ key, value }) => tag + attributeSelector(key, value))].filter(Boolean);
    // Scope repeated owner attributes under a unique ancestor. A positional
    // fallback may change when another application frame is inserted.
    const scoped = scopedSelectors(element, candidates);
    if (scoped && !scoped.includes(":nth-of-type(") && !scoped.startsWith("html") && scoped.includes(" ")) candidates.push(scoped);
    return candidates;
  };
`;
