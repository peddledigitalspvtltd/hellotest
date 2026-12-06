'use strict';
/**
 * The one way an AI feature reads the files attached to the record it is working on.
 *
 * Every feature that reasons about a Story, a Test Case or a Defect can use what is attached to it: a specification, a
 * mockup, a recording of the flow. They all call this module so that the files are opened, compressed, ranked and bounded
 * the same way (storyEvidenceBundle.js), and so that a file can never make a request fail:
 *
 *   - a file that is unrelated is listed and ignored by the model, which is told it may;
 *   - a file that cannot be read, or an image the model cannot see, narrows the evidence and says so;
 *   - images from attachments are optional input: if the provider rejects images the request is sent again without them
 *     (platform llmHttpClient `optionalImageUrls`), while images the author supplied stay required.
 *
 * Nothing here widens access. The reader checks the record's view permission and attachment.view, and every file is
 * downloaded through the attachment service, which checks them again.
 */
const { createHash } = require('node:crypto');
const bundle = require('./storyEvidenceBundle');

const ref = record => `attachment:${record.id || 'file'}${record.container ? `:${createHash('sha256').update(`${record.container}/${record.name}`).digest('hex').slice(0, 8)}` : ''}`;

/** Compact, citable rows for the features that ground every claim in an evidence reference. */
function citableSources(files) {
  const rows = files.filter(file => typeof file.excerpt === 'string' && file.excerpt)
    .map(file => ({ ref: ref(file), type: 'attachment', title: `${file.container ? `${file.container}/` : ''}${file.name}`.slice(0, 200),
      content: { text: file.excerpt, truncated: file.excerpt_truncated === true } }));
  const seen = new Set();
  const unique = rows.filter(row => !seen.has(row.ref) && seen.add(row.ref));
  const rest = files.filter(file => !file.excerpt).map(({ name, container, kind, status, reason, limitation, frames, image_index }) =>
    ({ name, ...(container ? { container } : {}), kind, status, ...(reason ? { reason } : {}), ...(limitation ? { limitation } : {}),
      ...(frames ? { frames } : {}), ...(image_index !== undefined ? { image_index } : {}) }));
  return rest.length ? [...unique, { ref: 'attachments:manifest', type: 'attachment-manifest', title: 'Other attached files', content: { files: rest.slice(0, 40) } }] : unique;
}

/**
 * @param records   [{id, title, description, acceptance_criteria}] — the records whose attachments are read (up to 3)
 * @param user      the signed-in user, or `userId` to load the active account
 * @param vision    boolean or (async) function; asked only when an image or recording is found
 * @returns {{files, images, sources, guidance, limitations}} — never throws except for cancellation
 */
async function loadAttachmentEvidence({ entityType = 'requirement', records = [], projectId, user, userId, vision = true, signal, limits, exclude, onProgress, imageNote } = {}) {
  const empty = { files: [], images: [], sources: [], guidance: bundle.GUIDANCE, limitations: [] };
  try {
    if (!projectId || !records.length || (!user?.id && !userId)) return empty;
    let actor = user;
    if (!actor?.id) {
      actor = await require('@hellotest/platform/backend/src/db').prepare('SELECT id, status, is_workspace_admin FROM users WHERE id = ?').get(userId);
      if (!actor || actor.status !== 'active') return empty;
    }
    await onProgress?.('context', 'Reading the files attached to the record.');
    const reader = require('./storyAttachmentContext');
    const files = [], images = [];
    for (const record of records.slice(0, 3)) {
      files.push(...await reader.readStoryAttachments({ storyId: record.id, projectId, user: actor, signal, story: record, vision, exclude, limits, entityType, imageNote,
        onImages: found => images.push(...found.slice(0, Math.max(0, 4 - images.length))) }));
    }
    if (!files.length) return empty;
    return { files, images, sources: citableSources(files), guidance: bundle.GUIDANCE,
      limitations: files.some(file => ['metadata_only', 'unavailable', 'unreadable'].includes(file.status)) ? ['Some attached files were not inspected; each says why.'] : [] };
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw error;
    return empty;
  }
}

/** Images from attachments share the request's image allowance; the author's own images always win. */
function fitOptionalImages(images, authored = [], { max = 6, maxChars = 950_000 } = {}) {
  if (!Array.isArray(images) || !images.length) return [];
  const { normalizeReferenceImages } = require('@hellotest/platform/backend/src/utils/aiReferenceImages');
  let budget = maxChars - authored.reduce((total, image) => total + String(image.url).length, 0);
  const fitted = [];
  for (const image of images.slice(0, Math.max(0, max - authored.length))) {
    if (typeof image?.url !== 'string' || image.url.length > budget) continue;
    budget -= image.url.length;
    fitted.push(image);
  }
  try { return normalizeReferenceImages(fitted, { max_images: max }).map(image => ({ ...image, source: 'attachment' })); }
  catch { return []; }
}

module.exports = { loadAttachmentEvidence, fitOptionalImages, citableSources, attachmentRef: ref, GUIDANCE: bundle.GUIDANCE };
