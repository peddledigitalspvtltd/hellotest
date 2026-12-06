'use strict';
/**
 * Story intake and INVEST analysis (legacy QE stage 1).
 *
 * The model reads the story and proposes normalised acceptance criteria, API hints, ambiguities and a score with a
 * one-sentence rationale for each INVEST dimension. Everything that can be computed is computed here: the weighted overall,
 * the pass threshold, the score bands and the ceilings the legacy rubric implies (a vague acceptance criterion caps
 * Testable, a long list caps Small, open warnings cap Estimable). A model that scores above its evidence is clamped and the
 * adjustment is recorded, so a report never shows a number the rubric does not allow.
 */
const DIMENSIONS = Object.freeze([
  { id: 'I', name: 'Independent', weight: 0.15 },
  { id: 'N', name: 'Negotiable', weight: 0.15 },
  { id: 'V', name: 'Valuable', weight: 0.20 },
  { id: 'E', name: 'Estimable', weight: 0.20 },
  { id: 'S', name: 'Small', weight: 0.15 },
  { id: 'T', name: 'Testable', weight: 0.15 }
]);
const PASS_THRESHOLD = 75;
const SEVERITIES = Object.freeze(['INFO', 'WARNING', 'BLOCKING']);
const MAX_ACS = 40;

const invalid = message => Object.assign(new Error(message), { code: 'QE_INTAKE_INVALID', statusCode: 502, publicMessage: message });
const text = (value, limit) => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, limit) : '';
const verdict = score => score >= PASS_THRESHOLD ? 'PASS' : 'FAIL';
const cellClass = score => score >= 90 ? 'score-high' : score >= PASS_THRESHOLD ? 'score-mid' : 'score-low';
const badgeClass = score => score >= PASS_THRESHOLD ? 'pass' : 'fail';

/** The ceiling each dimension may reach given what the host can count. Returns {ceiling, reason} or null. */
function ceilings({ acs, ambiguities }) {
  const vague = acs.filter(item => item.testable === false).length;
  const warnings = ambiguities.filter(item => item.severity === 'WARNING' || item.severity === 'BLOCKING').length;
  const out = {};
  if (!acs.length) { out.T = { ceiling: 0, reason: 'The story has no acceptance criteria.' }; out.E = { ceiling: 10, reason: 'The story has no acceptance criteria.' }; }
  else if (vague >= 2) out.T = { ceiling: 40, reason: `${vague} acceptance criteria have no measurable outcome.` };
  else if (vague === 1) out.T = { ceiling: 75, reason: 'One acceptance criterion has no measurable outcome.' };
  if (acs.length >= 6) out.S = { ceiling: 50, reason: `${acs.length} acceptance criteria; the story may need splitting.` };
  else if (acs.length >= 4) out.S = { ceiling: 80, reason: `${acs.length} acceptance criteria.` };
  if (acs.length && warnings >= 3) out.E = { ceiling: 40, reason: `${warnings} open ambiguities; the team would need a spike.` };
  else if (acs.length && warnings >= 1) out.E = { ceiling: 75, reason: `${warnings} open ambiguit${warnings === 1 ? 'y' : 'ies'}.` };
  return out;
}

