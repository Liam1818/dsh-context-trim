/**
 * dsh-context-trim — 上下文裁剪（轻量上下文，host 侧）。
 *
 * 裁剪：在 agent/pre-step 中直接改写会话 surface —— 保留最近 N 个对话轮次，
 * 更早的轮次用一个 user 消息 replace 掉（丢弃时仅留计数提示，索引模式留标题索引）。
 * 原始事件仍完整保存在会话日志里，只是不再进入模型可见的 surface。
 * 裁剪区间若包含后续追加的 system 指令增量，会追加一个空 system 占位事件触发
 * systemPrompt 在下一次请求前重建（projection 的 needsRebuild 机制）。
 * 会话 SessionPrompt（会话提示词）通过 systemPrompt.section 注入（按会话动态求值，
 * 与裁剪开关解耦，内容非空即每轮生效）。
 * 设置经 /dsh-context-trim 前缀的 HTTP 路由读写，持久化到 DSH 主目录下
 * dsh-context-trim/settings.json（键为 sessionId）。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

// ---- 内置的等价工具函数 ----
// 插件以本地目录 bundle（symlink）方式安装时，运行时解析不到 DSH 内部的
// @deepseek-ai/dsh-llm / @deepseek-ai/dsh-compaction 包，因此这里内联与
// DSH 0.4.x 语义一致的实现：消息构造/冻结、摘要截断、tool-call 配对平衡检查。

const CONTEXT_SUMMARY_MAX_CHARS = 120;

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function createMessage(input) {
  return deepFreeze(structuredClone({ ...input, id: randomUUID() }));
}

function createUserMessage(input) {
  return createMessage({ ...input, role: 'user' });
}

function createSystemMessage(text) {
  return createMessage({
    role: 'system',
    content: text.length === 0 ? [] : [{ type: 'text', text }],
    source: { kind: 'system-prompt' },
  });
}

function boundContextSummary(summary) {
  return summary.length <= CONTEXT_SUMMARY_MAX_CHARS
    ? summary
    : `${summary.slice(0, CONTEXT_SUMMARY_MAX_CHARS - 1)}…`;
}

function toolCallDelta(event) {
  if (event.type === 'assistant/message') {
    return (event.data?.message?.content ?? []).filter((block) => block?.type === 'tool-call').length;
  }
  if (event.type === 'tool/result') return -1;
  return 0;
}

/** 计算 surface 每个切口的 tool-call 配对平衡状态（与 DSH tool-pairing 等价，无缓存）。 */
function computeSurfaceCuts(nodes, eventAt) {
  const cutBalanced = [true];
  const indexBySeq = new Map();
  let inProgressToolCalls = 0;
  for (let index = 0; index < nodes.length; index += 1) {
    const seq = nodes[index];
    const event = eventAt(seq);
    if (event === undefined || event.seq !== seq) {
      throw new Error(`tool-pairing balance: surface seq ${seq} has no matching session event (corrupt surface)`);
    }
    inProgressToolCalls += toolCallDelta(event);
    if (inProgressToolCalls < 0) {
      throw new Error(`tool-pairing balance: tool/result at surface seq ${seq} has no matching tool-call (corrupt surface)`);
    }
    indexBySeq.set(seq, index);
    cutBalanced.push(inProgressToolCalls === 0);
  }
  return { cutBalanced, indexBySeq };
}

function cutBalance(nodes, eventAt, seq, offset) {
  const { cutBalanced, indexBySeq } = computeSurfaceCuts(nodes, eventAt);
  const index = indexBySeq.get(seq);
  const balanced = index === undefined ? undefined : cutBalanced[index + offset];
  if (balanced === undefined) {
    throw new Error(`tool-pairing balance: surface seq ${seq} not found`);
  }
  return balanced;
}

function toolPairingBalancedBefore(nodes, eventAt, seq) {
  return cutBalance(nodes, eventAt, seq, 0);
}

