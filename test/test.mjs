import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-context-trim-test-'));
const home = join(tempRoot, 'home');
process.env.DSH_HOME = home;
mkdirSync(home, { recursive: true });
process.once('exit', () => rmSync(tempRoot, { recursive: true, force: true }));

cpSync(join(root, 'index.js'), join(tempRoot, 'dsh-context-trim-host.mjs'));
const { apply } = await import(pathToFileURL(join(tempRoot, 'dsh-context-trim-host.mjs')).href + '?v=' + Date.now());

// ---------- fakes ----------
class FakeSession {
  constructor(id, events) {
    this.id = id;
    this.events = events.map((e, i) => ({ seq: i, time: 0, type: e.type, data: e.data }));
    this.appends = [];
    this.surface = { nodes: this.events.map((e) => e.seq), replaceGeneration: 0 };
  }
  eventAt(seq) { return this.events[seq]; }
  async readEvents(from, to) { return this.events.slice(from ?? 0, to ?? this.events.length); }
  append(type, data, opts) {
    const seq = this.events.length;
    this.appends.push({ type, data, opts });
    const messageTypes = new Set(['user/message', 'assistant/message', 'system/message', 'developer/message', 'tool/result']);
    if (messageTypes.has(type)) {
      if (!opts || !opts.surfaceOp) throw new Error('surface op required for ' + type);
      const message = type === 'user/message' ? data : data.message;
      if (!message || typeof message.id !== 'string') throw new Error('lacks an identified message');
      if (type === 'system/message' && message.source?.kind !== 'system-prompt') throw new Error('system message must have system-prompt source');
      if (type === 'user/message' && message.role !== 'user') throw new Error('user message role');
      if (type === 'assistant/message' && message.role !== 'assistant') throw new Error('assistant role');
      const op = opts.surfaceOp;
      if (op === 'append') {
        this.events.push({ seq, time: 0, type, data });
        this.surface.nodes.push(seq);
        return this.events[seq];
      }
      if (op && op.op === 'replace') {
        const { startSeq, endSeq } = op;
        const nodes = this.surface.nodes;
        const startIdx = nodes.indexOf(startSeq);
        const endIdx = nodes.indexOf(endSeq);
        if (startIdx < 0 || endIdx < 0) throw new Error('surface replace: start seq ' + startSeq + ' not found in surface');
        if (startIdx > endIdx) throw new Error('surface replace: start after end');
        const shadowed = nodes.slice(startIdx, endIdx + 1);
        const sources = opts.sourceEventSeqs;
        if (!Array.isArray(sources) || sources.length === 0) throw new Error('surface replace: sourceEventSeqs required');
        if (new Set(sources).size !== sources.length) throw new Error('surface replace: duplicate sourceEventSeqs');
        for (const s of shadowed) if (!sources.includes(s)) throw new Error('surface replace: shadowed seq ' + s + ' missing');
        for (const s of sources) if (!(s < seq)) throw new Error('surface replace: sourceEventSeqs must be earlier');
        const first = this.events[nodes[0]];
        if (startIdx === 0 && first?.type === 'system/message' && !(type === 'system/message' && startSeq === endSeq)) {
          throw new Error('surface replace: node 0 holds the system prompt');
        }
        if (type === 'tool/result' && startSeq !== endSeq) throw new Error('tool/result replace only single node');
        this.events.push({ seq, time: 0, type, data });
        nodes.splice(startIdx, endIdx - startIdx + 1, seq);
        this.surface.replaceGeneration += 1;
        return this.events[seq];
      }
      throw new Error('unknown surface op');
    }
    const event = { seq, time: 0, type, data };
    this.events.push(event);
    return event;
  }
  deriveMessages() {
    const out = [];
    for (const seq of this.surface.nodes) {
      const event = this.events[seq];
      if (!event) continue;
      let message = null;
      if (event.type === 'user/message') message = event.data;
      else if (['assistant/message', 'system/message', 'developer/message', 'tool/result'].includes(event.type)) message = event.data?.message;
      if (!message) continue;
      if (message.role === 'system' && (!message.content || message.content.length === 0)) continue;
      out.push(message);
    }
    return out;
  }
}

let idCounter = 0;
const nextId = (p) => p + '-' + (++idCounter);
let callCounter = 0;
function userMessage(text, kind = 'user') { return { id: nextId('u'), role: 'user', source: { kind }, content: [{ type: 'text', text }] }; }
function systemMessage(text) { return { id: nextId('sys'), role: 'system', source: { kind: 'system-prompt' }, content: text ? [{ type: 'text', text }] : [] }; }
function assistantMessage(text, toolCalls = 0) {
  const content = [];
  if (text) content.push({ type: 'text', text });
  for (let i = 0; i < toolCalls; i += 1) content.push({ type: 'tool-call', callId: 'call-' + (++callCounter), name: 'bash', arguments: '{}' });
  return { id: nextId('a'), role: 'assistant', source: { kind: 'model', provider: 'p', model: 'm' }, content };
}
const evAssistant = (text, toolCalls = 0) => ({ type: 'assistant/message', data: { turn: 1, step: 0, message: assistantMessage(text, toolCalls) } });
const evUser = (text, kind = 'user') => ({ type: 'user/message', data: userMessage(text, kind) });
const evSystem = (text) => ({ type: 'system/message', data: { turn: 1, step: 0, message: systemMessage(text) } });
const evToolResult = (callId) => ({ type: 'tool/result', data: { turn: 1, step: 0, message: { id: nextId('t'), role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId, content: [{ type: 'text', text: 'ok' }] } } });
const textOf = (m) => (m?.content ?? []).filter((b) => b?.type === 'text').map((b) => b.text).join('');
function conversation(n) {
  const titles = ['Q1 alpha', 'Q2 beta', 'Q3 gamma'];
  const events = [evSystem('SYS')];
  for (let i = 0; i < n; i += 1) { events.push(evUser(titles[i])); events.push(evAssistant('A' + (i + 1))); }
  return events;
}
const findNotice = (session) => session.deriveMessages().find((m) => m.source?.kind === 'dsh-context-trim' && m.source?.form === 'notice');

