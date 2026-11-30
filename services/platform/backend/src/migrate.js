// Explicit deployment job. API profiles can start in verify mode without
// importing any capability's schema implementation or running DDL.
const fs = require("node:fs");
const path = require("node:path");
const db = require("./db");
const obsDb = require("./obsDb");
const { verifySchema } = require("./db/schemaReadiness");
const { sanitizeInternalErrorText } = require("./utils/serviceErrors");

async function runPhase(phase, run) {
  try {
    await run();
  } catch (error) {
    const code = /^[A-Z0-9_]{1,64}$/.test(error?.code) ? ` (${error.code})` : "";
    const message = sanitizeInternalErrorText(error?.message).split(/\r?\n/, 1)[0].slice(0, 500);
    const failure = new Error(`${phase}${code}: ${message || "Database operation failed."}`, { cause: error });
    if (code) failure.code = error.code;
    throw failure;
  }
}

async function migrate() {
  await runPhase("Base schema migration", db.transaction(async () => {
    await db.query("SET LOCAL lock_timeout = '60s'");
    await db.query("SELECT pg_advisory_xact_lock(hashtext(?))", ["hellotest:base-schema:v1"]);
    const existing = await db.prepare("SELECT to_regclass('public.users') AS name").get();
    if (!existing?.name) await db.query(fs.readFileSync(path.resolve(__dirname, "../instance-setup-data/schema-setup/schema.sql"), "utf8"));
  }));
  await runPhase("Main schema migration", () => require("./db/bootstrap").ensureRuntimeSchema());
  await runPhase("Observability schema migration", () => require("./obsDb/bootstrap").ensureRuntimeSchema());
  await verify();
}

async function verify() {
  await runPhase("Main schema verification", () => verifySchema(db, "main"));
  await runPhase("Observability schema verification", () => verifySchema(obsDb, "observability"));
}

async function runCli(args) {
  if (!args.length) {
    await migrate();
    console.log("Database migrations completed.");
  } else if (args.length === 1 && args[0] === "--verify") {
    await verify();
    console.log("Database schema verified.");
  } else {
    throw new Error("Usage: node src/migrate.js [--verify]");
  }
}

if (require.main === module) {
  runCli(process.argv.slice(2))
    .catch(error => { console.error("Database schema check failed:", error.message); process.exitCode = 1; })
    .finally(() => Promise.allSettled([db.close(), obsDb.close()]));
}
module.exports = { migrate, verify };