function toolPairingBalancedAfter(nodes, eventAt, seq) {
  return cutBalance(nodes, eventAt, seq, 1);
}

/** 携带真人或外部输入的用户消息来源（与 compaction-basic recent-messages 对齐）。 */
const DIALOGUE_SOURCE_KINDS = new Set([
  'user',
  'user-question-reply',
  'im',
  'agent-message',
  'team-message',
  'goal',
  'schedule',
  'webhook',
]);

const PLUGIN_ID = 'dsh-context-trim';

const DEFAULTS = Object.freeze({
  enabled: false,
  keepTurns: 0,
  mode: 'drop',
  indexSize: 10,
  sessionPrompt: '',
});

const LIMITS = Object.freeze({
  maxKeepTurns: 50,
  maxIndexSize: 50,
  maxPromptChars: 20000,
  titleChars: 48,
  maxBodyBytes: 65536,
});

const MAX_SESSION_ID_CHARS = 512;

function clampInt(value, lo, hi, fallback) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
}

function sanitizeSettings(raw) {
  const s = raw !== null && typeof raw === 'object' ? raw : {};
  // 兼容旧版本配置字段 `systemPrompt`；新版本统一写入 `sessionPrompt`。
  const legacyPrompt = typeof s.systemPrompt === 'string' ? s.systemPrompt : '';
  const prompt = typeof s.sessionPrompt === 'string' ? s.sessionPrompt : legacyPrompt;
  return {
    enabled: s.enabled === true,
    keepTurns: clampInt(s.keepTurns, 0, LIMITS.maxKeepTurns, DEFAULTS.keepTurns),
    mode: s.mode === 'drop' ? 'drop' : s.mode === 'index' ? 'index' : DEFAULTS.mode,
    indexSize: clampInt(s.indexSize, 1, LIMITS.maxIndexSize, DEFAULTS.indexSize),
    sessionPrompt: prompt.slice(0, LIMITS.maxPromptChars),
  };
}

function isDefaultSettings(settings) {
  return settings.enabled === DEFAULTS.enabled
    && settings.keepTurns === DEFAULTS.keepTurns
    && settings.mode === DEFAULTS.mode
    && settings.indexSize === DEFAULTS.indexSize
    && settings.sessionPrompt === DEFAULTS.sessionPrompt;
}

/** DSH 主目录解析：DSH_HOME 优先，退回 ~/.dsh（DSH_PROFILE_DIR 是 profile 目录，不是 home）。 */
function resolveHome() {
  const home = process.env.DSH_HOME;
  if (typeof home === 'string' && home.trim().length > 0) return home;
  return join(homedir(), '.dsh');
}

class SettingsStore {
  #path;
  #log;
  #sessions = new Map();
  #loaded = false;
  #loadError = null;

  constructor(path, log) {
    this.#path = path;
    this.#log = log;
  }

