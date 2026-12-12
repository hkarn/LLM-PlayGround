/* LLM PlayGround: The provider adapter: fills the provider's request template, sends it, and reads answers through its response map. */
import { ep, provider, TEMPLATES } from './core/providers.js';
import { callApi, curlFor } from './core/api.js';
import { fileToDataUrl } from './core/helpers.js';

// An endpoint's settings: the shared OpenAI-standard template (providers/openai-standard.json)
// with the provider file's own endpoints[kind] laid over it, plus where to send it.
export function spec(kind, id) {
  const std = TEMPLATES.endpoints?.[kind] || {};
  const own = provider(id).endpoints?.[kind] || {};
  const { path, base } = ep(kind, id);
  return { body: 'json', files: [], drops: [], ...std, ...own, path, base };
}

const empty = (v) => v === undefined || v === null || v === '';

function get(vars, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), vars);
}

// Fills a request template. "{{name}}" alone keeps the value's type, and the key is left out when
// it is missing or empty; text around {{…}} makes a string. {each, as} maps a list (each entry is
// "item"; inside a list, an {each, as} entry adds its items to that list, and the list is left out
// when such entries give nothing); a "..." key copies an object's keys in at that point (overwriting
// earlier keys in place).
export function fill(tpl, vars) {
  if (typeof tpl === 'string') {
    const whole = tpl.match(/^\{\{([\w.]+)\}\}$/);
    if (whole) {
      const v = get(vars, whole[1]);
      return empty(v) ? undefined : v;
    }
    return tpl.replace(/\{\{([\w.]+)\}\}/g, (_, p) => (empty(get(vars, p)) ? '' : String(get(vars, p))));
  }
  if (Array.isArray(tpl)) {
    const isEach = (t) => Boolean(t && typeof t === 'object' && !Array.isArray(t) && t.each);
    const list = tpl.flatMap((t) => (isEach(t) ? (fill(t, vars) || []) : [fill(t, vars)])).filter((v) => v !== undefined);
    return !list.length && tpl.some(isEach) ? undefined : list;
  }
  if (tpl && typeof tpl === 'object') {
    if (tpl.each) {
      const list = get(vars, tpl.each);
      if (!Array.isArray(list) || !list.length) return undefined;
      return list.map((item) => fill(tpl.as, { ...vars, item }));
    }
    // Every key keeps its place (an empty one too, until the end), so a "..." spread that sets a
    // key overwrites it in place, as a JavaScript object spread does.
    const out = {};
    for (const [k, t] of Object.entries(tpl)) {
      if (k === '...') {
        const obj = fill(t, vars);
        if (obj && typeof obj === 'object') Object.assign(out, obj);
        continue;
      }
      out[k] = fill(t, vars);
    }
    for (const k of Object.keys(out)) if (empty(out[k])) delete out[k];
    return out;
  }
  return tpl;
}

// "$.a.b[0].c" and "[*]" paths into a response.
export function pick(data, path) {
  const steps = path.replace(/^\$\.?/, '').match(/[^.[\]]+|\[\*\]|\[\d+\]/g) || [];
  let cur = [data];
  let many = false;
  for (const s of steps) {
    if (s === '[*]') { cur = cur.flatMap((x) => (Array.isArray(x) ? x : [])); many = true; continue; }
    const key = s.startsWith('[') ? Number(s.slice(1, -1)) : s;
    cur = cur.map((x) => (x == null ? undefined : x[key]));
  }
  return many ? cur.filter((x) => x !== undefined) : cur[0];
}

// The answer in the app's own terms, e.g. { text, model, usage } for chat or { images: [{ b64, url,
// mime, revised }], usage } for images, whatever shape the provider sends.
export function read(kind, resp, id) {
  const out = {};
  for (const [key, rule] of Object.entries(spec(kind, id).response || {})) {
    if (typeof rule === 'string') out[key] = pick(resp?.data, rule);
    else if (rule?.path) {
      const items = pick(resp?.data, rule.path);
      out[key] = (Array.isArray(items) ? items : []).map((it) => Object.fromEntries(Object.entries(rule.as).map(([k, p]) => [k, pick(it, p)])));
    }
  }
  if (Array.isArray(out.text)) out.text = out.text.map((p) => p?.text ?? '').join(''); // content given as parts
  return out;
}