// ---------- ctx ----------
const services = { routes: [], sections: [], listeners: {}, logs: [], disposers: [] };
const ctx = {
  logger: { warn: (...a) => services.logs.push(a.map(String).join(' ')) },
  effect(fn, label) { const d = fn(); if (typeof d === 'function') services.disposers.push([label, d]); return d; },
  on(event, handler) { (services.listeners[event] ??= []).push(handler); },
  webServer: { register(spec) { services.routes.push(spec); return () => {}; } },
  systemPrompt: {
    getSectionOrder(name) { return name === 'DEPLOYMENT_PERSONA_SUFFIX' ? 10200 : undefined; },
    section(s) { services.sections.push(s); return () => {}; },
  },
  inject(deps, cb) { if (deps.every((d) => d in ctx)) cb(ctx); },
};
apply(ctx);
const onPreStep = services.listeners['agent/pre-step'][0];
const route = services.routes[0];

function makeReq(method, url, chunks = []) {
  const req = {
    method, url, yielded: 0, destroyCalled: false,
    destroy() { req.destroyCalled = true; },
    async *[Symbol.asyncIterator]() { for (const c of chunks) { req.yielded += 1; yield Buffer.from(c); } },
  };
  return req;
}
function makeRes() {
  const res = {
    statusCode: 0, headers: {}, body: '', writableEnded: false,
    setHeader(name, value) { res.headers[String(name).toLowerCase()] = String(value); },
    end(body) { res.writableEnded = true; res.body = body ?? ''; },
  };
  return res;
}
async function callRoute(method, url, chunks = []) {
  const req = makeReq(method, url, chunks);
  const res = makeRes();
  await route.handler(req, res);
  let payload = null;
  try { payload = JSON.parse(res.body); } catch { payload = null; }
  return { req, res, payload };
}
const api = (method, url, body) => callRoute(method, url, body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]);
async function setSettings(sessionId, settings) {
  const out = await api('POST', '/dsh-context-trim/state', { session: sessionId, settings });
  if (out.res.statusCode !== 200) throw new Error('setSettings failed: ' + out.res.statusCode + ' ' + out.res.body);
  return out.payload.settings;
}
async function runPreStep(session, claimedMessages, extra = {}) {
  const payload = { agent: { session }, messages: claimedMessages, turn: 2, step: 0, signal: { aborted: false }, modelSelection: {}, ...extra };
  const decision = { kind: 'enter', messages: claimedMessages };
  const out = await onPreStep(payload, async () => decision);
  return { out, decision };
}

let passed = 0, failed = 0;
function check(name, cond, extra) { if (cond) { passed += 1; console.log('PASS ' + name); } else { failed += 1; console.log('FAIL ' + name + (extra !== undefined ? ' ' + JSON.stringify(extra) : '')); } }

// ---------- T0 wiring ----------
check('T0 route registered', services.routes.length === 1 && route.kind === 'prefix' && route.path === '/dsh-context-trim' && route.auth === 'required' && typeof route.handler === 'function');
check('T0 prompt section registered', services.sections.length === 1 && services.sections[0].name === 'dsh-context-trim:session-prompt' && services.sections[0].order === 10210 && services.sections[0].interpolate === false && typeof services.sections[0].text === 'function');
check('T0 pre-step listener registered', typeof onPreStep === 'function');

// ---------- T1 disabled ----------
{
  const session = new FakeSession('s-disabled', conversation(3));
  const claimed = [userMessage('Q4 delta')];
  const { out, decision } = await runPreStep(session, claimed);
  check('T1 disabled passthrough same decision', out === decision);
  check('T1 disabled surface untouched', session.surface.replaceGeneration === 0 && session.surface.nodes.length === 7 && session.events.length === 7);
}