  #load() {
    if (this.#loaded) return;
    this.#loaded = true;
    try {
      if (!existsSync(this.#path)) return;
      const parsed = JSON.parse(readFileSync(this.#path, 'utf8'));
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid settings document');
      const rows = parsed.sessions;
      if (rows === null || typeof rows !== 'object' || Array.isArray(rows)) throw new Error('invalid sessions map');
      const loaded = new Map();
      for (const [id, raw] of Object.entries(rows)) loaded.set(String(id), sanitizeSettings(raw));
      this.#sessions = loaded;
    } catch (error) {
      this.#loadError = error;
      this.#log(`settings load failed: ${error?.message ?? error}`);
    }
  }

  #persist() {
    // 用 fromEntries 构造，sessionId 为 __proto__ 时也只会成为普通自有键。
    const rows = Object.fromEntries(this.#sessions);
    const body = `${JSON.stringify({ version: 1, sessions: rows }, null, 2)}\n`;
    const tmp = `${this.#path}.${process.pid}.${Date.now().toString(36)}.tmp`;
    try {
      mkdirSync(dirname(this.#path), { recursive: true });
      writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, this.#path);
    } catch (error) {
      try { unlinkSync(tmp); } catch { /* tmp 可能尚未创建 */ }
      this.#log(`settings persist failed: ${error?.message ?? error}`);
      throw new SettingsStoreError('settings could not be saved');
    }
  }

  get(sessionId) {
    this.#load();
    const found = this.#sessions.get(sessionId);
    return found ? { ...found } : { ...DEFAULTS };
  }

  hasLoadError() {
    this.#load();
    return this.#loadError !== null;
  }

  set(sessionId, raw) {
    this.#load();
    // 不覆盖无法解析的设置文件，避免把用户的旧配置静默清空。
    if (this.#loadError) throw new SettingsStoreError('settings file could not be read; refusing to overwrite it');
    const settings = sanitizeSettings(raw);
    const hadSession = this.#sessions.has(sessionId);
    const previous = this.#sessions.get(sessionId);
    // 与默认值全等的记录直接删除，避免文件随会话数无限增长。
    if (isDefaultSettings(settings)) this.#sessions.delete(sessionId);
    else this.#sessions.set(sessionId, settings);
    try {
      this.#persist();
    } catch (error) {
      // 写入失败时回滚内存，避免界面显示“已保存”而磁盘没有变化。
      if (hadSession) this.#sessions.set(sessionId, previous);
      else this.#sessions.delete(sessionId);
      throw error;
    }
    return settings;
  }
}

class SettingsStoreError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SettingsStoreError';
  }
}

function sendJson(res, status, payload, extraHeaders) {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  if (extraHeaders) for (const [name, value] of Object.entries(extraHeaders)) res.setHeader(name, value);
  res.end(JSON.stringify(payload));
}

function validSessionId(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_SESSION_ID_CHARS;
}

function routeHandler(store, log) {
  return async function handle(req, res) {
    try {
      let url;
      try {
        url = new URL(req.url ?? '/', 'http://dsh-context-trim.local');
      } catch {
        sendJson(res, 400, { ok: false, error: 'invalid URL' });
        return;
      }
      if (url.pathname !== '/dsh-context-trim/state') {
        sendJson(res, 404, { ok: false, error: 'not found' });
        return;
      }
      const method = req.method ?? 'GET';
      if (method === 'GET') {
        const session = url.searchParams.get('session') ?? '';
        if (!validSessionId(session)) {
          sendJson(res, 400, { ok: false, error: 'missing session' });
          return;
        }
        if (store.hasLoadError()) {
          sendJson(res, 500, { ok: false, error: 'settings file could not be read' });
          return;
        }
        sendJson(res, 200, { ok: true, settings: store.get(session), defaults: DEFAULTS, limits: LIMITS });
        return;
      }
      if (method === 'POST') {
        const chunks = [];
        let size = 0;
        let overflow = false;
        for await (const chunk of req) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buffer.length;
          if (size > LIMITS.maxBodyBytes) {
            overflow = true;
            chunks.length = 0;
            // 继续把剩余请求体读掉再回复，避免中途 destroy 让客户端看到连接重置。
            continue;
          }
          if (!overflow) chunks.push(buffer);
        }
        if (overflow) {
          sendJson(res, 413, { ok: false, error: 'body too large' }, { connection: 'close' });
          return;
        }
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        } catch {
          sendJson(res, 400, { ok: false, error: 'invalid JSON' });
          return;
        }
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          sendJson(res, 400, { ok: false, error: 'invalid body' });
          return;
        }
        const session = body.session;
        if (!validSessionId(session)) {
          sendJson(res, 400, { ok: false, error: 'missing session' });
          return;
        }
        if (body.settings === null || typeof body.settings !== 'object' || Array.isArray(body.settings)) {
          sendJson(res, 400, { ok: false, error: 'settings must be an object' });
          return;
        }
        sendJson(res, 200, { ok: true, settings: store.set(session, body.settings) });
        return;
      }
      sendJson(res, 405, { ok: false, error: 'method not allowed' }, { allow: 'GET, POST' });
    } catch (error) {
      log(`route failed: ${error?.message ?? error}`);
      try {
        const message = error instanceof SettingsStoreError ? error.message : 'internal error';
        sendJson(res, 500, { ok: false, error: message });
      } catch { /* 连接可能已关闭 */ }
    }
  };
}

function isDialogue(message) {
  return message?.role === 'user' && DIALOGUE_SOURCE_KINDS.has(String(message?.source?.kind));
}

function firstText(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0) return block.text;
    }
  }
  return '';
}