const placeholder = (f) => `<${f.name || 'file'} as base64 data URL>`;
const hasBlob = (v) => v instanceof Blob || (Array.isArray(v) ? v.some(hasBlob) : Boolean(v) && typeof v === 'object' && Object.values(v).some(hasBlob));
async function mapBlobs(v, fn) {
  if (v instanceof Blob) return fn(v);
  if (Array.isArray(v)) return Promise.all(v.map((x) => mapBlobs(x, fn)));
  if (v && typeof v === 'object') return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await mapBlobs(x, fn)])));
  return v;
}

const describe = (f) => `${f.name} (${f.type || 'unknown type'}, ${(f.size / 1024).toFixed(1)} KB)`;

// Sends one request of `kind` built from `input` (field values, plus lists of Files such as images).
// Returns { resp, request, curl, dropped }: request and curl are what was sent, with file contents
// shortened for display; dropped lists inputs this endpoint cannot take. `provider` (an id) sends it
// to that provider instead of the selected one; read() and follow() take it the same way.
// The new text and reasoning text in one chunk of a streamed chat answer, for an app that shows the
// answer while it arrives (send's onEvent). Same reading as assembleChat below.
const deltaParts = (d) => {
  const r = d.reasoning ?? d.reasoning_content;
  return { text: typeof d.content === 'string' ? d.content : '', reasoning: typeof r === 'string' ? r : '' };
};
export function chatDelta(e) {
  const out = { text: '', reasoning: '' };
  for (const c of (e && typeof e === 'object' && e.choices) || []) {
    const d = deltaParts(c.delta || c.message || {});
    out.text += d.text;
    out.reasoning += d.reasoning;
  }
  return out;
}

// A streamed chat answer (server-sent events, OpenAI style: chunks with choices[].delta) put back
// together as the chat.completion the app reads: the text, the reasoning text (delta.reasoning or
// delta.reasoning_content), tool calls joined by index, the finish reason, and the usage from the
// last chunk that has it. An error event is kept as `error`. `events` counts the chunks.
export function assembleChat(events) {
  const msg = { role: 'assistant', content: '' };
  const out = { object: 'chat.completion' };
  let reasoning = '';
  const tools = [];
  let finish = null;
  for (const e of events) {
    if (!e || typeof e !== 'object') continue;
    if (e.error) out.error = e.error;
    if (e.id && !out.id) out.id = e.id;
    if (e.model) out.model = e.model;
    if (e.created && !out.created) out.created = e.created;
    if (e.usage) out.usage = e.usage;
    for (const c of e.choices || []) {
      const d = c.delta || c.message || {};
      const part = deltaParts(d);
      msg.content += part.text;
      reasoning += part.reasoning;
      for (const t of d.tool_calls || []) {
        const i = Number.isInteger(t.index) ? t.index : tools.length;
        const cur = tools[i] ||= { id: t.id, type: t.type || 'function', function: { name: '', arguments: '' } };
        if (t.id) cur.id = t.id;
        if (t.function?.name) cur.function.name += t.function.name;
        if (t.function?.arguments) cur.function.arguments += t.function.arguments;
      }
      if (c.finish_reason) finish = c.finish_reason;
    }
  }
  if (reasoning) msg.reasoning = reasoning;
  if (tools.length) msg.tool_calls = tools.filter(Boolean);
  out.choices = [{ index: 0, message: msg, finish_reason: finish }];
  out.streamed = { events: events.length };
  return out;
}

