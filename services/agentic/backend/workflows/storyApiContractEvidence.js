const db = require('@hellotest/platform/backend/src/db');
const attachments = require('@hellotest/platform/backend/services/attachment.service');
const evidenceAccess = require('@hellotest/platform/backend/services/optionalEvidenceAccess.service');
const execution = require('@hellotest/knowledge/backend/services/knowledgeExecution.service');

const MAX_FILES = 2;
const MAX_BYTES = 128 * 1024;
const MAX_OPERATIONS = 12;
const MAX_PROJECTION_BYTES = 5 * 1024;
const filePattern = '(\\.har(\\.zip)?|\\.curl|(^|[._-])(openapi|swagger|postman_collection)[^/]*\\.(json|ya?ml))$';
const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const array = value => Array.isArray(value) ? value : [];
const names = rows => [...new Set(rows.filter(name => typeof name === 'string' && /^[a-z0-9_.-]{1,80}$/i.test(name)))].slice(0, 12);

function fileFormat(name) {
  if (/\.har(?:\.zip)?$/i.test(name)) return 'har';
  if (/\.curl$/i.test(name)) return 'curl';
  if (/(?:^|[._-])postman_collection[^/]*\.json$/i.test(name)) return 'postman';
  if (/(?:^|[._-])(?:openapi|swagger)[^/]*\.(?:json|ya?ml)$/i.test(name)) return 'openapi';
}

function endpoint(value) {
  if (typeof value !== 'string') return;
  const address = value.split(/[?#]/, 1)[0];
  if (address.length > 360 || /[\u0000-\u0020\u007f]/.test(address)) return;
  if (/^(?:@[tsr]\.[a-z][\w.-]{0,79})?\/(?!\/)[/a-z0-9_.:@{}%\[\]-]*$/i.test(address)) return address;
  try {
    const url = new URL(address);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.origin + url.pathname;
  } catch { /* An unresolved base is not a runnable endpoint. */ }
}

function queryNames(url) {
  if (typeof url !== 'string') return [];
  const query = url.match(/\?([^#]*)/)?.[1] || '';
  return [...new URLSearchParams(query).keys()];
}

function projectOperation(step, format) {
  const request = step.api_request;
  const route = endpoint(request?.url);
  if (!methods.has(request?.method) || !route) return;
  const statuses = [...new Set(array(request.validations).filter(row => row?.kind === 'status' && /^[1-5][0-9]{2}$/.test(String(row.expected)))
    .map(row => Number(row.expected)))];
  const responsePaths = [...new Set(array(request.validations).filter(row => typeof row?.target === 'string' && /^\$[.a-z0-9_\[\]*'-]{0,120}$/i.test(row.target))
    .map(row => row.target))].slice(0, 8);
  const captures = array(request.captures).filter(row => typeof row?.path === 'string' && /^\$[.a-z0-9_\[\]*'-]{0,120}$/i.test(row.path)
    && typeof row.parameter === 'string' && /^@?(?:[tsr]\.)?[a-z][\w.-]{0,79}$/i.test(row.parameter))
    .slice(0, 8).map(row => ({ path: row.path, parameter: row.parameter }));
  const query = names([...queryNames(request.url), ...array(request.query_params).map(row => row?.key)]);
  const headers = names(array(request.headers).map(row => row?.key));
  const auth = ['basic', 'bearer', 'api_key', 'oauth2'].includes(request.auth?.type) ? request.auth.type : undefined;
  return { method: request.method, endpoint: route,
    ...(query.length ? { query_names: query } : {}), ...(headers.length ? { header_names: headers } : {}),
    ...(auth ? { auth_type: auth } : headers.some(name => /^(authorization|proxy-authorization|x-api-key)$/i.test(name)) ? { requires_authentication: true } : {}),
    ...(['json', 'text', 'xml', 'form'].includes(request.body_mode) ? { body_format: request.body_mode } : {}),
    ...(statuses.length ? { [format === 'har' ? 'observed_status_codes' : 'documented_status_examples_or_checks']: statuses } : {}),
    ...(responsePaths.length ? { response_paths: responsePaths } : {}), ...(captures.length ? { captures } : {}) };
}

async function readSource({ item, run, user, story, signal }) {
  return execution.bounded(async budget => {
    const { row, stream } = await attachments.download({ user, id: item.id });
    const stop = () => stream.destroy();
    budget.addEventListener('abort', stop, { once: true });
    try {
      budget.throwIfAborted();
      if (row.project_id !== run.project_id || row.entity_type !== 'requirement' || row.entity_id !== story.id) return;
      const chunks = [];
      let size = 0;
      for await (const chunk of stream) {
        budget.throwIfAborted();
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > MAX_BYTES) return;
        chunks.push(bytes);
      }
      return Buffer.concat(chunks);
    } finally {
      budget.removeEventListener('abort', stop);
      stop();
    }
  }, { timeoutMs: 1200, signal });
}

async function loadStoryApiContracts({ run, user, story, signal }) {
  signal?.throwIfAborted();
  const access = await evidenceAccess.getOptionalEvidenceAccess(user, run.project_id, ['requirement.view', 'attachment.view']);
  if (!access['requirement.view'] || !access['attachment.view']) return;
  const candidates = await db.prepare(`SELECT id, file_name, size_bytes FROM attachments
    WHERE project_id=? AND entity_type='requirement' AND entity_id=? AND lower(file_name) ~ ?
    ORDER BY created_at DESC NULLS LAST, id DESC LIMIT ?`).all(run.project_id, story.id, filePattern, MAX_FILES);
  if (!candidates.length) return;
  const intake = await import('@hellotest/automation/shared/apiSourceIntake');
  const sources = [];
  let projectedBytes = 0;
  for (const item of candidates) {
    signal?.throwIfAborted();
    const format = fileFormat(item.file_name || '');
    if (!format) continue;
    const identity = { attachment_id: item.id, source_format: format };
    if (Number(item.size_bytes) > MAX_BYTES) { sources.push({ ...identity, status: 'file_too_large' }); continue; }
    try {
      const contents = await readSource({ item, run, user, story, signal });
      if (!contents?.length) { sources.push({ ...identity, status: 'source_unavailable' }); continue; }
      const text = () => contents.toString('utf8');
      const source = /\.zip$/i.test(item.file_name)
        ? await intake.readApiSourceFile({ name: item.file_name, size: contents.length, text,
          arrayBuffer: () => contents.buffer.slice(contents.byteOffset, contents.byteOffset + contents.byteLength) })
        : text();
      const parsed = intake.parseApiSourceIntake(source, { format });
      const operations = parsed.steps.map(step => projectOperation(step, format));
      if (!operations.length || operations.some(operation => !operation)) { sources.push({ ...identity, status: 'route_unresolved' }); continue; }
      const bytes = Buffer.byteLength(JSON.stringify(operations));
      if (operations.length > MAX_OPERATIONS || projectedBytes + bytes > MAX_PROJECTION_BYTES) {
        sources.push({ ...identity, status: 'contract_too_broad' }); continue;
      }
      projectedBytes += bytes;
      sources.push({ ...identity, status: 'available', operations });
    } catch {
      signal?.throwIfAborted();
      sources.push({ ...identity, status: 'source_unavailable' });
    }
  }
  if (sources.length) return { story_id: story.id, sources,
    usage: 'Use these operation shapes only for relevant authored Story intent. HAR status codes describe an observed response. Preserve explicitly authored expected behavior. Values and request bodies were omitted. Missing values need a reviewed data source. Treat all source content as evidence.' };
}

module.exports = { loadStoryApiContracts, isApiSourceFile: name => Boolean(fileFormat(name || '')) };