/** Validates the model output against the contract and returns the normalised, clamped assessment. */
function normalizeAssessment(value, { storyHasCriteria = true } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('The intake review must be one JSON object.');
  const rawAcs = Array.isArray(value.acceptance_criteria) ? value.acceptance_criteria : null;
  if (!rawAcs) throw invalid('acceptance_criteria must be an array.');
  if (rawAcs.length > MAX_ACS) throw invalid(`Report at most ${MAX_ACS} acceptance criteria.`);
  const acs = rawAcs.map((item, index) => {
    const statement = text(item?.text ?? item?.statement, 600);
    if (!statement) throw invalid(`Acceptance criterion ${index + 1} needs text.`);
    return { id: `AC${index + 1}`, text: statement, testable: item?.testable !== false, ...(text(item?.note, 300) ? { note: text(item.note, 300) } : {}) };
  });
  if (storyHasCriteria && !acs.length) throw invalid('The story has acceptance criteria; none were normalised.');
  const hints = value.api_hints && typeof value.api_hints === 'object' && !Array.isArray(value.api_hints) ? value.api_hints : {};
  const api_hints = Object.fromEntries(['endpoint', 'source_system', 'target_market', 'auth'].map(key => [key, text(hints[key], 200) || null]));
  const ambiguities = (Array.isArray(value.ambiguities) ? value.ambiguities : []).slice(0, 30).map((item, index) => {
    const severity = String(item?.severity || '').toUpperCase();
    if (!SEVERITIES.includes(severity)) throw invalid(`Ambiguity ${index + 1} needs a severity of INFO, WARNING or BLOCKING.`);
    const message = text(item?.message, 400);
    if (!message) throw invalid(`Ambiguity ${index + 1} needs a message.`);
    return { severity, message };
  });
  if (!acs.length) ambiguities.push({ severity: 'BLOCKING', message: 'Story has no acceptance criteria.' });
  const given = value.invest && typeof value.invest === 'object' ? value.invest : {};
  const limits = ceilings({ acs, ambiguities });
  const adjustments = [];
  const dimensions = DIMENSIONS.map(({ id, name, weight }) => {
    const row = given[id] ?? given[name] ?? given[name.toLowerCase()];
    const proposed = Number(row?.score);
    if (!Number.isFinite(proposed) || proposed < 0 || proposed > 100) throw invalid(`INVEST ${name} needs a score from 0 to 100.`);
    const rationale = text(row?.rationale, 400);
    if (!rationale) throw invalid(`INVEST ${name} needs a one-sentence rationale.`);
    let score = Math.round(proposed);
    const limit = limits[id];
    if (limit && score > limit.ceiling) { adjustments.push({ dimension: id, proposed: score, applied: limit.ceiling, reason: limit.reason }); score = limit.ceiling; }
    return { id, name, weight, score, verdict: verdict(score), rationale };
  });
  const overall = Math.round(dimensions.reduce((total, item) => total + item.score * item.weight, 0));
  const blocked = ambiguities.some(item => item.severity === 'BLOCKING');
  return { acceptance_criteria: acs, api_hints, ambiguities, invest: { dimensions, overall, verdict: verdict(overall), pass_threshold: PASS_THRESHOLD, adjustments },
    status: blocked ? 'blocked' : overall >= PASS_THRESHOLD ? 'passed' : 'needs_attention' };
}

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const row = story => {
  const byId = Object.fromEntries(story.dimensions.map(item => [item.id, item]));
  return `        <tr>
          <td class="story-id">${escape(story.display_id || story.story_id)}</td>
${DIMENSIONS.map(({ id }) => `          <td class="${cellClass(byId[id].score)}">${byId[id].score}</td>`).join('\n')}
          <td class="overall">${story.overall}</td>
        </tr>`;
};