// ---------- T2 keep=1 pending=1 (one completed turn + current turn) ----------
{
  await setSettings('s-keep1', { enabled: true, keepTurns: 1, mode: 'index', indexSize: 10, systemPrompt: '' });
  const session = new FakeSession('s-keep1', conversation(3));
  const claimed = [userMessage('Q4 delta')];
  const { out, decision } = await runPreStep(session, claimed);
  const notice = findNotice(session);
  const derived = session.deriveMessages();
  check('T2 decision untouched', out === decision && out.messages === claimed && claimed.length === 1);
  check('T2 surface keeps one completed turn', session.surface.nodes.length === 4 && session.surface.replaceGeneration === 1, session.surface.nodes);
  check('T2 notice titles', notice && textOf(notice).includes('已裁剪较早的 2 轮对话') && textOf(notice).includes('- Q1 alpha') && textOf(notice).includes('- Q2 beta') && !textOf(notice).includes('- Q3 gamma'), notice && textOf(notice));
  check('T2 notice summary', notice && typeof notice.source.summary === 'string' && notice.source.summary.length > 0);
  check('T2 derived messages keep Q3', derived.length === 4 && derived[0].role === 'system' && derived[1].source?.kind === 'dsh-context-trim' && textOf(derived[2]) === 'Q3 gamma' && derived[3].role === 'assistant', derived.map((m) => m.role + ':' + (m.source?.kind)));
  check('T2 raw log intact', session.events.length === 8 && session.events[1].data.source.kind === 'user' && session.events[1].data.content[0].text === 'Q1 alpha');
}

// ---------- T3 keep=2 pending=1 (two completed turns + current turn) ----------
{
  await setSettings('s-keep2a', { enabled: true, keepTurns: 2, mode: 'index', indexSize: 10, systemPrompt: '' });
  const session = new FakeSession('s-keep2a', conversation(3));
  await runPreStep(session, [userMessage('Q4 delta')]);
  const notice = findNotice(session);
  const derived = session.deriveMessages();
  const text = textOf(notice);
  check('T3 evicted one turn', session.surface.nodes.length === 6 && text.includes('已裁剪较早的 1 轮对话') && text.includes('- Q1 alpha') && !text.includes('- Q2 beta') && !text.includes('- Q3 gamma'), text);
  check('T3 Q2 Q3 kept', derived.length === 6 && textOf(derived[2]) === 'Q2 beta' && textOf(derived[4]) === 'Q3 gamma' && derived[5].role === 'assistant');
}

// ---------- T2b abort while reading events ----------
{
  await setSettings('s-abort', { enabled: true, keepTurns: 1, mode: 'index', indexSize: 10, systemPrompt: '' });
  const session = new FakeSession('s-abort', conversation(3));
  let aborted = false;
  const read = session.readEvents.bind(session);
  session.readEvents = async (...args) => { const events = await read(...args); aborted = true; return events; };
  const claimed = [userMessage('Q4 delta')];
  const { out, decision } = await runPreStep(session, claimed, { signal: { get aborted() { return aborted; } } });
  check('T2b decision untouched after abort', out === decision && claimed.length === 1);
  check('T2b abort during readEvents leaves surface untouched', session.surface.replaceGeneration === 0 && session.surface.nodes.length === 7 && session.appends.length === 0 && session.events.length === 7, { nodes: session.surface.nodes.length, appends: session.appends.length, events: session.events.length });
}

// ---------- T2c keep=0 keeps only the current request ----------
{
  await setSettings('s-keep0', { enabled: true, keepTurns: 0, mode: 'index', indexSize: 10, systemPrompt: '' });
  const session = new FakeSession('s-keep0', conversation(3));
  const claimed = [userMessage('Q4 delta')];
  const { out, decision } = await runPreStep(session, claimed);
  const notice = findNotice(session);
  const text = textOf(notice);
  check('T2c keep=0 trims all completed turns', session.surface.nodes.length === 2 && session.surface.replaceGeneration === 1 && text.includes('已裁剪较早的 3 轮对话') && text.includes('- Q1 alpha') && text.includes('- Q3 gamma'), text);
  check('T2c keep=0 leaves current request untouched', out === decision && out.messages === claimed && claimed.length === 1);
}

// ---------- T4 keep=2 pending=0 ----------
{
  await setSettings('s-keep2b', { enabled: true, keepTurns: 2, mode: 'index', indexSize: 10, systemPrompt: '' });
  const session = new FakeSession('s-keep2b', conversation(3));
  await runPreStep(session, []);
  const notice = findNotice(session);
  const derived = session.deriveMessages();
  check('T4 evicted one turn', session.surface.nodes.length === 6 && textOf(notice).includes('已裁剪较早的 1 轮对话') && textOf(notice).includes('- Q1 alpha'), textOf(notice));
  check('T4 Q2 Q3 kept in order', derived.length === 6 && textOf(derived[2]) === 'Q2 beta' && textOf(derived[4]) === 'Q3 gamma');
}

// ---------- T5 drop mode ----------
{
  await setSettings('s-drop', { enabled: true, keepTurns: 1, mode: 'drop', indexSize: 10, systemPrompt: '' });
  const session = new FakeSession('s-drop', conversation(3));
  await runPreStep(session, [userMessage('Q4 delta')]);
  const notice = findNotice(session);
  const derived = session.deriveMessages();
  check('T5 drop notice exact', notice && textOf(notice) === '〔上下文裁剪〕已裁剪较早的 2 轮对话。', notice && textOf(notice));
  check('T5 drop hides titles and keeps Q3', !textOf(notice).includes('Q1 alpha') && derived.length === 4 && textOf(derived[2]) === 'Q3 gamma');
}

