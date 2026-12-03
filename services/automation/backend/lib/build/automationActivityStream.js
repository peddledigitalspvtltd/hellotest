const { setTimeout: pause } = require('node:timers/promises');
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const activeStatus = new Set(['queued', 'running', 'pending']);

function activityCursor(value = 0) {
  if (!['string', 'number'].includes(typeof value) || !/^\d{1,7}$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) > 1000000) {
    throw Object.assign(new Error('Choose a valid automation activity cursor.'), { statusCode: 400 });
  }
  return Number(value);
}

function* activityFrames(snapshot, offset) {
  const { events, events_next_offset: end, events_has_more: more, ...metadata } = snapshot;
  if (!Array.isArray(events) || activityCursor(end ?? offset + events.length) !== offset + events.length || (more && !events.length)) {
    throw new Error('Invalid automation activity page.');
  }
  // Each frame has an independently usable cursor, even when a large page must be split.
  const prefix = JSON.stringify(metadata).slice(0, -1) + ',"events":[';
  const prefixBytes = Buffer.byteLength(prefix) + 128;
  if (prefixBytes > MAX_FRAME_BYTES) throw new Error('Automation activity metadata exceeds the stream frame limit.');
  let rows = [], bytes = prefixBytes, next = offset;
  const frame = (hasMore) => `${prefix}${rows.join(',')}],"events_next_offset":${next},"events_has_more":${Boolean(hasMore)}}`;
  for (const event of events) {
    const row = JSON.stringify(event), size = Buffer.byteLength(row) + 1;
    if (prefixBytes + size > MAX_FRAME_BYTES) throw new Error('An automation activity event exceeds the stream frame limit.');
    if (bytes + size > MAX_FRAME_BYTES) {
      yield { next, serialized: frame(true) };
      rows = [];
      bytes = prefixBytes;
    }
    rows.push(row);
    bytes += size;
    next++;
  }
  yield { next, serialized: frame(more) };
}

/** A bounded connection observes durable rows; disconnect never cancels work.
 * The read port rechecks project/code permissions on every snapshot/page. */
async function* streamAutomationActivity({ read, cursor = 0, initial, signal, wait = pause, now = Date.now, maxDurationMs = 180000 }) {
  let offset = activityCursor(cursor), snapshot = initial, previous = '', heartbeat = now();
  const started = now();
  try {
    while (!signal?.aborted && now() - started < maxDurationMs) {
      snapshot ||= await read(offset);
      if (signal?.aborted) return;
      for (const { next, serialized } of activityFrames(snapshot, offset)) {
        if (signal?.aborted) return;
        if (serialized !== previous) yield `id: ${next}\nevent: activity\ndata: ${serialized}\n\n`;
        offset = next;
        previous = serialized;
      }
      if (snapshot.events_has_more) { snapshot = undefined; continue; }
      if (!activeStatus.has(snapshot.status)) { yield 'event: complete\ndata: {}\n\n'; return; }
      if (now() - heartbeat >= 10000) { yield ': keepalive\n\n'; heartbeat = now(); }
      await wait(750, undefined, { signal });
      snapshot = undefined;
    }
    if (!signal?.aborted) yield 'event: reconnect\ndata: {}\n\n';
  } catch (error) {
    const status = Number(error?.statusCode || error?.status);
    if (!signal?.aborted) yield `event: unavailable\ndata: ${[401, 403, 404].includes(status) ? JSON.stringify({ status }) : '{}'}\n\n`;
  }
}

module.exports = { activityCursor, streamAutomationActivity };
