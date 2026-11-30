import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(new URL('../../../../testengine/backend/package.json', import.meta.url));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = new URL('../../../platform/frontend/', import.meta.url);

const fixture = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ProjectTraceabilityMap } from '/services/manual/frontend/components/ProjectTraceabilityMap';
import '/src/styles.css';
import '/pages/ProjectsPage.002-project-traceability.css';

const appTypes = [
  { id: 'web', project_id: 'project', name: 'Web', type: 'web' },
  { id: 'mobile', project_id: 'project', name: 'Mobile', type: 'mobile' }
];
const requirements = [
  { id: 'direct', display_id: 'REQ-1', project_id: 'project', title: 'Direct-only Story' },
  { id: 'via-case', display_id: 'REQ-2', project_id: 'project', title: 'Case-derived Story' },
  { id: 'both', display_id: 'REQ-3', project_id: 'project', title: 'Both Link Types Story' },
  { id: 'scope', display_id: 'REQ-4', project_id: 'project', title: 'Other Application Story' }
];
const modules = [
  { id: 'm-direct', app_type_id: 'web', name: 'Direct Module', requirement_ids: ['direct', 'unloaded'], test_case_ids: ['unrelated'] },
  { id: 'm-via', app_type_id: 'web', name: 'Case Module', test_case_ids: ['case-via'] },
  { id: 'm-both', app_type_id: 'web', name: 'Combined Module', requirement_ids: ['both', 'REQ-3'], test_case_ids: ['case-both'] },
  { id: 'm-mobile', app_type_id: 'mobile', name: 'Mobile Module', requirement_ids: ['scope'] }
];
const testCases = [
  { id: 'unrelated', app_type_id: 'web', title: 'Independent Test Case' },
  { id: 'case-via', app_type_id: 'web', title: 'Case Path Test Case', requirement_ids: ['via-case'] },
  { id: 'case-both', app_type_id: 'web', title: 'Combined Path Test Case', requirement_ids: ['both'], module_ids: ['m-both'] },
  { id: 'case-mobile', app_type_id: 'mobile', title: 'Mobile Test Case', requirement_ids: ['direct'], module_ids: ['m-mobile'] }
];
const bugs = [
  { id: 'bug-direct', title: 'Defect on direct Module', linked_module_ids: ['m-direct'] },
  { id: 'bug-via', title: 'Defect on Case Module', linked_module_ids: ['m-via'] }
];

function Fixture() {
  const [app, setApp] = useState('web');
  return <ProjectTraceabilityMap appTypes={appTypes} selectedAppTypeId={app} onAppTypeChange={setApp}
    requirements={requirements} sprints={[]} modules={modules} testCases={testCases} bugs={bugs}
    onOpen={(kind, id) => { window.openedRecord = { kind, id }; }} />;
}

createRoot(document.getElementById('root')).render(<Fixture />);
`;

test('Traceability shows direct and Case-derived Module links within the selected application', { timeout: 60000 }, async () => {
  const name = `project-traceability-${randomUUID()}`;
  const script = new URL(`${name}.tsx`, root);
  const html = new URL(`${name}.html`, root);
  let browser;
  try {
    await writeFile(script, fixture);
    await writeFile(html, `<!doctype html><html><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
    browser = await chromium.launch({ headless: true, ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : {}) });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/**', (route) => {
      errors.push('Unexpected API request');
      return route.abort();
    });
    await page.goto(`${process.env.VITE_TEST_URL || 'http://127.0.0.1:5189'}/${name}.html`);
    const story = (title) => page.locator('.project-traceability-path').filter({ has: page.getByText(title, { exact: true }) });

    const direct = story('Direct-only Story');
    await direct.getByText('Direct Module', { exact: true }).waitFor();
    await direct.getByText('Direct Story link · 1 loaded module case', { exact: true }).waitFor();
    await direct.getByText('No linked test case', { exact: true }).waitFor();
    await direct.getByText('No linked Defect', { exact: true }).waitFor();
    assert.match(await direct.getAttribute('class'), /\bis-gap\b/);
    await direct.getByTitle('Open Direct Module', { exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.openedRecord), { kind: 'module', id: 'm-direct' });

    const viaCase = story('Case-derived Story');
    await viaCase.getByText('Via linked Test Case · 1 loaded module case', { exact: true }).waitFor();
    await viaCase.getByText('Case Path Test Case', { exact: true }).waitFor();
    await viaCase.getByText('Defect on Case Module', { exact: true }).waitFor();
    assert.doesNotMatch(await viaCase.getAttribute('class'), /\bis-gap\b/);

    const both = story('Both Link Types Story');
    assert.equal(await both.getByText('Combined Module', { exact: true }).count(), 1);
    await both.getByText('Direct Story link · Via linked Test Case · 1 loaded module case', { exact: true }).waitFor();

    const scope = story('Other Application Story');
    await scope.getByText('No linked module', { exact: true }).waitFor();
    assert.equal(await page.getByText('Mobile Module', { exact: true }).count(), 0);
    assert.equal(await page.getByText('Independent Test Case', { exact: true }).count(), 0);
    assert.match(await page.getByTitle('View evidence for Stories Covered', { exact: true }).innerText(), /2\/4/);

    await page.getByRole('combobox', { name: 'Filter traceability by application', exact: true }).selectOption('mobile');
    await scope.getByText('Mobile Module', { exact: true }).waitFor();
    await scope.getByText('No linked test case', { exact: true }).waitFor();
    assert.equal(await page.getByText('Direct Module', { exact: true }).count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await Promise.all([rm(script, { force: true }), rm(html, { force: true })]);
  }
});
