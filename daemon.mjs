#!/usr/bin/env node
// Prompt Spark v2.4.1 — 零轮询事件驱动紧凑堆 CDP 守护进程（命名管道单实例锁 + 顶层主 Frame 强鉴权 + Ctrl+R 导航自愈 + 空闲缓冲自动回收）
import fs from 'node:fs';
import module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireDaemonPipeLock } from './instance-lock.mjs';
import {
  CONFIG_FILE,
  PLUGIN_DIR,
  applyConfigPatchAsync,
  buildDisplayModels,
  getPublicConfig,
  hardenSecretFilePermissions,
  invalidateConfigCache,
  loadConfig,
} from './config-store.mjs';
import {
  enhancePrompt,
  fetchProviderModels,
  redactSecrets,
  testModelsBatch,
  testProviderConnection,
} from './llm-client.mjs';

try { module.enableCompileCache?.(); } catch {}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_JS_PATH = path.join(__dirname, 'client.js');
const PID_FILE = path.join(PLUGIN_DIR, '.daemon.pid');
const LOG_FILE = path.join(PLUGIN_DIR, 'daemon.log');
const LOG_ROTATE_BYTES = 256 * 1024;
export const BINDING_NAME = '__agyPromptSparkRpc';
export const DAEMON_VERSION = '2.4.1';

// ==================== 异步批量滚动日志（零热路径阻塞，保留 .1 历史归档） ====================
let logDirReady = false;
let logBuffer = [];
let logFlushTimer = null;
let logFlushing = false;

async function flushLogsAsync() {
  if (logFlushing || logBuffer.length === 0) return;
  logFlushing = true;
  const batch = logBuffer.join('');
  logBuffer = [];
  try {
    if (!logDirReady) {
      await fs.promises.mkdir(PLUGIN_DIR, { recursive: true });
      logDirReady = true;
    }
    try {
      const st = await fs.promises.stat(LOG_FILE);
      if (st.size >= LOG_ROTATE_BYTES) {
        const backup = `${LOG_FILE}.1`;
        await fs.promises.rm(backup, { force: true }).catch(() => {});
        await fs.promises.rename(LOG_FILE, backup).catch(() => {});
      }
    } catch {}
    await fs.promises.appendFile(LOG_FILE, batch, 'utf8');
  } catch {} finally {
    logFlushing = false;
    if (logBuffer.length > 0) scheduleLogFlush();
  }
}

function scheduleLogFlush() {
  if (logFlushTimer) return;
  logFlushTimer = setTimeout(() => {
    logFlushTimer = null;
    void flushLogsAsync();
  }, 80);
  logFlushTimer.unref?.();
}

function flushLogsSync() {
  if (logFlushTimer) {
    clearTimeout(logFlushTimer);
    logFlushTimer = null;
  }
  if (logBuffer.length === 0) return;
  const batch = logBuffer.join('');
  logBuffer = [];
  try {
    fs.mkdirSync(PLUGIN_DIR, { recursive: true });
    try {
      const st = fs.statSync(LOG_FILE);
      if (st.size >= LOG_ROTATE_BYTES) {
        const backup = `${LOG_FILE}.1`;
        try { fs.rmSync(backup, { force: true }); } catch {}
        try { fs.renameSync(LOG_FILE, backup); } catch {}
      }
    } catch {}
    fs.appendFileSync(LOG_FILE, batch, 'utf8');
  } catch {}
}

export function log(msg) {
  logBuffer.push(`[${new Date().toISOString()}] ${msg}\n`);
  scheduleLogFlush();
}

// ==================== 跨平台 DevToolsActivePort 探针与 Target 资格判定 ====================
export function resolvePortFileCandidates(env = process.env, platform = process.platform, home = os.homedir()) {
  const candidates = [];
  if (env.AG_DEVTOOLS_PORT_FILE) candidates.push(env.AG_DEVTOOLS_PORT_FILE);
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    for (const dir of ['Antigravity', 'Antigravity - Insiders']) {
      candidates.push(path.join(appData, dir, 'DevToolsActivePort'));
    }
  } else if (platform === 'darwin') {
    for (const dir of ['Antigravity', 'Antigravity - Insiders']) {
      candidates.push(path.join(home, 'Library', 'Application Support', dir, 'DevToolsActivePort'));
    }
  } else {
    const cfgHome = env.XDG_CONFIG_HOME || path.join(home, '.config');
    for (const dir of ['Antigravity', 'antigravity', 'Antigravity - Insiders']) {
      candidates.push(path.join(cfgHome, dir, 'DevToolsActivePort'));
    }
  }
  return [...new Set(candidates)];
}

