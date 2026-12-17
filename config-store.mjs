// Prompt Spark — 配置文件安全读写、Windows NTFS 独占 ACL 硬化与串行事务存储
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CUSTOM_PROMPT, PRESETS, getPreset } from './prompts.mjs';
import { curateProviderModels, hasDisallowedUrlScheme, inferProtocol } from './llm-client.mjs';

export const PLUGIN_DIR = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-prompt-spark');
export const CONFIG_FILE = path.join(PLUGIN_DIR, 'config.json');

const DISPLAY_MODEL_LIMIT = 7;

let cachedUserSid = null;
function resolveCurrentWindowsUserSid() {
  if (cachedUserSid !== null) return cachedUserSid;
  try {
    const out = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    }).trim();
    const m = /"(S-1-5-[0-9-]+)"/i.exec(out);
    cachedUserSid = m ? m[1] : '';
  } catch {
    cachedUserSid = '';
  }
  return cachedUserSid;
}

/**
 * 硬化含密钥配置文件的访问控制列表：
 * - POSIX: chmod 0600
 * - Windows NTFS: 剥离父目录继承 ACL (/inheritance:r)，仅保留 SYSTEM、Administrators 与当前登录用户 SID 完全控制，
 *   彻底阻断 CodexSandboxUsers 等低权限本地沙盒账户的读取权限。
 */
export function hardenSecretFilePermissions(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  if (process.platform !== 'win32') {
    try { fs.chmodSync(filePath, 0o600); return true; } catch { return false; }
  }
  const sid = resolveCurrentWindowsUserSid();
  const userGrant = sid ? `*${sid}:(F)` : `${os.userInfo().username}:(F)`;
  try {
    execFileSync(
      'icacls.exe',
      [filePath, '/inheritance:r', '/grant:r', '*S-1-5-18:(F)', '*S-1-5-32-544:(F)', userGrant],
      { stdio: 'ignore', timeout: 4000, windowsHide: true }
    );
    return true;
  } catch {
    return false;
  }
}

export function maskApiKey(key) {
  const s = String(key || '').trim();
  if (!s) return '';
  if (s.length <= 10) return '****';
  return `${s.slice(0, 6)}****${s.slice(-4)}`;
}

export function isMaskedOrEmpty(val, existing = '') {
  if (val === undefined || val === null) return true;
  const s = String(val).trim();
  if (!s) return true;
  if (s.includes('****')) return true;
  if (existing && s === maskApiKey(existing)) return true;
  return false;
}

export function defaultConfig() {
  return {
    version: 2,
    enabled: true,
    shortcutEnabled: true,
    activeProviderId: 'google-ai-studio',
    modelOverride: '',
    presetId: 'workbuddy',
    customPrompt: DEFAULT_CUSTOM_PROMPT,
    includeRecentContext: true,
    recentContextCount: 3,
    providers: [],
  };
}

