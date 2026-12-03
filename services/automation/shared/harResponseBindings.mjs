const sensitive = /credential|password|cookie|authorization|secret|token|csrf|session|api[_-]?key/i;
const identifier = /^(?:(?:[a-z][a-z0-9_]*)(?:Id|ID|Identifier)|[a-z][a-z0-9_-]*[_-](?:id|identifier)|id)$/;
const opaqueValue = value => typeof value === 'string' && (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
  || /^(?=.*[a-z])(?=.*\d)[a-z0-9_-]{20,100}$/i.test(value));
const urlAt = value => {
  try { const url = new URL(value); return url.protocol === 'https:' || url.protocol === 'http:' ? url : undefined; }
  catch { return undefined; }
};

function responseIdentifiers(response) {
  const content = response?.content;
  if (!(Number(response?.status) >= 200 && Number(response?.status) < 300) || content?.encoding || !/[/+]json(?:;|$)/i.test(content?.mimeType || '')
      || typeof content.text !== 'string' || content.text.length > 64000) return [];
  let body;
  try { body = JSON.parse(content.text); } catch { return []; }
  const matches = [];
  let visited = 0;
  const scan = (object, parents = []) => {
    if (!object || typeof object !== 'object' || Array.isArray(object) || parents.length > 4 || visited > 300) return;
    for (const [key,value] of Object.entries(object)) {
      if (++visited > 300) return;
      if (!/^[a-z_][a-z0-9_]{0,70}$/i.test(key) || sensitive.test(key) || ['constructor','prototype','__proto__'].includes(key)) continue;
      const path = [...parents,key];
      if (identifier.test(key) && opaqueValue(value)) matches.push({key,path:'$.'+path.join('.'),value});
      else scan(value,path);
    }
  };
  scan(body);
  return visited > 300 ? [] : matches;
}

/** Use strong same-origin observations to replace a stale recorded ID. Raw
 * response bodies are discarded after review and never become assertions. */
export function inferHarResponseBindings(steps, entries) {
  const sources = new Map();
  const occupied = new Set((JSON.stringify(steps).match(/@r\.[a-z][\w-]*/gi) || []).map(name => name.toLowerCase()));
  let bindings = 0;
  steps.forEach((step,index) => {
    const request = step.api_request;
    const target = urlAt(request.url);
    if (!target || target.origin.includes('@') || bindings >= 100) return;
    const capture = (value, field) => {
      if (!opaqueValue(value) || bindings >= 100) return undefined;
      const match = sources.get(`${target.origin}\n${value}`);
      if (!match || field && field.toLowerCase() !== match.key.toLowerCase()) return undefined;
      const outputs = match.step.api_request.captures;
      let output = outputs.find(item => item.path === match.path);
      if (!output) {
        const base = `@r.har_${match.step.step_order}_${match.key.toLowerCase()}_${outputs.length + 1}`;
        let parameter = base, suffix = 1;
        while (occupied.has(parameter)) parameter = `${base}_${++suffix}`;
        occupied.add(parameter);
        output = { path:match.path,parameter };
        outputs.push(output);
      }
      bindings++;
      return output.parameter;
    };
    const boundary = request.url.search(/[?#]/);
    const route = boundary < 0 ? request.url : request.url.slice(0,boundary);
    const tail = boundary < 0 ? '' : request.url.slice(boundary);
    const authority = /^https?:\/\/[^/]+/i.exec(route)?.[0];
    if (authority) {
      const targetPath = route.slice(authority.length).split('/').map(segment => {
        let value;
        try { value = decodeURIComponent(segment); } catch { return segment; }
        const parameter = capture(value);
        return parameter ? `{${parameter}}` : segment;
      });
      request.url = authority+targetPath.join('/')+tail;
    }
    for (const row of request.query_params || []) {
      if (!sensitive.test(row.key)) row.value = capture(row.value,row.key) || row.value;
    }
    for (const match of responseIdentifiers(entries[index]?.response)) {
      const key = `${target.origin}\n${match.value}`;
      sources.set(key,sources.has(key)?null:{...match,step});
    }
  });
  return bindings;
}