export function parsePortFileContent(rawContent) {
  const lines = String(rawContent || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const port = parseInt(lines[0] || '', 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  const wsPath = lines[1] && lines[1].startsWith('/') ? lines[1] : '';
  return {
    port,
    wsPath,
    browserWsUrl: wsPath ? `ws://127.0.0.1:${port}${wsPath}` : '',
  };
}

function readCdpEndpointInfo() {
  if (process.env.AG_CDP_PORT) {
    const p = parseInt(process.env.AG_CDP_PORT, 10);
    if (Number.isInteger(p) && p > 0) return { port: p, wsPath: '', browserWsUrl: '' };
  }
  const existing = [];
  for (const file of resolvePortFileCandidates()) {
    try {
      const st = fs.statSync(file);
      const parsed = parsePortFileContent(fs.readFileSync(file, 'utf8'));
      if (parsed) existing.push({ ...parsed, mtimeMs: st.mtimeMs });
    } catch {}
  }
  if (!existing.length) return null;
  existing.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return existing[0];
}

export function normalizeTargetRecord(raw, port) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || raw.targetId || '').trim();
  if (!id) return null;
  const webSocketDebuggerUrl = String(
    raw.webSocketDebuggerUrl || (port ? `ws://127.0.0.1:${port}/devtools/page/${id}` : '')
  ).trim();
  return {
    id,
    type: String(raw.type || ''),
    title: String(raw.title || ''),
    url: String(raw.url || ''),
    webSocketDebuggerUrl,
  };
}