function truncate(text, max) {
  const points = Array.from(text);
  return points.length > max ? `${points.slice(0, max - 1).join('')}…` : text;
}

function turnTitle(message) {
  const text = firstText(message).replace(/\s+/g, ' ').trim();
  return text.length > 0 ? truncate(text, LIMITS.titleChars) : '';
}

function assistantHasToolCalls(message) {
  const content = message?.content;
  return Array.isArray(content) && content.some((block) => block?.type === 'tool-call');
}

function buildDropNotice(evictedCount) {
  const text = `〔上下文裁剪〕已裁剪较早的 ${evictedCount} 轮对话。`;
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: PLUGIN_ID, form: 'notice', summary: boundContextSummary(`上下文裁剪：已裁剪 ${evictedCount} 轮对话`) },
  });
}

function buildIndexNotice(titles, evictedCount) {
  const lines = [`〔上下文裁剪〕已裁剪较早的 ${evictedCount} 轮对话，仅保留以下标题索引：`, ...titles.map((title) => `- ${title}`)];
  return createUserMessage({
    content: [{ type: 'text', text: lines.join('\n') }],
    source: { kind: PLUGIN_ID, form: 'notice', summary: boundContextSummary(`上下文裁剪：已裁剪 ${evictedCount} 轮，保留 ${titles.length} 条标题索引`) },
  });
}

/** 从被裁剪区间里已有的上下文裁剪提示中延续累计裁剪轮数与已有标题索引。 */
function readPreviousNotice(events) {
  let evicted = 0;
  const titles = [];
  for (const event of events) {
    if (event.type !== 'user/message') continue;
    const source = event.data?.source;
    if (source?.kind !== PLUGIN_ID || source?.form !== 'notice') continue;
    const text = firstText(event.data);
    const match = /已裁剪较早的 (\d+) 轮对话/.exec(text);
    if (match) evicted += Number(match[1]) || 0;
    for (const line of text.split('\n')) {
      if (!line.startsWith('- ')) continue;
      const title = line.slice(2).trim();
      if (title.length > 0) titles.push(title);
    }
  }
  return { evicted, titles };
}

/**
 * 在会话 surface 上裁剪已结束的旧轮次。
 * @returns true 表示已写入 replace（随后该步的 systemUpdates 会按需重建 system prompt）。
 */