// ---------- T6 index accumulation & cap ----------
{
  await setSettings('s-acc', { enabled: true, keepTurns: 0, mode: 'index', indexSize: 2, systemPrompt: '' });
  const session = new FakeSession('s-acc', conversation(3));
  await runPreStep(session, [userMessage('Q4 delta')]);
  const first = textOf(findNotice(session));
  check('T6 first trim capped to 2 titles', first.includes('已裁剪较早的 3 轮对话') && first.includes('- Q2 beta') && first.includes('- Q3 gamma') && !first.includes('- Q1 alpha'), first);
  session.append('user/message', userMessage('Q4 delta'), { surfaceOp: 'append' });
  session.append('assistant/message', { turn: 2, step: 0, message: assistantMessage('A4') }, { surfaceOp: 'append' });
  await runPreStep(session, [userMessage('Q5 epsilon')]);
  const derived = session.deriveMessages();
  const notice = findNotice(session);
  const text = textOf(notice);
  const noticeCount = derived.filter((m) => m.source?.kind === 'dsh-context-trim').length;
  check('T6 second trim accumulates count', text.includes('已裁剪较早的 4 轮对话'), text);
  check('T6 second trim keeps newest titles', text.includes('- Q3 gamma') && text.includes('- Q4 delta') && !text.includes('- Q2 beta'), text);
  check('T6 single notice on surface', noticeCount === 1 && derived.length === 2, derived.length);
  check('T6 raw notices kept in log', session.events.filter((e) => e.type === 'user/message' && e.data?.source?.kind === 'dsh-context-trim').length === 2);
}

// ---------- T7 tool continuation with one retained completed turn ----------
{
  await setSettings('s-tools', { enabled: true, keepTurns: 1, mode: 'index', indexSize: 10, systemPrompt: '' });
  const a2 = assistantMessage('', 1);
  const callId = a2.content[0].callId;
  const events = [evSystem('SYS'), evUser('Q1 alpha'), evAssistant('A1'), evUser('Q2 beta'), { type: 'assistant/message', data: { turn: 2, step: 0, message: a2 } }, evToolResult(callId)];
  const session = new FakeSession('s-tools', events);
  await runPreStep(session, []);
  const derived = session.deriveMessages();
  check('T7 keep=1 retains prior completed turn', session.surface.nodes.length === 6 && findNotice(session) === undefined, session.surface.nodes);
  check('T7 prior completed and current tool turn preserved', derived.length === 6 && textOf(derived[1]) === 'Q1 alpha' && textOf(derived[3]) === 'Q2 beta' && derived[4].content.some((b) => b.type === 'tool-call') && derived[5].role === 'tool', derived.map((m) => m.role));
}

// ---------- T7b keep=0 with active tool turn ----------
{
  await setSettings('s-tools0', { enabled: true, keepTurns: 0, mode: 'index', indexSize: 10, systemPrompt: '' });
  const a2 = assistantMessage('', 1);
  const callId = a2.content[0].callId;
  const events = [evSystem('SYS'), evUser('Q1 alpha'), evAssistant('A1'), evUser('Q2 beta'), { type: 'assistant/message', data: { turn: 2, step: 0, message: a2 } }, evToolResult(callId)];
  const session = new FakeSession('s-tools0', events);
  await runPreStep(session, []);
  const derived = session.deriveMessages();
  check('T7b keep=0 trims only completed turns', session.surface.nodes.length === 5 && textOf(findNotice(session)).includes('已裁剪较早的 1 轮对话'), session.surface.nodes);
  check('T7b keep=0 protects current tool turn', derived.length === 5 && textOf(derived[2]) === 'Q2 beta' && derived[3].content.some((b) => b.type === 'tool-call') && derived[4].role === 'tool', derived.map((m) => m.role));
}

// ---------- T8 tool pairing failure ----------
{
  await setSettings('s-badpair', { enabled: true, keepTurns: 1, mode: 'index', indexSize: 10, systemPrompt: '' });
  const session = new FakeSession('s-badpair', conversation(3));
  session.events[2] = { ...session.events[2], seq: 999 };
  const logsBefore = services.logs.length;
  const { out } = await runPreStep(session, [userMessage('Q4 delta')]);
  const newLogs = services.logs.slice(logsBefore).join(' | ');
  check('T8 trim skipped on corrupt surface', out.kind === 'enter' && session.surface.replaceGeneration === 0 && session.events.length === 7 && newLogs.includes('trim skipped: tool pairing check failed'), newLogs);
}