export function isEligibleTarget(t) {
  if (!t || t.type !== 'page' || !t.webSocketDebuggerUrl) return false;
  const url = String(t.url || '').trim();
  const title = String(t.title || '').trim();
  if (!url) return false;
  const low = url.toLowerCase();
  if (/^(?:devtools|data|about|chrome|chrome-extension|edge|blob|plugin):/.test(low)) return false;
  if (/^(?:untitled|launchpad)$/i.test(title) || /\/launchpad(?:\.html)?(?:[?#]|$)/i.test(low)) return false;
  if (low.startsWith('vscode-file://') || low.startsWith('app://')) return true;
  if (low.startsWith('file://')) return /workbench|antigravity/i.test(low) || /\bantigravity\b/i.test(title);
  const m = /^(https?):\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/[^?#]*)?(?:[?#]|$)/i.exec(url);
  if (!m) return false;
  if (/^\/(?:viewer|sandbox|stream|api)(?:\/|$)/i.test(m[3] || '/')) return false;
  return /\bantigravity\b/i.test(title) || (m[1].toLowerCase() === 'https' && (!title || /^127\.0\.0\.1/.test(title)));
}

export function isTrustedMainFrameContext(entry, executionContextId) {
  if (!entry || typeof executionContextId !== 'number' || !entry.mainFrameId) return false;
  const meta = entry.contexts?.get(executionContextId);
  if (!meta) return false;
  return meta.frameId === entry.mainFrameId && meta.isDefault === true;
}

export function serializeForEval(val) {
  return JSON.stringify(val === undefined ? null : val).replace(/[<>/\u2028\u2029]/g, (c) =>
    `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

// ==================== 轻量零依赖 CDP 客户端 ====================
class MiniCdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    this.onClose = null;
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
      if (msg.method) {
        for (const fn of this.listeners.get(msg.method) || []) {
          try { fn(msg.params); } catch {}
        }
        return;
      }
      const p = msg.id && this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    });
    const handleClose = () => {
      if (this.closed) return;
      this.closed = true;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('CDP closed'));
      }
      this.pending.clear();
      this.onClose?.();
    };
    ws.addEventListener('close', handleClose);
    ws.addEventListener('error', handleClose);
  }

  static connect(wsUrl, timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const t = setTimeout(() => { try { ws.close(); } catch {} reject(new Error('CDP connect timeout')); }, timeoutMs);
      t.unref?.();
      ws.addEventListener('open', () => { clearTimeout(t); resolve(new MiniCdp(ws)); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(t); reject(new Error('CDP connect error')); }, { once: true });
    });
  }

  send(method, params = {}, timeoutMs = 6000) {
    if (this.closed) return Promise.reject(new Error('CDP closed'));
    const id = this.seq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timeout`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  async evalExpr(expression, timeoutMs = 6000, contextId = null) {
    const params = {
      expression,
      returnByValue: true,
      awaitPromise: false,
      ...(typeof contextId === 'number' ? { contextId } : {}),
    };
    const r = await this.send('Runtime.evaluate', params, timeoutMs);
    if (r?.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error');
    }
    return r?.result?.value;
  }

  close() {
    if (!this.closed) {
      try { this.ws.close(); } catch {}
    }
  }
}

// ==================== 全局守护状态 ====================
const sessions = new Map(); // targetId -> sessionEntry
const attachingTargets = new Set(); // targetId
const inflight = new Map(); // requestId -> { ctl: AbortController, targetId: string }
let pipeLock = null;
let browserCdp = null;
let browserPort = null;
let reconnectTimer = null;
let fallbackScanTimer = null;
let stopping = false;
let cachedClientSource = '';
let idleTrimTimer = null;
let lastSelfConfigWriteAt = 0;

function scheduleIdleMemoryTrim(delayMs = 3500) {
  if (stopping) return;
  if (idleTrimTimer) clearTimeout(idleTrimTimer);
  idleTrimTimer = setTimeout(() => {
    idleTrimTimer = null;
    if (stopping || inflight.size > 0 || attachingTargets.size > 0) return;
    cachedClientSource = '';
    try { globalThis.gc?.(); } catch {}
  }, delayMs);
  idleTrimTimer.unref?.();
}

function loadClientSourceFromDisk() {
  try {
    cachedClientSource = fs.readFileSync(CLIENT_JS_PATH, 'utf8');
  } catch (err) {
    log(`Failed to read client.js: ${err.message}`);
  }
  return cachedClientSource;
}

function getClientSource() {
  return cachedClientSource || loadClientSourceFromDisk();
}

export function abortInflightForTarget(targetId, reason = 'target_closed', map = inflight) {
  let count = 0;
  for (const [reqId, item] of map.entries()) {
    if (item?.targetId === targetId) {
      try { item.ctl.abort(new Error(reason)); } catch {}
      map.delete(reqId);
      count++;
    }
  }
  return count;
}

function evalInSessionMain(entry, expr, timeoutMs = 6000) {
  if (!entry?.cdp || entry.cdp.closed) return Promise.resolve(undefined);
  return entry.cdp.evalExpr(expr, timeoutMs, entry.mainContextId);
}

async function removeRegisteredDocScript(entry) {
  if (!entry?.scriptIdentifier || entry.cdp.closed) return;
  const id = entry.scriptIdentifier;
  entry.scriptIdentifier = '';
  await entry.cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: id }).catch(() => {});
}

async function destroyClientInSession(entry) {
  if (!entry?.cdp || entry.cdp.closed) return;
  await removeRegisteredDocScript(entry);
  await evalInSessionMain(
    entry,
    'try { window.__agyPromptSpark?.instance?.destroy?.(); } catch {}',
    2000
  ).catch(() => {});
}

async function syncSessionClientState(entry) {
  if (stopping || !entry?.cdp || entry.cdp.closed) return;
  const cfg = loadConfig();
  if (!cfg.enabled) {
    await destroyClientInSession(entry);
    return;
  }
  const src = getClientSource();
  if (!src) return;
  if (entry.bindingPromise) {
    await entry.bindingPromise.catch(() => {});
  }
  await removeRegisteredDocScript(entry);
  const reg = await entry.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: src }).catch(() => null);
  if (reg?.identifier) entry.scriptIdentifier = reg.identifier;
  await evalInSessionMain(entry, src, 8000);
  scheduleIdleMemoryTrim();
}

// ==================== RPC 业务分发 ====================
async function handleRpcMessage(targetId, entry, rawPayload) {
  let msg;
  try { msg = JSON.parse(rawPayload); } catch { return; }
  const id = Number(msg?.id);
  const action = String(msg?.action || '').trim();
  const payload = msg?.payload && typeof msg.payload === 'object' ? msg.payload : {};
  if (!Number.isSafeInteger(id)) return;

  const reply = async (res) => {
    if (entry.cdp.closed) return;
    const expr = `window.__agyPromptSpark?.resolve?.(${id}, ${serializeForEval(res)})`;
    await evalInSessionMain(entry, expr, 8000).catch((err) => {
      log(`RPC reply failed (id=${id} action=${action}): ${err?.message || err}`);
    });
  };

  try {
    if (action === 'ping') {
      await reply({ ok: true, pid: process.pid, version: DAEMON_VERSION, ts: Date.now() });
      return;
    }

    if (action === 'get-config') {
      await reply({ ok: true, config: getPublicConfig(loadConfig()) });
      return;
    }

    if (action === 'save-config') {
      lastSelfConfigWriteAt = Date.now();
      const updated = await applyConfigPatchAsync(payload);
      lastSelfConfigWriteAt = Date.now();
      const pub = getPublicConfig(updated);
      await reply({ ok: true, config: pub });

      for (const [tid, other] of sessions.entries()) {
        if (other.cdp.closed) continue;
        if (!updated.enabled) {
          void destroyClientInSession(other);
        } else if (tid !== targetId) {
          void evalInSessionMain(
            other,
            'window.__agyPromptSpark?.instance?.refreshConfig?.()',
            4000
          ).catch(() => {});
        }
      }
      return;
    }

    if (action === 'cancel') {
      const rid = String(payload.requestId || '').trim();
      if (rid) {
        const hit = inflight.get(rid);
        if (hit && hit.targetId === targetId) {
          try { hit.ctl.abort(new Error('cancelled')); } catch {}
          inflight.delete(rid);
        }
      } else {
        abortInflightForTarget(targetId, 'cancelled');
      }
      await reply({ ok: true, cancelled: true });
      return;
    }

    if (action === 'fetch-models') {
      const snap = loadConfig();
      const pid = String(payload.providerId || snap.activeProviderId || '').trim();
      const prov = snap.providers.find((p) => p.id === pid);
      if (!prov) {
        await reply({ ok: false, error: '未找到对应渠道' });
        return;
      }
      const res = await fetchProviderModels(prov);
      let latestCfg = loadConfig();
      if (res.ok && res.models?.length) {
        lastSelfConfigWriteAt = Date.now();
        latestCfg = await applyConfigPatchAsync({
          updateProviderModels: { providerId: prov.id, models: res.models },
        });
        lastSelfConfigWriteAt = Date.now();
      }
      await reply({ ...res, config: getPublicConfig(latestCfg) });
      return;
    }

    if (action === 'test-connection') {
      const cfg = loadConfig();
      const pid = String(payload.providerId || cfg.activeProviderId || '').trim();
      const prov = cfg.providers.find((p) => p.id === pid);
      if (!prov) {
        await reply({ ok: false, error: '未找到对应渠道' });
        return;
      }
      const model = String(payload.model || cfg.modelOverride || prov.defaultModel || '').trim();
      const reqId = `single_${Date.now()}_${id}`;
      const ctl = new AbortController();
      inflight.set(reqId, { ctl, targetId });
      try {
        const res = await testProviderConnection({ provider: prov, model, signal: ctl.signal });
        await reply(res);
      } finally {
        if (inflight.get(reqId)?.ctl === ctl) inflight.delete(reqId);
        scheduleIdleMemoryTrim();
      }
      return;
    }

    if (action === 'test-all-models') {
      const cfg = loadConfig();
      const reqId = String(payload.requestId || `bench_${Date.now()}`);
      const provMap = new Map(cfg.providers.map((p) => [p.id, p]));
      const activeProv = cfg.providers.find((p) => p.id === cfg.activeProviderId) || cfg.providers[0] || null;
      const effectiveModel = cfg.modelOverride || activeProv?.defaultModel || '';
      const seen = new Set();
      const targets = [];

      const pushTarget = (pid, model) => {
        const prov = provMap.get(String(pid || '').trim());
        const m = String(model || '').trim();
        if (!prov || !m) return;
        const key = `${prov.id}::${m}`;
        if (seen.has(key)) return;
        seen.add(key);
        targets.push({ provider: prov, model: m });
      };

      if (Array.isArray(payload.items) && payload.items.length > 0) {
        for (const it of payload.items.slice(0, 40)) pushTarget(it?.providerId, it?.model);
      } else {
        for (const prov of cfg.providers) {
          const list = buildDisplayModels(prov, prov.id === activeProv?.id ? effectiveModel : '');
          for (const m of list) pushTarget(prov.id, m);
        }
      }

      if (!targets.length) {
        await reply({ ok: false, error: '没有可测速的模型' });
        return;
      }

      const ctl = new AbortController();
      inflight.set(reqId, { ctl, targetId });
      const timeoutMs = Math.max(5000, Math.min(30000, Number(payload.timeoutMs) || 15000));
      log(`bench start req=${reqId} target=${targetId} count=${targets.length}`);
      try {
        const res = await testModelsBatch({
          targets,
          concurrencyPerProvider: 3,
          timeoutMs,
          signal: ctl.signal,
          onResult: (item) => {
            if (entry.cdp.closed) return;
            const expr = `window.__agyPromptSpark?.benchUpdate?.(${serializeForEval(reqId)}, ${serializeForEval(item)})`;
            void evalInSessionMain(entry, expr, 2000).catch(() => {});
          },
        });
        log(`bench done req=${reqId} passed=${res.passed}/${targets.length} cancelled=${res.cancelled} ms=${res.latencyMs}`);
        await reply({ ...res, requested: targets.length });
      } finally {
        if (inflight.get(reqId)?.ctl === ctl) inflight.delete(reqId);
        scheduleIdleMemoryTrim();
      }
      return;
    }

    if (action === 'enhance') {
      const cfg = loadConfig();
      const prov = cfg.providers.find((p) => p.id === cfg.activeProviderId) || cfg.providers[0];
      if (!prov) {
        await reply({ ok: false, code: 'no_provider', error: '请先右键配置模型渠道' });
        return;
      }
      const model = cfg.modelOverride || prov.defaultModel;
      const reqId = String(payload.requestId || `req_${Date.now()}`);
      const ctl = new AbortController();
      inflight.set(reqId, { ctl, targetId });

      let lastPushAt = 0;
      let lastPhase = '';
      const pushProgress = (info) => {
        if (entry.cdp.closed) return;
        const now = Date.now();
        const phaseChanged = info?.phase && info.phase !== lastPhase;
        if (!phaseChanged && now - lastPushAt < 120) return;
        lastPushAt = now;
        if (info?.phase) lastPhase = info.phase;
        const expr = `window.__agyPromptSpark?.progress?.(${serializeForEval(reqId)}, ${serializeForEval(info)})`;
        void evalInSessionMain(entry, expr, 2000).catch(() => {});
      };

      const promptStr = String(payload.prompt || '');
      log(`enhance start req=${reqId} target=${targetId} provider=${prov.id} model=${model} preset=${cfg.presetId} chars=${promptStr.length}`);
      try {
        const res = await enhancePrompt({
          provider: prov,
          model,
          prompt: promptStr,
          presetId: cfg.presetId,
          customPrompt: cfg.customPrompt,
          recentContext: cfg.includeRecentContext ? payload.recentContext : [],
          changedFiles: cfg.includeRecentContext ? payload.changedFiles : '',
          stream: payload.stream !== false,
          signal: ctl.signal,
          onProgress: pushProgress,
        });
        if (res.ok) {
          log(`enhance ok req=${reqId} model=${model} ms=${res.latencyMs} attempts=${res.attempts || 1} outChars=${res.enhanced?.length || 0}`);
        } else {
          log(`enhance fail req=${reqId} model=${model} ms=${res.latencyMs || 0} code=${res.code} attempts=${res.attempts || 1} err=${res.error}`);
        }
        await reply(res);
      } finally {
        if (inflight.get(reqId)?.ctl === ctl) inflight.delete(reqId);
        scheduleIdleMemoryTrim();
      }
      return;
    }

    await reply({ ok: false, error: `未知操作：${action}` });
  } catch (err) {
    const cfg = loadConfig();
    const secrets = cfg.providers.map((p) => p.apiKey).filter(Boolean);
    await reply({ ok: false, error: redactSecrets(err?.message || String(err), secrets) });
  }
}

// ==================== Target 会话挂载（单次握手 + 主 Frame 默认上下文强绑定） ====================
function bindMainContext(entry, ctxId) {
  if (entry.cdp.closed || entry.boundContexts.has(ctxId)) return entry.bindingPromise || Promise.resolve();
  entry.boundContexts.add(ctxId);
  const p = entry.cdp.send('Runtime.addBinding', {
    name: BINDING_NAME,
    executionContextId: ctxId,
  }).then(() => {
    if (!entry.initialSyncPending && !entry.cdp.closed) {
      void evalInSessionMain(entry, 'window.__agyPromptSpark?.instance?.onBridgeReady?.()', 2000).catch(() => {});
    }
  }).catch(() => {
    entry.boundContexts.delete(ctxId);
  });
  entry.bindingPromise = p;
  return p;
}

async function attachTarget(target) {
  if (!target?.id || sessions.has(target.id) || attachingTargets.has(target.id) || stopping) return;
  attachingTargets.add(target.id);
  try {
    const cdp = await MiniCdp.connect(target.webSocketDebuggerUrl, 4000);
    const entry = {
      cdp,
      targetId: target.id,
      url: target.url,
      title: target.title,
      mainFrameId: '',
      mainContextId: null,
      scriptIdentifier: '',
      initialSyncPending: true,
      destroyedByTargetEvent: false,
      recheckTimer: null,
      bindingPromise: null,
      contexts: new Map(), // contextId -> { frameId, isDefault }
      boundContexts: new Set(),
    };
    sessions.set(target.id, entry);

    cdp.onClose = () => {
      if (entry.recheckTimer) {
        clearTimeout(entry.recheckTimer);
        entry.recheckTimer = null;
      }
      sessions.delete(target.id);
      const aborted = abortInflightForTarget(target.id, 'cdp_closed');
      if (aborted > 0) log(`Aborted ${aborted} inflight request(s) for closed target=${target.id}`);
      if (!stopping && !entry.destroyedByTargetEvent) {
        const t = setTimeout(() => {
          if (!stopping && !sessions.has(target.id) && browserPort) {
            void runFallbackListScan(browserPort);
          }
        }, 650);
        t.unref?.();
      }
    };

    cdp.on('Runtime.executionContextCreated', (params) => {
      const ctx = params?.context;
      if (!ctx || typeof ctx.id !== 'number') return;
      const aux = ctx.auxData || {};
      const isDefault = aux.isDefault === true && (!aux.type || aux.type === 'default');
      const frameId = String(aux.frameId || '');
      entry.contexts.set(ctx.id, { frameId, isDefault });
      if (isDefault && entry.mainFrameId && frameId === entry.mainFrameId) {
        entry.mainContextId = ctx.id;
        void bindMainContext(entry, ctx.id);
      }
    });

    cdp.on('Runtime.executionContextDestroyed', (params) => {
      const cid = params?.executionContextId;
      entry.contexts.delete(cid);
      entry.boundContexts.delete(cid);
      if (entry.mainContextId === cid) entry.mainContextId = null;
    });

    cdp.on('Runtime.executionContextsCleared', () => {
      entry.contexts.clear();
      entry.boundContexts.clear();
      entry.mainContextId = null;
    });

    cdp.on('Page.frameNavigated', (params) => {
      const frame = params?.frame;
      if (frame && !frame.parentId) {
        entry.mainFrameId = String(frame.id || '');
        abortInflightForTarget(target.id, 'main_frame_navigated');
        for (const [cid, meta] of entry.contexts.entries()) {
          if (meta.isDefault && meta.frameId === entry.mainFrameId) {
            entry.mainContextId = cid;
            void bindMainContext(entry, cid);
          }
        }
      }
    });

    const verifyClientAfterLoad = () => {
      if (stopping || entry.initialSyncPending || entry.cdp.closed) return;
      if (entry.recheckTimer) clearTimeout(entry.recheckTimer);
      entry.recheckTimer = setTimeout(() => {
        entry.recheckTimer = null;
        if (stopping || entry.cdp.closed || !loadConfig().enabled) return;
        void evalInSessionMain(entry, 'Boolean(window.__agyPromptSpark?.instance)', 2500)
          .then((alive) => {
            if (alive === false && !stopping && !entry.cdp.closed) {
              log(`Reload recovery: re-injecting client on target=${target.id}`);
              return syncSessionClientState(entry);
            }
          })
          .catch(() => {});
      }, 120);
      entry.recheckTimer.unref?.();
    };
    cdp.on('Page.domContentEventFired', verifyClientAfterLoad);
    cdp.on('Page.loadEventFired', verifyClientAfterLoad);

    cdp.on('Runtime.bindingCalled', (params) => {
      if (params?.name !== BINDING_NAME || typeof params.payload !== 'string') return;
      if (!isTrustedMainFrameContext(entry, params.executionContextId)) {
        log(`[SECURITY] Blocked untrusted RPC binding call target=${target.id} ctx=${params.executionContextId}`);
        return;
      }
      void handleRpcMessage(target.id, entry, params.payload);
    });

    // 单次握手：仅在此处执行 1 次 Page.enable 与 Runtime.enable，杜绝重放风暴
    await cdp.send('Page.enable');
    const tree = await cdp.send('Page.getFrameTree');
    entry.mainFrameId = String(tree?.frameTree?.frame?.id || '');
    await cdp.send('Runtime.enable');

    // 兜底检查：若 executionContextCreated 先于 mainFrameId 赋值到达，立即补绑
    if (entry.mainFrameId && entry.mainContextId === null) {
      for (const [cid, meta] of entry.contexts.entries()) {
        if (meta.isDefault && meta.frameId === entry.mainFrameId) {
          entry.mainContextId = cid;
          void bindMainContext(entry, cid);
          break;
        }
      }
    }

    await syncSessionClientState(entry);
    entry.initialSyncPending = false;
    log(`Attached & injected target=${target.id} mainFrame=${entry.mainFrameId} mainCtx=${entry.mainContextId} title="${target.title}"`);
  } catch (err) {
    const partial = sessions.get(target.id);
    if (partial) {
      partial.cdp.close();
      sessions.delete(target.id);
    }
    log(`Attach failed (${target.id}): ${err.message}`);
  } finally {
    attachingTargets.delete(target.id);
  }
}

function handleDiscoveredTarget(rawInfo, port) {
  if (stopping) return;
  const norm = normalizeTargetRecord(rawInfo, port);
  if (!norm) return;
  if (isEligibleTarget(norm)) {
    const existing = sessions.get(norm.id);
    if (existing) {
      existing.url = norm.url;
      existing.title = norm.title;
      if (existing.cdp.closed) {
        sessions.delete(norm.id);
        void attachTarget(norm);
      }
    } else {
      void attachTarget(norm);
    }
  }
}

function handleDestroyedTarget(targetId) {
  const id = String(targetId || '').trim();
  if (!id) return;
  const existing = sessions.get(id);
  if (existing) {
    existing.destroyedByTargetEvent = true;
    if (existing.recheckTimer) {
      clearTimeout(existing.recheckTimer);
      existing.recheckTimer = null;
    }
    sessions.delete(id);
    abortInflightForTarget(id, 'target_destroyed');
    existing.cdp.close();
  }
}

// ==================== 零轮询 Browser-Level Target 事件订阅 + 断线重连 ====================
async function runFallbackListScan(port) {
  if (stopping || !port) return;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return;
    const list = await res.json();
    const normList = (Array.isArray(list) ? list : []).map((t) => normalizeTargetRecord(t, port)).filter(Boolean);
    const eligible = normList.filter(isEligibleTarget);
    const liveIds = new Set(eligible.map((t) => t.id));
    for (const [tid, entry] of sessions.entries()) {
      if (!liveIds.has(tid) || entry.cdp.closed) {
        handleDestroyedTarget(tid);
      }
    }
    for (const t of eligible) {
      if (!sessions.has(t.id)) {
        await attachTarget(t);
      }
    }
  } catch {}
}

