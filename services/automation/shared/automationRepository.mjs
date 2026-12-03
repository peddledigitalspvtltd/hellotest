/** Pure repository projection shared by authoring and export; it never loads a compiler. */
export function buildAutomationRepositoryFields(objectRepository) {
    return objectRepository.filter((entry) => !entry.metadata?.merged_into_entry_id && Boolean(entry.locator) && entry.locator !== "__screen__" && entry.locator_intent !== "__screen__" && entry.metadata?.record_kind !== "screen" && entry.metadata?.object_name !== "__screen__")
        .map((entry) => {
        const metadata = entry.metadata || {};
        const screenName = String(metadata.screen_name || entry.page_key || "Screen").trim();
        const rawName = String(metadata.object_name || entry.locator_intent || entry.locator || "Field").trim();
        const objectName = rawName.startsWith(`${screenName}.`) ? rawName.slice(screenName.length + 1) || rawName : rawName;
        const aliases = [...new Set((Array.isArray(metadata.reference_aliases) ? metadata.reference_aliases : []).filter((alias) => typeof alias === "string").map(alias => alias.trim()).filter(Boolean))];
        const pageUrl = String(metadata.page_url || metadata.url_pattern || entry.page_url || entry.page_key || "");
        const recordedFallbacks = [...new Set((Array.isArray(metadata.fallback_locators) ? metadata.fallback_locators : [])
            .filter(item => item?.recorded === true && typeof item.locator === 'string' && item.locator.trim().length <= 4000)
            .map(item => item.locator.trim()).filter(locator => locator && locator !== entry.locator))].slice(0, 3);
        return { id: entry.id, reference: `${screenName}.${objectName}`, aliases, locator: entry.locator, screenName, objectName, htmlTag: String(metadata.object_role || entry.locator_kind || "locator"), pageUrl,
            ...(recordedFallbacks.length ? { recordedFallbacks } : {}),
            ...(metadata.repository_page_scope === 'popup' ? { popupScope: popupScope(entry.page_url || pageUrl, metadata.observed_route_sha256) } : {}) };
    });
}

function popupScope(address, observedHash) {
    let route;
    try {
        const url = new URL(address);
        if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) route = url.origin + url.pathname;
    } catch { /* Unresolved verified scope needs review. */ }
    return route ? { route, ...(/^[a-f0-9]{64}$/.test(observedHash || '') ? { routeHash: observedHash } : {}) } : null;
}

export function preparePlaywrightRepository(repository = []) {
    const fields = buildAutomationRepositoryFields(repository);
    const objects = {};
    const repositoryIssues = {};
    const repositoryPageScopes = {};
    const repositoryRecordedFallbacks = {};
    const canonical = new Map();
    const historical = new Map();
    const add = (catalog, key, reference, field) => {
        const entry = catalog.get(key) || { reference, candidates: new Map() };
        entry.candidates.set(JSON.stringify([field.locator, field.popupScope, Object.hasOwn(field, 'popupScope'), field.recordedFallbacks]), field);
        catalog.set(key, entry);
    };
    fields.forEach(field => {
        add(canonical, field.reference.toLowerCase(), field.reference, field);
        field.aliases.forEach(alias => add(historical, alias.toLowerCase(), alias.toLowerCase(), field));
    });
    const project = ({ reference, candidates }, key, ambiguous) => {
        if (candidates.size !== 1) { repositoryIssues[key] = ambiguous; return; }
        const field = candidates.values().next().value;
        if (field.popupScope === null) { repositoryIssues[key] = `Repository reference ${reference} needs a verified popup route.`; return; }
        objects[reference] = field.locator;
        if (field.popupScope) repositoryPageScopes[key] = field.popupScope;
        if (field.recordedFallbacks) repositoryRecordedFallbacks[key] = field.recordedFallbacks;
    };
    canonical.forEach((entry, key) => project(entry, key, `Ambiguous repository reference ${entry.reference}. Save a unique canonical locator before exporting.`));
    historical.forEach((entry, alias) => {
        if (!canonical.has(alias)) project(entry, alias, `Ambiguous historical repository reference ${alias}. Use its unique canonical Screen.Field reference.`);
    });
    return { objects, repositoryIssues, repositoryPageScopes, repositoryRecordedFallbacks };
}