// ---------- T9 system delta marker ----------
{
  await setSettings('s-sysdelta', { enabled: true, keepTurns: 0, mode: 'index', indexSize: 10, systemPrompt: '' });
  const events = [evSystem('SYS'), evUser('Q1 alpha'), evAssistant('A1'), evSystem('EXTRA SYSTEM DELTA'), evUser('Q2 beta'), evAssistant('A2')];
  const session = new FakeSession('s-sysdelta', events);
  await runPreStep(session, [userMessage('Q3 gamma')], { turn: 5, step: 2 });
  const marker = session.events[6];
  const replaced = session.events[7];
  check('T9 marker appended first', marker && marker.type === 'system/message' && marker.data.turn === 5 && marker.data.step === 2 && marker.data.message.source.kind === 'system-prompt' && marker.data.message.content.length === 0, marker);
  check('T9 replace notice second', replaced && replaced.type === 'user/message' && replaced.data.source?.kind === 'dsh-context-trim' && replaced.data.source?.form === 'notice');
  const replaceCall = session.appends.find((c) => c.type === 'user/message' && c.opts?.surfaceOp?.op === 'replace');
  const sources = replaceCall?.opts?.sourceEventSeqs;
  check('T9 replace sources exclude marker and head', Array.isArray(sources) && !sources.includes(0) && !sources.includes(6) && sources.includes(1) && sources.includes(5), sources);
  check('T9 head untouched', session.surface.nodes[0] === 0 && session.events[0].data.message.content[0].text === 'SYS', session.surface.nodes);
  const derived = session.deriveMessages();
  check('T9 derived sys+notice', derived.length === 2 && derived[1].source?.kind === 'dsh-context-trim', derived.map((m) => m.role));
  check('T9 trimmed count correct', textOf(findNotice(session)).includes('已裁剪较早的 2 轮对话'), textOf(findNotice(session)));
}

// ---------- T10 missing turn/step ----------
{
  await setSettings('s-nomarker', { enabled: true, keepTurns: 0, mode: 'index', indexSize: 10, systemPrompt: '' });
  const events = [evSystem('SYS'), evUser('Q1 alpha'), evAssistant('A1'), evSystem('EXTRA SYSTEM DELTA'), evUser('Q2 beta'), evAssistant('A2')];
  const session = new FakeSession('s-nomarker', events);
  const logsBefore = services.logs.length;
  await runPreStep(session, [userMessage('Q3 gamma')], { turn: undefined, step: undefined });
  const newLogs = services.logs.slice(logsBefore).join(' | ');
  check('T10 trim skipped without turn/step', session.surface.replaceGeneration === 0 && session.events.length === 6 && newLogs.includes('missing turn/step'), newLogs);
}

// ---------- T11 prompt section ----------
{
  const sec = services.sections[0];
  check('T11 default disabled prompt empty', sec.text({ session: { id: 's-prompt' } }) === '');
  await setSettings('s-prompt', { enabled: true, systemPrompt: 'You are a note keeper.' });
  check('T11 enabled prompt returned', sec.text({ session: { id: 's-prompt' } }) === 'You are a note keeper.');
  check('T11 other session empty', sec.text({ session: { id: 'another' } }) === '');
  await setSettings('s-prompt', { enabled: true, systemPrompt: '   ' });
  check('T11 whitespace prompt empty', sec.text({ session: { id: 's-prompt' } }) === '');
  await setSettings('s-prompt', { enabled: false, systemPrompt: 'x' });
  check('T11 disabled prompt empty again', sec.text({ session: { id: 's-prompt' } }) === '');
  check('T11 no context safe', sec.text(undefined) === '' && sec.text({}) === '');
}