export function normalizeConfig(raw) {
  const base = defaultConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const providers = [];
  const seen = new Set();
  for (const item of Array.isArray(raw.providers) ? raw.providers : []) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)
      || `prov_${crypto.randomBytes(3).toString('hex')}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const rawBaseUrl = String(item.baseUrl || '').trim().replace(/\/+$/, '');
    const safeBaseUrl = hasDisallowedUrlScheme(rawBaseUrl) ? '' : rawBaseUrl;
    const protocol = inferProtocol(item.protocol, safeBaseUrl);
    const rawModels = Array.isArray(item.models)
      ? [...new Set(item.models.map((m) => String(m || '').trim()).filter(Boolean))].slice(0, 80)
      : [];
    const defaultModel = String(item.defaultModel || rawModels[0] || '').trim();
    const models = curateProviderModels(rawModels, { defaultModel });
    providers.push({
      id,
      name: String(item.name || id).trim().slice(0, 64),
      protocol,
      baseUrl: safeBaseUrl,
      apiKey: String(item.apiKey || '').trim(),
      defaultModel,
      models,
      note: String(item.note || '').trim().slice(0, 160),
    });
  }
  const activeProviderId =
    providers.some((p) => p.id === raw.activeProviderId)
      ? raw.activeProviderId
      : providers[0]?.id || '';
  const preset = getPreset(raw.presetId);
  const ctxCount = Number(raw.recentContextCount);
  return {
    version: 2,
    enabled: raw.enabled !== false,
    shortcutEnabled: raw.shortcutEnabled !== false,
    activeProviderId,
    modelOverride: String(raw.modelOverride || '').trim().slice(0, 140),
    presetId: preset.id,
    customPrompt: typeof raw.customPrompt === 'string' && raw.customPrompt.trim() ? raw.customPrompt : DEFAULT_CUSTOM_PROMPT,
    includeRecentContext: raw.includeRecentContext !== false,
    recentContextCount: Number.isFinite(ctxCount) ? Math.max(0, Math.min(5, Math.round(ctxCount))) : 3,
    providers,
  };
}

// 按文件路径维护 mtimeMs + size 内存读缓存，避免每次 RPC 同步读盘与重排
const fileCaches = new Map();
const writeQueues = new Map();

export function invalidateConfigCache(configFile = CONFIG_FILE) {
  fileCaches.delete(path.resolve(configFile));
}

export function loadConfig(configFile = CONFIG_FILE) {
  const key = path.resolve(configFile);
  try {
    if (!fs.existsSync(key)) {
      fileCaches.delete(key);
      return defaultConfig();
    }
    const st = fs.statSync(key);
    const hit = fileCaches.get(key);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      return structuredClone(hit.data);
    }
    const raw = JSON.parse(fs.readFileSync(key, 'utf8').replace(/^\uFEFF/, ''));
    const norm = normalizeConfig(raw);
    fileCaches.set(key, { mtimeMs: st.mtimeMs, size: st.size, data: norm });
    return structuredClone(norm);
  } catch {
    return defaultConfig();
  }
}

export function saveConfig(nextCfg, configFile = CONFIG_FILE) {
  const key = path.resolve(configFile);
  const norm = normalizeConfig(nextCfg);
  const dir = path.dirname(key);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.config.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(norm, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  // shortcut: 同卷 NTFS renameSync 原生保留 tmp 的显式无继承 DACL，省去二次派生 icacls.exe 子进程；跨卷迁移时回退二次硬化
  const hardenedTmp = hardenSecretFilePermissions(tmp);
  fs.renameSync(tmp, key);
  if (!hardenedTmp) hardenSecretFilePermissions(key);
  try {
    const st = fs.statSync(key);
    fileCaches.set(key, { mtimeMs: st.mtimeMs, size: st.size, data: norm });
  } catch {
    fileCaches.delete(key);
  }
  return structuredClone(norm);
}

/**
 * 串行化异步配置修改事务，彻底防止并发请求（如慢速 fetch-models 与用户点击 save-config）相互覆盖。
 */
export function transactConfig(mutatorFn, configFile = CONFIG_FILE) {
  const key = path.resolve(configFile);
  const prev = writeQueues.get(key) || Promise.resolve();
  const job = prev.then(async () => {
    const cur = loadConfig(key);
    const next = await mutatorFn(structuredClone(cur));
    return saveConfig(next, key);
  });
  writeQueues.set(key, job.catch(() => {}));
  return job;
}

export function buildDisplayModels(provider, activeEffectiveModel = '') {
  if (!provider) return [];
  const curated = curateProviderModels(provider.models || [], provider);
  const base = curated.length ? curated.slice(0, DISPLAY_MODEL_LIMIT) : (provider.defaultModel ? [provider.defaultModel] : []);
  const pinned = String(activeEffectiveModel || '').trim();
  if (pinned && !base.includes(pinned)) {
    if (base.length >= DISPLAY_MODEL_LIMIT) {
      return [...base.slice(0, DISPLAY_MODEL_LIMIT - 1), pinned];
    }
    return [...base, pinned];
  }
  return base;
}

export function getPublicConfig(cfg = loadConfig()) {
  const active = cfg.providers.find((p) => p.id === cfg.activeProviderId) || cfg.providers[0] || null;
  const effectiveModel = cfg.modelOverride || active?.defaultModel || '';
  return {
    version: cfg.version,
    enabled: cfg.enabled,
    shortcutEnabled: cfg.shortcutEnabled !== false,
    activeProviderId: active?.id || '',
    modelOverride: cfg.modelOverride,
    effectiveModel,
    presetId: cfg.presetId,
    customPrompt: cfg.customPrompt,
    includeRecentContext: cfg.includeRecentContext,
    recentContextCount: cfg.recentContextCount,
    presets: PRESETS.map((p) => ({ id: p.id, name: p.name, shortDesc: p.shortDesc })),
    providers: cfg.providers.map((p) => ({
      id: p.id,
      name: p.name,
      protocol: p.protocol,
      baseUrl: p.baseUrl,
      apiKeyMasked: maskApiKey(p.apiKey),
      hasApiKey: Boolean(p.apiKey),
      defaultModel: p.defaultModel,
      models: p.models,
      displayModels: buildDisplayModels(p, p.id === active?.id ? effectiveModel : ''),
      isBuiltin: p.id === 'google-ai-studio',
      note: p.note,
    })),
  };
}

export function mutateConfigWithPatch(cur, patch = {}) {
  const next = structuredClone(cur);
  if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
  if (typeof patch.shortcutEnabled === 'boolean') next.shortcutEnabled = patch.shortcutEnabled;
  if (typeof patch.presetId === 'string') next.presetId = getPreset(patch.presetId).id;
  if (typeof patch.customPrompt === 'string') next.customPrompt = patch.customPrompt;
  if (typeof patch.includeRecentContext === 'boolean') next.includeRecentContext = patch.includeRecentContext;
  if (patch.recentContextCount !== undefined) {
    const n = Number(patch.recentContextCount);
    if (Number.isFinite(n)) next.recentContextCount = Math.max(0, Math.min(5, Math.round(n)));
  }
  if (typeof patch.activeProviderId === 'string' && next.providers.some((p) => p.id === patch.activeProviderId)) {
    if (patch.activeProviderId !== next.activeProviderId && patch.modelOverride === undefined) {
      next.modelOverride = '';
    }
    next.activeProviderId = patch.activeProviderId;
  }
  if (typeof patch.modelOverride === 'string') {
    next.modelOverride = patch.modelOverride.trim().slice(0, 140);
  }
  if (patch.updateProviderModels && typeof patch.updateProviderModels === 'object') {
    const { providerId, models } = patch.updateProviderModels;
    const target = next.providers.find((p) => p.id === providerId);
    if (target && Array.isArray(models) && models.length) {
      target.models = curateProviderModels(models, target);
    }
  }
  if (patch.upsertProvider && typeof patch.upsertProvider === 'object') {
    const u = patch.upsertProvider;
    const rawId = String(u.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    const idx = rawId ? next.providers.findIndex((p) => p.id === rawId) : -1;
    const prev = idx >= 0 ? next.providers[idx] : null;
    const apiKey = u.clearApiKey === true
      ? ''
      : isMaskedOrEmpty(u.apiKey, prev?.apiKey)
        ? (prev?.apiKey || '')
        : String(u.apiKey).trim();
    const baseUrl = String(u.baseUrl ?? prev?.baseUrl ?? '').trim().replace(/\/+$/, '');
    if (hasDisallowedUrlScheme(baseUrl)) {
      throw new Error('接口地址仅支持 http:// 或 https:// 协议');
    }
    const protocol = inferProtocol(u.protocol ?? prev?.protocol, baseUrl);
    const defaultModel = String(u.defaultModel ?? prev?.defaultModel ?? '').trim();
    const models = Array.isArray(u.models)
      ? [...new Set(u.models.map((m) => String(m || '').trim()).filter(Boolean))]
      : [...(prev?.models || (defaultModel ? [defaultModel] : []))];
    if (defaultModel && !models.includes(defaultModel)) models.unshift(defaultModel);
    const rec = {
      id: prev ? prev.id : (rawId || `prov_${crypto.randomBytes(3).toString('hex')}`),
      name: String(u.name ?? prev?.name ?? '自定义渠道').trim().slice(0, 64),
      protocol,
      baseUrl,
      apiKey,
      defaultModel,
      models,
      note: String(u.note ?? prev?.note ?? '').trim().slice(0, 160),
    };
    if (idx >= 0) next.providers[idx] = rec;
    else next.providers.push(rec);
    if (patch.activateUpserted !== false) {
      next.activeProviderId = rec.id;
      next.modelOverride = '';
    }
  }
  if (typeof patch.deleteProviderId === 'string' && patch.deleteProviderId !== 'google-ai-studio') {
    next.providers = next.providers.filter((p) => p.id !== patch.deleteProviderId);
    if (next.activeProviderId === patch.deleteProviderId) {
      next.activeProviderId = next.providers[0]?.id || '';
      next.modelOverride = '';
    }
  }
  return next;
}

export function applyConfigPatch(patch = {}, configFile = CONFIG_FILE) {
  const cur = loadConfig(configFile);
  return saveConfig(mutateConfigWithPatch(cur, patch), configFile);
}

export function applyConfigPatchAsync(patch = {}, configFile = CONFIG_FILE) {
  return transactConfig((cur) => mutateConfigWithPatch(cur, patch), configFile);
}
