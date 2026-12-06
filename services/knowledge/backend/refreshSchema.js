// Additive schema owned by Knowledge Repo; applied by the deployment migration.
module.exports = [
  `CREATE TABLE IF NOT EXISTS ai_knowledge_refresh (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  interval_ms INTEGER NOT NULL DEFAULT 300000 CHECK(interval_ms BETWEEN 5000 AND 86400000),
  requested BOOLEAN NOT NULL DEFAULT FALSE,
  cursor TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'idle',
  next_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_started_at TIMESTAMPTZ, last_completed_at TIMESTAMPTZ,
  last_result JSONB NOT NULL DEFAULT '{}'::jsonb, last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE INDEX IF NOT EXISTS idx_ai_knowledge_refresh_due ON ai_knowledge_refresh(next_at) WHERE enabled OR requested`,
  // Automatic context refresh: every project is swept every 30 minutes unless a manager pauses it or picks another
  // interval. The defaults change here; rows created earlier (all disabled, none having run since the worker task was
  // dropped) are brought onto the schedule exactly once, keeping any interval a manager chose on purpose.
  `CREATE TABLE IF NOT EXISTS knowledge_schema_migrations (
    id TEXT PRIMARY KEY, description TEXT NOT NULL DEFAULT '', applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `ALTER TABLE ai_knowledge_refresh ALTER COLUMN enabled SET DEFAULT TRUE`,
  `ALTER TABLE ai_knowledge_refresh ALTER COLUMN interval_ms SET DEFAULT 1800000`,
  `DO $migration$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM knowledge_schema_migrations WHERE id = 'knowledge-refresh-automatic-v1') THEN
      UPDATE ai_knowledge_refresh SET enabled = TRUE, next_at = CURRENT_TIMESTAMP,
        interval_ms = CASE WHEN interval_ms = 300000 THEN 1800000 ELSE interval_ms END, updated_at = CURRENT_TIMESTAMP;
      INSERT INTO ai_knowledge_refresh(project_id, enabled, interval_ms, next_at)
        SELECT projects.id, TRUE, 1800000, CURRENT_TIMESTAMP FROM projects ON CONFLICT (project_id) DO NOTHING;
      INSERT INTO knowledge_schema_migrations(id, description)
        VALUES ('knowledge-refresh-automatic-v1', 'Automatic 30 minute context refresh for every project') ON CONFLICT (id) DO NOTHING;
    END IF;
  END
  $migration$`,
  // A sweep every few seconds on a small project is churn, not freshness: intervals below a minute move to the 30 minute default once.
  `DO $migration$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM knowledge_schema_migrations WHERE id = 'knowledge-refresh-minimum-interval-v1') THEN
      UPDATE ai_knowledge_refresh SET interval_ms = 1800000, next_at = LEAST(next_at, CURRENT_TIMESTAMP + INTERVAL '30 minutes'), updated_at = CURRENT_TIMESTAMP WHERE interval_ms < 60000;
      INSERT INTO knowledge_schema_migrations(id, description)
        VALUES ('knowledge-refresh-minimum-interval-v1', 'Refresh interval floor of one minute') ON CONFLICT (id) DO NOTHING;
    END IF;
  END
  $migration$`,
];
