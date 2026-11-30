import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile, unlink, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
const require = createRequire(new URL('../../../../testengine/backend/package.json', import.meta.url));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = new URL('../../../platform/frontend/', import.meta.url);
const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '/src/auth/AuthContext';
import { api, sessionStorage } from '/src/lib/api';
import { CustomQualityDashboard } from '/services/dashboard/frontend/components/CustomQualityDashboard';
import '/src/styles.css';
import '/src/dark-theme.css';
import '/src/modal-system.css';
import '/src/workspace-layout.css';
const session = { token: 'isolated-fixture', user: { id: 'qa', name: 'QA Reviewer', email: 'qa@example.test', role: 'admin' } };
sessionStorage.write(session);
for (const methods of Object.values(api)) if (methods && typeof methods === 'object') for (const [name, value] of Object.entries(methods)) if (typeof value === 'function') methods[name] = async () => [];
api.auth.session = async () => session;
api.settings.getWorkspacePreferences = async () => ({ preferences: {} });
const widget = (id, title, type, metric, accent='blue') => ({ id, title, type, metric, accent, data_source: 'hellotest', jql: '', group_by: 'status' });
const dashboards = new URLSearchParams(location.search).has('empty') ? [] : [{ id: 'saved', project_id: 'project', name: 'Release review', description: 'Coverage, execution and product risk across the current project.', layout: 'three-column', gadgets: [widget('confidence', 'Release confidence', 'metric', 'releaseConfidence'), widget('coverage', 'Story coverage', 'metric', 'requirementCoverage', 'green'), widget('defects', 'Open defects', 'metric', 'openDefects', 'red'), widget('runs', 'Execution workflow', 'donut', 'testRuns'), widget('modules', 'Cases by module', 'bar', 'moduleCaseCount', 'purple'), widget('throughput', 'QA throughput', 'metric', 'completedRuns30d', 'teal')] }];
window.dashboardCalls = []; window.dashboardWrites = []; window.dashboardOpened = []; window.open = (url, target, features) => { window.dashboardOpened.push({ url, target, features }); return null; };
const reportFixture = new URLSearchParams(location.search).has('report');
if (reportFixture) dashboards[0].gadgets = [widget('defect-table', 'Open Defect List', 'table', 'openDefects')];
const reportRows = Array.from({ length: 15 }, (_, index) => ({ id: 'issue-' + index, key: 'BUG-' + (index + 1), title: 'Open defect ' + (index + 1), type: 'issue', status: 'open' }));
const result = (gadget, projectId = 'project') => ({ gadget, project: { id: projectId, key: 'QA', name: 'Release workspace' }, jql: gadget.jql, total: 84, returned: 84, value: ({ releaseConfidence: 82, requirementCoverage: 91, openDefects: 7, completedRuns30d: 24, testCases: 146 })[gadget.metric] ?? 34, value_label: gadget.title, evaluated_at: new Date().toISOString(), truncated: false, methodology: 'Project evidence', drilldown_target: ['openDefects', 'issues'].includes(gadget.metric) ? '/issues' : ['coverageGaps', 'requirementCoverage'].includes(gadget.metric) ? '/stories' : '/executions', series: gadget.group_by === 'module' ? [{ label: 'Checkout', value: 58 }, { label: 'Accounts', value: 39 }, { label: 'Search', value: 49 }] : gadget.group_by === 'priority' ? [{ label: 'High', value: 3 }, { label: 'Medium', value: 2 }, { label: 'Low', value: 2 }] : gadget.type === 'line' ? [{ label: '2026-07', value: 12 }, { label: '2026-08', value: 24 }, { label: '2026-09', value: 34 }] : [{ label: 'Completed', value: 58 }, { label: 'Failed', value: 7 }, { label: 'Queued', value: 19 }], rows: gadget.type === 'table' && gadget.metric === 'coverageGaps' ? [{ id: 'story-gap', key: 'ST-14', title: 'Checkout story needs tests', status: 'in_progress', priority: 'High', type: 'story', assignee: null, updated: null }] : [] });
api.qualityDashboards.list = async query => structuredClone(dashboards.filter(item => item.project_id === query.project_id));
api.requirementReleases.list = async () => [{id:'native-release',name:'Autumn Release'}];
api.qualityDashboards.create = async input => { window.dashboardWrites.push(input); const saved = { ...input, id: 'created-' + window.dashboardWrites.length }; dashboards.push(saved); return structuredClone(saved); };
api.qualityDashboards.update = async (id, input) => { window.dashboardWrites.push(input); const index = dashboards.findIndex(item => item.id === id); dashboards[index] = { ...input, id }; return structuredClone(dashboards[index]); };
api.analytics.queryBatch = async input => { window.dashboardCalls.push(input); await new Promise(resolve => setTimeout(resolve, 80)); return { project: { id: 'project', key: 'QA', name: 'Release workspace' }, evaluated_at: new Date().toISOString(), results: input.gadgets.map(gadget => ({ gadget_id: gadget.id, result: gadget.id === 'defect-table' ? { ...result(gadget, input.project_id), total: 15, returned: 15, rows: reportRows } : result(gadget, input.project_id) })) }; };
api.qualityDashboards.downloadReportPdf = async (id, snapshot) => {
  window.reportCapture = { id, snapshot };
  return new Blob(['%PDF-fixture'], { type: 'application/pdf' });
};
api.analytics.query = async input => result(input.gadget, input.project_id);
api.analytics.designDashboard = async input => new Promise(resolve => { window.finishDashboardDesign = (generationMode = 'deterministic') => resolve({ dashboard: { ...dashboards[0], name: 'Late AI draft', project_id: input.project_id, id: '' }, confidence: 0.78, generation_mode: generationMode, provenance: { evidence: [], design_basis: 'Review metric choices and layout; no design accuracy score is calculated.' } }); });
function FixtureDashboard() { const [projectId, setProjectId] = React.useState('project'); window.changeDashboardProject = setProjectId; return <CustomQualityDashboard projectId={projectId} canManage canUseAi canUseAutomation />; }
createRoot(document.getElementById('root')).render(<MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AuthProvider><div className="app-shell app-layout" style={{ gridTemplateColumns: "minmax(0, 1fr)", padding: 0 }}><main className="workspace-main" data-route="/"><div className="page-content page-content--overview overview-layout"><FixtureDashboard /></div></main></div></AuthProvider></QueryClientProvider></MemoryRouter>);
`;

test('dashboard PDF captures all rows of a scrollable defect table without moving the live table', { timeout: 45000 }, async () => {
  const name = `dashboard-report-${randomUUID()}`;
  const html = new URL(`${name}.html`, root);
  const tsx = new URL(`${name}.tsx`, root);
  let browser;
  try {
    await writeFile(html, `<!doctype html><html><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
    await writeFile(tsx, fixture);
    browser = await chromium.launch({ headless: true, ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : {}) });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await page.goto(`${process.env.VITE_TEST_URL || 'http://127.0.0.1:5178'}/${name}.html?report`);
    await page.getByLabel('Current dashboard').selectOption('saved');
    const table = page.locator('.quality-table-wrap');
    await table.getByText('BUG-15', { exact: true }).waitFor();
    const original = await table.evaluate(element => {
      element.scrollTop = 120;
      return { height: element.clientHeight, scrollHeight: element.scrollHeight, scrollTop: element.scrollTop };
    });
    assert.ok(original.scrollHeight > original.height);
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const copy = document.querySelector('.custom-dashboard-report-surface[inert] .quality-table-wrap');
        if (!copy) return;
        window.exportTable = { height: copy.clientHeight, scrollHeight: copy.scrollHeight,
          rows: copy.querySelectorAll('tbody tr').length, overflow: getComputedStyle(copy).overflow };
        observer.disconnect();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    await page.getByLabel('Dashboard actions').click();
    await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
    await page.waitForFunction(() => Boolean(window.reportCapture));
    const captured = await page.evaluate(() => ({ table: window.exportTable, ...window.reportCapture }));
    assert.equal(captured.id, 'saved');
    assert.equal(captured.table.rows, 15);
    assert.equal(captured.table.overflow, 'visible');
    assert.ok(captured.table.height >= captured.table.scrollHeight);
    assert.match(captured.snapshot.rendered_snapshot_data_url, /^data:image\/jpeg;base64,/);
    assert.equal(await table.evaluate(element => element.scrollTop), original.scrollTop);
    assert.equal(await page.locator('.custom-dashboard-report-surface[inert]').count(), 0);
  } finally {
    await browser?.close();
    await Promise.allSettled([unlink(html), unlink(tsx)]);
  }
});