function scheduleBrowserReconnect(delayMs = 2500) {
  if (stopping || reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void ensureBrowserDiscovery();
  }, delayMs);
  reconnectTimer.unref?.();
}

async function resolveBrowserWsUrl(endpoint) {
  if (endpoint.browserWsUrl) return endpoint.browserWsUrl;
  try {
    const res = await fetch(`http://127.0.0.1:${endpoint.port}/json/version`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return '';
    const data = await res.json();
    return String(data?.webSocketDebuggerUrl || '').trim();
  } catch {
    return '';
  }
}

async function ensureBrowserDiscovery() {
  if (stopping || (browserCdp && !browserCdp.closed)) return;
  const endpoint = readCdpEndpointInfo();
  if (!endpoint) {
    scheduleBrowserReconnect(3000);
    return;
  }

  const wsUrl = await resolveBrowserWsUrl(endpoint);
  if (!wsUrl) {
    await runFallbackListScan(endpoint.port);
    scheduleBrowserReconnect(5000);
    return;
  }

  try {
    const bCdp = await MiniCdp.connect(wsUrl, 4000);
    browserCdp = bCdp;
    browserPort = endpoint.port;
    if (fallbackScanTimer) {
      clearInterval(fallbackScanTimer);
      fallbackScanTimer = null;
    }

    bCdp.onClose = () => {
      if (browserCdp === bCdp) browserCdp = null;
      if (!stopping) {
        log('Browser-level CDP disconnected; scheduling reconnect.');
        scheduleBrowserReconnect(2500);
      }
    };

    bCdp.on('Target.targetCreated', (params) => {
      handleDiscoveredTarget(params?.targetInfo, browserPort);
    });
    bCdp.on('Target.targetInfoChanged', (params) => {
      handleDiscoveredTarget(params?.targetInfo, browserPort);
    });
    bCdp.on('Target.targetDestroyed', (params) => {
      handleDestroyedTarget(params?.targetId);
    });

    await bCdp.send('Target.setDiscoverTargets', { discover: true });
    log(`Browser-level target discovery active on port=${endpoint.port} (0 polling mode)`);
  } catch (err) {
    if (browserCdp) {
      browserCdp.close();
      browserCdp = null;
    }
    log(`Browser-level discovery fallback (${err.message}); using low-freq scan.`);
    await runFallbackListScan(endpoint.port);
    if (!fallbackScanTimer && !stopping) {
      fallbackScanTimer = setInterval(() => {
        const ep = readCdpEndpointInfo();
        if (ep) void runFallbackListScan(ep.port);
      }, 15000);
      fallbackScanTimer.unref?.();
    }
    scheduleBrowserReconnect(6000);
  }
}

// ==================== 文件热监听（client.js 热更新 UI；config.json 外部编辑同步） ====================
let clientWatchTimer = null;
let configWatchTimer = null;
let dirWatcher = null;

function setupWatchers() {
  try {
    const dir = path.dirname(CLIENT_JS_PATH);
    const clientBase = path.basename(CLIENT_JS_PATH);
    const cfgBase = path.basename(CONFIG_FILE);
    dirWatcher = fs.watch(dir, (_ev, fname) => {
      if (!fname || stopping) return;
      if (fname === clientBase) {
        clearTimeout(clientWatchTimer);
        clientWatchTimer = setTimeout(async () => {
          loadClientSourceFromDisk();
          for (const entry of sessions.values()) {
            await syncSessionClientState(entry).catch(() => {});
          }
          scheduleIdleMemoryTrim();
          log('Hot-reloaded client.js across active sessions.');
        }, 180);
        clientWatchTimer.unref?.();
      } else if (fname === cfgBase) {
        // 本进程通过 save-config / fetch-models 刚写入落盘的事件跳过重复广播
        if (Date.now() - lastSelfConfigWriteAt < 450) return;
        clearTimeout(configWatchTimer);
        configWatchTimer = setTimeout(async () => {
          invalidateConfigCache(CONFIG_FILE);
          hardenSecretFilePermissions(CONFIG_FILE);
          const cfg = loadConfig();
          for (const entry of sessions.values()) {
            if (entry.cdp.closed) continue;
            if (!cfg.enabled) {
              await destroyClientInSession(entry);
            } else if (!entry.scriptIdentifier) {
              await syncSessionClientState(entry).catch(() => {});
            } else {
              await evalInSessionMain(
                entry,
                'window.__agyPromptSpark?.instance?.refreshConfig?.()',
                4000
              ).catch(() => {});
            }
          }
        }, 220);
        configWatchTimer.unref?.();
      }
    });
    dirWatcher.unref?.();
  } catch (err) {
    log(`setupWatchers error: ${err?.message || err}`);
  }
}

function writeDiagnosticPidFile(lock) {
  try {
    fs.mkdirSync(PLUGIN_DIR, { recursive: true });
    fs.writeFileSync(
      PID_FILE,
      JSON.stringify({
        pid: process.pid,
        instanceToken: lock.instanceToken,
        pipePath: lock.pipePath,
        version: DAEMON_VERSION,
        startedAt: Date.now(),
      }),
      'utf8'
    );
  } catch {}
}

function removeDiagnosticPidFile(lock) {
  try {
    if (!fs.existsSync(PID_FILE)) return;
    const cur = JSON.parse(fs.readFileSync(PID_FILE, 'utf8'));
    if (cur?.instanceToken === lock?.instanceToken || Number(cur?.pid) === process.pid) {
      fs.unlinkSync(PID_FILE);
    }
  } catch {}
}

async function shutdown(preserveUi = false) {
  if (stopping) return;
  stopping = true;
  log(`Shutting down Prompt Spark daemon v${DAEMON_VERSION} (preserveUi=${preserveUi})...`);

  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (fallbackScanTimer) { clearInterval(fallbackScanTimer); fallbackScanTimer = null; }
  if (clientWatchTimer) { clearTimeout(clientWatchTimer); clientWatchTimer = null; }
  if (configWatchTimer) { clearTimeout(configWatchTimer); configWatchTimer = null; }
  if (idleTrimTimer) { clearTimeout(idleTrimTimer); idleTrimTimer = null; }
  cachedClientSource = '';
  try { dirWatcher?.close(); } catch {}

  for (const item of inflight.values()) {
    try { item.ctl.abort(new Error('shutdown')); } catch {}
  }
  inflight.clear();

  for (const entry of sessions.values()) {
    if (preserveUi) {
      await removeRegisteredDocScript(entry);
    } else {
      await destroyClientInSession(entry);
    }
    entry.cdp.close();
  }
  sessions.clear();

  if (browserCdp) {
    browserCdp.close();
    browserCdp = null;
  }

  removeDiagnosticPidFile(pipeLock);
  if (pipeLock) {
    await pipeLock.close().catch(() => {});
    pipeLock = null;
  }
  flushLogsSync();
  process.exit(0);
}

async function main() {
  const wantReplace = process.argv.includes('--replace');
  const lock = await acquireDaemonPipeLock({
    scopeKey: PLUGIN_DIR,
    replace: wantReplace,
    onReplaceRequested: () => {
      log('Received REPLACE handshake over named pipe; handing off cleanly.');
      void shutdown(true);
    },
  });

  if (!lock) {
    log('Healthy daemon instance already holds named pipe lock; exiting.');
    flushLogsSync();
    process.exit(0);
  }

  pipeLock = lock;
  writeDiagnosticPidFile(lock);
  hardenSecretFilePermissions(CONFIG_FILE);

  // 所有操作系统终止信号一律卸载前端 UI (preserveUi = false)，彻底杜绝禁用插件后残留幽灵 UI
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    try { process.on(sig, () => void shutdown(false)); } catch {}
  }
  process.on('uncaughtException', (err) => log(`uncaughtException: ${err?.stack || err}`));
  process.on('unhandledRejection', (err) => log(`unhandledRejection: ${err?.stack || err}`));

  const ep = readCdpEndpointInfo();
  log(`Prompt Spark daemon v${DAEMON_VERSION} started (pid=${process.pid}, port=${ep?.port || 'waiting'}, pipe=${lock.pipePath})`);
  setupWatchers();
  await ensureBrowserDiscovery();
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMainModule) {
  void main();
}