// ---------- T12 routes ----------
{
  const g0 = await api('GET', '/dsh-context-trim/state');
  check('T12 GET missing session 400', g0.res.statusCode === 400 && g0.payload?.error === 'missing session');
  check('T12 response headers', g0.res.headers['cache-control'] === 'no-store' && g0.res.headers['x-content-type-options'] === 'nosniff' && String(g0.res.headers['content-type']).includes('application/json'));
  const g1 = await api('GET', '/dsh-context-trim/state?session=%20%20');
  check('T12 GET blank session 400', g1.res.statusCode === 400 && g1.payload?.error === 'missing session');
  const g2 = await api('GET', '/dsh-context-trim/state?session=' + 'a'.repeat(513));
  check('T12 GET long session 400', g2.res.statusCode === 400 && g2.payload?.error === 'missing session');
  const g3 = await api('GET', '/dsh-context-trim/state?session=s-route');
  const st = g3.payload?.settings;
  check('T12 GET defaults', g3.res.statusCode === 200 && g3.payload.ok === true && st.enabled === false && st.keepTurns === 1 && st.mode === 'index' && st.indexSize === 10 && st.systemPrompt === '' && g3.payload.limits.maxKeepTurns === 50 && g3.payload.limits.maxIndexSize === 50, st);
  const p0 = await api('POST', '/dsh-context-trim/state', { session: 's-clamp', settings: { enabled: 'yes', keepTurns: 999, mode: 'weird', indexSize: -3, systemPrompt: 'x'.repeat(20001) } });
  const s0 = p0.payload?.settings;
  check('T12 POST clamp', p0.res.statusCode === 200 && s0.enabled === false && s0.keepTurns === 50 && s0.mode === 'index' && s0.indexSize === 1 && s0.systemPrompt.length === 20000, s0 && { enabled: s0.enabled, keepTurns: s0.keepTurns, mode: s0.mode, indexSize: s0.indexSize, len: s0.systemPrompt.length });
  const g4 = await api('GET', '/dsh-context-trim/state?session=s-clamp');
  check('T12 GET reflects POST', g4.payload?.settings?.keepTurns === 50 && g4.payload.settings.indexSize === 1);
  const pZero = await api('POST', '/dsh-context-trim/state', { session: 's-zero', settings: { enabled: true, keepTurns: -5, mode: 'drop', indexSize: 10, systemPrompt: '' } });
  check('T12 POST keepTurns clamps negative to zero', pZero.res.statusCode === 200 && pZero.payload?.settings?.keepTurns === 0, pZero.payload?.settings);
  const gZero = await api('GET', '/dsh-context-trim/state?session=s-zero');
  check('T12 zero keepTurns persists', gZero.payload?.settings?.keepTurns === 0 && gZero.payload.settings.mode === 'drop', gZero.payload?.settings);
  const badJson = await api('POST', '/dsh-context-trim/state', 'not json');
  check('T12 invalid JSON 400', badJson.res.statusCode === 400 && badJson.payload?.error === 'invalid JSON');
  const arr = await api('POST', '/dsh-context-trim/state', '[1,2]');
  check('T12 array body 400', arr.res.statusCode === 400 && arr.payload?.error === 'invalid body');
  const badSettings = await api('POST', '/dsh-context-trim/state', { session: 's-x', settings: [] });
  check('T12 settings array 400', badSettings.res.statusCode === 400 && badSettings.payload?.error === 'settings must be an object');
  const emptySession = await api('POST', '/dsh-context-trim/state', { session: '', settings: {} });
  check('T12 POST empty session 400', emptySession.res.statusCode === 400 && emptySession.payload?.error === 'missing session');
  const put = await api('PUT', '/dsh-context-trim/state', '{}');
  check('T12 PUT 405 with allow', put.res.statusCode === 405 && put.res.headers.allow === 'GET, POST', put.res.headers);
  const notFound = await api('GET', '/dsh-context-trim/other');
  check('T12 unknown path 404', notFound.res.statusCode === 404);
  const bigChunks = Array.from({ length: 20 }, () => 'x'.repeat(4096));
  const big = await callRoute('POST', '/dsh-context-trim/state', bigChunks);
  check('T12 overflow 413 drained without destroy', big.res.statusCode === 413 && big.req.yielded === 20 && big.req.destroyCalled === false && big.res.headers.connection === 'close', { status: big.res.statusCode, yielded: big.req.yielded, destroyed: big.req.destroyCalled });
  const def = await setSettings('s-clamp', { enabled: false, keepTurns: 1, mode: 'index', indexSize: 10, systemPrompt: '' });
  const file = join(home, 'dsh-context-trim', 'settings.json');
  const parsed = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  check('T12 defaults removed from file', parsed && parsed.version === 1 && parsed.sessions && parsed.sessions['s-clamp'] === undefined && parsed.sessions['s-prompt'] !== undefined, parsed && Object.keys(parsed.sessions));
  check('T12 no tmp leftovers', existsSync(file) && readdirSync(join(home, 'dsh-context-trim')).filter((f) => f.endsWith('.tmp')).length === 0);
  check('T12 disposers returned', services.disposers.length >= 2 && services.disposers.every((d) => typeof d[1] === 'function'));
  const mutated = (await api('GET', '/dsh-context-trim/state?session=s-route')).payload.settings;
  mutated.enabled = true;
  const clean = (await api('GET', '/dsh-context-trim/state?session=s-route')).payload.settings;
  check('T12 get copy isolation', clean.enabled === false, clean);
}

// ---------- T13 client tests ----------
{
  const src = readFileSync(join(root, 'client.js'), 'utf8');
  const count = (s, sub) => s.split(sub).length - 1;
  check('T13 client guards stale responses', count(src, 'sessionRef.current !== requested') >= 2 && count(src, 'sessionRef.current === requested') >= 1);
  check('T13 client resets state on session switch', src.includes('setSettings(null);') && src.includes('setLimits(null);') && src.includes('setOpen(false);') && src.includes('setDraft(null);'));
  check('T13 client returns slot disposer', src.includes('typeof dispose === ' + String.fromCharCode(39) + 'function' + String.fromCharCode(39)));
  check('T13 disabled hint does not promise restoration', src.includes('已关闭：不再裁剪后续轮次') && !src.includes('已关闭：完整上下文') && src.includes('Off: no further turns are trimmed'));
  const start = src.indexOf('async function requestJson(');
  const end = src.indexOf('const zh = {');
  const fnSrc = src.slice(start, end);
  const calls = [];
  let nextResponse = { ok: true, status: 200, async json() { return { ok: true }; } };
  const fakeFetch = async (url, init) => { calls.push({ url, init }); return nextResponse; };
  const requestJson = new Function('fetch', 'return (' + fnSrc + ');')(fakeFetch);
  await requestJson('/dsh-context-trim/state?session=s1');
  check('T13 GET headers no content-type', calls[0].init.credentials === 'same-origin' && calls[0].init.cache === 'no-store' && !('content-type' in calls[0].init.headers), calls[0].init.headers);
  await requestJson('/dsh-context-trim/state', { method: 'POST', body: '{}', headers: { 'x-extra': '1' } });
  check('T13 POST headers include content-type + merge', calls[1].init.headers['content-type'] === 'application/json' && calls[1].init.headers['x-extra'] === '1' && calls[1].init.method === 'POST', calls[1].init.headers);
  nextResponse = { ok: false, status: 400, async json() { return { ok: false, error: 'missing session' }; } };
  let msg = '';
  try { await requestJson('/x', { method: 'POST', body: '{}' }); } catch (e) { msg = e.message; }
  check('T13 error uses payload error', msg === 'missing session', msg);
  nextResponse = { ok: false, status: 500, async json() { throw new Error('bad'); } };
  msg = '';
  try { await requestJson('/x', { method: 'POST', body: '{}' }); } catch (e) { msg = e.message; }
  check('T13 error falls back to HTTP status', msg === 'HTTP 500', msg);
  const cs = src.indexOf('function clampNumber(');
  const ce = src.indexOf('function draftFrom(');
  const clampNumber = new Function('return (' + src.slice(cs, ce) + ');')();
  check('T13 clampNumber allows empty draft fallback', clampNumber('', 0, 50, 10) === 10 && clampNumber('7', 0, 50, 10) === 7 && clampNumber('999', 0, 50, 10) === 50 && clampNumber('0', 0, 50, 10) === 0 && clampNumber('-3', 0, 50, 10) === 0);
  check('T13 client accepts keepTurns zero', src.includes('clampNumber(current.keep, 0, maxKeep, settings.keepTurns)') && src.includes('min: 0,'));
}