test('relational dashboard queries, native release selection and new charts save and render', { timeout: 45000 }, async () => {
  const name = `dashboard-relations-${randomUUID()}`;
  const html = new URL(`${name}.html`, root); const tsx = new URL(`${name}.tsx`, root);
  let browser;
  try {
    await writeFile(html, `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
    await writeFile(tsx, fixture);
    browser = await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE ? {executablePath:process.env.CHROME_EXECUTABLE} : {})});
    const page = await browser.newPage({viewport:{width:1440,height:1000}});
    const errors=[]; page.on('pageerror',error=>errors.push(error.message));
    await page.goto(`${process.env.VITE_TEST_URL || 'http://127.0.0.1:5178'}/${name}.html`);
    await page.getByRole('button',{name:'Delivery Development & QA progress',exact:true}).click();
    await page.locator('.quality-column-chart').first().waitFor();
    assert.equal(await page.locator('.quality-column-chart').count(),2);
    await page.getByRole('button',{name:'Triage Defects & failing tests',exact:true}).click();
    await page.locator('.quality-area-fill').waitFor();
    await page.getByRole('button',{name:'Create dashboard',exact:true}).first().click();
    const dialog=page.getByRole('dialog');
    await dialog.getByRole('button',{name:'Delivery 8 widgets',exact:true}).click();
    await dialog.getByRole('button',{name:'Configure Stories By Release',exact:true}).click();
    const query=dialog.getByRole('combobox',{name:'Query / Metric',exact:true});
    assert.ok(await query.locator('option').count()>=30);
    await query.selectOption('storyTestPassRate');
    await dialog.getByRole('combobox',{name:'Release Scope',exact:true}).selectOption('native-release');
    await dialog.getByRole('combobox',{name:'Group by',exact:true}).selectOption('status');
    await dialog.getByRole('combobox',{name:'Visualization',exact:true}).selectOption('column');
    assert.match(await dialog.locator('.dashboard-derived-note').innerText(),/Stories → Linked Tests → Latest Results/);
    await dialog.getByRole('button',{name:'Apply widget changes',exact:true}).click();
    await dialog.getByRole('button',{name:'Create dashboard',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    const saved=await page.evaluate(()=>window.dashboardWrites.at(-1));
    const widget=saved.gadgets.find(item=>item.release==='native-release');
    assert.equal(widget.metric,'storyTestPassRate'); assert.equal(widget.type,'column'); assert.equal(widget.group_by,'status');
    await page.locator('.quality-column-chart').first().waitFor();
    await mkdir('/tmp/qaira-dashboard-design',{recursive:true});
    for(const width of [1440,390,320]) {
      await page.setViewportSize({width,height:1000});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`Relational dashboard overflow at ${width}`);
      await page.screenshot({path:`/tmp/qaira-dashboard-design/relations-${width}.png`,fullPage:true});
    }
    assert.deepEqual(errors,[]);
  } finally { await browser?.close(); await Promise.allSettled([unlink(html),unlink(tsx)]); }
});

test('dashboard presets, creation, layout and request behavior', { timeout: 90000 }, async () => {
  const name = `dashboard-check-${randomUUID()}`;
  const html = new URL(`${name}.html`, root); const tsx = new URL(`${name}.tsx`, root);
  let browser;
  try {
    await writeFile(html, `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
    await writeFile(tsx, fixture);
    browser = await chromium.launch({ headless: true, ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : {}) });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(10000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${process.env.VITE_TEST_URL || 'http://127.0.0.1:5178'}/${name}.html`);
    await page.getByRole('button', { name: 'Create dashboard', exact: true }).first().waitFor();
    await page.locator('.quality-gadget').first().waitFor();
    await mkdir('/tmp/qaira-dashboard-design', { recursive: true });
    const phase = process.env.DASHBOARD_CAPTURE_ONLY ? 'before' : 'after';
    await page.screenshot({ path: `/tmp/qaira-dashboard-design/01-dashboard-${phase}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Create dashboard', exact: true }).first().click();
    await page.getByRole('dialog').waitFor();
    await page.getByRole('dialog').evaluate(async element => { await Promise.allSettled(element.getAnimations().map(animation => animation.finished)); });
    await page.waitForTimeout(250);
    await page.screenshot({ path: `/tmp/qaira-dashboard-design/02-create-${phase}.png`, fullPage: true });
    if (process.env.DASHBOARD_CAPTURE_ONLY) return;
    const dialog = page.getByRole('dialog');
    const initialCalls = await page.evaluate(() => window.dashboardCalls.length);
    assert.equal(await dialog.locator('.dashboard-widget-order > li').count(), 8);
    await dialog.getByRole('button', { name: 'Product 8 widgets', exact: true }).click();
    await dialog.getByLabel(/Dashboard name/).fill('Shipping health');
    await dialog.getByRole('textbox', { name: 'Search widgets' }).fill('cycle');
    await dialog.getByRole('button', { name: 'Add Run cycle time', exact: true }).click();
    await dialog.getByRole('combobox', { name: 'Position of Run cycle time', exact: true }).selectOption('0');
    assert.match(await dialog.locator('.dashboard-widget-order > li').first().innerText(), /Run cycle time/);
    assert.equal(await page.evaluate(() => window.dashboardCalls.length), initialCalls, 'Editing layout and metadata does not fetch data');
    await dialog.getByRole('button', { name: 'Configure Run cycle time', exact: true }).click();
    await dialog.getByLabel(/Gadget title/).fill('Mean run cycle');
    assert.equal(await dialog.getByRole('combobox', { name: 'Query / Metric', exact: true }).locator('option[value="resolved"]').count(), 0);
    await dialog.getByRole('button', { name: 'Apply widget changes', exact: true }).click();
    await dialog.getByRole('tab', { name: 'Preview data', exact: true }).click();
    await dialog.locator('.quality-gadget').first().waitFor();
    const previewCalls = await page.evaluate(() => window.dashboardCalls.length);
    assert.equal(previewCalls, initialCalls + 1);
    await dialog.getByLabel(/Dashboard name/).fill('Shipping quality');
    await page.waitForTimeout(180);
    assert.equal(await page.evaluate(() => window.dashboardCalls.length), previewCalls, 'Renaming preserves evaluated preview');
    await dialog.getByRole('tab', { name: 'Build layout', exact: true }).click();
    await dialog.getByRole('button', { name: /Dense Three columns/ }).click();
    await dialog.getByRole('tab', { name: 'Preview data', exact: true }).click();
    await dialog.locator('.quality-gadget').first().waitFor();
    assert.equal(await page.evaluate(() => window.dashboardCalls.length), previewCalls, 'Changing layout reuses cached data');
    await dialog.getByRole('button', { name: 'Create dashboard', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('heading', { name: 'Shipping quality', exact: true }).waitFor();
    const saved = await page.evaluate(() => window.dashboardWrites[0]);
    assert.equal(saved.project_id, 'project'); assert.equal(saved.gadgets[0].title, 'Mean run cycle');
    assert.equal(saved.layout, 'three-column'); assert.equal(saved.gadgets.length, 9);
    assert.equal(saved.id, undefined, 'Creation payload omits a virtual or empty dashboard ID');
    await page.getByRole('button', { name: 'Dismiss message', exact: true }).click();
    await page.locator('.toast-message').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: /Executive Confidence/ }).click();
    await page.getByRole('heading', { name: 'Executive overview', exact: true }).waitFor();
    await page.locator('.quality-gadget').first().waitFor();
    const metricBoxes = await page.locator('.custom-dashboard-view .quality-gadget-shell.kind-metric').evaluateAll(elements => elements.map(element => ({ x: element.getBoundingClientRect().x, y: element.getBoundingClientRect().y, width: element.getBoundingClientRect().width })));
    assert.equal(metricBoxes.length, 4);
    assert.ok(metricBoxes.every(box => Math.abs(box.y - metricBoxes[0].y) < 2 && box.width > 200 && box.width < 400), JSON.stringify(metricBoxes));
    await page.getByRole('button', { name: 'Checkout story needs tests', exact: true }).click();
    const recordLink = new URL(await page.evaluate(() => window.dashboardOpened.at(-1).url));
    assert.equal(recordLink.pathname, '/stories'); assert.equal(recordLink.searchParams.get('requirement'), 'story-gap'); assert.equal(recordLink.hash, '');
    await page.locator('.quality-series-list').getByRole('button').first().click();
    assert.match(await page.getByRole('status').filter({ hasText: 'Widget filters' }).innerText(), /High/);
    await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector('.workspace-main').scrollTop = 0; });
    await page.locator('.dashboard-page-title').hover(); await page.mouse.wheel(0, 650); await page.waitForTimeout(160);
    const scroll = await page.evaluate(() => window.scrollY + document.querySelector('.workspace-main').scrollTop);
    const scrollState = await page.evaluate(() => ['html','body','.app-shell','.workspace-main','.page-content','.custom-dashboard-workspace'].map(selector => { const element = document.querySelector(selector); const style = getComputedStyle(element); return { selector, height: element.clientHeight, scroll: element.scrollHeight, overflow: style.overflowY }; }));
    assert.ok(scroll > 0, 'The dashboard page scrolls to its lower widgets: ' + JSON.stringify(scrollState));
    await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector('.workspace-main').scrollTop = 0; });
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 });
      const overflow = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
      assert.ok(overflow.scroll <= width + 1, `Dashboard overflow at ${width}: ${JSON.stringify(overflow)}`);
      await page.screenshot({ path: `/tmp/qaira-dashboard-design/dashboard-${width}.png`, fullPage: true });
    }
    await page.getByRole('button', { name: 'Create dashboard', exact: true }).first().click();
    await dialog.waitFor();
    for (const width of [1440, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 });
      const bounds = await dialog.evaluate(element => { const rect = element.getBoundingClientRect(); return { left: rect.left, right: rect.right, client: element.clientWidth, scroll: element.scrollWidth, overflow: [...element.querySelectorAll('*')].filter(node => node.getBoundingClientRect().right > rect.right + 5 || node.scrollWidth > node.clientWidth + 50).slice(0, 8).map(node => ({ tag: node.tagName, cls: node.className, width: node.getBoundingClientRect().width, right: node.getBoundingClientRect().right, scroll: node.scrollWidth, pos: getComputedStyle(node).position, min: getComputedStyle(node).minWidth, grid: getComputedStyle(node).gridTemplateColumns })) }; });
      assert.ok(bounds.left >= 0 && bounds.right <= width + 1 && bounds.scroll <= bounds.client + 1, `Editor overflow at ${width}: ${JSON.stringify(bounds)}`);
      const footer = await dialog.locator('.custom-dashboard-modal-actions > button').evaluateAll(elements => elements.map(element => { const rect = element.getBoundingClientRect(); const style = getComputedStyle(element); return { name: element.textContent, height: rect.height, bottom: rect.bottom, direction: getComputedStyle(element.parentElement).flexDirection, flex: style.flex }; }));
      assert.ok(footer.every(button => button.height >= 32 && button.height <= 56 && button.bottom <= 1000), `Footer controls stay compact and visible at ${width}: ${JSON.stringify(footer)}`);
      await page.screenshot({ path: `/tmp/qaira-dashboard-design/create-${width}.png`, fullPage: true });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await dialog.getByRole('tab', { name: 'AI designer', exact: true }).click();
    for (const generationMode of ['deterministic', 'llm']) {
      await page.evaluate(() => { window.finishDashboardDesign = undefined; });
      await dialog.getByRole('button', { name: 'Design draft', exact: true }).click();
      await page.waitForFunction(() => typeof window.finishDashboardDesign === 'function');
      await page.evaluate(mode => window.finishDashboardDesign(mode), generationMode);
      await dialog.getByRole('tab', { name: 'Build layout', exact: true }).waitFor();
      await page.waitForFunction(() => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.includes('Build layout'));
      await dialog.getByRole('tab', { name: 'AI designer', exact: true }).click();
      const assurance = await dialog.locator('.dashboard-design-assurance').innerText();
      assert.match(assurance, generationMode === 'llm' ? /Model draft/ : /Stakeholder template/);
      assert.doesNotMatch(assurance, /%|confidence/i, 'Legacy numeric metadata must not be presented as measured accuracy');
      assert.match(await dialog.locator('#dashboard-ai-panel').innerText(), /no design accuracy score is calculated/);
    }
    await page.screenshot({ path: '/tmp/qaira-dashboard-design/dashboard-design-provenance.png', fullPage: true });
    await page.evaluate(() => { window.finishDashboardDesign = undefined; });
    await dialog.getByRole('button', { name: 'Design draft', exact: true }).click();
    await page.waitForFunction(() => typeof window.finishDashboardDesign === 'function');
    await page.evaluate(() => window.changeDashboardProject('project-b'));
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Create dashboard', exact: true }).first().click();
    await dialog.getByLabel(/Dashboard name/).fill('New project draft');
    await page.evaluate(() => window.finishDashboardDesign());
    await page.waitForTimeout(150);
    assert.equal(await dialog.getByLabel(/Dashboard name/).inputValue(), 'New project draft', 'Late AI response cannot replace a new project draft');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
    await page.waitForTimeout(250);
    const presetContrast = await page.locator('.dashboard-preset-navigation > button').evaluateAll(elements => {
      const luminance = color => {
        const rgb = color.match(/[\d.]+/g).slice(0, 3).map(value => Number(value) / 255);
        const linear = rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
        return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
      };
      return elements.map(element => {
        const color = getComputedStyle(element.querySelector('strong')).color;
        const background = getComputedStyle(element).backgroundColor;
        const [a, b] = [luminance(color), luminance(background)];
        return { name: element.textContent, color, background, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
      });
    });
    assert.ok(presetContrast.every(item => item.ratio >= 4.5), 'Preset labels remain readable in dark mode: ' + JSON.stringify(presetContrast));
    await page.screenshot({ path: '/tmp/qaira-dashboard-design/dashboard-dark.png', fullPage: true });
    await page.getByRole('button', { name: 'Create dashboard', exact: true }).first().click();
    await dialog.waitFor();
    await dialog.evaluate(async element => { await Promise.allSettled(element.getAnimations().map(animation => animation.finished)); });
    await page.waitForTimeout(250);
    await page.screenshot({ path: '/tmp/qaira-dashboard-design/create-dark.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 1000 });
    await page.screenshot({ path: '/tmp/qaira-dashboard-design/create-dark-390.png', fullPage: true });
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await Promise.allSettled([unlink(html), unlink(tsx)]); }
});
