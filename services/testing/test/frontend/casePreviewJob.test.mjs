import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const exports = {};
new Function('exports', ts.transpileModule(readFileSync(new URL('../../frontend/lib/casePreviewJob.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)(exports);
const { waitForCasePreview } = exports;
const queued = { id: 'job', status: 'queued' };
const done = { id: 'job', status: 'completed', result_payload: { cases: [{ title: 'Saved proposal' }] } };
const status = value => Object.assign(new Error('API response'), { status: value });
const options = () => ({ signal: new AbortController().signal, delay: async () => {} });

test('Case proposal reconnects after lost admission and poll responses without starting another provider job', async () => {
  let sends = 0;
  let polls = 0;
  const progress = [];
  const result = await waitForCasePreview(async () => { sends++; throw status(504); }, async () => {
    polls++;
    if (polls === 1) throw new TypeError('Failed to fetch');
    return polls === 2 ? queued : done;
  }, { ...options(), onProgress: job => progress.push(job.status) });
  assert.deepEqual(result, done.result_payload);
  assert.deepEqual(progress, ['queued', 'completed']);
  assert.equal(sends, 1);
  assert.equal(polls, 3);
});

test('Case proposal retry uses the observed request and posts only when the original acknowledgement was never recorded', async () => {
  let sends = 0;
  let polls = 0;
  const result = await waitForCasePreview(async () => { sends++; return queued; }, async () => {
    if (!polls++) throw status(404);
    return done;
  }, { ...options(), resume: true });
  assert.deepEqual(result, done.result_payload);
  assert.equal(sends, 1);
  assert.equal(polls, 2);
  await assert.rejects(waitForCasePreview(async () => queued, async () => { throw status(404); }, options()), { status: 404 });
});

test('Case proposal application failures retain the job evidence and never enter the transport retry loop', async () => {
  const failure = { code: 'AI_TEST_CASE_RESPONSE_INVALID', message: 'Case contract failed review.' };
  await assert.rejects(waitForCasePreview(async () => queued, async () => ({ id: 'job', status: 'failed', failure }), options()), {
    code: failure.code, requestId: 'job', message: failure.message
  });
});
