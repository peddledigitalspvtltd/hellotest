const db = require("../src/db");
const policy = require("../../shared/catalogNamePolicy.json");
const invalidCharacters = new RegExp(policy.invalidCharacters, "u");

function validatedName(value, label, code) {
  const name = typeof value === "string" ? value.trim() : "";
  const message = !name ? `${label} is required.`
    : [...name].length > policy.maximumLength ? `${label} must be ${policy.maximumLength} characters or fewer.`
    : invalidCharacters.test(name) ? `${label} cannot contain line breaks or other control characters.` : "";
  if (message) throw Object.assign(new Error(message), { code, statusCode: 400 });
  return name;
}

async function assertUniqueProjectName(ownerId, name, id = null) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext(?), hashtext(?))", ["hellotest.project-name", ownerId]);
  const conflict = await db.prepare(`SELECT id FROM projects WHERE created_by = ?
    AND LOWER(BTRIM(name)) = LOWER(?) AND id IS DISTINCT FROM ? LIMIT 1`).get(ownerId, name, id);
  if (conflict) throw Object.assign(new Error("A project with this name already exists for this owner."), {
    code: "PROJECT_NAME_INVALID", statusCode: 409
  });
}

async function assertUniqueApplicationName(projectId, name, id = null) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext(?), hashtext(?))", ["hellotest.application-name", projectId]);
  const conflict = await db.prepare(`SELECT id FROM app_types WHERE project_id = ?
    AND LOWER(BTRIM(name)) = LOWER(?) AND id IS DISTINCT FROM ? LIMIT 1`).get(projectId, name, id);
  if (conflict) throw Object.assign(new Error("An application with this name already exists in this project."), {
    code: "APPLICATION_NAME_INVALID", statusCode: 409
  });
}

module.exports = { validatedName, assertUniqueProjectName, assertUniqueApplicationName };