// ---------- T14 client slot registration (hero + composer) ----------
{
  const src = readFileSync(join(root, 'client.js'), 'utf8');
  const fakeReact = {
    createElement: () => null,
    useState: (v) => [v, () => {}],
    useEffect() {},
    useRef: (v) => ({ current: v }),
    useCallback: (f) => f,
  };
  let def = null;
  const fakeWindow = { __ModuleLoader__: { load(d) { def = d; } } };
  const styleNodes = new Map();
  const fakeDoc = {
    head: {
      appendChild(el) { el.parentNode = this; styleNodes.set(el.id, el); },
      removeChild(el) { el.parentNode = null; styleNodes.delete(el.id); },
    },
    getElementById(id) { return styleNodes.get(id) ?? null; },
    createElement() { return { id: '', textContent: '', parentNode: null }; },
  };
  new Function('window', 'require', 'document', src)(fakeWindow, (id) => { if (id === 'react') return fakeReact; throw new Error('unexpected require ' + id); }, fakeDoc);
  const plugin = def.factory((id) => { if (id === 'react') return fakeReact; throw new Error('unexpected require ' + id); });
  const registered = [];
  const pdisposers = [];
  const pctx = {
    locale: { bind: () => (k) => k, register: () => () => {} },
    effect(fn) { const d = fn(); if (typeof d === 'function') pdisposers.push(d); return d; },
    slots: {
      inject(slot, cb) { cb(); return () => {}; },
      register(spec, component) { registered.push({ spec, component }); return () => {}; },
    },
  };
  plugin.apply(pctx);
  check('T14 style injected once', styleNodes.size === 1 && styleNodes.has('dsh-context-trim-style'), [...styleNodes.keys()]);
  check('T14 no legacy gf- class names', !src.includes('gf-'));
  check('T14 three slots registered', registered.length === 3, registered.map((r) => r.spec.name).join(','));
  const hero = registered.find((r) => r.spec.name === 'conversation.hero.options');
  const composer = registered.find((r) => r.spec.name === 'conversation.input.left');
  check('T14 hero slot registration', !!hero && hero.spec.id === 'dsh-context-trim' && hero.spec.order === -1);
  check('T14 composer slot registration after PTC', !!composer && composer.spec.id === 'dsh-context-trim' && composer.spec.order === 1);
  check('T14 no dock registration anymore', !registered.some((r) => r.spec.name === 'conversation.input.dock'));
  const heroProps = hero.spec.inject('s-1');
  const composerProps = composer.spec.inject('s-1');
  check('T14 injected variants', heroProps.variant === 'hero' && composerProps.variant === 'composer' && heroProps.t('toggleLabel') === 'toggleLabel');
  const header = registered.find((r) => r.spec.name === 'conversation.session.header.actions');
  check('T14 header slot registration after PTC label', !!header && header.spec.id === 'dsh-context-trim' && header.spec.order === -9);
  const headerProps = header.spec.inject('s-1');
  check('T14 header injected variant', headerProps.variant === 'header');
  check('T14 same component for all slots', hero.component === composer.component && composer.component === header.component && typeof hero.component === 'function');
  pdisposers.forEach((d) => d());
  check('T14 style disposed with plugin', styleNodes.size === 0, [...styleNodes.keys()]);
  check('T14 style tokens match PTC seat', src.includes('--dsw-alias-label-primary') && src.includes('--dsw-alias-interactive-bg-hover') && src.includes('--dsw-focus-ring-color') && src.includes('font-size:13px') && src.includes('font-weight:500'));
  check('T14 heroOptions margin neutralized', src.includes('heroOptions') && src.includes("container.style.marginLeft = '0'"));
}