async function trimSession(session, settings, position, log, signal) {
  const nodes = Array.from(session.surface?.nodes ?? []);
  if (nodes.length === 0) return false;
  const events = await session.readEvents();
  // readEvents 可能耗时；若等待期间本轮已被取消，不能再不可逆地改写 surface。
  if (signal?.aborted) return false;
  const bySeq = new Map(events.map((event) => [event.seq, event]));
  const eventAt = (seq) => bySeq.get(seq);
  const firstTrimmable = eventAt(nodes[0])?.type === 'system/message' ? 1 : 0;
  if (firstTrimmable >= nodes.length) return false;

  const starts = [];
  for (let index = firstTrimmable; index < nodes.length; index += 1) {
    const event = eventAt(nodes[index]);
    if (event?.type === 'user/message' && isDialogue(event.data)) starts.push(index);
  }
  if (starts.length === 0) return false;

  // 当前轮：最后一个“最终回答”（不含 tool-call 的 assistant 消息）之后的所有对话用户消息。
  // 这些消息以及本步新认领的对话消息都算作当前轮，不允许裁剪，避免在工具调用链中间丢上下文。
  let lastFinalAssistant = -1;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const event = eventAt(nodes[index]);
    if (event?.type === 'assistant/message' && !assistantHasToolCalls(event.data?.message)) {
      lastFinalAssistant = index;
      break;
    }
  }
  let currentTurnDialogue = 0;
  for (let index = lastFinalAssistant + 1; index < nodes.length; index += 1) {
    const event = eventAt(nodes[index]);
    if (event?.type === 'user/message' && isDialogue(event.data)) currentTurnDialogue += 1;
  }
  // keepTurns 只控制当前轮之前保留的已完成轮次；当前轮与新认领的消息始终受保护，不占用配额。
  const protectedFrom = Math.max(0, starts.length - currentTurnDialogue);
  const keepCompleted = Math.min(protectedFrom, Math.max(0, settings.keepTurns));
  if (protectedFrom <= keepCompleted) return false;
  const evictCount = protectedFrom - keepCompleted;

  const startIdx = firstTrimmable;
  const endExclusive = evictCount < starts.length ? starts[evictCount] : nodes.length;
  const endIdx = endExclusive - 1;
  if (endIdx < startIdx) return false;
  const startSeq = nodes[startIdx];
  const endSeq = nodes[endIdx];
  const shadowedSeqs = nodes.slice(startIdx, endIdx + 1);
  const regionEvents = shadowedSeqs.map((seq) => eventAt(seq)).filter(Boolean);

  try {
    if (!toolPairingBalancedBefore(nodes, eventAt, startSeq) || !toolPairingBalancedAfter(nodes, eventAt, endSeq)) {
      log('trim skipped: tool pairing would be unbalanced at trim boundary');
      return false;
    }
  } catch (error) {
    log(`trim skipped: tool pairing check failed: ${error?.message ?? error}`);
    return false;
  }

  const evictedStarts = starts.slice(0, evictCount);
  const newTitles = evictedStarts
    .map((index) => eventAt(nodes[index]))
    .map((event) => (event?.type === 'user/message' ? turnTitle(event.data) : ''))
    .filter((title) => title.length > 0);

  // 裁剪区间里若有非空的 system 指令增量（后续追加的 sections delta），删掉它们会让
  // 有效指令从模型 prompt 丢失。先追加一个官方空 system 消息占位：projection 会置
  // needsRebuild，该步的 assembly.systemUpdates 随即用当前完整 prompt 重建 head。
  // 失败则放弃本次裁剪，保证指令不丢。
  const hadSystemDelta = regionEvents.some(
    (event) => event.type === 'system/message' && Array.isArray(event.data?.message?.content) && event.data.message.content.length > 0,
  );
  if (hadSystemDelta) {
    if (signal?.aborted) return false;
    const turn = position?.turn;
    const step = position?.step;
    if (!Number.isInteger(turn) || !Number.isInteger(step) || turn < 1 || step < 0) {
      log('trim skipped: missing turn/step for system prompt rebuild marker');
      return false;
    }
    try {
      session.append(
        'system/message',
        { turn, step, message: createSystemMessage('') },
        { surfaceOp: 'append' },
      );
    } catch (error) {
      log(`trim skipped: system rebuild marker failed: ${error?.message ?? error}`);
      return false;
    }
  }

  const previous = readPreviousNotice(regionEvents);
  const totalEvicted = previous.evicted + evictCount;
  let notice;
  if (settings.mode === 'drop') {
    notice = buildDropNotice(totalEvicted);
  } else {
    const titles = [...previous.titles, ...newTitles].slice(-settings.indexSize);
    notice = buildIndexNotice(titles, totalEvicted);
  }

  try {
    if (signal?.aborted) return false;
    session.append(
      'user/message',
      notice,
      { surfaceOp: { op: 'replace', startSeq, endSeq }, sourceEventSeqs: shadowedSeqs },
    );
  } catch (error) {
    log(`trim failed, request passes through: ${error?.message ?? error}`);
    return false;
  }
  return true;
}

