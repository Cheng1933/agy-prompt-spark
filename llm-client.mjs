// Prompt Spark — 零依赖多协议 LLM 客户端（Gemini / OpenAI-Compat / Anthropic，支持安全 SSE 流式、软错误防御与批量并发测速）
import { buildSystemPrompt, buildUserMessage, cleanEnhancedOutput, resolveModelTuning } from './prompts.mjs';

export function hasDisallowedUrlScheme(raw) {
  const s = String(raw || '').trim();
  if (!s || /^https?:\/\//i.test(s)) return false;
  if (/^(?:javascript|vbscript|data|file|about|blob|mailto|chrome|edge|devtools|ws|wss|ftp|sftp|ssh):/i.test(s)) return true;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) return true;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d{1,5}(?:[/?#]|$))/.test(s)) return true;
  return false;
}

export function normBaseUrl(raw, protocol) {
  let s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) {
    if (protocol === 'gemini') return 'https://generativelanguage.googleapis.com/v1beta';
    if (protocol === 'anthropic') return 'https://api.anthropic.com/v1';
    return '';
  }
  if (hasDisallowedUrlScheme(s)) {
    throw new Error('接口地址协议不合法，仅允许 http:// 或 https://');
  }
  if (!/^https?:\/\//i.test(s)) {
    s = (/^(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i.test(s) ? 'http://' : 'https://') + s;
  }
  return s.replace(/\/+$/, '');
}

export function inferProtocol(protocol, baseUrl = '') {
  const p = String(protocol || '').trim().toLowerCase();
  if (p === 'gemini' || p === 'anthropic' || p === 'openai-compat') return p;
  if (p === 'openai' || p === 'openai-compatible') return 'openai-compat';
  const u = String(baseUrl || '').toLowerCase();
  if (u.includes('generativelanguage.googleapis.com') && !u.includes('/openai')) return 'gemini';
  if (u.includes('api.anthropic.com')) return 'anthropic';
  return 'openai-compat';
}

export function redactSecrets(text, secrets = []) {
  let out = String(text ?? '');
  for (const s of secrets) {
    const k = String(s || '').trim();
    if (k.length >= 6) out = out.split(k).join('****');
  }
  return out
    .replace(/(AIza[0-9A-Za-z_-]{4})[0-9A-Za-z_-]{16,}/g, '$1****')
    .replace(/(AQ\.[0-9A-Za-z._-]{6})[0-9A-Za-z._-]{16,}/g, '$1****')
    .replace(/(sk-[A-Za-z0-9_-]{4})[A-Za-z0-9_-]{10,}/g, '$1****');
}

// 非文本 / 已下线 404 / 仅支持其他 API 的不可用模型统一权威过滤表（前后端单一数据源）
export const UNSUPPORTED_MODEL_RE = /(?:tts|image|live|audio|embedding|robotics|transcribe|decision|lyria|genie|banana|omni|computer|customtools|whisper|dall-e|moderation|rerank|video|sora|veo|imagen|aqa|bison|gecko|^gemini-2\.5-|^gemini-4-argon$|^antigravity-preview-)/i;

// 实测免费层稳定慢速 / 高负载模型（自动下沉末尾，不挤占默认前排）
const DEPRIORITIZED_MODEL_RE = /^(?:gemma-4-|gemini-3\.[5678]-flash$|gemini-flash-latest$|deep-research-|kimi-k3$)/i;

// 实测验证的高速可用主力优先级（序号越小越靠前）
const PREFERRED_MODEL_ORDER = [
  'gemini-3.5-flash-lite',
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-3.1-pro-preview',
  'gemini-3.1-flash-lite-preview',
  'kimi-k3.1-pro',
  'glm-5.3-flash',
];

export function curateProviderModels(rawModels = [], provider = {}) {
  const unique = [...new Set((Array.isArray(rawModels) ? rawModels : []).map((m) => String(m || '').trim()).filter(Boolean))];
  const filtered = unique.filter((m) => !UNSUPPORTED_MODEL_RE.test(m));
  const def = String(provider?.defaultModel || '').trim();
  const pool = filtered.length ? filtered : unique;
  const rankOf = (m) => {
    const idx = PREFERRED_MODEL_ORDER.indexOf(m);
    if (idx >= 0) return idx;
    if (def && m === def) return 50;
    if (DEPRIORITIZED_MODEL_RE.test(m)) return 900;
    return 200;
  };
  return [...pool].sort((a, b) => {
    const ra = rankOf(a);
    const rb = rankOf(b);
    if (ra !== rb) return ra - rb;
    return a.localeCompare(b);
  });
}

export function classifyErrorDetail(status, bodyText) {
  const txt = String(bodyText || '').slice(0, 420);
  if (status === 401 || status === 403 || /invalid[_ -]?api[_ -]?key|authentication|unauthorized|permission denied/i.test(txt)) {
    return { code: 'auth_failed', retryable: false, message: `认证失败${status ? ` (HTTP ${status})` : ''}，请检查 API Key 或模型权限` };
  }
  if (status === 429 || /rate[_ -]?limit|too many requests|exceeded your current quota|insufficient_quota|quota/i.test(txt)) {
    const isZeroQuota = /exceeded your current quota|insufficient_quota|billing|balance|limit:\s*0|quota.*0/i.test(txt);
    return {
      code: isZeroQuota ? 'quota_locked' : 'rate_limited',
      retryable: !isZeroQuota,
      message: isZeroQuota
        ? '当前配额或余额不足（需激活赠金或右键切换免费模型）'
        : '请求触发瞬时限流 (429)，请稍候重试或切换模型',
    };
  }
  if (status === 404 || /model[ _-]?not[ _-]?found|does not exist/i.test(txt)) {
    return { code: 'model_not_found', retryable: false, message: '该模型已下线或不存在 (404)，请右键切换可用模型' };
  }
  if (status === 502 || status === 503 || status === 504 || /overloaded|unavailable|bad gateway/i.test(txt)) {
    return { code: 'upstream_busy', retryable: true, message: `模型服务当前拥堵${status ? ` (HTTP ${status})` : ''}，建议稍候重试或切换模型` };
  }
  if (status >= 500) {
    return { code: 'upstream_error', retryable: true, message: `上游服务暂时不可用 (HTTP ${status})，请稍后重试` };
  }
  return { code: 'provider_error', retryable: false, message: `请求失败${status ? ` (HTTP ${status})` : ''}：${txt.slice(0, 140)}` };
}

export function buildRequestSpec({ provider, model, systemPrompt, userMessage, temperature, tuning, stream }) {
  const proto = inferProtocol(provider.protocol, provider.baseUrl);
  const base = normBaseUrl(provider.baseUrl, proto);
  const apiKey = String(provider.apiKey || '').trim();

  if (proto === 'gemini') {
    const cleanModel = String(model || '').trim().replace(/^models\//i, '');
    const versionBase = /\/v\d+(?:alpha|beta)?$/i.test(base) ? base : `${base}/v1beta`;
    const method = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
    const url = `${versionBase}/models/${encodeURIComponent(cleanModel)}:${method}`;
    const headers = { 'Content-Type': 'application/json', Accept: stream ? 'text/event-stream' : 'application/json' };
    if (apiKey) headers['x-goog-api-key'] = apiKey;

    const generationConfig = {
      temperature,
      maxOutputTokens: tuning?.maxTokens || 2048,
    };
    // 单一权威：凡 resolveModelTuning 赋予了整数 geminiThinkingBudget（含 gemini-flash-lite-latest 等别名）一律挂载；若端点不支持由 adaptBodyOn400 自动降级
    if (Number.isInteger(tuning?.geminiThinkingBudget) && tuning.geminiThinkingBudget >= 0) {
      generationConfig.thinkingConfig = { thinkingBudget: tuning.geminiThinkingBudget };
    }

    const body = {
      ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
      contents: [{ role: 'user', parts: [{ text: userMessage }] }],
      generationConfig,
    };
    return { proto, url, headers, body };
  }

  if (proto === 'anthropic') {
    const versionBase = /\/v\d+$/i.test(base) ? base : `${base}/v1`;
    const url = `${versionBase}/messages`;
    const headers = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      Accept: stream ? 'text/event-stream' : 'application/json',
    };
    if (apiKey) headers['x-api-key'] = apiKey;
    const body = {
      model,
      max_tokens: tuning?.maxTokens || 2048,
      temperature,
      stream: Boolean(stream),
      ...(systemPrompt ? { system: systemPrompt } : {}),
      messages: [{ role: 'user', content: userMessage }],
    };
    return { proto, url, headers, body };
  }

  // openai-compat
  const url = /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`;
  const headers = {
    'Content-Type': 'application/json',
    Accept: stream ? 'text/event-stream' : 'application/json',
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const body = {
    model,
    stream: Boolean(stream),
    messages: [
      ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
      { role: 'user', content: userMessage },
    ],
  };

  if (tuning?.isReasoning) {
    if (tuning.isOpenAiReasoning) {
      body.max_completion_tokens = tuning.maxTokens || 4096;
      if (tuning.reasoningEffort) body.reasoning_effort = tuning.reasoningEffort;
    } else {
      body.max_tokens = tuning.maxTokens || 4096;
      if (tuning.reasoningEffort) body.reasoning_effort = tuning.reasoningEffort;
    }
  } else {
    body.temperature = temperature;
    body.max_tokens = tuning?.maxTokens || 2048;
    if (tuning?.reasoningEffort) body.reasoning_effort = tuning.reasoningEffort;
  }

  return { proto, url, headers, body };
}

function adaptBodyOn400(proto, body, errText) {
  const e = String(errText || '').toLowerCase();
  const next = structuredClone(body);
  let changed = false;
  if (proto === 'gemini' && next.generationConfig?.thinkingConfig && /thinking|unknown name|invalid/i.test(e)) {
    delete next.generationConfig.thinkingConfig;
    changed = true;
  }
  if (proto === 'openai-compat') {
    if (/reasoning_effort/i.test(e) && 'reasoning_effort' in next) { delete next.reasoning_effort; changed = true; }
    if (/temperature/i.test(e) && 'temperature' in next) { delete next.temperature; changed = true; }
    if (/max_completion_tokens/i.test(e) && 'max_completion_tokens' in next) {
      next.max_tokens = next.max_completion_tokens;
      delete next.max_completion_tokens;
      changed = true;
    } else if (/max_tokens/i.test(e) && 'max_tokens' in next) {
      next.max_completion_tokens = next.max_tokens;
      delete next.max_tokens;
      changed = true;
    }
  }
  return changed ? next : null;
}

function extractNonStreamText(proto, json) {
  if (!json || typeof json !== 'object') return '';
  if (Array.isArray(json)) {
    return json.map((item) => extractNonStreamText(proto, item)).join('');
  }
  if (proto === 'gemini') {
    const parts = json.candidates?.[0]?.content?.parts || [];
    return parts.filter((p) => p && p.thought !== true && typeof p.text === 'string').map((p) => p.text).join('');
  }
  if (proto === 'anthropic') {
    const blocks = Array.isArray(json.content) ? json.content : [];
    return blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
  }
  const msg = json.choices?.[0]?.message;
  if (typeof msg?.content === 'string') return msg.content;
  if (Array.isArray(msg?.content)) {
    return msg.content.filter((b) => b && typeof b.text === 'string').map((b) => b.text).join('');
  }
  return '';
}

function extractSseParts(proto, json) {
  if (!json || typeof json !== 'object') return { text: '', thought: '' };
  if (proto === 'gemini') {
    const parts = json.candidates?.[0]?.content?.parts || [];
    let text = '';
    let thought = '';
    for (const p of parts) {
      if (!p || typeof p.text !== 'string') continue;
      if (p.thought === true) thought += p.text;
      else text += p.text;
    }
    return { text, thought };
  }
  if (proto === 'anthropic') {
    if (json.type === 'content_block_delta') {
      if (json.delta?.type === 'text_delta') return { text: String(json.delta.text || ''), thought: '' };
      if (json.delta?.type === 'thinking_delta') return { text: '', thought: String(json.delta.thinking || '') };
    }
    return { text: '', thought: '' };
  }
  const delta = json.choices?.[0]?.delta;
  const text = typeof delta?.content === 'string' ? delta.content : '';
  const thought = typeof delta?.reasoning_content === 'string'
    ? delta.reasoning_content
    : typeof delta?.reasoning === 'string'
      ? delta.reasoning
      : '';
  return { text, thought };
}

function makeSoftUpstreamError(errPayload) {
  const rawMsg = typeof errPayload === 'string'
    ? errPayload
    : (errPayload?.message || JSON.stringify(errPayload));
  const err = new Error(String(rawMsg || 'Upstream returned an error payload'));
  err.isUpstreamSoftError = true;
  err.softStatus = Number(errPayload?.code) || 0;
  return err;
}

export function parseJsonBodySafely(proto, rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('<')) {
    const gatewayErr = new Error('上游网关返回了 HTML 错误页面');
    gatewayErr.isGatewayHtml = true;
    throw gatewayErr;
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const badJsonErr = new Error('上游响应格式异常（非合法 JSON）');
    badJsonErr.isGatewayHtml = true;
    throw badJsonErr;
  }
  if (parsed && !Array.isArray(parsed) && (parsed.error || parsed.type === 'error')) {
    throw makeSoftUpstreamError(parsed.error || parsed);
  }
  return extractNonStreamText(proto, parsed);
}

export async function readSseStream(res, proto, { onChunk, onProgress, onActivity } = {}) {
  const reader = res.body?.getReader?.();
  if (!reader) {
    const txt = await res.text();
    onActivity?.();
    return parseJsonBodySafely(proto, txt);
  }
  const decoder = new TextDecoder('utf-8');
  let buf = '';
  let fullText = '';
  let thoughtChars = 0;
  let dataLines = [];
  let softError = null;

  const flushEvent = () => {
    if (!dataLines.length) return;
    const raw = dataLines.join('\n').trim();
    dataLines = [];
    if (!raw || raw === '[DONE]') return;
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return; }
    if (parsed && (parsed.error || parsed.type === 'error')) {
      softError = makeSoftUpstreamError(parsed.error || parsed);
      return;
    }
    const { text, thought } = extractSseParts(proto, parsed);
    if (thought) {
      thoughtChars += thought.length;
      if (!fullText) {
        onProgress?.({ phase: 'thinking', chars: 0, thoughtChars });
      }
    }
    if (text) {
      fullText += text;
      onChunk?.(text, fullText);
      onProgress?.({ phase: 'writing', chars: fullText.length, thoughtChars });
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      onActivity?.();
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (line === '') {
          flushEvent();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (softError) break;
    }
    if (!softError) {
      const tail = buf + decoder.decode();
      for (const rawLine of tail.split(/\r?\n/)) {
        if (rawLine === '') flushEvent();
        else if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).trimStart());
      }
      flushEvent();
    }
  } finally {
    try { await reader.cancel(); } catch {}
  }

  if (softError && !fullText) throw softError;
  return fullText;
}

export async function fetchProviderModels(provider, { timeoutMs = 15000 } = {}) {
  const proto = inferProtocol(provider.protocol, provider.baseUrl);
  const apiKey = String(provider.apiKey || '').trim();
  const secrets = apiKey ? [apiKey] : [];
  let base = '';
  try {
    base = normBaseUrl(provider.baseUrl, proto);
  } catch (err) {
    return { ok: false, code: 'invalid_url', error: err.message };
  }
  if (!base) return { ok: false, error: '未配置接口地址 (baseUrl)' };

  let url = '';
  const headers = { Accept: 'application/json' };
  if (proto === 'gemini') {
    const versionBase = /\/v\d+(?:alpha|beta)?$/i.test(base) ? base : `${base}/v1beta`;
    url = `${versionBase}/models?pageSize=100`;
    if (apiKey) headers['x-goog-api-key'] = apiKey;
  } else if (proto === 'anthropic') {
    const versionBase = /\/v\d+$/i.test(base) ? base : `${base}/v1`;
    url = `${versionBase}/models`;
    headers['anthropic-version'] = '2023-06-01';
    if (apiKey) headers['x-api-key'] = apiKey;
  } else {
    url = /\/models$/i.test(base) ? base : `${base}/models`;
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  }

  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) {
      const body = redactSecrets(await res.text().catch(() => ''), secrets);
      const cls = classifyErrorDetail(res.status, body);
      return { ok: false, status: res.status, code: cls.code, error: cls.message };
    }
    const data = await res.json();
    let models = [];
    if (proto === 'gemini') {
      models = (data.models || [])
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .filter(Boolean);
    } else {
      const list = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
      models = list.map((m) => (typeof m === 'string' ? m : m?.id || m?.name || '')).filter(Boolean);
    }
    const curated = curateProviderModels(models, provider);
    return { ok: true, models: curated, rawCount: models.length, protocol: proto };
  } catch (err) {
    return { ok: false, code: 'network_error', error: redactSecrets(err?.message || String(err), secrets) };
  }
}

function sleepWithSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error('cancelled'));
    const t = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason || new Error('cancelled'));
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

export async function enhancePrompt({
  provider,
  model,
  prompt,
  presetId = 'workbuddy',
  customPrompt = '',
  recentContext = [],
  changedFiles = '',
  stream = true,
  signal,
  onChunk,
  onProgress,
  firstByteTimeoutMs = 45000,
  idleTimeoutMs = 35000,
  maxTotalTimeoutMs = 120000,
  maxRetries = 2,
}) {
  const startedAt = Date.now();
  const apiKey = String(provider?.apiKey || '').trim();
  const secrets = apiKey ? [apiKey] : [];
  if (!provider || (!provider.baseUrl && inferProtocol(provider.protocol, provider.baseUrl) === 'openai-compat')) {
    return { ok: false, code: 'no_provider', error: '请先配置可用的模型渠道' };
  }
  const effectiveModel = String(model || provider.defaultModel || '').trim();
  if (!effectiveModel) {
    return { ok: false, code: 'no_model', error: '请先选择或填写优化模型名称' };
  }
  if (signal?.aborted) {
    return { ok: false, cancelled: true, code: 'cancelled', error: '已取消增强', latencyMs: 0 };
  }

  const proto = inferProtocol(provider.protocol, provider.baseUrl);
  const hasRecentContext = Boolean((Array.isArray(recentContext) && recentContext.length > 0) || (changedFiles && changedFiles.trim()));
  const { systemPrompt, temperature, tuning, preset } = buildSystemPrompt({
    presetId,
    customPrompt,
    modelId: effectiveModel,
    protocol: proto,
    hasRecentContext,
  });
  const userMessage = buildUserMessage({ prompt, recentContext, changedFiles });

  const executeAttempt = async (useStream) => {
    let req;
    try {
      req = buildRequestSpec({
        provider,
        model: effectiveModel,
        systemPrompt,
        userMessage,
        temperature,
        tuning,
        stream: useStream,
      });
    } catch (urlErr) {
      return { ok: false, retryable: false, code: 'invalid_url', error: urlErr.message };
    }

    const ctl = new AbortController();
    const onExtAbort = () => ctl.abort(signal?.reason || new Error('cancelled'));
    signal?.addEventListener?.('abort', onExtAbort, { once: true });

    const remainTotal = Math.max(12000, maxTotalTimeoutMs - (Date.now() - startedAt));
    const totalTimer = setTimeout(() => ctl.abort(new Error('total_timeout')), remainTotal);

    let idleTimer = null;
    const armIdle = (ms) => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => ctl.abort(new Error('idle_timeout')), ms);
    };
    armIdle(firstByteTimeoutMs);

    try {
      const doFetch = (bodyObj) => fetch(req.url, {
        method: 'POST',
        headers: req.headers,
        body: JSON.stringify(bodyObj),
        signal: ctl.signal,
      });

      let res = await doFetch(req.body);
      if (!res.ok && (res.status === 400 || res.status === 422)) {
        const errBody = await res.text().catch(() => '');
        const adapted = adaptBodyOn400(req.proto, req.body, errBody);
        if (adapted) {
          armIdle(firstByteTimeoutMs);
          res = await doFetch(adapted);
        } else {
          const cls = classifyErrorDetail(res.status, redactSecrets(errBody, secrets));
          return { ok: false, retryable: false, status: res.status, code: cls.code, error: cls.message };
        }
      }

      if (!res.ok) {
        const errBody = redactSecrets(await res.text().catch(() => ''), secrets);
        const cls = classifyErrorDetail(res.status, errBody);
        return { ok: false, retryable: cls.retryable, status: res.status, code: cls.code, error: cls.message };
      }

      armIdle(idleTimeoutMs);
      const ct = String(res.headers.get('content-type') || '').toLowerCase();
      let rawOutput = '';

      if (useStream && ct.includes('text/event-stream')) {
        rawOutput = await readSseStream(res, req.proto, {
          onChunk,
          onProgress,
          onActivity: () => armIdle(idleTimeoutMs),
        });
      } else {
        const text = await res.text();
        armIdle(idleTimeoutMs);
        if (text.trimStart().startsWith('data:')) {
          let acc = '';
          let thoughtChars = 0;
          for (const line of text.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            let parsed;
            try { parsed = JSON.parse(payload); } catch { continue; }
            if (parsed && (parsed.error || parsed.type === 'error')) {
              throw makeSoftUpstreamError(parsed.error || parsed);
            }
            const { text: d, thought } = extractSseParts(req.proto, parsed);
            if (thought) thoughtChars += thought.length;
            if (d) {
              acc += d;
              onChunk?.(d, acc);
              onProgress?.({ phase: 'writing', chars: acc.length, thoughtChars });
            }
          }
          rawOutput = acc;
        } else {
          rawOutput = parseJsonBodySafely(req.proto, text);
        }
      }

      const enhanced = cleanEnhancedOutput(rawOutput);
      if (!enhanced) {
        return { ok: false, retryable: true, emptyStream: useStream, code: 'empty_output', error: '模型返回为空，请切换模型或重试' };
      }
      return { ok: true, enhanced, proto: req.proto };
    } catch (err) {
      if (signal?.aborted) {
        return { ok: false, cancelled: true, retryable: false, code: 'cancelled', error: '已取消增强' };
      }
      const rawMsg = redactSecrets(err?.message || String(err), secrets);
      if (err?.isUpstreamSoftError) {
        const cls = classifyErrorDetail(err.softStatus || 0, rawMsg);
        return { ok: false, retryable: cls.retryable, code: cls.code, error: cls.message };
      }
      if (err?.isGatewayHtml) {
        return { ok: false, retryable: true, code: 'upstream_busy', error: `${rawMsg}，请稍候重试或切换模型` };
      }
      const isTimeout = /timeout|超时|aborted/i.test(rawMsg);
      return {
        ok: false,
        retryable: Date.now() - startedAt < maxTotalTimeoutMs - 15000,
        code: isTimeout ? 'timeout' : 'network_error',
        error: isTimeout ? '模型响应超时，可点击重试或右键切换更快模型' : `网络连接波动：${rawMsg.slice(0, 80)}`,
      };
    } finally {
      clearTimeout(totalTimer);
      if (idleTimer) clearTimeout(idleTimer);
      signal?.removeEventListener?.('abort', onExtAbort);
    }
  };

  let lastRes = null;
  let attempts = 0;
  for (let i = 0; i <= maxRetries; i++) {
    attempts = i + 1;
    const useStream = i === 0 ? stream : (lastRes?.emptyStream ? false : stream);
    const res = await executeAttempt(useStream);
    if (res.ok) {
      return {
        ok: true,
        enhanced: res.enhanced,
        original: prompt,
        model: effectiveModel,
        protocol: res.proto,
        presetId: preset.id,
        tuningLabel: tuning.label,
        attempts,
        latencyMs: Date.now() - startedAt,
      };
    }
    lastRes = res;
    if (res.cancelled || !res.retryable || i >= maxRetries) break;
    const elapsed = Date.now() - startedAt;
    if (elapsed >= maxTotalTimeoutMs - 15000 || (i >= 1 && elapsed >= 32000)) break;

    onProgress?.({ phase: 'retrying', attempt: i + 1, maxAttempts: maxRetries, chars: 0 });
    try {
      await sleepWithSignal(1200 * (i + 1), signal);
    } catch {
      return { ok: false, cancelled: true, code: 'cancelled', error: '已取消增强', attempts, latencyMs: Date.now() - startedAt };
    }
  }

  return {
    ok: false,
    cancelled: Boolean(lastRes?.cancelled),
    status: lastRes?.status,
    code: lastRes?.code || 'unknown',
    error: lastRes?.error || '增强失败，请重试或切换模型',
    attempts,
    latencyMs: Date.now() - startedAt,
  };
}

export async function testProviderConnection({ provider, model, timeoutMs = 15000, signal }) {
  const startedAt = Date.now();
  const apiKey = String(provider?.apiKey || '').trim();
  const secrets = apiKey ? [apiKey] : [];
  const effectiveModel = String(model || provider?.defaultModel || '').trim();
  if (!effectiveModel) return { ok: false, code: 'no_model', error: '请先填写模型名称', latencyMs: 0 };
  if (signal?.aborted) {
    return { ok: false, cancelled: true, code: 'cancelled', model: effectiveModel, error: '已取消测速', latencyMs: 0 };
  }

  const proto = inferProtocol(provider.protocol, provider.baseUrl);
  const baseTuning = resolveModelTuning(effectiveModel, proto);
  const testTuning = {
    ...baseTuning,
    maxTokens: baseTuning.reasoningEffort || baseTuning.isReasoning ? 256 : 64,
    ...(Number.isInteger(baseTuning.geminiThinkingBudget)
      ? { geminiThinkingBudget: Math.min(baseTuning.geminiThinkingBudget, 256) }
      : {}),
  };

  let req;
  try {
    req = buildRequestSpec({
      provider,
      model: effectiveModel,
      systemPrompt: '',
      userMessage: 'Reply with OK.',
      temperature: 0.2,
      tuning: testTuning,
      stream: false,
    });
  } catch (urlErr) {
    return { ok: false, model: effectiveModel, code: 'invalid_url', error: urlErr.message, latencyMs: 0 };
  }

  const ctl = new AbortController();
  const onExtAbort = () => ctl.abort(signal?.reason || new Error('cancelled'));
  signal?.addEventListener?.('abort', onExtAbort, { once: true });
  const timer = setTimeout(() => ctl.abort(new Error('timeout')), timeoutMs);

  try {
    let res = await fetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal: ctl.signal,
    });
    if (!res.ok && (res.status === 400 || res.status === 422)) {
      const errBody = await res.text().catch(() => '');
      const adapted = adaptBodyOn400(req.proto, req.body, errBody);
      if (adapted) {
        res = await fetch(req.url, {
          method: 'POST',
          headers: req.headers,
          body: JSON.stringify(adapted),
          signal: ctl.signal,
        });
      } else {
        const cls = classifyErrorDetail(res.status, redactSecrets(errBody, secrets));
        return { ok: false, model: effectiveModel, status: res.status, code: cls.code, error: cls.message, latencyMs: Date.now() - startedAt };
      }
    }
    if (!res.ok) {
      const errBody = redactSecrets(await res.text().catch(() => ''), secrets);
      const cls = classifyErrorDetail(res.status, errBody);
      return { ok: false, model: effectiveModel, status: res.status, code: cls.code, error: cls.message, latencyMs: Date.now() - startedAt };
    }
    const text = await res.text();
    const reply = cleanEnhancedOutput(parseJsonBodySafely(req.proto, text)).slice(0, 60);
    return { ok: true, model: effectiveModel, protocol: proto, reply: reply || 'OK', latencyMs: Date.now() - startedAt };
  } catch (err) {
    if (signal?.aborted) {
      return { ok: false, cancelled: true, code: 'cancelled', model: effectiveModel, error: '已取消测速', latencyMs: Date.now() - startedAt };
    }
    const rawMsg = redactSecrets(err?.message || String(err), secrets);
    if (err?.isUpstreamSoftError) {
      const cls = classifyErrorDetail(err.softStatus || 0, rawMsg);
      return { ok: false, model: effectiveModel, code: cls.code, error: cls.message, latencyMs: Date.now() - startedAt };
    }
    if (err?.isGatewayHtml) {
      return { ok: false, model: effectiveModel, code: 'upstream_busy', error: rawMsg, latencyMs: Date.now() - startedAt };
    }
    const isTimeout = /timeout|超时|aborted/i.test(rawMsg);
    return {
      ok: false,
      model: effectiveModel,
      code: isTimeout ? 'timeout' : 'network_error',
      error: isTimeout ? `测速超时 (>${Math.round(timeoutMs / 1000)}s)` : rawMsg,
      latencyMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onExtAbort);
  }
}

export async function testModelsBatch({
  targets = [],
  concurrencyPerProvider = 3,
  timeoutMs = 15000,
  signal,
  onResult,
} = {}) {
  const startedAt = Date.now();
  const byProvider = new Map();
  for (const item of Array.isArray(targets) ? targets : []) {
    if (!item?.provider || !item?.model) continue;
    const pid = String(item.provider.id || '');
    if (!byProvider.has(pid)) byProvider.set(pid, []);
    byProvider.get(pid).push(item);
  }

  const results = [];
  const runProviderGroup = async (group) => {
    let cursor = 0;
    const workers = Array.from({ length: Math.min(Math.max(1, concurrencyPerProvider), group.length) }, async () => {
      while (cursor < group.length) {
        if (signal?.aborted) break;
        const idx = cursor++;
        const { provider, model } = group[idx];
        const r = await testProviderConnection({ provider, model, timeoutMs, signal });
        if (r.cancelled && signal?.aborted) break;
        const entry = {
          providerId: provider.id,
          model,
          ok: Boolean(r.ok),
          latencyMs: Number(r.latencyMs || 0),
          code: r.code || (r.ok ? 'ok' : 'error'),
          status: r.status,
          error: r.error || '',
          reply: r.reply || '',
        };
        results.push(entry);
        try { onResult?.(entry); } catch {}
      }
    });
    await Promise.all(workers);
  };

  await Promise.all([...byProvider.values()].map(runProviderGroup));

  const passed = results.filter((x) => x.ok).length;
  return {
    ok: true,
    cancelled: Boolean(signal?.aborted),
    total: results.length,
    passed,
    failed: results.length - passed,
    latencyMs: Date.now() - startedAt,
    results,
  };
}