// ---------- T15 release metadata ----------
{
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  check('T15 package identity', pkg.name === 'dsh-context-trim' && pkg.version === '0.1.0' && pkg.type === 'module' && !('private' in pkg));
  check('T15 test script', pkg.scripts?.test === 'node test/test.mjs');
  check('T15 no install-time dependencies', !pkg.dependencies && !pkg.optionalDependencies && !pkg.peerDependencies);
  const exported = [pkg.exports?.['.'], pkg.exports?.['./client'], pkg.exports?.['./locale/*.json'] === './locale/*.json' ? 'locale/zh.json' : null, pkg.exports?.['./locale/*.json'] === './locale/*.json' ? 'locale/en.json' : null, pkg.exports?.['./icon'], pkg.dsh?.bundle?.patch];
  check('T15 exported resources exist', exported.every((rel) => typeof rel === 'string' && existsSync(join(root, rel))), exported);
  const iconSource = readFileSync(join(root, pkg.exports['./icon']));
  const iconSize = iconSource.length;
  check('T15 icon within 256 KiB', iconSize > 0 && iconSize < 256 * 1024, iconSize);
  check('T15 icon uses DSH 36x36 transparent canvas', /<svg[^>]*width="36"[^>]*height="36"[^>]*viewBox="0 0 36 36"/.test(iconSource.toString('utf8')) && !/<circle/.test(iconSource.toString('utf8')));
  check('T15 README and detail present', existsSync(join(root, 'README.md')) && existsSync(join(root, 'docs', 'DETAIL.md')) && existsSync(join(root, '.gitignore')));
}

// ---------- T16 storage failure handling ----------
function freshRoute(homeDir, fileScript) {
  mkdirSync(homeDir, { recursive: true });
  if (fileScript) fileScript(homeDir);
  const seen = { routes: [], sections: [], listeners: {}, logs: [] };
  const localCtx = {
    logger: { warn: (...a) => seen.logs.push(a.map(String).join(' ')) },
    effect(fn) { fn(); },
    on(event, handler) { (seen.listeners[event] ??= []).push(handler); },
    webServer: { register(spec) { seen.routes.push(spec); return () => {}; } },
    systemPrompt: { getSectionOrder() { return 10200; }, section() { return () => {}; } },
    inject(deps, cb) { if (deps.every((d) => d in localCtx)) cb(localCtx); },
  };
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = homeDir;
  try { apply(localCtx); } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previousHome;
  }
  return { route: seen.routes[0], logs: seen.logs };
}
async function callWithRoute(r, method, url, body) {
  const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
  const req = makeReq(method, url, chunks);
  const res = makeRes();
  await r.handler(req, res);
  let payload = null;
  try { payload = JSON.parse(res.body); } catch { payload = null; }
  return { res, payload };
}
{
  const h = freshRoute(join(tempRoot, 'home-persist-fault'), (dir) => writeFileSync(join(dir, 'dsh-context-trim'), 'not a directory'));
  const initial = await callWithRoute(h.route, 'GET', '/dsh-context-trim/state?session=s-fault');
  check('T16 failed save: initial GET uses defaults', initial.res.statusCode === 200 && initial.payload.settings.enabled === false);
  const save = await callWithRoute(h.route, 'POST', '/dsh-context-trim/state', { session: 's-fault', settings: { enabled: true, keepTurns: 5 } });
  check('T16 failed save reports 500', save.res.statusCode === 500 && save.payload?.ok === false && save.payload?.error === 'settings could not be saved', { status: save.res.statusCode, payload: save.payload });
  const after = await callWithRoute(h.route, 'GET', '/dsh-context-trim/state?session=s-fault');
  check('T16 failed save rolls back memory', after.res.statusCode === 200 && after.payload.settings.enabled === false && after.payload.settings.keepTurns === 1, after.payload?.settings);
  check('T16 blocking path remains untouched', readFileSync(join(tempRoot, 'home-persist-fault', 'dsh-context-trim'), 'utf8') === 'not a directory');
}
{
  const corruptHome = join(tempRoot, 'home-corrupt');
  const h = freshRoute(corruptHome, (dir) => { mkdirSync(join(dir, 'dsh-context-trim')); writeFileSync(join(dir, 'dsh-context-trim', 'settings.json'), '{broken'); });
  const get = await callWithRoute(h.route, 'GET', '/dsh-context-trim/state?session=s-corrupt');
  check('T16 corrupt file GET reports 500', get.res.statusCode === 500 && get.payload?.ok === false && get.payload?.error === 'settings file could not be read', { status: get.res.statusCode, payload: get.payload });
  const save = await callWithRoute(h.route, 'POST', '/dsh-context-trim/state', { session: 's-corrupt', settings: { enabled: true } });
  check('T16 corrupt file refuses overwrite', save.res.statusCode === 500 && /refusing to overwrite/.test(save.payload?.error ?? ''), { status: save.res.statusCode, payload: save.payload });
  check('T16 corrupt file bytes unchanged', readFileSync(join(corruptHome, 'dsh-context-trim', 'settings.json'), 'utf8') === '{broken');
  check('T16 corrupt load is logged', h.logs.some((line) => line.includes('settings load failed')));
}

console.log('RESULT passed=' + passed + ' failed=' + failed);
process.exit(failed > 0 ? 1 : 0);
