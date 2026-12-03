const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_ENTRY = 0x04034b50;
const supportedMethods = new Set([0, 8]);
const decoder = new TextDecoder('utf-8', { fatal:true });

export const API_HAR_ARCHIVE_LIMITS = Object.freeze({ maxArchiveBytes:20 * 1024 * 1024, maxArchiveEntries:1_000 });

const invalid = () => new Error('The HAR ZIP has an invalid or unsupported archive structure. Extract a single HAR file and try again.');
const validPath = path => path && !/^[\/]|[\\\x00-\x1f\x7f]|^[A-Za-z]:/.test(path)
  && path.replace(/\/$/, '').split('/').every(part => part && part !== '.' && part !== '..');

function directory(bytes) {
  const data = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u16 = offset => data.getUint16(offset,true);
  const u32 = offset => data.getUint32(offset,true);
  let end = -1;
  for (let offset = bytes.length-22; offset >= Math.max(0,bytes.length-22-65_535); offset--) {
    if (u32(offset) === END_OF_DIRECTORY && offset+22+u16(offset+20) === bytes.length) { end = offset; break; }
  }
  if (end < 0 || u16(end+4) || u16(end+6) || u16(end+8) !== u16(end+10)) throw invalid();
  const count = u16(end+10);
  const start = u32(end+16);
  if (count > API_HAR_ARCHIVE_LIMITS.maxArchiveEntries || start+u32(end+12) !== end) throw invalid();
  const entries = new Map();
  let offset = start;
  for (let index=0; index<count; index++) {
    if (offset+46 > end || u32(offset) !== DIRECTORY_ENTRY) throw invalid();
    const filenameSize = u16(offset+28);
    const nameEnd = offset+46+filenameSize;
    const next = nameEnd+u16(offset+30)+u16(offset+32);
    const local = u32(offset+42);
    const method = u16(offset+10);
    const flags = u16(offset+8);
    const size = u32(offset+24);
    const compressed = u32(offset+20);
    if (next > end || u16(offset+34) || local+30 > start || u32(local) !== LOCAL_ENTRY || flags & 0x41
      || u16(local+6) !== flags || u16(local+8) !== method || u16(local+26) !== filenameSize
      || size === 0xffffffff || compressed === 0xffffffff) throw invalid();
    const name = decoder.decode(bytes.subarray(offset+46,nameEnd));
    const dataStart = local+30+filenameSize+u16(local+28);
    if (!validPath(name) || entries.has(name) || decoder.decode(bytes.subarray(local+30,local+30+filenameSize)) !== name
      || dataStart+compressed > start || (u32(offset+38) >>> 16 & 0xf000) === 0xa000) throw invalid();
    entries.set(name,{ method, size, crc:u32(offset+16), content:bytes.subarray(dataStart,dataStart+compressed) });
    offset = next;
  }
  if (offset !== end) throw invalid();
  return entries;
}

const crcTable = Uint32Array.from({length:256},(_,index) => {
  let value = index;
  for (let bit=0;bit<8;bit++) value = value >>> 1 ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const value of bytes) crc = crc >>> 8 ^ crcTable[(crc ^ value) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

async function readText(entry, remaining) {
  if (!entry || !supportedMethods.has(entry.method)) throw invalid();
  if (entry.size > remaining) throw new Error('The expanded HAR and attached request bodies exceed 2 MB. Split your capture into smaller sources.');
  let bytes = entry.content;
  if (entry.method === 8) {
    let inflater;
    try { inflater = new DecompressionStream('deflate-raw'); }
    catch { throw new Error('ZIP decompression is unavailable here. Extract and upload the HAR file.'); }
    const stream = new Blob([entry.content]).stream().pipeThrough(inflater).getReader();
    bytes = new Uint8Array(entry.size);
    let offset = 0;
    try {
      for (;;) {
        const {done,value} = await stream.read();
        if (done) break;
        if (offset+value.length > bytes.length) throw invalid();
        bytes.set(value,offset);
        offset += value.length;
      }
      if (offset !== bytes.length) throw invalid();
    } catch { await stream.cancel().catch(()=>{}); throw invalid(); }
  }
  if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) throw invalid();
  try { return decoder.decode(bytes); }
  catch { throw new Error('The HAR and attached request bodies must be UTF-8 text. Prepare binary requests manually.'); }
}

/** Read only the HAR and request bodies it references. Response attachments
 * and unrelated archive members never enter the authoring input. */
export async function readHarArchive(contents, { maxBytes, maxRequests }) {
  const bytes = new Uint8Array(contents);
  if (bytes.length > API_HAR_ARCHIVE_LIMITS.maxArchiveBytes) throw new Error('HAR ZIP archives are limited to 20 MB. Split the source or extract the HAR file.');
  let entries;
  try { entries = directory(bytes); } catch { throw invalid(); }
  const names = [...entries.keys()].filter(name=>/\.har$/i.test(name) && !name.startsWith('__MACOSX/') && !name.split('/').at(-1).startsWith('.'));
  if (names.length !== 1) throw new Error('A HAR ZIP must contain exactly one .har file. Import multiple captures separately.');
  const [name] = names;
  const original = await readText(entries.get(name),maxBytes);
  let document;
  try { document = JSON.parse(original); } catch { throw new Error('The archive does not contain valid HAR JSON.'); }
  if (!Array.isArray(document?.log?.entries)) throw new Error('The archive does not contain a HAR request log.');
  if (document.log.entries.length > maxRequests) throw new Error(`This source exceeds ${maxRequests} requests. Split the capture into smaller cases.`);
  const prefix = name.slice(0,name.lastIndexOf('/')+1);
  let remaining = maxBytes-entries.get(name).size;
  const attachments = new Map();
  for (const entry of document.log.entries) {
    const post = entry?.request?.postData;
    if (post?.text != null || post?._file == null) continue;
    const file = post._file;
    if (typeof file !== 'string' || !validPath(file) || file.endsWith('/')) throw invalid();
    const key = entries.has(prefix+file) ? prefix+file : file;
    if (!attachments.has(key)) {
      const member = entries.get(key);
      if (!member) throw new Error('An attached HAR request body is missing from the archive. Export the complete HAR ZIP.');
      if (post.encoding === 'base64' || /octet-stream|multipart\/form-data/i.test(post.mimeType || '')) throw new Error('HAR binary and multipart bodies require manual setup. No requests were imported.');
      attachments.set(key,await readText(member,remaining));
      remaining -= member.size;
    }
    post.text = attachments.get(key);
    delete post._file;
  }
  return JSON.stringify(document);
}