function preStepHandler(store, log) {
  return async function onPreStep(payload, next) {
    // 先让下游 listener 决定 enter / reject；reject 时不改 surface。
    const decision = await next();
    try {
      if (!decision || decision.kind !== 'enter' || !Array.isArray(decision.messages)) return decision;
      if (payload?.signal?.aborted) return decision;
      const agent = payload?.agent;
      const session = agent?.session;
      const sessionId = typeof session?.id === 'string' ? session.id : '';
      if (sessionId.length === 0) return decision;
      const settings = store.get(sessionId);
      if (!settings.enabled) return decision;
      if (!session.surface || typeof session.append !== 'function' || typeof session.readEvents !== 'function') {
        log('session surface unavailable; trim skipped');
        return decision;
      }
      await trimSession(session, settings, { turn: payload?.turn, step: payload?.step }, log, payload?.signal);
      return decision;
    } catch (error) {
      log(`trim failed, request passes through: ${error?.message ?? error}`);
      return decision;
    }
  };
}

function promptSectionOrder(systemPrompt) {
  try {
    const base = systemPrompt.getSectionOrder?.('DEPLOYMENT_PERSONA_SUFFIX');
    if (typeof base === 'number' && Number.isFinite(base)) return base + 10;
  } catch { /* 退化到固定值 */ }
  return 10210;
}

function sessionPromptSection(systemPrompt, store) {
  return {
    name: `${PLUGIN_ID}:session-prompt`,
    order: promptSectionOrder(systemPrompt),
    interpolate: false,
    text(context) {
      const sessionId = typeof context?.session?.id === 'string' ? context.session.id : '';
      if (sessionId.length === 0) return '';
      const settings = store.get(sessionId);
      // SessionPrompt 是每轮显式注入的持久提示，不依赖裁剪开关。
      return settings.sessionPrompt.trim().length > 0 ? settings.sessionPrompt : '';
    },
  };
}

/**
 * 入口：注册 /dsh-context-trim 路由（webServer 可用时）、SessionPrompt 动态 section 与
 * agent/pre-step 裁剪监听。不声明 inject：任何服务缺失时其余功能仍生效。
 */
export function apply(ctx) {
  const log = (...parts) => {
    try { ctx?.logger?.warn?.([PLUGIN_ID, ...parts].join(' ')); } catch { /* ignore */ }
  };
  const home = resolveHome();
  const stateDir = join(home, PLUGIN_ID);
  const settingsPath = join(stateDir, 'settings.json');
  const store = new SettingsStore(settingsPath, log);

  const wireWeb = (webCtx) => {
    try {
      webCtx.effect(
        () => webCtx.webServer.register({ kind: 'prefix', path: `/${PLUGIN_ID}`, auth: 'required', handler: routeHandler(store, log) }),
        `${PLUGIN_ID}: state route`,
      );
    } catch (error) {
      log(`webServer route registration failed: ${error?.message ?? error}`);
    }
  };
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['webServer'], wireWeb);
  } else if (typeof ctx?.webServer?.register === 'function') {
    wireWeb(ctx);
  } else {
    log('webServer unavailable; UI routes disabled (trimming still active)');
  }

  const wirePrompt = (promptCtx) => {
    try {
      promptCtx.effect(
        () => promptCtx.systemPrompt.section(sessionPromptSection(promptCtx.systemPrompt, store)),
        `${PLUGIN_ID}: session prompt`,
      );
    } catch (error) {
      log(`systemPrompt section registration failed: ${error?.message ?? error}`);
    }
  };
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['systemPrompt'], wirePrompt);
  } else if (typeof ctx?.systemPrompt?.section === 'function') {
    wirePrompt(ctx);
  } else {
    log('systemPrompt unavailable; per-session SessionPrompt disabled');
  }

  ctx.on('agent/pre-step', preStepHandler(store, log));
}
