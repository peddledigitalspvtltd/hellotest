const db = require("@hellotest/platform/backend/src/db");
const { randomUUID: uuid } = require("crypto");
const { buildVariablesForStorage, sanitizeVariablesForRead } = require("@hellotest/platform/backend/src/utils/contextVariables");
const { validateProjectAppTypeScope } = require("@hellotest/platform/backend/services/projectScope.service");

const hydrateEnvironment = (row) => ({
  ...row,
  variables: sanitizeVariablesForRead(row.variables)
});

const environmentName = value => {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw Object.assign(new Error("Test Environment name is required."), { statusCode: 400 });
  return name;
};

async function assertUniqueEnvironmentName(projectId, name, id = null) {
  // Serialize creates and renames without forcing destructive cleanup of legacy duplicates.
  await db.query("SELECT pg_advisory_xact_lock(hashtext(?), hashtext(?))", ["hellotest.test-environment-name", projectId]);
  const collision = await db.prepare(`SELECT id FROM test_environments
    WHERE project_id = ? AND LOWER(BTRIM(name)) = LOWER(?) AND id IS DISTINCT FROM ? LIMIT 1`).get(projectId, name, id);
  if (collision) throw Object.assign(new Error("A Test Environment with this name already exists in this project."), {
    code: "TEST_ENVIRONMENT_NAME_EXISTS", statusCode: 409
  });
}

exports.createTestEnvironment = async ({ project_id, app_type_id, name, description, base_url, browser, notes, variables }) => {
  if (!project_id) {
    throw new Error("Missing required fields");
  }

  const normalizedName = environmentName(name);
  await validateProjectAppTypeScope(project_id, app_type_id);

  const id = uuid();

  await db.transaction(async () => {
    await assertUniqueEnvironmentName(project_id, normalizedName);
    await db.prepare(`
      INSERT INTO test_environments (id, project_id, app_type_id, name, description, base_url, browser, notes, variables)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      project_id,
      app_type_id || null,
      normalizedName,
      description || null,
      base_url || null,
      browser || null,
      notes || null,
      buildVariablesForStorage(variables)
    );
  })();

  return { id };
};

exports.getTestEnvironments = async ({ project_id, app_type_id }) => {
  if (!project_id && !app_type_id) {
    const error = new Error("project_id or app_type_id is required when listing Test Environments");
    error.statusCode = 400;
    throw error;
  }

  let query = `
    SELECT *
    FROM test_environments
    WHERE 1 = 1
  `;
  const params = [];

  if (project_id) {
    query += ` AND project_id = ?`;
    params.push(project_id);
  }

  // Application-only callers must still scope shared (NULL application)
  // resources to the owning project; they are not workspace-global records.
  if (!project_id && app_type_id) {
    query += ` AND project_id = (SELECT project_id FROM app_types WHERE id = ?)`;
    params.push(app_type_id);
  }

  if (app_type_id) {
    query += ` AND (app_type_id = ? OR app_type_id IS NULL)`;
    params.push(app_type_id);
  }

  query += `
    ORDER BY
      CASE WHEN app_type_id IS NULL THEN 0 ELSE 1 END,
      name ASC,
      created_at DESC
  `;

  const rows = await db.prepare(query).all(...params);
  return rows.map(hydrateEnvironment);
};

exports.getTestEnvironment = async (id) => {
  const environment = await db.prepare(`
    SELECT *
    FROM test_environments
    WHERE id = ?
  `).get(id);

  if (!environment) {
    throw new Error("Test environment not found");
  }

  return hydrateEnvironment(environment);
};

exports.updateTestEnvironment = (id, data) => db.transaction(async () => {
  const existing = await db.prepare(`
    SELECT *
    FROM test_environments
    WHERE id = ? FOR UPDATE
  `).get(id);

  if (!existing) {
    throw new Error("Test environment not found");
  }

  const projectId = data.project_id ?? existing.project_id;
  const appTypeId = data.app_type_id === undefined ? existing.app_type_id : data.app_type_id || null;
  const name = data.name === undefined ? existing.name : environmentName(data.name);

  await validateProjectAppTypeScope(projectId, appTypeId);
  if (projectId !== existing.project_id || name !== existing.name) await assertUniqueEnvironmentName(projectId, name, id);

  await db.prepare(`
    UPDATE test_environments
    SET
      project_id = ?,
      app_type_id = ?,
      name = ?,
      description = ?,
      base_url = ?,
      browser = ?,
      notes = ?,
      variables = ?
    WHERE id = ?
  `).run(
    projectId,
    appTypeId,
    name,
    data.description !== undefined ? data.description || null : existing.description,
    data.base_url !== undefined ? data.base_url || null : existing.base_url,
    data.browser !== undefined ? data.browser || null : existing.browser,
    data.notes !== undefined ? data.notes || null : existing.notes,
    data.variables !== undefined ? buildVariablesForStorage(data.variables, existing.variables) : existing.variables,
    id
  );

  return { updated: true };
})();

exports.deleteTestEnvironment = async (id) => {
  const deleted = await db.prepare(`
    DELETE FROM test_environments
    WHERE id = ?
    RETURNING id
  `).get(id);

  if (!deleted) {
    throw new Error("Test environment not found");
  }

  return { deleted: true };
};