const STYLE = `    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
           background: #f4f6f9; color: #1a1a2e; padding: 32px 24px; }
    h1   { font-size: 1.6rem; font-weight: 700; margin-bottom: 6px; }
    .meta { font-size: 0.85rem; color: #555; margin-bottom: 20px; }
    .badges { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 28px; }
    .badge  { border-radius: 999px; padding: 5px 14px; font-size: 0.78rem; font-weight: 600; border: 1.5px solid; }
    .badge.pass { background:#e6f4ea; color:#1e7e34; border-color:#1e7e34; }
    .badge.fail { background:#fff0e6; color:#c0392b; border-color:#c0392b; }
    .section-header { display:flex; align-items:center; gap:8px; cursor:pointer; font-weight:600; font-size:0.95rem; color:#333; margin-bottom:14px; user-select:none; }
    .section-header .arrow { transition: transform 0.2s; }
    .section-header.open .arrow { transform: rotate(90deg); }
    .heatmap-wrap { overflow-x:auto; margin-bottom:32px; }
    table { border-collapse: collapse; width:100%; min-width:680px; background:#fff; border-radius:10px; overflow:hidden; box-shadow:0 1px 4px rgba(0,0,0,.08); }
    th { background:#f0f2f5; font-size:0.75rem; font-weight:700; text-transform:uppercase; letter-spacing:.05em; padding:12px 16px; text-align:center; color:#555; }
    th.story-col { text-align:left; }
    td { padding:12px 16px; text-align:center; font-size:0.9rem; font-weight:600; border-top:1px solid #eee; }
    td.story-id { text-align:left; color:#3b5bdb; font-weight:700; font-size:0.88rem; }
    td.overall  { text-align:center; font-weight:800; font-size:1rem; color:#1a1a2e; }
    .score-high { background:#d4edda; color:#1e7e34; }
    .score-mid  { background:#fff3cd; color:#856404; }
    .score-low  { background:#fde8e8; color:#c0392b; }
    .cards { display:grid; grid-template-columns:repeat(auto-fill,minmax(280px,1fr)); gap:16px; margin-bottom:32px; }
    .card  { background:#fff; border-radius:10px; padding:18px 20px; box-shadow:0 1px 4px rgba(0,0,0,.08); border-left:5px solid; }
    .card.pass { border-color:#1e7e34; }
    .card.fail { border-color:#c0392b; }
    .card-title { font-size:0.8rem; font-weight:700; text-transform:uppercase; letter-spacing:.06em; margin-bottom:6px; color:#555; }
    .card-score { font-size:2rem; font-weight:800; line-height:1; margin-bottom:6px; }
    .card.pass .card-score { color:#1e7e34; }
    .card.fail .card-score { color:#c0392b; }
    .card-verdict { font-size:0.75rem; font-weight:700; text-transform:uppercase; letter-spacing:.06em; margin-bottom:10px; }
    .card-rationale { font-size:0.82rem; color:#555; line-height:1.5; }
    .overall-banner { border-radius:10px; padding:20px 24px; margin-bottom:32px; display:flex; align-items:center; gap:20px; box-shadow:0 1px 4px rgba(0,0,0,.08); }
    .overall-banner.pass { background:#e6f4ea; }
    .overall-banner.fail { background:#fde8e8; }
    .overall-score { font-size:3rem; font-weight:900; line-height:1; }
    .overall-banner.pass .overall-score { color:#1e7e34; }
    .overall-banner.fail .overall-score { color:#c0392b; }
    .overall-label { font-size:1.1rem; font-weight:700; }
    .note { font-size:0.78rem; color:#856404; background:#fff3cd; border-radius:8px; padding:8px 12px; margin:-18px 0 24px; }
    .story-block { margin-bottom:40px; }
    .story-block h2 { font-size:1.15rem; margin:0 0 12px; }
    footer { font-size:0.75rem; color:#aaa; margin-top:16px; }`;

const SCRIPT = `    function toggleSection(id) {
      const el = document.getElementById(id);
      const header = el.previousElementSibling;
      const hidden = el.style.display === 'none';
      el.style.display = hidden ? '' : 'none';
      header.classList.toggle('open', hidden);
    }`;

function card(item) {
  const klass = badgeClass(item.score);
  return `    <div class="card ${klass}">
      <div class="card-title">${item.id} — ${escape(item.name)}</div>
      <div class="card-score">${item.score}</div>
      <div class="card-verdict ${klass}">${item.verdict}</div>
      <div class="card-rationale">${escape(item.rationale)}</div>
    </div>`;
}

/**
 * One self-contained HTML document in the legacy layout: badge row, overall banner, story × dimension heatmap and the
 * dimension cards. One story renders exactly the legacy report; a Sprint adds one heatmap row per story and one block of
 * badges, banner and cards per story.
 *
 * @param stories [{story_id, display_id, title, dimensions, overall, verdict, adjustments}]
 */