// stream: ask for the answer as a stream (chat only), so the connection is never silent while the
// model works: a VPN or proxy that drops silent connections (NordVPN: about 60 s) then can't cut a
// long answer. The answer comes back assembled, as a normal one would. onEvent sees each chunk.
export async function send(kind, input, { signal, provider: id, stream = false, onEvent } = {}) {
  const s = spec(kind, id);
  if (stream && kind === 'chat') {
    // The template has stream and stream_options; a provider that refuses stream_options sets
    // chat.streamOptions to false in its file.
    input = { ...input, stream: true, stream_options: s.streamOptions === false ? undefined : (s.streamOptions || { include_usage: true }) };
  }
  const dropped = s.drops.filter((k) => !empty(input[k]));
  if (s.body === 'multipart') {
    const fields = fill(s.request, input) || {};
    const fd = new FormData();
    const parts = [];
    for (const f of s.files) {
      const list = f.each ? (input[f.each] || []) : (input[f.one] ? [input[f.one]] : []);
      for (const file of list) parts.push({ f, file });
    }
    const addFields = () => { for (const [k, v] of Object.entries(fields)) fd.append(k, String(v)); };
    if (!s.filesFirst) addFields();
    for (const { f, file } of parts) fd.append(f.field, file, file.name);
    if (s.filesFirst) addFields();
    const resp = await callApi(s.path, { provider: id, base: s.base, formData: fd, signal });
    const shownFiles = {};
    for (const f of s.files) {
      const shown = parts.filter((p) => p.f === f).map((p) => describe(p.file));
      if (shown.length) shownFiles[f.field] = f.each ? shown : shown[0];
    }
    const request = s.filesFirst ? { ...shownFiles, ...fields } : { ...fields, ...shownFiles };
    const fileFields = parts.map((p) => [p.f.field, `@${p.file.name}`]);
    const curl = curlFor(s.path, { provider: id, base: s.base, formFields: s.filesFirst ? [...fileFields, ...Object.entries(fields)] : [...Object.entries(fields), ...fileFields] });
    return { resp, request, curl, dropped };
  }
  // JSON: lists of Files become items with a name and, when the template uses it, a data URL. A
  // File anywhere else in an input the template uses becomes its data URL. The shown copy gets a
  // placeholder instead of the data.
  const tplText = JSON.stringify(s.request);
  const real = { ...input };
  const shown = { ...input };
  for (const [k, v] of Object.entries(input)) {
    if (Array.isArray(v) && v.length && v[0] instanceof Blob) {
      // A data URL is made only when the template reads one for this input: {{item.dataUrl}} in a
      // list, or one file of it such as {{first_frame.0.dataUrl}} (a provider that takes a single picture).
      const needsData = tplText.includes('{{item.dataUrl}}') || new RegExp('\\{\\{' + k + '\\.\\d+\\.dataUrl\\}\\}').test(tplText);
      real[k] = await Promise.all(v.map(async (file) => ({ name: file.name, dataUrl: needsData ? await fileToDataUrl(file) : undefined })));
      shown[k] = v.map((file) => ({ name: file.name, dataUrl: placeholder(file) }));
    } else if (hasBlob(v) && (tplText.includes(`{{${k}}}`) || tplText.includes(`{{${k}.`))) {
      real[k] = await mapBlobs(v, fileToDataUrl);
      shown[k] = await mapBlobs(v, placeholder);
    }
  }
  const body = fill(s.request, real) || {};
  const request = fill(s.request, shown) || {};
  const resp = await callApi(s.path, { provider: id, base: s.base, json: body, signal, onEvent });
  if (resp.streamed) {
    resp.data = assembleChat(resp.data.events);
    // A stream can start with 200 and still end in an error event, with no answer.
    if (resp.data.error && !resp.data.choices[0].message.content) resp.ok = false;
  }
  return { resp, request, curl: curlFor(s.path, { provider: id, base: s.base, json: request }), dropped };
}

// A follow-up GET of an async job, e.g. follow('video', 'poll', { id }): the path is the endpoint's
// own path plus its `poll` or `content` template, with the values URL-encoded.
export function follow(kind, step, vars, { signal, provider: id } = {}) {
  const s = spec(kind, id);
  const enc = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, encodeURIComponent(v)]));
  return callApi(`${s.path}${fill(s[step], enc)}`, { provider: id, base: s.base, method: 'GET', signal });
}
