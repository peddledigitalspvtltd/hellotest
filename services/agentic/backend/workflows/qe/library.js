'use strict';
/**
 * Existing Test Cases of the application, as bounded evidence for rule discovery and reuse.
 *
 * The legacy stage 5 inspected a test repository for features and payloads. In HelloTest the equivalent evidence is the
 * Library: Test Cases already linked to the Story, and other cases of the same application that look related. Each case is
 * reduced to its identity, status, a short description, its first steps and the names (never values) of its parameters.
 */
const db = require('@hellotest/platform/backend/src/db');

const LIMITS = Object.freeze({ linked: 30, related: 15, steps: 6, scan: 300 });
const tokens = value => new Set((String(value || '').toLowerCase().match(/[a-z][a-z0-9]{3,}/g) || []).filter(word => !['with', 'that', 'this', 'from', 'should', 'when', 'then', 'user', 'story', 'case'].includes(word)));
const brief = (value, limit) => String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit);

async function loadLibraryCases({ projectId, appTypeId, story }) {
  const linked = await db.prepare(`
    SELECT tc.id, tc.display_id, tc.title, tc.status, tc.description, tc.automated, tc.parameter_values
    FROM requirement_test_cases rtc
    JOIN test_cases tc ON tc.id = rtc.test_case_id
    JOIN app_types a ON a.id = tc.app_type_id
    WHERE rtc.requirement_id = ? AND a.project_id = ?
    ORDER BY tc.updated_at DESC NULLS LAST LIMIT ${LIMITS.linked}`).all(story.id, projectId);
  const candidates = appTypeId ? await db.prepare(`
    SELECT tc.id, tc.display_id, tc.title, tc.status, tc.description, tc.automated, tc.parameter_values
    FROM test_cases tc JOIN app_types a ON a.id = tc.app_type_id
    WHERE tc.app_type_id = ? AND a.project_id = ?
    ORDER BY tc.updated_at DESC NULLS LAST LIMIT ${LIMITS.scan}`).all(appTypeId, projectId) : [];
  const words = tokens([story.title, story.description, ...(story.acceptance_criteria || [])].join(' '));
  const linkedIds = new Set(linked.map(item => item.id));
  const related = candidates.filter(item => !linkedIds.has(item.id))
    .map(item => ({ item, score: [...tokens(`${item.title} ${item.description}`)].filter(word => words.has(word)).length }))
    .filter(entry => entry.score >= 2).sort((a, b) => b.score - a.score).slice(0, LIMITS.related).map(entry => entry.item);
  const rows = [...linked.map(item => ({ ...item, relation: 'linked_to_story' })), ...related.map(item => ({ ...item, relation: 'related_in_application' }))];
  if (!rows.length) return [];
  const steps = await db.prepare(`SELECT test_case_id, step_order, action, expected_result FROM test_steps WHERE test_case_id = ANY(?) ORDER BY test_case_id, step_order`)
    .all(rows.map(item => item.id)).catch(() => []);
  const byCase = new Map();
  for (const step of steps) {
    if (!byCase.has(step.test_case_id)) byCase.set(step.test_case_id, []);
    if (byCase.get(step.test_case_id).length < LIMITS.steps) byCase.get(step.test_case_id).push({ action: brief(step.action, 160), expected_result: brief(step.expected_result, 160) });
  }
  return rows.map(item => {
    let parameters = item.parameter_values;
    if (typeof parameters === 'string') { try { parameters = JSON.parse(parameters); } catch { parameters = {}; } }
    return { id: item.id, display_id: item.display_id || null, title: brief(item.title, 200), status: item.status || null, relation: item.relation,
      automated: item.automated === 'yes', description: brief(item.description, 240), steps: byCase.get(item.id) || [],
      parameter_names: Object.keys(parameters && typeof parameters === 'object' ? parameters : {}).slice(0, 20) };
  });
}

module.exports = { loadLibraryCases, LIMITS };