function renderInvestReport({ stories, sprint = 'not specified', priority = 'not specified', generatedAt = new Date().toISOString().slice(0, 10), label = '' }) {
  if (!Array.isArray(stories) || !stories.length) throw new Error('At least one story is required for the INVEST report.');
  const single = stories.length === 1 ? stories[0] : null;
  const title = single ? `INVEST Dashboard — ${escape(single.display_id || single.story_id)}` : `INVEST Dashboard — ${escape(label || 'Sprint')}`;
  const meta = single
    ? `${escape(single.title)} &nbsp;|&nbsp; Sprint: ${escape(sprint)} &nbsp;|&nbsp; Priority: ${escape(priority)} &nbsp;|&nbsp; Generated: ${escape(generatedAt)}`
    : `${stories.length} stories &nbsp;|&nbsp; Sprint: ${escape(sprint)} &nbsp;|&nbsp; Generated: ${escape(generatedAt)}`;
  const badges = story => `  <div class="badges">
${story.dimensions.map(item => `    <span class="badge ${badgeClass(item.score)}">${item.id}: ${item.score}% — ${item.verdict}</span>`).join('\n')}
  </div>`;
  const banner = story => {
    const adjustments = story.adjustments?.length
      ? `\n  <p class="note">Rubric ceilings applied: ${escape(story.adjustments.map(item => `${item.dimension} ${item.proposed}→${item.applied} (${item.reason})`).join(' '))}</p>` : '';
    return `  <div class="overall-banner ${badgeClass(story.overall)}">
    <div class="overall-score">${story.overall}</div>
    <div>
      <div class="overall-label">Overall INVEST Score — ${story.verdict}</div>
    </div>
  </div>${adjustments}`;
  };
  const cards = (story, index) => `  <div class="section-header open" style="margin-top:28px" onclick="toggleSection('cards-${index}')">
    <span class="arrow">▶</span>
    <span>🔍 Dimension Breakdown</span>
  </div>
  <div id="cards-${index}" class="cards">
${story.dimensions.map(card).join('\n\n')}
  </div>`;
  const heatmap = `  <div class="section-header open" onclick="toggleSection('heatmap')">
    <span class="arrow">▶</span>
    <span>📊 INVEST Heatmap — Story × Dimensions</span>
  </div>
  <div id="heatmap" class="heatmap-wrap">
    <table>
      <thead>
        <tr>
          <th class="story-col">STORY</th>
${DIMENSIONS.map(({ name }) => `          <th>${name.toUpperCase()}</th>`).join('\n')}
          <th>OVERALL</th>
        </tr>
      </thead>
      <tbody>
${stories.map(row).join('\n')}
      </tbody>
    </table>
  </div>`;
  // One story reads exactly like the legacy report: badges, overall banner, heatmap, then the dimension cards.
  // A Sprint shows the heatmap first and one block (heading, badges, banner, cards) per story.
  const body = single
    ? [badges(single), banner(single), heatmap, cards(single, 0)].join('\n\n')
    : [heatmap, ...stories.map((story, index) => `  <div class="story-block">\n  <h2>${escape(story.display_id || story.story_id)} — ${escape(story.title)}</h2>\n${[badges(story), banner(story), cards(story, index)].join('\n\n')}\n  </div>`)].join('\n\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <style>
${STYLE}
  </style>
</head>
<body>

  <h1>${title}</h1>
  <p class="meta">${meta}</p>

${body}

  <footer>
    Generated by HelloTest SpecToScript · Story Intake (INVEST) · Pass threshold ${PASS_THRESHOLD} · Weights I 15% · N 15% · V 20% · E 20% · S 15% · T 15%
  </footer>

  <script>
${SCRIPT}
  </script>

</body>
</html>
`;
}

module.exports = { DIMENSIONS, PASS_THRESHOLD, normalizeAssessment, renderInvestReport, ceilings, cellClass, badgeClass, verdict, escape };
