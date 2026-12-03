const { readImportRowNumbers } = require("@hellotest/platform/backend/src/utils/importRowNumbers");
const normalizeText = value => typeof value === "string" ? value.trim() || null : null;
const normalizeComparableText = value => String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
const normalizeTextList = values => [...new Set(values.map(normalizeText).filter(Boolean))];

const splitImportSequence = (value) => {
  if (value === undefined || value === null) {
    return [];
  }

  return String(value)
    .split(/\r?\n|\|/)
    .map((item) => item.trim());
};

const buildNameLookup = (items = [], field) => items.reduce((lookup, item) => {
  for (const value of [item?.[field], item?.id, item?.display_id, item?.email]) {
    const key = normalizeComparableText(value);
    if (!key) continue;
    lookup[key] = lookup[key] || [];
    if (!lookup[key].some(row => row.id === item.id)) lookup[key].push(item);
  }
  return lookup;
}, Object.create(null));

const resolveNamedRows = (lookup, values = [], entityLabel) => {
  const resolved = [];

  for (const value of normalizeTextList(values)) {
    const matches = lookup[normalizeComparableText(value)] || [];

    if (!matches.length) {
      throw new Error(`${entityLabel} not found: ${value}`);
    }

    if (matches.length > 1) {
      throw new Error(`Multiple ${entityLabel.toLowerCase()} records match "${value}". Rename duplicates before importing.`);
    }

    resolved.push(matches[0]);
  }

  return resolved;
};

const resolveOrCreateImportSuites = async ({ lookup, values = [], createSuite }) => {
  const resolved = [];

  for (const value of normalizeTextList(values)) {
    const key = normalizeComparableText(value);
    const matches = lookup[key] || [];

    if (matches.length > 1) {
      throw new Error(`Multiple test suite records match "${value}". Rename duplicates before importing.`);
    }

    if (!matches.length) {
      const createdSuite = await createSuite(value);
      lookup[key] = createdSuite ? [createdSuite] : [];
      if (!createdSuite) {
        throw new Error(`Unable to create test suite: ${value}`);
      }
    }

    resolved.push(lookup[key][0]);
  }

  return resolved;
};

const resolveImportRow = async (row, lookups, { rowSuiteLookup, rowSharedLookup, createSuite, createGroup, buildSteps }) => {
  const linkedStories = resolveNamedRows(lookups.requirementLookup, [
    ...splitImportSequence(row.requirements || row.requirement), ...(Array.isArray(row.requirement_ids) ? row.requirement_ids : []),
    row.requirement_id || row.requirementId
  ], "Story").map(item => item.id);
  const moduleRefs = normalizeTextList(splitImportSequence(row.modules || row.module || row.module_id));
  if (moduleRefs.length > 1) throw new Error("Only one primary Module can be imported; additional module membership comes from linked Stories");
  const linkedModules = resolveNamedRows(lookups.moduleLookup, moduleRefs, "Module");
  const dataSets = resolveNamedRows(lookups.dataSetLookup, [
    ...splitImportSequence(row.test_data_references), ...(Array.isArray(row.test_data_set_ids) ? row.test_data_set_ids : [])
  ], "Test Data Set").map(item => item.id);
  const author = resolveNamedRows(lookups.userLookup, [row.author || row.author_id], "Author")[0];
  const reviewer = resolveNamedRows(lookups.userLookup, [row.reviewer || row.reviewer_id], "Reviewer")[0];
  const explicitSuites = resolveNamedRows(rowSuiteLookup, Array.isArray(row.suite_ids) ? row.suite_ids : [], "Test Suite");
  const namedSuites = await resolveOrCreateImportSuites({ lookup: rowSuiteLookup, values: splitImportSequence(row.suites || row.suite), createSuite });
  const resolvedSuites = [...new Map([...explicitSuites, ...namedSuites].map(item => [item.id, item])).values()];
  for (const definition of row.shared_groups || []) {
    const name = normalizeText(definition.name);
    if (!name) throw new Error("Each Shared Step Group definition needs a name");
    const existing = rowSharedLookup[normalizeComparableText(definition.id || name)] || rowSharedLookup[normalizeComparableText(name)] || [];
    if (existing.length > 1) throw new Error(`Multiple Shared Step Groups match "${name}"; use an ID`);
    let group = existing[0];
    if (!group) {
      if (!Array.isArray(definition.steps) || !definition.steps.length) throw new Error(`Shared Step Group "${name}" needs steps before it can be created`);
      group = await createGroup(definition, name);
    }
    for (const ref of [definition.id, name, group.id]) if (ref) rowSharedLookup[normalizeComparableText(ref)] = [group];
  }
  const importedSteps = buildSteps(row, { sharedGroupLookup: rowSharedLookup }).map(step => ({ ...step }));
  for (const step of importedSteps) {
    if (step.group_kind !== "reusable") continue;
    const shared = resolveNamedRows(rowSharedLookup, [step.reusable_group_id || step.group_name], "Shared Step Group")[0];
    if (!shared) throw new Error("Shared steps require a Shared Step Group name or ID");
    step.reusable_group_id = shared.id;
    step.group_name = shared.name;
  }
  return { linkedStories, linkedModules, dataSets, author, reviewer, resolvedSuites, importedSteps };
};

module.exports = { splitImportSequence, buildNameLookup, resolveImportRow, readImportRowNumbers };
