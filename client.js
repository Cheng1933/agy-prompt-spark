// Prompt Spark v3.3.2 — WorkBuddy 原版高 PPI 非等边双星 / 纯 GPU 合成管线 / 根级委托零重建过渡与三层景深 UI 内核
(function (root) {
  'use strict';
  const G = root || (typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : null);
  if (!G || typeof document === 'undefined') return;
  // 严禁在任何子 iframe / 内嵌预览帧中挂载 UI 与全局监听器
  try { if (G.top && G !== G.top) return; } catch { return; }

  try { (G.__agyPromptSpark?.instance || G.__agyPromptSparkInstance)?.destroy?.(); } catch {}
  for (const legacyKey of [
    '__agyPromptSparkInstance',
    '__agyPromptSparkResolve',
    '__agyPromptSparkProgress',
    '__agyPromptSparkBenchUpdate',
    '__agyPromptSparkChunk',
  ]) {
    try { delete G[legacyKey]; } catch {}
  }

  const CLIENT_VERSION = '3.3.2';
  const BINDING_NAME = '__agyPromptSparkRpc';
  const HOST_ID = 'agy-prompt-spark-overlay-host';
  const SLOT_ATTR = 'data-agy-spark-slot';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const NO_TR_ATTRS = Object.freeze({
    translate: 'no',
    'data-no-translate': 'true',
    'data-ag-localization-skip': 'true',
    'data-agy-no-translate': 'true',
    'data-antigravity-zh-skip': '1',
    'data-agi18n-ignore': 'true',
    'data-ag-owned': '1',
    'data-ag-spark-owned': '1',
  });

  const T = (fn) => { try { return fn(); } catch { return undefined; } };
  const isStr = (v) => typeof v === 'string';
  const isFn = (v) => typeof v === 'function';
  const normText = (v) => (isStr(v) ? v.replace(/\u200b/g, '').replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n') : '');
  const isBadUrlScheme = (raw) => {
    const s = String(raw || '').trim();
    if (!s || /^https?:\/\//i.test(s)) return false;
    return (
      /^(?:javascript|vbscript|data|file|about|blob|mailto|chrome|edge|devtools|ws|wss|ftp|sftp|ssh):/i.test(s) ||
      /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s) ||
      /^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d{1,5}(?:[/?#]|$))/.test(s)
    );
  };

  // 无痕清理旧版残留在第三方节点（如 #ag-prism-pulse-bar）上的内联 margin 标记
  function cleanupLegacyPulseBarGap() {
    T(() => {
      for (const el of document.querySelectorAll('[data-ag-spark-gap]')) {
        if (el?.style) el.style.marginRight = '';
        el.removeAttribute('data-ag-spark-gap');
      }
    });
  }
  cleanupLegacyPulseBarGap();

  // ==================== 预设元信息与模型动态提示 ====================
  const PRESET_TAGS = {
    workbuddy: '深度意图补全',
    coding: '工程边界与验证',
    debug: '根因定位修复',
    plan: '阶段拆解取舍',
    writing: '结构与语气',
    custom: '自由编写规则',
  };

  const MODEL_HINTS = {
    'gemini-3.5-flash-lite': '免费 500/天 · 稳',
    'gemini-3-flash-preview': '免费极速 · 推荐',
    'gemini-3.1-flash-lite': '免费 500/天',
    'gemini-flash-lite-latest': '免费极速',
    'gemini-4-hydrogen': '免费 4代 · 偶忙',
    'gemini-3.1-flash-lite-preview': '免费备用',
    'gemini-4-neon': '需激活赠金',
    'gemini-4-carbon': '需激活赠金',
    'gemini-3.1-pro-preview': '需激活赠金',
    'kimi-k3.1-pro': '中文润色 · 推荐',
    'glm-5.3-flash': '备用 · 思考型',
  };

  const KNOWN_PAID_TIER_RE = /^gemini-(?:[4-9]-(?:neon|carbon|ultra)|(?:3(?:\.\d+)?|[4-9](?:\.\d+)?)-pro|pro-latest)/i;

  function shortProviderName(p) {
    const id = String(p?.id || '');
    if (id === 'google-ai-studio') return 'Google 官方';
    if (id === 'vcanvns-relay') return '主力中转站';
    return String(p?.name || id || '渠道').slice(0, 12);
  }

  // ==================== 干净对话上下文提取 ====================
  const VIEW_SEL = '[data-testid="conversation-view"],[data-cascade-id],.agy-conversation,[data-testid="chat-panel"]';
  const TURN_SEL = '[data-testid="user-message-content"],[data-testid="user-message-bubble"],[data-testid="planner-response-text"],[data-testid="agent-response"]';
  const SKIP_SEL = '[data-testid="worked-for-collapsible"],[data-testid="tool-group-collapsible"],[data-testid="changed-files-card"],[data-testid="user-message-actions"],[data-testid="step-plan"],.ag-prism-thought-overlay,.ag-prism-thought-raw-toggle,button,script,style,svg,[aria-hidden="true"],[data-message-type="reasoning"],[data-testid*="reasoning"],[data-testid*="tool"],[hidden],[inert],[data-ag-owned="1"]';

  function isSkippedNode(n) {
    if (!n || n.nodeType !== 1) return false;
    if (n.hidden === true) return true;
    if (T(() => n.matches(SKIP_SEL))) return true;
    const tid = String(n.getAttribute?.('data-testid') || '');
    return Boolean(tid && (tid.includes('reasoning') || tid.includes('tool')));
  }

  function hasSkippedAncestor(n) {
    for (let c = n; c && c.nodeType === 1; c = c.parentElement) {
      if (isSkippedNode(c)) return true;
    }
    return false;
  }

  function extractCleanNodeText(node) {
    const walk = (n) => {
      if (!n) return '';
      if (n.nodeType === 3) return String(n.nodeValue || '');
      if (n.nodeType !== 1 || isSkippedNode(n)) return '';
      if (n.tagName === 'BR') return '\n';
      let acc = '';
      for (const ch of n.childNodes) acc += walk(ch);
      return /^(?:P|DIV|LI|PRE|H[1-6]|BLOCKQUOTE)$/.test(n.tagName) ? `${acc}\n` : acc;
    };
    return walk(node)
      .replace(/^(?:Agent said|You said)\s*\n+/i, '')
      .replace(/^Worked for [^\n]+\n+/i, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function collectRecentContext(composerBox, limit = 3) {
    if (!limit || limit <= 0) return { recentContext: [], changedFiles: '' };
    const view = composerBox?.closest?.(VIEW_SEL) || document.querySelector(VIEW_SEL);
    if (!view) return { recentContext: [], changedFiles: '' };
    const nodes = [...view.querySelectorAll(TURN_SEL)].filter((n) => !hasSkippedAncestor(n));
    const nodeSet = new Set(nodes);
    const deduped = nodes.filter((el) => {
      for (let p = el.parentElement; p && p !== view; p = p.parentElement) {
        if (nodeSet.has(p)) return false;
      }
      return true;
    });
    const items = [];
    for (const el of deduped.slice(-Math.max(12, limit * 4))) {
      const text = extractCleanNodeText(el);
      if (!text) continue;
      const tid = String(el.getAttribute('data-testid') || '');
      const isUser = tid.startsWith('user-') || Boolean(el.closest('[data-testid="user-message"],[data-message-role="user"]'));
      items.push({ role: isUser ? 'user' : 'assistant', text: text.slice(0, 1000) });
    }
    const fileSet = new Set();
    for (const card of view.querySelectorAll('[data-testid="changed-files-card"]')) {
      const matches = String(card.textContent || '').match(/[A-Za-z0-9_.-]+\.(?:m?js|cjs|tsx?|jsx?|json|md|css|html|py|go|rs|ps1|ya?ml)/g) || [];
      for (const f of matches) fileSet.add(f);
    }
    return { recentContext: items.slice(-(limit * 2)), changedFiles: [...fileSet].slice(0, 12).join(', ') };
  }

  // ==================== 四级无损编辑器写回链 + Lexical 结构化快照撤回 + 剪贴板兜底 ====================
  function allowFocusReturn(ed) {
    T(() => window.__agPrismStrictInputFocus?.allowReturnFocus?.(document, ed, 320));
  }

  function hasEditorDraft(ed) {
    if (!ed) return false;
    const raw = isStr(ed.value) ? ed.value : String(ed.textContent || '');
    return raw.replace(/\u200b/g, '').trim().length > 0;
  }

  function readEditor(ed) {
    if (!ed) return '';
    if (isStr(ed.value)) return ed.value;
    const raw = isStr(ed.innerText) ? ed.innerText : String(ed.textContent || '');
    return normText(raw);
  }

  function snapshotEditorState(ed) {
    if (!ed) return null;
    const lexicalJson = T(() => {
      const st = ed.__lexicalEditor?.getEditorState?.();
      return st && isFn(st.toJSON) ? JSON.stringify(st.toJSON()) : null;
    });
    return {
      plainText: readEditor(ed),
      lexicalJson,
      cascadeId: ed.closest?.('[data-cascade-id]')?.getAttribute('data-cascade-id') || '',
    };
  }

  function writeEditorResilient(ed, text) {
    if (!ed || !ed.isConnected || !isStr(text)) return { written: false, reason: 'disconnected' };
    const targetNorm = normText(text).trim();
    allowFocusReturn(ed);
    T(() => ed.focus?.());

    // Level 1: 原生 <textarea> / <input> 受控原型 Setter
    if (isStr(ed.value)) {
      const proto = ed instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(ed, text);
      else ed.value = text;
      T(() => { ed.selectionStart = ed.selectionEnd = text.length; });
      T(() => ed.dispatchEvent(new Event('input', { bubbles: true })));
      return { written: normText(readEditor(ed)).trim() === targetNorm, method: 'native-value' };
    }

    const selectAllRange = () => T(() => {
      const sel = window.getSelection?.();
      if (!sel) return false;
      const r = document.createRange();
      r.selectNodeContents(ed);
      sel.removeAllRanges();
      sel.addRange(r);
      return true;
    });

    // Level 2: Lexical 原子命令事务（当前宿主最优零闪烁路径）
    const lexOk = T(() => {
      const lex = ed.__lexicalEditor;
      if (!lex?._commands || !isFn(lex.dispatchCommand)) return false;
      const cmds = {};
      for (const c of lex._commands.keys()) if (c?.type) cmds[c.type] = c;
      const sCmd = cmds.SELECT_ALL_COMMAND;
      const rCmd = cmds.REMOVE_TEXT_COMMAND;
      const iCmd = cmds.CONTROLLED_TEXT_INSERTION_COMMAND;
      if (!iCmd) return false;
      allowFocusReturn(ed);
      T(() => lex.focus?.());
      selectAllRange();
      let handled;
      const run = () => {
        if (sCmd) lex.dispatchCommand(sCmd, undefined);
        if (rCmd) lex.dispatchCommand(rCmd, undefined);
        handled = lex.dispatchCommand(iCmd, text);
      };
      if (isFn(lex.update)) lex.update(run, { discrete: true });
      else run();
      return handled !== false && normText(readEditor(ed)).trim() === targetNorm;
    });
    if (lexOk) return { written: true, method: 'lexical-cmd' };

    // Level 3: W3C 标准 ClipboardEvent('paste') / InputEvent('beforeinput')（兼容未来 Lexical / Slate / ProseMirror 升级）
    const w3cOk = T(() => {
      if (!selectAllRange()) return false;
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      const pe = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
      ed.dispatchEvent(pe);
      if (normText(readEditor(ed)).trim() === targetNorm) return true;

      if (!selectAllRange()) return false;
      const bi = new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertReplacementText',
        data: text,
        dataTransfer: dt,
      });
      ed.dispatchEvent(bi);
      return normText(readEditor(ed)).trim() === targetNorm;
    });
    if (w3cOk) return { written: true, method: 'w3c-paste-input' };

    // Level 4: Legacy execCommand（严格读回校验，拒绝任何孤儿 DOM 假成功）
    const execOk = T(() => {
      if (!selectAllRange()) return false;
      T(() => document.execCommand('selectAll', false));
      document.execCommand('insertText', false, text);
      return normText(readEditor(ed)).trim() === targetNorm;
    });
    if (execOk) return { written: true, method: 'exec-command' };

    return { written: false, reason: 'reconciliation_rejected' };
  }

  function restoreEditorSnapshot(ed, snap) {
    if (!ed || !ed.isConnected || !snap) return false;
    const restoredLex = T(() => {
      const lex = ed.__lexicalEditor;
      if (!snap.lexicalJson || !lex || !isFn(lex.parseEditorState) || !isFn(lex.setEditorState)) return false;
      allowFocusReturn(ed);
      const parsed = lex.parseEditorState(snap.lexicalJson);
      lex.setEditorState(parsed);
      T(() => lex.focus?.());
      return true;
    });
    if (restoredLex) return true;
    return writeEditorResilient(ed, snap.plainText || '').written;
  }

  async function copyTextFallback(text) {
    const okAsync = await T(() => navigator.clipboard?.writeText?.(text).then(() => true));
    if (okAsync) return true;
    return Boolean(T(() => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'true');
      ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      const copied = document.execCommand('copy');
      ta.remove();
      return copied;
    }));
  }

  // ==================== RPC 桥接（支持卸载时全量立即结算，0 悬挂定时器） ====================
  let rpcSeq = 0;
  let lastRpcOkAt = 0;
  const pendingRpc = new Map();

  function rpcCall(action, payload = {}, timeoutMs = 130000) {
    const fn = window[BINDING_NAME] || G[BINDING_NAME];
    if (!isFn(fn)) return Promise.resolve({ ok: false, code: 'bridge_offline', error: '后台服务暂未就绪，请稍候重试' });
    const id = ++rpcSeq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingRpc.delete(id);
        resolve({ ok: false, code: 'timeout', error: '模型响应超时，点击重试或右键切更快模型' });
      }, timeoutMs);
      pendingRpc.set(id, { resolve, timer });
      try {
        fn(JSON.stringify({ id, action, payload }));
      } catch (err) {
        clearTimeout(timer);
        pendingRpc.delete(id);
        resolve({ ok: false, code: 'rpc_error', error: String(err?.message || err) });
      }
    });
  }

  function flushPendingRpc(reasonMsg = '前端实例已卸载') {
    for (const [, entry] of pendingRpc.entries()) {
      clearTimeout(entry.timer);
      try { entry.resolve({ ok: false, cancelled: true, code: 'destroyed', error: reasonMsg }); } catch {}
    }
    pendingRpc.clear();
  }

  function resolveRpc(id, res) {
    const entry = pendingRpc.get(Number(id));
    if (!entry) return;
    pendingRpc.delete(Number(id));
    clearTimeout(entry.timer);
    if (res?.ok) lastRpcOkAt = Date.now();
    entry.resolve(res);
  }

  // ==================== 宿主视觉检测、多重降级锚定与模态遮挡检测 ====================
  function detectTheme() {
    const html = document.documentElement;
    const attr = html?.getAttribute('data-ag-cs-theme') || html?.getAttribute('data-theme') || '';
    if (attr === 'light' || attr === 'dark') return attr;
    if (/(?:^|\s)(?:theme-light|light-theme|light|vscode-light)(?:\s|$)/.test(html?.className || '')) return 'light';
    return 'dark';
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.02;
  }

  function findFallbackRightAnchor(box, ed) {
    const footer = box.querySelector('.agy-composer-footer') || [...box.querySelectorAll('div')].find((d) => {
      if (d.contains(ed)) return false;
      const btns = d.querySelectorAll('button');
      return btns.length >= 2 && getComputedStyle(d).display.includes('flex');
    });
    if (!footer) return null;
    const edBottom = ed.getBoundingClientRect().bottom;
    const candidates = [...footer.querySelectorAll('button')].filter((b) => {
      if (!isVisible(b) || b.closest(`[${SLOT_ATTR}]`)) return false;
      return b.getBoundingClientRect().top >= edBottom - 8;
    });
    if (!candidates.length) return null;
    candidates.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    const rightmost = candidates[candidates.length - 1];
    // 取右侧按钮簇（距最右按钮水平间距 <= 110px 的最左一颗按钮）
    const rightRect = rightmost.getBoundingClientRect();
    const cluster = candidates.filter((b) => rightRect.right - b.getBoundingClientRect().left <= 125);
    return cluster[0] || rightmost;
  }

  function captureConversationFingerprint(ed, box) {
    const url = T(() => String(G.location?.href || '')) || '';
    const cascadeId =
      T(() => ed?.closest?.('[data-cascade-id]')?.getAttribute('data-cascade-id')) ||
      T(() => ed?.closest?.('[data-conversation-id]')?.getAttribute('data-conversation-id')) ||
      '';
    const activeNav =
      T(() => document.querySelector('[aria-current="page"], [data-active="true"], [data-selected="true"]')?.textContent?.trim()?.slice(0, 80)) || '';
    const recentTail = cascadeId
      ? ''
      : (T(() => collectRecentContext(box, 1).recentContext[0]?.text?.slice(0, 80)) || '');
    return { url, cascadeId, activeNav, recentTail };
  }

  function isConversationSwitched(originFp, currentFp) {
    if (!originFp || !currentFp) return false;
    if (originFp.url && currentFp.url && originFp.url !== currentFp.url) return true;
    if ((originFp.cascadeId || currentFp.cascadeId) && originFp.cascadeId !== currentFp.cascadeId) return true;
    if ((originFp.activeNav || currentFp.activeNav) && originFp.activeNav !== currentFp.activeNav) return true;
    if ((originFp.recentTail || currentFp.recentTail) && originFp.recentTail !== currentFp.recentTail) return true;
    return false;
  }

  function findActiveComposer(preferredEd = null) {
    const editors = [
      ...document.querySelectorAll(
        '[contenteditable="true"][data-lexical-editor="true"], [contenteditable="true"][role="textbox"], .surface-composer-card textarea'
      ),
    ].filter(isVisible);
    if (!editors.length) return null;
    const ae = document.activeElement;
    const focusedEd = editors.find((e) => e === ae || e.contains(ae));
    const stickyEd = preferredEd && editors.includes(preferredEd) ? preferredEd : null;
    const ed = focusedEd
      || stickyEd
      || editors.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        // 优先选择主对话区的宽输入框，避免被右侧窄侧边栏（如子 Agent 面板）的输入框劫持
        if (Math.abs(rb.width - ra.width) > 40) return rb.width - ra.width;
        return rb.top - ra.top;
      })[0];
    let box = ed.closest('[data-testid="agent-input-box"], .surface-composer-card, .surface-composer');
    if (!box) {
      box = ed;
      for (let i = 0; i < 8 && box.parentElement; i++) {
        const p = box.parentElement;
        if (p.querySelectorAll('button').length >= 2 && p.getBoundingClientRect().height < 540) { box = p; break; }
        box = p;
      }
    }
    if (!isVisible(box)) return null;

    const permBtn = box.querySelector('[data-testid="permissions-selector-trigger"]');
    const voiceBtn = box.querySelector('[data-testid="voice-start-button"]');
    const micBtn = [...box.querySelectorAll('button')].find((b) => /语音|voice|mic|dictat/i.test(b.getAttribute('aria-label') || ''));
    const sendOrStopBtn = box.querySelector('[data-testid="send-button"],[data-testid="input-send-button"],[data-testid="input-cancel-button"],button[type="submit"]');

    const rightAnchor = [permBtn, micBtn, voiceBtn, sendOrStopBtn].find(isVisible) || findFallbackRightAnchor(box, ed);
    return {
      ed,
      box,
      rightAnchor: rightAnchor || null,
    };
  }

  // ==================== 单色锐利 SVG 矢量图标（高 PPI 坐标网格，零 Emoji） ====================
  function svgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  }

  // WorkBuddy 原版非等边微倾双星矢量图标（1:1 复刻原版几何，16x16 整数网格适配全高 PPI）
  const WB_ENHANCE_PATH = 'M6.184 2.2189C6.6024 1.309 7.8631 1.2263 8.1049 2.093L8.8402 4.7326C8.9921 5.2777 9.3894 5.6894 9.929 5.8596L12.5424 6.6828C13.401 6.9534 13.276 8.2113 12.352 8.5988L9.9975 9.5852L9.8362 9.6584C9.0366 10.04 8.3723 10.7087 8.0023 11.5139L6.9379 13.8342L6.849 13.9943C6.3972 14.7005 5.3899 14.7664 5.0736 14.1106L5.016 13.9602L4.2816 11.3205C4.1487 10.8436 3.8278 10.468 3.3881 10.2678L3.1918 10.1936L0.5785 9.3703C-0.2801 9.0997 -0.1551 7.8417 0.7689 7.4543L3.1234 6.468C3.9404 6.1254 4.6321 5.4847 5.0404 4.6984L5.1185 4.5392L6.184 2.2189ZM6.3168 4.9162C5.7518 6.1462 4.7086 7.1556 3.4603 7.6789L1.9027 8.3312L3.7748 8.9221C4.6647 9.2024 5.3214 9.8816 5.5717 10.7805L6.099 12.6711L6.8041 11.1369C7.369 9.907 8.4123 8.8985 9.6606 8.3752L11.2172 7.7219L9.3461 7.132C8.4563 6.8517 7.7995 6.1723 7.5492 5.2736L7.0219 3.382L6.3168 4.9162ZM12.7065 0.2141C12.8287 -0.0521 13.1972 -0.0764 13.2679 0.1769L13.6194 1.4396C13.6418 1.5191 13.7 1.5788 13.7787 1.6037L15.0287 1.9973C15.2797 2.0764 15.2431 2.4445 14.9731 2.5578L13.6283 3.1213C13.5434 3.1569 13.4724 3.2261 13.434 3.3098L12.8246 4.634C12.7023 4.9002 12.3337 4.9247 12.2631 4.6711L11.9124 3.4094C11.8903 3.3296 11.8313 3.2692 11.7523 3.2443L10.5033 2.8508C10.2523 2.7717 10.2888 2.4035 10.559 2.2902L11.9037 1.7267C11.9885 1.6911 12.0596 1.6228 12.0981 1.5392L12.7065 0.2141Z';

  // SVG 原型缓存池：首次构建后走 Blink C++ cloneNode(true)，消除高频 createElementNS 与 setAttribute 循环
  const svgProtoCache = new Map();
  function cloneCachedSvg(cacheKey, builder) {
    let proto = svgProtoCache.get(cacheKey);
    if (!proto) {
      proto = builder();
      svgProtoCache.set(cacheKey, proto);
    }
    return proto.cloneNode(true);
  }

  function createSparkSvg(size = 16) {
    return cloneCachedSvg(`spark:${size}`, () => {
      const svg = svgEl('svg', {
        viewBox: '0 0 16 16',
        width: size,
        height: size,
        fill: 'none',
        'shape-rendering': 'geometricPrecision',
        'aria-hidden': 'true',
        class: 'ps-star-svg',
      });
      svg.appendChild(svgEl('path', {
        fill: 'currentColor',
        'fill-rule': 'evenodd',
        'clip-rule': 'evenodd',
        transform: 'translate(0.50, 0.65)',
        d: WB_ENHANCE_PATH,
      }));
      return svg;
    });
  }

  function createSpinnerSvg(size = 16) {
    return cloneCachedSvg(`spin:${size}`, () => {
      const svg = svgEl('svg', {
        viewBox: '0 0 16 16',
        width: size,
        height: size,
        fill: 'none',
        'shape-rendering': 'geometricPrecision',
        'aria-hidden': 'true',
        class: 'ps-spin-svg',
      });
      svg.appendChild(svgEl('circle', {
        cx: '8',
        cy: '8',
        r: '6',
        stroke: 'currentColor',
        'stroke-width': '1.5',
        opacity: '0.18',
      }));
      svg.appendChild(svgEl('path', {
        d: 'M8 2 A6 6 0 0 1 14 8',
        stroke: 'currentColor',
        'stroke-width': '1.65',
        'stroke-linecap': 'round',
      }));
      svg.appendChild(svgEl('circle', {
        cx: '8',
        cy: '8',
        r: '1.25',
        fill: 'currentColor',
        opacity: '0.72',
      }));
      return svg;
    });
  }

  function createRevertSvg(size = 16) {
    return cloneCachedSvg(`revert:${size}`, () => {
      const svg = svgEl('svg', {
        viewBox: '0 0 16 16',
        width: size,
        height: size,
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '1.55',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'shape-rendering': 'geometricPrecision',
        'aria-hidden': 'true',
        class: 'ps-revert-svg',
      });
      svg.appendChild(svgEl('path', { d: 'M6 9.25L2.75 6L6 2.75' }));
      svg.appendChild(svgEl('path', { d: 'M2.75 6H9.6A3.65 3.65 0 1 1 9.6 13.3H7.25' }));
      return svg;
    });
  }

  const ICON_PATHS = Object.freeze({
    check: ['M5 12.5l4.5 4.5L19 7.5'],
    close: ['M6 6l12 12', 'M18 6L6 18'],
    chevron: ['M9 6l6 6-6 6'],
    plus: ['M12 5v14', 'M5 12h14'],
    refresh: ['M20 11a8 8 0 0 0-14.5-4.6L4 8', 'M4 4v4h4', 'M4 13a8 8 0 0 0 14.5 4.6L20 16', 'M20 20v-4h-4'],
    edit: ['M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z'],
    trash: ['M3 6h18', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6'],
  });

  function createIconSvg(kind, size = 14) {
    return cloneCachedSvg(`ic:${kind}:${size}`, () => {
      const svg = svgEl('svg', {
        viewBox: '0 0 24 24',
        width: size,
        height: size,
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '1.75',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'shape-rendering': 'geometricPrecision',
        'aria-hidden': 'true',
      });
      for (const d of ICON_PATHS[kind] || []) svg.appendChild(svgEl('path', { d }));
      return svg;
    });
  }

  // ==================== OJO 温润原生设计 Token 与样式表 ====================
  const CSS = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  z-index: 2147483000;
  pointer-events: none;
  /* 铺满视口且 pointer-events:none，既避免 0x0 宿主导致 Chromium 帧间 Cursor Hit-Test 穿透闪烁，又不拦截页面点击；严禁加 layout/paint containment */
  contain: size style;
  font-family: "Google Sans Flex", "Google Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif;
  -webkit-font-smoothing: antialiased;
  text-rendering: geometricPrecision;

  /* 浅色 Alabaster 温润陶土体系（清晰三层物理景深：sunk < bg < elev） */
  --ps-bg: #FCFBF8;
  --ps-bg-elev: #FFFFFF;
  --ps-bg-sub: var(--secondary, #F1EEE6);
  --ps-bg-sunk: #EAE6DC;
  --ps-bg-foot: #F3EFE7;
  --ps-bg-hover: var(--ag-cs-hover-wash, rgba(42, 32, 20, 0.06));
  --ps-bdr: var(--ag-cs-border-1, rgba(42, 32, 20, 0.11));
  --ps-bdr-strong: var(--ag-cs-border-2, rgba(42, 32, 20, 0.20));
  --ps-fg: var(--foreground, #1C1814);
  --ps-fg-sec: var(--secondary-foreground, #3F3830);
  --ps-fg-mut: var(--muted-foreground, #5F564C);

  --ps-accent: var(--ag-cs-accent, #C25934);
  --ps-accent-soft: rgba(194, 89, 52, 0.095);
  --ps-accent-ring: rgba(194, 89, 52, 0.28);
  --ps-accent-fg: #A14322;

  --ps-icon-idle: var(--muted-foreground, #574F45);
  --ps-icon-ready: #221D18;
  --ps-icon-hover: #C25934;

  --ps-tip-bg: #1C1814;
  --ps-tip-fg: #FAF8F4;
  --ps-float-bg: #FCFBF8;
  --ps-float-bdr: rgba(42, 32, 20, 0.13);
  --ps-float-fg: #2A241E;

  --ps-ok: #1E7A46;
  --ps-ok-soft: rgba(30, 122, 70, 0.10);
  --ps-warn: #B26213;
  --ps-warn-soft: rgba(178, 98, 19, 0.10);
  --ps-err: #C43B2B;
  --ps-err-soft: rgba(196, 59, 43, 0.08);

  --ps-shadow:
    0 2px 6px rgba(28, 24, 20, 0.05),
    0 14px 32px -6px rgba(28, 24, 20, 0.15),
    0 0 0 1px rgba(42, 32, 20, 0.08);
}

:host([data-theme="dark"]) {
  /* 中性暖炭深色体系（零紫调、严格三层表面分离：sunk #161513 < bg #201F1D < elev #302D29） */
  --ps-bg: #201F1D;
  --ps-bg-elev: #302D29;
  --ps-bg-sub: #282623;
  --ps-bg-sunk: #161513;
  --ps-bg-foot: #191816;
  --ps-bg-hover: rgba(255, 250, 240, 0.075);
  --ps-bdr: rgba(255, 250, 240, 0.10);
  --ps-bdr-strong: rgba(255, 250, 240, 0.19);
  --ps-fg: #F3EFE8;
  --ps-fg-sec: #D6D0C6;
  --ps-fg-mut: #A39B90;

  --ps-accent: #DA7756;
  --ps-accent-soft: rgba(218, 119, 86, 0.14);
  --ps-accent-ring: rgba(218, 119, 86, 0.36);
  --ps-accent-fg: #EE9B7D;

  --ps-icon-idle: #A39B90;
  --ps-icon-ready: #ECE7DF;
  --ps-icon-hover: #EE9B7D;

  --ps-tip-bg: #141312;
  --ps-tip-fg: #F5F2EC;
  --ps-float-bg: #262421;
  --ps-float-bdr: rgba(255, 250, 240, 0.14);
  --ps-float-fg: #EFECE6;

  --ps-ok: #52C481;
  --ps-ok-soft: rgba(82, 196, 129, 0.14);
  --ps-warn: #E8A85A;
  --ps-warn-soft: rgba(232, 168, 90, 0.14);
  --ps-err: #F07167;
  --ps-err-soft: rgba(240, 113, 103, 0.13);

  --ps-shadow:
    0 4px 12px rgba(0, 0, 0, 0.38),
    0 18px 40px -8px rgba(0, 0, 0, 0.54),
    0 0 0 1px rgba(255, 250, 240, 0.09);
}

* { box-sizing: border-box; }
[hidden] { display: none !important; }

.ps-anchor {
  position: fixed;
  top: 0;
  left: 0;
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  pointer-events: auto;
  contain: layout style;
}

.ps-star-btn {
  position: relative;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--ps-icon-idle);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  outline: none;
  transition: color 0.15s ease, background-color 0.15s ease, transform 0.14s cubic-bezier(0.22, 1, 0.36, 1);
}
/* 保持 24x24 视觉呼吸感的同时无感扩展点击热区至 30x30 */
.ps-star-btn::before {
  content: "";
  position: absolute;
  inset: -3px;
}
.ps-star-btn svg {
  display: block;
  flex: none;
}
.ps-star-btn[data-has-draft="1"] {
  color: var(--ps-icon-ready);
}
.ps-star-btn:hover {
  background: var(--ps-bg-hover);
  color: var(--ps-icon-hover);
  transform: scale(1.06);
}
.ps-star-btn:active {
  transform: scale(0.92);
}
.ps-star-btn:focus-visible {
  box-shadow: 0 0 0 2px var(--ps-accent-ring);
}
.ps-star-btn[data-state="running"],
.ps-star-btn[data-state="undo"] {
  color: var(--ps-accent);
  background: transparent;
}
.ps-star-btn[data-state="undo"]:hover {
  color: var(--ps-accent-fg);
}

.ps-spin-svg {
  animation: psSpin 0.85s linear infinite;
}

@keyframes psSpin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
@keyframes psDotFade {
  0%, 100% { opacity: 0.35; }
  50% { opacity: 1; }
}
@keyframes psEnter {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}

/* 顶部空间解耦浮标（支持近右视口自动右对齐防裁剪） */
.ps-float-tip {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 10px);
  transform: translateX(-50%) translateY(3px);
  padding: 5px 10px;
  border-radius: 8px;
  background: var(--ps-tip-bg);
  color: var(--ps-tip-fg);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 1.25;
  white-space: nowrap;
  max-width: min(320px, calc(100vw - 24px));
  overflow: hidden;
  text-overflow: ellipsis;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  pointer-events: none;
  opacity: 0;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.20);
  transition: opacity 0.14s ease, transform 0.14s cubic-bezier(0.22, 1, 0.36, 1), background-color 0.16s ease, color 0.16s ease;
  z-index: 8;
}
.ps-float-tip[data-align="right"] {
  left: auto;
  right: -4px;
  transform: translateY(3px);
}
.ps-float-tip::after {
  content: "";
  position: absolute;
  left: 50%;
  top: 100%;
  width: 7px;
  height: 7px;
  margin-left: -3.5px;
  margin-top: -3.5px;
  background: var(--ps-tip-bg);
  transform: rotate(45deg);
  border-radius: 1px;
  transition: background-color 0.16s ease, border-color 0.16s ease;
}
.ps-float-tip[data-align="right"]::after {
  left: auto;
  right: 12px;
  margin-left: 0;
}
.ps-anchor:hover .ps-float-tip,
.ps-anchor[data-tip-visible="1"] .ps-float-tip {
  opacity: 1;
  transform: translateX(-50%) translateY(0);
}
.ps-anchor:hover .ps-float-tip[data-align="right"],
.ps-anchor[data-tip-visible="1"] .ps-float-tip[data-align="right"] {
  transform: translateY(0);
}
.ps-anchor[data-panel-open="1"] .ps-float-tip {
  opacity: 0 !important;
  pointer-events: none !important;
}

.ps-float-tip[data-kind="running"] {
  background: var(--ps-float-bg);
  color: var(--ps-float-fg);
  border: 1px solid var(--ps-float-bdr);
  padding: 5px 10px 6px 10px;
  font-size: 11.5px;
  box-shadow: 0 4px 14px rgba(28, 24, 20, 0.10);
}
.ps-float-tip[data-kind="running"]::after {
  background: var(--ps-float-bg);
  border-right: 1px solid var(--ps-float-bdr);
  border-bottom: 1px solid var(--ps-float-bdr);
}
.ps-float-bar {
  position: absolute;
  left: 7px;
  right: 7px;
  bottom: 0;
  height: 1.5px;
  border-radius: 999px;
  background: var(--ps-accent-soft);
  overflow: hidden;
  display: none;
}
.ps-float-tip[data-kind="running"] .ps-float-bar {
  display: block;
}
.ps-float-bar::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 999px;
  background: var(--ps-accent);
  transform-origin: 0 50%;
  transform: scaleX(var(--ps-prog, 0.22));
  transition: transform 0.26s cubic-bezier(0.22, 1, 0.36, 1);
}

.ps-float-tip[data-kind="done"] {
  background: var(--ps-float-bg);
  color: var(--ps-float-fg);
  border: 1px solid color-mix(in srgb, var(--ps-ok) 28%, var(--ps-float-bdr));
  font-size: 11.5px;
  box-shadow: 0 4px 12px rgba(28, 24, 20, 0.09);
}
.ps-float-tip[data-kind="done"]::after {
  background: var(--ps-float-bg);
  border-right: 1px solid color-mix(in srgb, var(--ps-ok) 28%, var(--ps-float-bdr));
  border-bottom: 1px solid color-mix(in srgb, var(--ps-ok) 28%, var(--ps-float-bdr));
}
.ps-float-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex: none;
  display: none;
}
.ps-float-tip[data-kind="done"] .ps-float-dot {
  display: inline-block;
  background: var(--ps-ok);
}

.ps-float-tip[data-kind="err"] {
  background: var(--ps-float-bg);
  color: var(--ps-err);
  border: 1px solid color-mix(in srgb, var(--ps-err) 32%, transparent);
  font-size: 11.5px;
  box-shadow: 0 4px 14px rgba(196, 59, 43, 0.12);
  pointer-events: auto;
  cursor: pointer;
}
.ps-float-tip[data-kind="err"]::after {
  background: var(--ps-float-bg);
  border-right: 1px solid color-mix(in srgb, var(--ps-err) 32%, transparent);
  border-bottom: 1px solid color-mix(in srgb, var(--ps-err) 32%, transparent);
}
.ps-float-tip[data-kind="err"]:hover {
  border-color: var(--ps-err);
}

/* ==================== 右键分段精致浮层（全视口高度自钳制 + Containment 硬隔离） ==================== */
.ps-panel {
  position: fixed;
  left: var(--ps-px, 12px);
  bottom: 12px;
  width: 308px;
  max-width: calc(100vw - 24px);
  max-height: min(468px, calc(100vh - 24px));
  pointer-events: auto;
  border-radius: 14px;
  background: var(--ps-bg);
  border: 1px solid var(--ps-bdr);
  box-shadow: var(--ps-shadow);
  color: var(--ps-fg);
  font-size: 13px;
  line-height: 1.4;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  contain: layout paint style;
  isolation: isolate;
  cursor: default;
  user-select: none;
  animation: psEnter 0.14s cubic-bezier(0.22, 1, 0.36, 1);
  z-index: 12;
}

.ps-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px 9px 12px;
  border-bottom: 1px solid var(--ps-bdr);
  flex: none;
}
.ps-brand {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ps-fg);
  letter-spacing: -0.01em;
}
.ps-brand .ps-star-svg {
  color: var(--ps-accent);
  flex: none;
}

.ps-seg {
  position: relative;
  display: inline-grid;
  grid-template-columns: 1fr 1fr;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  background: var(--ps-bg-sunk);
  border: 1px solid var(--ps-bdr);
  isolation: isolate;
}
.ps-seg::before {
  content: "";
  position: absolute;
  top: 2px;
  bottom: 2px;
  left: 2px;
  width: calc(50% - 2px);
  border-radius: 6px;
  background: var(--ps-bg-elev);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12), inset 0 0 0 1px var(--ps-bdr);
  transform: translate3d(calc(var(--seg-idx, 0) * 100%), 0, 0);
  transition: transform 0.16s cubic-bezier(0.22, 1, 0.36, 1);
  z-index: 0;
  pointer-events: none;
}
.ps-seg-btn {
  position: relative;
  z-index: 1;
  height: 22px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--ps-fg-mut);
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  outline: none;
  transition: color 0.14s ease;
}
.ps-seg-btn:hover,
.ps-seg-btn[aria-selected="true"] {
  color: var(--ps-fg);
}
.ps-seg-btn:focus-visible {
  box-shadow: 0 0 0 2px var(--ps-accent-ring);
}

.ps-body {
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--ps-bdr-strong) transparent;
}
.ps-body::-webkit-scrollbar { width: 4px; }
.ps-body::-webkit-scrollbar-track { background: transparent; }
.ps-body::-webkit-scrollbar-thumb { background: var(--ps-bdr-strong); border-radius: 999px; }

.ps-item {
  width: 100%;
  min-height: 34px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: var(--ps-fg);
  font: inherit;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  text-align: left;
  position: relative;
  outline: none;
  transition: background-color 0.13s ease, border-color 0.13s ease;
}
.ps-item:hover {
  background: var(--ps-bg-hover);
}
.ps-item > * {
  pointer-events: none;
}
.ps-item:active {
  transform: scale(0.985);
}
.ps-item:focus-visible {
  box-shadow: 0 0 0 2px var(--ps-accent-ring);
}
.ps-item[data-active="1"] {
  background: var(--ps-accent-soft);
  border-color: color-mix(in srgb, var(--ps-accent) 22%, transparent);
}
.ps-item[data-locked="1"]:not([data-active="1"]) .ps-item-title {
  color: var(--ps-fg-mut);
  font-weight: 400;
}
.ps-item[data-locked="1"]:hover .ps-item-title {
  color: var(--ps-fg-sec);
}
.ps-hint-lock {
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--ps-bg-sub);
  color: var(--ps-fg-mut);
  font-size: 11px;
}
.ps-item-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.ps-item-title {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--ps-fg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ps-item[data-active="1"] .ps-item-title {
  color: var(--ps-accent-fg);
  font-weight: 600;
}
.ps-item-sub {
  font-size: 11px;
  color: var(--ps-fg-mut);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ps-item-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  color: var(--ps-fg-mut);
  font-size: 11px;
}
.ps-item[data-active="1"] .ps-item-right {
  color: var(--ps-accent);
}

/* 模型测速行内紧凑徽章（严格 >= 11px 字号下限 + tabular-nums） */
.ps-bench-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ps-bench-tag.is-testing {
  color: var(--ps-fg-mut);
  background: var(--ps-bg-sub);
}
.ps-bench-dot {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--ps-accent);
  animation: psDotFade 1.1s ease-in-out infinite;
}
.ps-bench-tag.is-ok {
  color: var(--ps-ok);
  background: var(--ps-ok-soft);
}
.ps-bench-tag.is-warn {
  color: var(--ps-warn);
  background: var(--ps-warn-soft);
}
.ps-bench-tag.is-err {
  color: var(--ps-err);
  background: var(--ps-err-soft);
}

/* 渠道切换标签条 */
.ps-prov-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 0 0 7px 0;
  border-bottom: 1px solid var(--ps-bdr);
  margin-bottom: 2px;
}
.ps-prov-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: nowrap;
  flex: 1 1 auto;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.ps-prov-tabs::-webkit-scrollbar { display: none; }
.ps-prov-tab {
  height: 26px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ps-fg-mut);
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  outline: none;
  flex: none;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  transition: background-color 0.13s ease, border-color 0.13s ease, color 0.13s ease;
}
.ps-prov-tab:hover {
  background: var(--ps-bg-hover);
  color: var(--ps-fg);
}
.ps-prov-tab:focus-visible {
  box-shadow: 0 0 0 2px var(--ps-accent-ring);
}
.ps-prov-tab[data-active="1"] {
  background: var(--ps-bg-sub);
  border-color: var(--ps-bdr);
  color: var(--ps-fg);
  font-weight: 600;
}
.ps-icon-btn {
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ps-fg-mut);
  cursor: pointer;
  outline: none;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 0.13s ease, color 0.13s ease;
}
.ps-icon-btn:hover {
  background: var(--ps-bg-hover);
  color: var(--ps-fg);
}
.ps-icon-btn:focus-visible {
  box-shadow: 0 0 0 2px var(--ps-accent-ring);
}
.ps-icon-btn[data-active="1"] {
  background: var(--ps-bg-sub);
  border-color: var(--ps-bdr);
  color: var(--ps-accent);
}

.ps-model-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 268px;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--ps-bdr-strong) transparent;
}
.ps-model-list::-webkit-scrollbar { width: 4px; }
.ps-model-list::-webkit-scrollbar-track { background: transparent; }
.ps-model-list::-webkit-scrollbar-thumb { background: var(--ps-bdr-strong); border-radius: 999px; }

.ps-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 6px;
  margin-top: 2px;
  border-top: 1px solid var(--ps-bdr);
}
.ps-input, .ps-select, .ps-textarea {
  width: 100%;
  border-radius: 8px;
  border: 1px solid var(--ps-bdr);
  background: var(--ps-bg-elev);
  color: var(--ps-fg);
  font: inherit;
  font-size: 12px;
  padding: 6px 9px;
  outline: none;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.ps-input:focus, .ps-select:focus, .ps-textarea:focus {
  border-color: var(--ps-accent);
  box-shadow: 0 0 0 2px var(--ps-accent-ring);
}
.ps-input, .ps-textarea {
  user-select: text;
  cursor: text;
}
.ps-textarea {
  min-height: 82px;
  resize: vertical;
  line-height: 1.5;
}
.ps-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--ps-bdr);
  background: var(--ps-bg-elev);
  color: var(--ps-fg-sec);
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  outline: none;
  white-space: nowrap;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  transition: background-color 0.13s ease, border-color 0.13s ease, transform 0.1s ease, box-shadow 0.13s ease;
}
.ps-btn:hover {
  background: var(--ps-bg-sub);
  border-color: var(--ps-bdr-strong);
  color: var(--ps-fg);
}
.ps-btn:focus-visible {
  box-shadow: 0 0 0 2px var(--ps-accent-ring);
}
.ps-btn:active { transform: scale(0.97); }
.ps-btn:disabled { opacity: 0.55; cursor: default; }
.ps-btn-pri {
  border-color: transparent;
  background: var(--ps-accent);
  color: #FFFFFF;
}
.ps-btn-pri:hover {
  background: color-mix(in srgb, var(--ps-accent) 88%, #000000);
  border-color: transparent;
  color: #FFFFFF;
}
.ps-btn-danger {
  color: var(--ps-err);
  border-color: color-mix(in srgb, var(--ps-err) 30%, var(--ps-bdr));
}
.ps-btn-danger:hover {
  background: var(--ps-err-soft);
  border-color: var(--ps-err);
  color: var(--ps-err);
}

.ps-switch-group {
  margin-top: 2px;
  padding-top: 4px;
  border-top: 1px solid var(--ps-bdr);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ps-switch-row {
  width: 100%;
  min-height: 32px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 5px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  font: inherit;
  font-size: 12px;
  color: var(--ps-fg-sec);
  cursor: pointer;
  outline: none;
  text-align: left;
  transition: background-color 0.13s ease, color 0.13s ease;
}
.ps-switch-row:hover {
  background: var(--ps-bg-hover);
  color: var(--ps-fg);
}
.ps-switch-row:focus-visible {
  box-shadow: 0 0 0 2px var(--ps-accent-ring);
}
.ps-sw-track {
  width: 32px;
  height: 18px;
  border-radius: 999px;
  border: 1px solid var(--ps-bdr-strong);
  background: var(--ps-bg-sunk);
  position: relative;
  flex: none;
  pointer-events: none;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.ps-sw-track::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--ps-fg-mut);
  transition: transform 0.16s cubic-bezier(0.22, 1, 0.36, 1), background-color 0.15s ease;
}
.ps-switch-row[aria-checked="true"] .ps-sw-track {
  background: var(--ps-accent);
  border-color: transparent;
}
.ps-switch-row[aria-checked="true"] .ps-sw-track::after {
  transform: translateX(14px);
  background: #FFFFFF;
}

.ps-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 12px;
  background: var(--ps-bg-foot);
  border-top: 1px solid var(--ps-bdr);
  font-size: 11px;
  color: var(--ps-fg-mut);
  font-variant-numeric: tabular-nums;
  flex: none;
}
.ps-foot-note {
  color: var(--ps-fg-sec);
  font-weight: 500;
  max-width: 195px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ps-model-link {
  border: 0;
  border-radius: 5px;
  background: transparent;
  padding: 1px 3px;
  margin-left: -3px;
  color: var(--ps-fg-sec);
  font: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  outline: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 195px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ps-model-link:hover { color: var(--ps-accent-fg); }
.ps-model-link:focus-visible {
  box-shadow: 0 0 0 2px var(--ps-accent-ring);
}

.ps-status-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 12px 6px 12px;
  flex: none;
}
.ps-status {
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: var(--ps-ok);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.ps-status.is-err { color: var(--ps-err); }
.ps-fast-btn {
  height: 21px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--ps-accent) 34%, transparent);
  background: var(--ps-accent-soft);
  color: var(--ps-accent-fg);
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  outline: none;
  flex: none;
  white-space: nowrap;
  transition: background-color 0.13s ease, border-color 0.13s ease;
}
.ps-fast-btn:hover {
  border-color: var(--ps-accent);
}
.ps-fast-btn:focus-visible {
  box-shadow: 0 0 0 2px var(--ps-accent-ring);
}

.ps-form {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 4px 2px;
}
.ps-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ps-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--ps-fg-mut);
  padding-left: 2px;
}
[data-action="sync-models"][data-loading="1"] svg {
  animation: psSpin 0.8s linear infinite;
}
.ps-form-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-top: 2px;
}
.ps-form-actions-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; animation: none !important; }
}
`;

  // ==================== 创建独立 Closed Shadow DOM 宿主（兼容 Ctrl+R document_start 空 body 阶段） ====================
  T(() => document.getElementById(HOST_ID)?.remove());
  const host = document.createElement('div');
  host.id = HOST_ID;
  for (const [k, v] of Object.entries(NO_TR_ATTRS)) host.setAttribute(k, v);
  host.setAttribute('data-theme', detectTheme());
  if (document.body) document.body.appendChild(host);

  const shadow = host.attachShadow({ mode: 'closed' });
  const styleEl = document.createElement('style');
  styleEl.textContent = CSS;
  shadow.appendChild(styleEl);

  const anchor = document.createElement('div');
  anchor.className = 'ps-anchor';
  anchor.hidden = true;
  shadow.appendChild(anchor);

  const sparkBtn = document.createElement('button');
  sparkBtn.type = 'button';
  sparkBtn.className = 'ps-star-btn';
  sparkBtn.setAttribute('aria-label', '增强提示词');
  sparkBtn.setAttribute('aria-haspopup', 'dialog');
  sparkBtn.setAttribute('aria-expanded', 'false');
  sparkBtn.setAttribute('data-testid', 'agy-prompt-spark-button');
  sparkBtn.appendChild(createSparkSvg(16));
  anchor.appendChild(sparkBtn);

  const floatTip = document.createElement('div');
  floatTip.className = 'ps-float-tip';
  floatTip.setAttribute('data-kind', 'tooltip');
  floatTip.setAttribute('data-align', 'center');
  const floatDot = document.createElement('span');
  floatDot.className = 'ps-float-dot';
  const floatText = document.createElement('span');
  floatText.className = 'ps-float-text';
  floatText.textContent = '增强提示词';
  const floatBar = document.createElement('span');
  floatBar.className = 'ps-float-bar';
  floatTip.append(floatDot, floatText, floatBar);
  anchor.appendChild(floatTip);

  const panel = document.createElement('div');
  panel.className = 'ps-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', '提示词增强配置');
  panel.hidden = true;
  shadow.appendChild(panel);

  // ==================== 状态管理 ====================
  const state = {
    destroyed: false,
    dormant: false,
    config: null,
    composer: null,
    runningReqId: '',
    runningOrigin: null,
    progressPhase: '',
    streamChars: 0,
    retryAttempt: 0,
    retryMax: 2,
    hoveringBtn: false,
    undo: null,
    notice: null,
    panelOpen: false,
    panelTab: 'style',
    viewingProviderId: '',
    providerFormMode: '', // '' | 'add' | 'edit'
    confirmingDeleteId: '',
    panelStatus: { text: '', isErr: false },
    fastestBench: null, // { providerId, model, latencyMs }
    benchReqId: '',
    benchTotal: 0,
    benchDone: 0,
    benchResults: {},
    renderedIconMode: 'idle',
    hasDraft: false,
    lastTipSig: '',
    lastAnchorLeft: -1,
    lastAnchorTop: -1,
    lastPanelLeft: -1,
    lastPanelBottom: -1,
    lastPanelMaxH: '',
  };

  function hasActiveUndo() {
    if (!state.undo || !state.composer?.ed || state.composer.ed !== state.undo.ed) return false;
    if (Date.now() - state.undo.at > 15 * 60 * 1000) {
      state.undo = null;
      return false;
    }
    const cur = normText(readEditor(state.undo.ed)).trim();
    if (cur && cur === normText(state.undo.enhanced).trim()) return true;
    state.undo = null;
    return false;
  }

  function showNotice(kind, text, ms = 2200, opts = {}) {
    if (state.notice?.timer) clearTimeout(state.notice.timer);
    state.notice = {
      kind,
      text: String(text || ''),
      openModelOnClick: Boolean(opts.openModelOnClick),
      timer: setTimeout(() => {
        state.notice = null;
        renderFloatTip();
      }, ms),
    };
    if (opts.nudge && !G.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
      T(() => sparkBtn.firstElementChild?.animate?.(
        [{ transform: 'scale(1)' }, { transform: 'scale(0.84)' }, { transform: 'scale(1)' }],
        { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      ));
    }
    renderFloatTip();
  }

  function clearNotice() {
    if (state.notice?.timer) clearTimeout(state.notice.timer);
    state.notice = null;
  }

  function renderButtonIcon(mode) {
    if (state.renderedIconMode === mode) return;
    state.renderedIconMode = mode;
    sparkBtn.replaceChildren(
      mode === 'running'
        ? createSpinnerSvg(16)
        : mode === 'undo'
          ? createRevertSvg(16)
          : createSparkSvg(16)
    );
  }

  function renderFloatTip() {
    let kind = 'tooltip';
    let text = '增强提示词';
    let visible = false;

    if (state.runningReqId) {
      visible = true;
      if (state.hoveringBtn) {
        kind = 'tooltip';
        text = '点击停止 · Esc';
      } else {
        kind = 'running';
        if (state.progressPhase === 'retrying') {
          text = `网络波动 · 重试中 (${state.retryAttempt}/${state.retryMax})`;
        } else if (state.progressPhase === 'writing' && state.streamChars > 0) {
          text = `生成中 · ${state.streamChars}字`;
        } else if (state.progressPhase === 'thinking') {
          text = '思考中…';
        } else {
          text = '增强中…';
        }
      }
    } else if (state.notice?.text) {
      kind = state.notice.kind || 'tooltip';
      text = state.notice.text;
      visible = true;
    } else if (hasActiveUndo()) {
      kind = 'tooltip';
      text = '恢复原草稿 · 右键配置';
      visible = false;
    } else {
      kind = 'tooltip';
      text = '增强提示词';
      visible = false;
    }

    let prog = '';
    if (kind === 'running') {
      const rawProg = state.progressPhase === 'writing'
        ? Math.min(0.95, 0.62 + state.streamChars / 1400)
        : state.progressPhase === 'thinking'
          ? 0.54
          : state.progressPhase === 'retrying'
            ? 0.34
            : 0.22;
      prog = (Math.round(rawProg * 25) / 25).toFixed(2);
    }

    const sig = `${kind}|${visible ? 1 : 0}|${prog}|${text}`;
    if (sig === state.lastTipSig) return;
    state.lastTipSig = sig;
    floatTip.setAttribute('data-kind', kind);
    if (prog) floatBar.style.setProperty('--ps-prog', prog);
    floatText.textContent = text;
    anchor.setAttribute('data-tip-visible', visible ? '1' : '0');
  }

  function syncButtonVisual() {
    const running = Boolean(state.runningReqId);
    const undoable = !running && hasActiveUndo();
    const mode = running ? 'running' : undoable ? 'undo' : 'idle';

    sparkBtn.setAttribute('data-state', mode);
    sparkBtn.setAttribute('data-has-draft', state.hasDraft ? '1' : '0');
    sparkBtn.setAttribute('aria-label', running ? '停止增强' : undoable ? '恢复原草稿' : '增强提示词');
    sparkBtn.setAttribute('aria-expanded', state.panelOpen ? 'true' : 'false');
    renderButtonIcon(mode);
    anchor.setAttribute('data-panel-open', state.panelOpen ? '1' : '0');
    renderFloatTip();
  }

  // ==================== 选项 B：原生 Flex 透明占位槽 + React 自愈 + 模态遮挡检测 ====================
  let activeSlot = null;
  let observedSlotParent = null;
  let observedResizeBox = null;
  let observedResizeCluster = null;

  const ro = new ResizeObserver(() => scheduleSync());
  const slotMo = new MutationObserver(() => {
    if (state.destroyed || state.dormant) return;
    const ra = state.composer?.rightAnchor;
    if (ra && (!activeSlot || !activeSlot.isConnected || activeSlot.nextSibling !== ra)) {
      scheduleSync();
    }
  });

  function removeAllComposerSlots() {
    slotMo.disconnect();
    observedSlotParent = null;
    if (activeSlot) {
      T(() => activeSlot.remove());
      activeSlot = null;
    }
    T(() => {
      for (const orphan of document.querySelectorAll(`[${SLOT_ATTR}]`)) orphan.remove();
    });
  }

  function ensureComposerSlot(rightAnchor) {
    const parent = rightAnchor?.parentElement;
    if (!rightAnchor || !parent) {
      removeAllComposerSlots();
      return null;
    }
    if (!activeSlot) {
      const s = document.createElement('span');
      s.setAttribute(SLOT_ATTR, '1');
      s.setAttribute('aria-hidden', 'true');
      s.setAttribute('data-ag-owned', '1');
      s.style.cssText = 'display:inline-flex;width:24px;height:24px;min-width:24px;min-height:24px;flex:0 0 24px;padding:0;border:0;background:transparent;pointer-events:none;vertical-align:middle;';
      activeSlot = s;
    }
    if (activeSlot.parentElement !== parent || activeSlot.nextSibling !== rightAnchor) {
      const pCs = getComputedStyle(parent);
      const hostGap = parseFloat(pCs.columnGap || pCs.gap || '0') || 0;
      activeSlot.style.marginRight = hostGap > 0 ? '0px' : '4px';
      parent.insertBefore(activeSlot, rightAnchor);
      T(() => {
        for (const el of document.querySelectorAll(`[${SLOT_ATTR}]`)) {
          if (el !== activeSlot) el.remove();
        }
      });
    }
    if (observedSlotParent !== parent) {
      slotMo.disconnect();
      observedSlotParent = parent;
      slotMo.observe(parent, { childList: true, subtree: false });
    }
    return activeSlot;
  }

  function bindComposerResizeTargets(box, clusterParent) {
    if (observedResizeBox === box && observedResizeCluster === clusterParent) return;
    ro.disconnect();
    observedResizeBox = box || null;
    observedResizeCluster = clusterParent || null;
    if (box) ro.observe(box);
    if (clusterParent && clusterParent !== box) ro.observe(clusterParent);
  }

  // 基于 elementsFromPoint 穿透自身 Shadow Host 检测上方模态遮挡（带坐标与时间窗缓存，零高频重排）
  let lastOccX = -1;
  let lastOccY = -1;
  let lastOccAt = 0;
  let lastOccVal = false;
  function isPointOccludedByExternalOverlay(cx, cy, composerBox, forceHitTest = false) {
    if (cx < 2 || cy < 2 || cx > window.innerWidth - 2 || cy > window.innerHeight - 2) return true;
    const now = Date.now();
    if (!forceHitTest && cx === lastOccX && cy === lastOccY && now - lastOccAt < 220) {
      return lastOccVal;
    }
    const stack = isFn(document.elementsFromPoint)
      ? document.elementsFromPoint(cx, cy)
      : [document.elementFromPoint(cx, cy)].filter(Boolean);
    let occluded = false;
    for (const el of stack) {
      if (!el || el === host || host.contains(el)) continue;
      occluded = !(el === composerBox || composerBox.contains(el));
      break;
    }
    lastOccX = cx;
    lastOccY = cy;
    lastOccAt = now;
    lastOccVal = occluded;
    return occluded;
  }

  function resolveComposer(forceRescan = false) {
    const cur = state.composer;
    if (
      !forceRescan &&
      cur?.ed?.isConnected &&
      cur?.box?.isConnected &&
      (!cur.rightAnchor || cur.rightAnchor.isConnected)
    ) {
      const ae = document.activeElement;
      const focusedOtherEditor = Boolean(
        ae &&
        ae !== cur.ed &&
        !cur.box.contains(ae) &&
        T(() => ae.matches?.('[contenteditable="true"][data-lexical-editor="true"], [contenteditable="true"][role="textbox"], .surface-composer-card textarea'))
      );
      if (!focusedOtherEditor) return cur;
    }
    const prevEd = cur?.ed || null;
    const found = findActiveComposer(prevEd);
    if (found?.ed !== prevEd) {
      state.hasDraft = hasEditorDraft(found?.ed);
    }
    return found;
  }

  function positionPanel(btnRightX, btnTopY) {
    const pw = 308;
    const margin = 12;
    const left = Math.round(Math.max(margin, Math.min(window.innerWidth - pw - margin, btnRightX - pw + 10)));
    const bottom = Math.max(margin, Math.min(window.innerHeight - 160, Math.round(window.innerHeight - btnTopY + 10)));
    const maxH = `min(468px, calc(100vh - ${bottom + margin}px))`;
    if (left !== state.lastPanelLeft) {
      state.lastPanelLeft = left;
      panel.style.setProperty('--ps-px', `${left}px`);
    }
    if (bottom !== state.lastPanelBottom) {
      state.lastPanelBottom = bottom;
      panel.style.bottom = `${bottom}px`;
    }
    if (maxH !== state.lastPanelMaxH) {
      state.lastPanelMaxH = maxH;
      panel.style.maxHeight = maxH;
    }
  }

  function syncPosition(forceFullCheck = false) {
    if (state.destroyed || state.dormant) return;
    if (!ensureHostMounted()) return;
    const theme = detectTheme();
    if (host.getAttribute('data-theme') !== theme) host.setAttribute('data-theme', theme);

    const found = resolveComposer(forceFullCheck);
    state.composer = found;
    if (!found) {
      removeAllComposerSlots();
      bindComposerResizeTargets(null, null);
      anchor.hidden = true;
      if (state.panelOpen) closePanel();
      return;
    }

    let leftPos = 0;
    let topPos = 0;
    const slot = found.rightAnchor ? ensureComposerSlot(found.rightAnchor) : null;
    bindComposerResizeTargets(found.box, found.rightAnchor?.parentElement || null);

    if (slot && slot.isConnected) {
      const sr = slot.getBoundingClientRect();
      if (sr.width <= 0 || sr.height <= 0) {
        if (!forceFullCheck) return syncPosition(true);
        anchor.hidden = true;
        return;
      }
      leftPos = Math.round(sr.left);
      topPos = Math.round(sr.top + (sr.height - 24) / 2);
    } else {
      removeAllComposerSlots();
      const br = found.box.getBoundingClientRect();
      leftPos = Math.round(br.right - 34);
      topPos = Math.round(br.bottom - 32);
    }

    const cx = leftPos + 12;
    const cy = topPos + 12;
    if (isPointOccludedByExternalOverlay(cx, cy, found.box, forceFullCheck)) {
      anchor.hidden = true;
      if (state.panelOpen) closePanel();
      return;
    }

    const clampedLeft = Math.max(6, leftPos);
    const clampedTop = Math.max(6, topPos);
    if (clampedLeft !== state.lastAnchorLeft || clampedTop !== state.lastAnchorTop) {
      state.lastAnchorLeft = clampedLeft;
      state.lastAnchorTop = clampedTop;
      anchor.style.transform = `translate3d(${clampedLeft}px, ${clampedTop}px, 0)`;
    }
    const rightEdge = clampedLeft + 24;
    floatTip.setAttribute('data-align', window.innerWidth - rightEdge < 135 ? 'right' : 'center');
    anchor.hidden = false;

    if (state.panelOpen) positionPanel(rightEdge, clampedTop);
    syncButtonVisual();
  }

  // ==================== 增强 / 取消 / 撤回核心交互 ====================
  function handleProgressPush(reqId, info) {
    if (!state.runningReqId || String(reqId) !== state.runningReqId) return;
    if (info?.phase) state.progressPhase = String(info.phase);
    if (info?.chars !== undefined) state.streamChars = Number(info.chars || 0);
    if (info?.attempt !== undefined) state.retryAttempt = Number(info.attempt || 0);
    if (info?.maxAttempts !== undefined) state.retryMax = Number(info.maxAttempts || 2);
    renderFloatTip();
  }

  async function deliverEnhancedResult(originEd, originSnap, enhanced, originGuard = null) {
    let blockReason = '';
    let targetEd = originEd?.isConnected && isVisible(originEd) ? originEd : null;

    if (targetEd && originGuard) {
      const curFp = captureConversationFingerprint(targetEd, originGuard.box);
      if (isConversationSwitched(originGuard.convFingerprint, curFp)) {
        blockReason = 'switched_conversation';
        targetEd = null;
      } else {
        const curTextNorm = normText(readEditor(targetEd)).trim();
        if (originGuard.editedByUser || (originGuard.rawNorm && curTextNorm !== originGuard.rawNorm)) {
          blockReason = 'draft_changed';
          targetEd = null;
        }
      }
    }

    if (!targetEd && !blockReason && originSnap?.cascadeId && typeof CSS !== 'undefined' && isFn(CSS.escape)) {
      const sameCascade = document.querySelector(`[data-cascade-id="${CSS.escape(originSnap.cascadeId)}"]`);
      if (sameCascade) {
        const cur = findActiveComposer();
        if (cur?.ed && sameCascade.contains(cur.ed)) {
          const curTextNorm = normText(readEditor(cur.ed)).trim();
          if (!originGuard?.rawNorm || curTextNorm === originGuard.rawNorm) {
            targetEd = cur.ed;
          } else {
            blockReason = 'draft_changed';
          }
        }
      }
    }

    if (targetEd) {
      const res = writeEditorResilient(targetEd, enhanced);
      if (res.written) return { ok: true, ed: targetEd, method: res.method };
    }
    const copied = await copyTextFallback(enhanced);
    if (copied) {
      const msg = blockReason === 'switched_conversation'
        ? '对话已切换，增强结果已复制到剪贴板 · Ctrl+V 粘贴'
        : blockReason === 'draft_changed'
          ? '输入框内容已变更，增强结果已复制到剪贴板 · Ctrl+V 粘贴'
          : '已增强并复制到剪贴板 · Ctrl+V 粘贴';
      showNotice('done', msg, 4200);
      return { ok: false, copiedToClipboard: true, reason: blockReason || 'fallback_clipboard' };
    }
    showNotice('err', '会话已切换且写回受阻，请切回原输入框重试', 4200);
    return { ok: false, copiedToClipboard: false, reason: blockReason || 'write_blocked' };
  }

  async function triggerEnhance(opts = {}) {
    if (state.dormant || state.destroyed) return;
    if (state.runningReqId) {
      const idToCancel = state.runningReqId;
      state.runningReqId = '';
      state.runningOrigin = null;
      state.progressPhase = '';
      state.streamChars = 0;
      state.retryAttempt = 0;
      syncButtonVisual();
      void rpcCall('cancel', { requestId: idToCancel }, 3000);
      showNotice('tooltip', '已取消增强', 1400);
      return;
    }

    if (!opts.force && hasActiveUndo()) {
      doUndo();
      return;
    }

    // 优先锁定按钮当前附着的输入框，防止多输入框（如侧边栏）场景点击瞬间跳槽
    const comp = (state.composer?.ed?.isConnected && isVisible(state.composer.ed))
      ? state.composer
      : findActiveComposer(state.composer?.ed || null);
    state.composer = comp;
    if (!comp?.ed) return;

    const rawText = readEditor(comp.ed).trim();
    if (!rawText) {
      allowFocusReturn(comp.ed);
      T(() => comp.ed.focus?.());
      showNotice('tooltip', '请先输入草稿', 1400, { nudge: true });
      return;
    }

    const originSnap = snapshotEditorState(comp.ed);
    const originGuard = {
      reqId: '',
      ed: comp.ed,
      box: comp.box,
      rawNorm: normText(rawText).trim(),
      convFingerprint: captureConversationFingerprint(comp.ed, comp.box),
      editedByUser: false,
    };
    clearNotice();
    const reqId = `spk_${Date.now()}_${++rpcSeq}`;
    originGuard.reqId = reqId;
    state.runningReqId = reqId;
    state.runningOrigin = originGuard;
    state.progressPhase = 'connecting';
    state.streamChars = 0;
    state.retryAttempt = 0;
    if (state.panelOpen) closePanel();
    syncButtonVisual();

    const useCtx = state.config ? state.config.includeRecentContext !== false : true;
    const ctxCnt = state.config?.recentContextCount ?? 3;
    const { recentContext, changedFiles } = useCtx ? collectRecentContext(comp.box, ctxCnt) : { recentContext: [], changedFiles: '' };

    const res = await rpcCall('enhance', {
      requestId: reqId,
      prompt: rawText,
      recentContext,
      changedFiles,
      stream: true,
    }, 130000);

    if (state.runningReqId !== reqId) return;
    state.runningReqId = '';
    state.runningOrigin = null;
    state.progressPhase = '';
    state.streamChars = 0;
    state.retryAttempt = 0;

    if (!res?.ok) {
      syncButtonVisual();
      if (!res?.cancelled) {
        const shortErr = res?.code === 'quota_locked'
          ? '配额或赠金不足 · 点击切模型'
          : res?.code === 'timeout'
            ? '响应超时 · 点击切更快模型'
            : (res?.error || '增强失败 · 点击切模型').slice(0, 34);
        showNotice('err', shortErr, 4800, { openModelOnClick: true });
      }
      return;
    }

    const enhanced = String(res.enhanced || '').trim();
    if (!enhanced) {
      syncButtonVisual();
      showNotice('err', '模型返回为空 · 点击切模型', 3800, { openModelOnClick: true });
      return;
    }

    const delivery = await deliverEnhancedResult(comp.ed, originSnap, enhanced, originGuard);
    if (!delivery.ok) {
      syncButtonVisual();
      return;
    }

    state.hasDraft = true;
    state.undo = {
      original: rawText,
      snapshot: originSnap,
      enhanced,
      ed: delivery.ed,
      model: res.model || '',
      latencyMs: res.latencyMs || 0,
      at: Date.now(),
    };
    syncButtonVisual();
    const sec = ((res.latencyMs || 0) / 1000).toFixed(1);
    showNotice('done', `已增强 · ${sec}s`, 1800);
  }

  function doUndo() {
    const u = state.undo;
    if (!u || !u.ed) return;
    state.undo = null;
    restoreEditorSnapshot(u.ed, u.snapshot || { plainText: u.original });
    state.hasDraft = hasEditorDraft(u.ed);
    syncButtonVisual();
    showNotice('tooltip', '已恢复原草稿', 1400);
  }

  // ==================== 右键分段浮层（防失焦局部更新 + 渠道编辑/删除 + 一键切最快模型） ====================
  function isUserTypingInPanel() {
    if (!state.panelOpen) return false;
    const ae = shadow.activeElement;
    return Boolean(ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA'));
  }

  function openPanel(initialTab) {
    if (state.dormant || state.destroyed) return;
    if (initialTab === 'style' || initialTab === 'model') state.panelTab = initialTab;
    state.panelOpen = true;
    state.providerFormMode = '';
    state.confirmingDeleteId = '';
    state.panelStatus = { text: '', isErr: false };
    if (state.config?.activeProviderId) state.viewingProviderId = state.config.activeProviderId;
    panel.hidden = false;
    renderPanel();
    syncPosition(true);
    void refreshConfig({ skipFullRenderIfTyping: true }).then(() => {
      if (!state.viewingProviderId && state.config?.activeProviderId) {
        state.viewingProviderId = state.config.activeProviderId;
      }
      if (state.panelOpen && !isUserTypingInPanel()) {
        renderPanel();
        syncPosition();
      }
    });
  }

  function closePanel() {
    state.panelOpen = false;
    state.providerFormMode = '';
    state.confirmingDeleteId = '';
    panel.hidden = true;
    panel.replaceChildren();
    syncButtonVisual();
  }

  async function refreshConfig(opts = {}) {
    const res = await rpcCall('get-config', {}, 5000);
    if (res?.ok && res.config) {
      state.config = res.config;
      if (!state.viewingProviderId || !res.config.providers.some((p) => p.id === state.viewingProviderId)) {
        state.viewingProviderId = res.config.activeProviderId || res.config.providers[0]?.id || '';
      }
      if (state.panelOpen && !(opts.skipFullRenderIfTyping && isUserTypingInPanel())) {
        if (!isUserTypingInPanel()) renderPanel();
        else syncActiveRowsAndFooterInPlace();
      }
    }
    return state.config;
  }

  async function savePatch(patch, okMsg = '', opts = {}) {
    const res = await rpcCall('save-config', patch, 6000);
    if (res?.ok && res.config) {
      state.config = res.config;
      if (patch.activeProviderId || patch.upsertProvider || patch.deleteProviderId) {
        state.viewingProviderId = res.config.activeProviderId || res.config.providers[0]?.id || '';
      }
      state.panelStatus = okMsg ? { text: okMsg, isErr: false } : { text: '', isErr: false };
      if (opts.inPlace && state.panelOpen && panel.querySelector('.ps-footer')) {
        syncPanelFooter();
        updatePanelStatusDom();
      } else {
        renderPanel();
      }
      if (state.panelOpen && state.lastAnchorLeft >= 0) {
        positionPanel(state.lastAnchorLeft + 24, state.lastAnchorTop);
      }
      return true;
    }
    state.panelStatus = { text: res?.error || '保存失败', isErr: true };
    if (opts.inPlace && state.panelOpen) renderPanel();
    else updatePanelStatusDom();
    return false;
  }

  function mk(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function getActiveViewingProvider(cfg) {
    if (!cfg?.providers?.length) return null;
    const viewPid = cfg.providers.some((p) => p.id === state.viewingProviderId)
      ? state.viewingProviderId
      : (cfg.activeProviderId || cfg.providers[0]?.id || '');
    return cfg.providers.find((p) => p.id === viewPid) || cfg.providers[0] || null;
  }

  function getProviderDisplayModels(prov) {
    if (!prov) return [];
    if (Array.isArray(prov.displayModels) && prov.displayModels.length) return prov.displayModels;
    const list = Array.isArray(prov.models) ? prov.models.slice(0, 7) : [];
    return list.length ? list : (prov.defaultModel ? [prov.defaultModel] : []);
  }

  function syncActiveRowsAndFooterInPlace() {
    if (!state.config || !state.panelOpen) return;
    syncPanelFooter();
    updatePanelStatusDom();
  }

  // 持久面板三段外壳：打开期间保留顶栏不销毁，使分段器 ::before 药丸滑块与行内滑块真正播放 GPU 合成过渡
  function ensurePanelShell() {
    let header = panel.querySelector(':scope > .ps-header');
    let body = panel.querySelector(':scope > .ps-body');
    let footer = panel.querySelector(':scope > .ps-footer');
    if (header && body && footer) return { header, body, footer };

    panel.replaceChildren();
    header = mk('div', 'ps-header');
    const brand = mk('div', 'ps-brand');
    brand.append(createSparkSvg(14), document.createTextNode('提示词增强'));

    const seg = mk('div', 'ps-seg');
    seg.setAttribute('role', 'tablist');
    seg.setAttribute('aria-label', '配置分区');
    for (const [tid, label] of [['style', '风格'], ['model', '模型']]) {
      const b = mk('button', 'ps-seg-btn', label);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('data-act', 'switch-tab');
      b.setAttribute('data-tab', tid);
      seg.appendChild(b);
    }
    header.append(brand, seg);

    body = mk('div', 'ps-body');
    footer = mk('div', 'ps-footer');
    panel.append(header, body, footer);
    return { header, body, footer };
  }

  function syncPanelHeader() {
    const seg = panel.querySelector('.ps-seg');
    if (!seg) return;
    seg.style.setProperty('--seg-idx', state.panelTab === 'model' ? '1' : '0');
    for (const btn of seg.querySelectorAll('.ps-seg-btn')) {
      const selected = btn.getAttribute('data-tab') === state.panelTab;
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
      btn.setAttribute('tabindex', selected ? '0' : '-1');
    }
  }

  function syncPanelFooter() {
    const footer = panel.querySelector(':scope > .ps-footer');
    const cfg = state.config;
    if (!footer || !cfg) return;
    footer.replaceChildren();
    if (state.panelTab === 'style') {
      const modelJump = mk('button', 'ps-model-link');
      modelJump.type = 'button';
      modelJump.setAttribute('data-role', 'footer-model-jump');
      modelJump.setAttribute('data-act', 'jump-model-tab');
      modelJump.title = `当前生效模型：${cfg.effectiveModel || '未配置'}（点击去模型页切换）`;
      modelJump.append(document.createTextNode(cfg.effectiveModel || '未选模型'), createIconSvg('chevron', 11));
      footer.appendChild(modelJump);
    } else {
      const activeProv = cfg.providers.find((p) => p.id === cfg.activeProviderId) || cfg.providers[0] || null;
      const provLabel = activeProv ? shortProviderName(activeProv) : '未配置渠道';
      const viewingOther = Boolean(activeProv && state.viewingProviderId && state.viewingProviderId !== activeProv.id);
      if (viewingOther) {
        const backActive = mk('button', 'ps-model-link');
        backActive.type = 'button';
        backActive.setAttribute('data-act', 'back-active-provider');
        backActive.title = `当前生效：${provLabel} / ${cfg.effectiveModel || ''}（点击切回该渠道）`;
        backActive.append(document.createTextNode(`生效 · ${provLabel}`), createIconSvg('chevron', 11));
        footer.appendChild(backActive);
      } else {
        const note = mk('span', 'ps-foot-note', `当前渠道 · ${provLabel}`);
        note.title = `当前生效：${provLabel}${cfg.effectiveModel ? ` / ${cfg.effectiveModel}` : ''}`;
        footer.appendChild(note);
      }
    }
    const scSpan = mk('span', '', cfg.shortcutEnabled === false ? '快捷键已关' : 'Alt+Shift+E');
    scSpan.setAttribute('data-role', 'shortcut-hint');
    footer.appendChild(scSpan);
  }

  function switchTab(tid, focusNewTab = false) {
    if (tid !== 'style' && tid !== 'model') return;
    state.panelTab = tid;
    state.providerFormMode = '';
    state.confirmingDeleteId = '';
    state.panelStatus = { text: '', isErr: false };
    if (tid === 'model' && !state.viewingProviderId && state.config?.activeProviderId) {
      state.viewingProviderId = state.config.activeProviderId;
    }
    renderPanel();
    if (state.lastAnchorLeft >= 0) positionPanel(state.lastAnchorLeft + 24, state.lastAnchorTop);
    if (focusNewTab) {
      panel.querySelector(`.ps-seg-btn[data-tab="${tid}"]`)?.focus();
    }
  }

  function renderPanel() {
    const cfg = state.config;
    if (!cfg) {
      panel.replaceChildren();
      const loading = mk('div', 'ps-body');
      loading.appendChild(mk('div', 'ps-item-sub', '正在读取配置…'));
      panel.appendChild(loading);
      return;
    }

    const { body } = ensurePanelShell();
    syncPanelHeader();

    body.replaceChildren();
    if (state.panelTab === 'style') {
      renderStyleTab(body, cfg);
    } else {
      renderModelTab(body, cfg);
    }

    syncPanelFooter();
    updatePanelStatusDom();
  }

  function renderSwitchRow(container, labelText, field, checked) {
    const swRow = mk('button', 'ps-switch-row');
    swRow.type = 'button';
    swRow.setAttribute('role', 'switch');
    swRow.setAttribute('data-act', 'toggle-switch');
    swRow.setAttribute('data-field', field);
    swRow.setAttribute('aria-checked', checked ? 'true' : 'false');
    swRow.append(mk('span', '', labelText), mk('span', 'ps-sw-track'));
    container.appendChild(swRow);
  }

  function renderStyleTab(body, cfg) {
    for (const p of cfg.presets) {
      const active = p.id === cfg.presetId;
      const item = mk('button', 'ps-item');
      item.type = 'button';
      item.setAttribute('data-act', 'pick-preset');
      item.setAttribute('data-preset', p.id);
      item.setAttribute('data-active', active ? '1' : '0');

      const main = mk('div', 'ps-item-main');
      main.appendChild(mk('span', 'ps-item-title', p.name));

      const right = mk('span', 'ps-item-right');
      right.appendChild(mk('span', '', PRESET_TAGS[p.id] || ''));
      if (active) right.appendChild(createIconSvg('check', 13));

      item.append(main, right);
      body.appendChild(item);
    }

    if (cfg.presetId === 'custom') {
      const box = mk('div', 'ps-form');
      box.style.padding = '6px 4px 2px 4px';
      const ta = mk('textarea', 'ps-textarea');
      ta.setAttribute('data-role', 'custom-prompt-ta');
      ta.value = cfg.customPrompt || '';
      ta.placeholder = '输入你的自定义系统提示词优化规则…';
      const act = mk('div', 'ps-form-actions');
      const rightAct = mk('div', 'ps-form-actions-right');
      const saveBtn = mk('button', 'ps-btn ps-btn-pri', '保存自定义规则');
      saveBtn.type = 'button';
      saveBtn.setAttribute('data-act', 'save-custom-prompt');
      rightAct.appendChild(saveBtn);
      act.appendChild(rightAct);
      box.append(ta, act);
      body.appendChild(box);
    }

    const swGroup = mk('div', 'ps-switch-group');
    renderSwitchRow(swGroup, '附带近 3 轮对话上下文', 'includeRecentContext', Boolean(cfg.includeRecentContext));
    renderSwitchRow(swGroup, '启用输入框快捷键 (Alt+Shift+E)', 'shortcutEnabled', cfg.shortcutEnabled !== false);
    body.appendChild(swGroup);
  }

  function benchKey(providerId, model) {
    return `${providerId}::${model}`;
  }

  function formatBenchBadge(entry) {
    if (!entry) return null;
    if (entry.status === 'testing') return { cls: 'is-testing', text: '测速中', dot: true };
    if (entry.status === 'ok') {
      const sec = (Number(entry.latencyMs || 0) / 1000).toFixed(2);
      return { cls: 'is-ok', text: `${sec}s` };
    }
    const code = String(entry.code || '');
    if (code === 'quota_locked') return { cls: 'is-warn', text: '需赠金' };
    if (code === 'rate_limited') return { cls: 'is-warn', text: '限流' };
    if (code === 'upstream_busy') return { cls: 'is-warn', text: entry.httpStatus ? `忙 ${entry.httpStatus}` : '拥堵' };
    if (code === 'timeout') return { cls: 'is-err', text: '超时' };
    if (code === 'auth_failed') return { cls: 'is-err', text: 'Key错' };
    if (code === 'model_not_found') return { cls: 'is-err', text: '已下线' };
    return { cls: 'is-err', text: '失败' };
  }

  function applyRowRightContent(row, providerId, model, isActive) {
    const entry = state.benchResults[benchKey(providerId, model)];
    const dynamicallyLocked = entry?.code === 'quota_locked';
    const staticallySuggestedLocked = KNOWN_PAID_TIER_RE.test(model) && !entry;
    const isLocked = dynamicallyLocked || staticallySuggestedLocked;

    if (isLocked) row.setAttribute('data-locked', '1');
    else row.removeAttribute('data-locked');

    if (entry?.status === 'err' && entry.error) {
      row.title = `${model} · ${entry.error}`;
    } else {
      row.removeAttribute('title');
    }

    const right = row.querySelector('.ps-item-right');
    if (!right) return;
    right.replaceChildren();
    const badge = formatBenchBadge(entry);
    if (badge) {
      const tag = mk('span', `ps-bench-tag ${badge.cls}`);
      if (badge.dot) tag.appendChild(mk('span', 'ps-bench-dot'));
      tag.appendChild(document.createTextNode(badge.text));
      right.appendChild(tag);
    } else if (MODEL_HINTS[model]) {
      right.appendChild(mk('span', isLocked ? 'ps-hint-lock' : '', MODEL_HINTS[model]));
    }
    if (isActive) right.appendChild(createIconSvg('check', 13));
  }

  function shouldOfferFastestSwitch() {
    const f = state.fastestBench;
    const cfg = state.config;
    if (!f || !cfg || state.benchReqId) return false;
    return !(cfg.activeProviderId === f.providerId && cfg.effectiveModel === f.model);
  }

  function updatePanelStatusDom() {
    let bar = panel.querySelector('.ps-status-bar');
    const hasText = Boolean(state.panelStatus.text);
    const offerFast = hasText && shouldOfferFastestSwitch();
    if (!hasText) {
      bar?.remove();
      return;
    }
    if (!bar) {
      bar = mk('div', 'ps-status-bar');
      const footerNode = panel.querySelector(':scope > .ps-footer');
      if (footerNode) panel.insertBefore(bar, footerNode);
      else panel.appendChild(bar);
    }
    bar.replaceChildren();
    const txtEl = mk('div', 'ps-status' + (state.panelStatus.isErr ? ' is-err' : ''), state.panelStatus.text);
    txtEl.title = state.panelStatus.text;
    bar.appendChild(txtEl);

    if (offerFast && state.fastestBench) {
      const target = state.fastestBench;
      const fastBtn = mk('button', 'ps-fast-btn', '切换到最快');
      fastBtn.type = 'button';
      fastBtn.setAttribute('data-act', 'switch-fastest');
      fastBtn.title = `一键切换为 ${target.model} (${(target.latencyMs / 1000).toFixed(2)}s)`;
      bar.appendChild(fastBtn);
    }
  }

  function patchBenchUi(providerId, model) {
    if (!state.panelOpen || state.panelTab !== 'model' || state.providerFormMode) return;
    const cfg = state.config;
    const viewProv = getActiveViewingProvider(cfg);
    const viewPid = viewProv?.id || '';
    if (providerId && model && providerId === viewPid) {
      const rows = panel.querySelectorAll('.ps-model-list .ps-item');
      for (const row of rows) {
        if (row.getAttribute('data-model-id') === model) {
          const isActive = cfg?.activeProviderId === viewPid && cfg?.effectiveModel === model;
          applyRowRightContent(row, providerId, model, isActive);
          break;
        }
      }
    } else if (!providerId && !model) {
      const rows = panel.querySelectorAll('.ps-model-list .ps-item');
      for (const row of rows) {
        const mid = row.getAttribute('data-model-id') || '';
        const isActive = cfg?.activeProviderId === viewPid && cfg?.effectiveModel === mid;
        applyRowRightContent(row, viewPid, mid, isActive);
      }
    }
    const testBtn = panel.querySelector('[data-action="bench-all"]');
    if (testBtn) {
      testBtn.textContent = state.benchReqId ? '停止' : '测速';
    }
    updatePanelStatusDom();
  }

  function handleBenchUpdatePush(reqId, item) {
    if (!state.benchReqId || String(reqId) !== state.benchReqId || !item?.providerId || !item?.model) return;
    state.benchDone += 1;
    state.benchResults[benchKey(item.providerId, item.model)] = {
      status: item.ok ? 'ok' : 'err',
      latencyMs: Number(item.latencyMs || 0),
      code: item.code || '',
      httpStatus: item.status,
      error: item.error || '',
    };
    state.panelStatus = { text: `全量测速中 ${state.benchDone}/${state.benchTotal}…`, isErr: false };
    patchBenchUi(item.providerId, item.model);
  }

  async function runBenchAll(cfg, viewProv, customModelInput) {
    if (state.benchReqId) {
      const idToCancel = state.benchReqId;
      state.benchReqId = '';
      for (const [k, v] of Object.entries(state.benchResults)) {
        if (v?.status === 'testing') delete state.benchResults[k];
      }
      state.panelStatus = { text: `已停止测速（完成 ${state.benchDone}/${state.benchTotal}）`, isErr: false };
      void rpcCall('cancel', { requestId: idToCancel }, 3000);
      patchBenchUi('', '');
      return;
    }

    const items = [];
    const seen = new Set();
    const pushItem = (pid, m) => {
      const id = String(pid || '').trim();
      const model = String(m || '').trim();
      if (!id || !model) return;
      const k = benchKey(id, model);
      if (seen.has(k)) return;
      seen.add(k);
      items.push({ providerId: id, model });
    };

    for (const pr of cfg.providers || []) {
      for (const m of getProviderDisplayModels(pr)) pushItem(pr.id, m);
    }
    const extraModel = String(customModelInput || '').trim();
    if (viewProv && extraModel) pushItem(viewProv.id, extraModel);

    if (!items.length) {
      state.panelStatus = { text: '暂无可测速的模型', isErr: true };
      updatePanelStatusDom();
      return;
    }

    const reqId = `bench_${Date.now()}_${++rpcSeq}`;
    state.benchReqId = reqId;
    state.benchTotal = items.length;
    state.benchDone = 0;
    state.fastestBench = null;
    state.benchResults = {};
    for (const it of items) {
      state.benchResults[benchKey(it.providerId, it.model)] = { status: 'testing', latencyMs: 0 };
    }
    state.panelStatus = { text: `全量测速中 0/${items.length}…`, isErr: false };
    patchBenchUi('', '');

    const r = await rpcCall('test-all-models', { requestId: reqId, items, timeoutMs: 15000 }, 95000);
    if (state.benchReqId !== reqId) return;
    state.benchReqId = '';

    if (!r?.ok) {
      for (const [k, v] of Object.entries(state.benchResults)) {
        if (v?.status === 'testing') delete state.benchResults[k];
      }
      state.panelStatus = { text: r?.error || '测速失败', isErr: true };
      patchBenchUi('', '');
      return;
    }

    for (const it of r.results || []) {
      state.benchResults[benchKey(it.providerId, it.model)] = {
        status: it.ok ? 'ok' : 'err',
        latencyMs: Number(it.latencyMs || 0),
        code: it.code || '',
        httpStatus: it.status,
        error: it.error || '',
      };
    }
    for (const [k, v] of Object.entries(state.benchResults)) {
      if (v?.status === 'testing') delete state.benchResults[k];
    }

    const okList = (r.results || []).filter((x) => x.ok).sort((a, b) => a.latencyMs - b.latencyMs);
    if (okList.length > 0) {
      const fastest = okList[0];
      state.fastestBench = {
        providerId: fastest.providerId,
        model: fastest.model,
        latencyMs: fastest.latencyMs,
      };
      state.panelStatus = {
        text: `${okList.length}/${items.length} 可用 · 最快 ${fastest.model} (${(fastest.latencyMs / 1000).toFixed(2)}s)`,
        isErr: false,
      };
    } else {
      state.fastestBench = null;
      state.panelStatus = {
        text: `已测 ${items.length} 个 · 0 可用，请检查网络或 Key`,
        isErr: true,
      };
    }
    patchBenchUi('', '');
  }

  function submitProviderForm() {
    const cfg = state.config;
    if (!cfg) return;
    const isEdit = state.providerFormMode === 'edit';
    const editingProv = isEdit ? getActiveViewingProvider(cfg) : null;
    if (isEdit && !editingProv) return;

    const inName = panel.querySelector('[data-field="prov-name"]');
    const inProto = panel.querySelector('[data-field="prov-proto"]');
    const inUrl = panel.querySelector('[data-field="prov-url"]');
    const inKey = panel.querySelector('[data-field="prov-key"]');
    const inModel = panel.querySelector('[data-field="prov-model"]');
    if (!inName || !inProto || !inUrl || !inKey || !inModel) return;

    const urlVal = inUrl.value.trim();
    if (!urlVal && inProto.value === 'openai-compat') {
      state.panelStatus = { text: '请填写 Base URL', isErr: true };
      updatePanelStatusDom();
      inUrl.focus();
      return;
    }
    if (isBadUrlScheme(urlVal)) {
      state.panelStatus = { text: 'Base URL 仅支持 http:// 或 https://', isErr: true };
      updatePanelStatusDom();
      inUrl.focus();
      return;
    }
    state.providerFormMode = '';
    state.confirmingDeleteId = '';
    void savePatch({
      upsertProvider: {
        ...(isEdit ? { id: editingProv.id } : {}),
        name: inName.value.trim() || (isEdit ? editingProv.name : '自定义渠道'),
        protocol: inProto.value,
        baseUrl: urlVal,
        apiKey: inKey.value.trim(),
        defaultModel: inModel.value.trim(),
      },
      activateUpserted: true,
    }, isEdit ? '渠道配置已更新' : '已新增并切换到该渠道');
  }

  function renderProviderForm(body, editingProv) {
    const isEdit = Boolean(editingProv);
    const form = mk('div', 'ps-form');
    form.setAttribute('data-role', 'provider-form');
    const wrapField = (labelTxt, controlEl) => {
      const f = mk('label', 'ps-field');
      f.append(mk('span', 'ps-label', labelTxt), controlEl);
      return f;
    };

    const inName = mk('input', 'ps-input');
    inName.setAttribute('data-field', 'prov-name');
    inName.placeholder = '如 Claude / DeepSeek';
    inName.value = isEdit ? (editingProv.name || '') : '';

    const inProto = mk('select', 'ps-select');
    inProto.setAttribute('data-field', 'prov-proto');
    for (const [v, l] of [
      ['openai-compat', 'OpenAI 兼容接口 (/v1)'],
      ['gemini', 'Google Gemini 原生'],
      ['anthropic', 'Anthropic Claude'],
    ]) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = l;
      inProto.appendChild(o);
    }
    inProto.value = isEdit ? (editingProv.protocol || 'openai-compat') : 'openai-compat';

    const inUrl = mk('input', 'ps-input');
    inUrl.setAttribute('data-field', 'prov-url');
    inUrl.placeholder = inProto.value === 'openai-compat'
      ? '必填，如 https://api.openai.com/v1'
      : '选填，留空使用官方默认接口地址';
    inUrl.value = isEdit ? (editingProv.baseUrl || '') : '';

    const inKey = mk('input', 'ps-input');
    inKey.setAttribute('data-field', 'prov-key');
    inKey.type = 'password';
    inKey.placeholder = isEdit && editingProv.hasApiKey
      ? `已存密钥 (${editingProv.apiKeyMasked})，留空保持不变`
      : '填入 API Key';

    const inModel = mk('input', 'ps-input');
    inModel.setAttribute('data-field', 'prov-model');
    inModel.placeholder = '如 gemini-3.5-flash-lite';
    inModel.value = isEdit ? (editingProv.defaultModel || '') : '';

    const actions = mk('div', 'ps-form-actions');

    if (isEdit && !editingProv.isBuiltin && editingProv.id !== 'google-ai-studio') {
      const confirming = state.confirmingDeleteId === editingProv.id;
      const delBtn = mk('button', 'ps-btn ps-btn-danger', confirming ? '确认删除？' : '');
      delBtn.type = 'button';
      delBtn.setAttribute('data-act', 'delete-provider');
      delBtn.title = '删除此自定义渠道';
      if (!confirming) {
        delBtn.append(createIconSvg('trash', 12), document.createTextNode('删除'));
      }
      actions.appendChild(delBtn);
    }

    const rightGroup = mk('div', 'ps-form-actions-right');
    const cancelBtn = mk('button', 'ps-btn', '返回');
    cancelBtn.type = 'button';
    cancelBtn.setAttribute('data-act', 'cancel-provider-form');

    const saveBtn = mk('button', 'ps-btn ps-btn-pri', isEdit ? '保存修改' : '保存并启用');
    saveBtn.type = 'button';
    saveBtn.setAttribute('data-act', 'submit-provider-form');

    rightGroup.append(cancelBtn, saveBtn);
    actions.appendChild(rightGroup);
    form.append(
      wrapField('渠道名称', inName),
      wrapField('接口协议', inProto),
      wrapField('接口地址', inUrl),
      wrapField('API Key', inKey),
      wrapField('默认模型', inModel),
      actions
    );
    body.appendChild(form);
  }

  function renderModelTab(body, cfg) {
    const viewProv = getActiveViewingProvider(cfg);

    // 渠道切换标签条 + 编辑按钮（全部委托分发，0 行级闭包）
    const bar = mk('div', 'ps-prov-bar');
    const tabs = mk('div', 'ps-prov-tabs');
    for (const pr of cfg.providers) {
      const tb = mk('button', 'ps-prov-tab', shortProviderName(pr));
      tb.type = 'button';
      tb.setAttribute('data-act', 'view-provider');
      tb.setAttribute('data-provider-tab', pr.id);
      tb.setAttribute('data-active', !state.providerFormMode && pr.id === viewProv?.id ? '1' : '0');
      tabs.appendChild(tb);
    }

    const addTab = mk('button', 'ps-prov-tab');
    addTab.type = 'button';
    addTab.setAttribute('data-act', 'toggle-add-provider');
    addTab.setAttribute('data-active', state.providerFormMode === 'add' ? '1' : '0');
    addTab.append(createIconSvg('plus', 12), document.createTextNode('新增'));
    tabs.appendChild(addTab);
    bar.appendChild(tabs);

    if (viewProv) {
      const editBtn = mk('button', 'ps-icon-btn');
      editBtn.type = 'button';
      editBtn.title = `编辑渠道：${viewProv.name}`;
      editBtn.setAttribute('aria-label', `编辑渠道 ${viewProv.name}`);
      editBtn.setAttribute('data-action', 'edit-provider');
      editBtn.setAttribute('data-act', 'edit-provider');
      editBtn.setAttribute('data-active', state.providerFormMode === 'edit' ? '1' : '0');
      editBtn.appendChild(createIconSvg('edit', 13));
      bar.appendChild(editBtn);
    }
    body.appendChild(bar);

    if (state.providerFormMode === 'add') {
      renderProviderForm(body, null);
      return;
    }
    if (state.providerFormMode === 'edit' && viewProv) {
      renderProviderForm(body, viewProv);
      return;
    }

    if (!viewProv) {
      body.appendChild(mk('div', 'ps-item-sub', '暂无可用渠道，点击上方「+ 新增」添加。'));
      return;
    }

    const list = mk('div', 'ps-model-list');
    const displayModels = getProviderDisplayModels(viewProv);

    for (const m of displayModels) {
      const isActive = cfg.activeProviderId === viewProv.id && cfg.effectiveModel === m;
      const row = mk('button', 'ps-item');
      row.type = 'button';
      row.setAttribute('data-act', 'pick-model');
      row.setAttribute('data-model-id', m);
      row.setAttribute('data-active', isActive ? '1' : '0');

      const main = mk('div', 'ps-item-main');
      main.appendChild(mk('span', 'ps-item-title', m));

      const right = mk('span', 'ps-item-right');
      row.append(main, right);
      applyRowRightContent(row, viewProv.id, m, isActive);
      list.appendChild(row);
    }
    body.appendChild(list);

    const toolRow = mk('div', 'ps-row');
    const customIn = mk('input', 'ps-input');
    customIn.type = 'text';
    customIn.setAttribute('data-role', 'custom-model-in');
    customIn.setAttribute('aria-label', '自定义模型 ID');
    const isUnlistedActive = cfg.activeProviderId === viewProv.id && cfg.effectiveModel && !displayModels.includes(cfg.effectiveModel);
    customIn.value = isUnlistedActive ? cfg.effectiveModel : '';
    customIn.placeholder = '输入其他模型 ID，回车切换';

    const applyCustomBtn = mk('button', 'ps-btn ps-btn-pri');
    applyCustomBtn.type = 'button';
    applyCustomBtn.setAttribute('data-role', 'apply-custom-model');
    applyCustomBtn.setAttribute('data-act', 'apply-custom-model');
    applyCustomBtn.title = '切换到此自定义模型';
    applyCustomBtn.setAttribute('aria-label', '应用自定义模型');
    applyCustomBtn.style.padding = '0 8px';
    applyCustomBtn.appendChild(createIconSvg('check', 13));
    applyCustomBtn.hidden = !customIn.value.trim();

    const testBtn = mk('button', 'ps-btn', state.benchReqId ? '停止' : '测速');
    testBtn.type = 'button';
    testBtn.setAttribute('data-action', 'bench-all');
    testBtn.setAttribute('data-act', 'bench-all');
    testBtn.title = '并发测速所有渠道下的展示模型';

    const syncBtn = mk('button', 'ps-btn');
    syncBtn.type = 'button';
    syncBtn.setAttribute('data-action', 'sync-models');
    syncBtn.setAttribute('data-act', 'sync-models');
    syncBtn.setAttribute('aria-label', '从接口同步模型列表');
    syncBtn.title = '从接口同步最新模型列表';
    syncBtn.appendChild(createIconSvg('refresh', 13));

    toolRow.append(customIn, applyCustomBtn, testBtn, syncBtn);
    body.appendChild(toolRow);
  }

  // ==================== 面板根级单一事件委托（0 行级闭包，支持乐观 UI 原地属性过渡） ====================
  panel.addEventListener('click', async (ev) => {
    const btn = ev.target?.closest?.('[data-act]');
    const cfg = state.config;
    if (!btn || !cfg || btn.disabled) return;
    const act = btn.getAttribute('data-act');

    if (act === 'switch-tab') {
      const tid = btn.getAttribute('data-tab');
      if (tid && tid !== state.panelTab) switchTab(tid, false);
      return;
    }

    if (act === 'jump-model-tab') {
      switchTab('model', false);
      return;
    }

    if (act === 'back-active-provider') {
      const activeProv = cfg.providers.find((p) => p.id === cfg.activeProviderId) || cfg.providers[0];
      if (activeProv) {
        state.providerFormMode = '';
        state.viewingProviderId = activeProv.id;
        renderPanel();
      }
      return;
    }

    if (act === 'toggle-switch') {
      const field = btn.getAttribute('data-field');
      if (!field) return;
      const curChecked = btn.getAttribute('aria-checked') === 'true';
      const nextVal = !curChecked;
      // 原地翻转属性：0 DOM 重建，直接触发 .ps-sw-track::after translateX(14px) 阻尼过渡动画
      btn.setAttribute('aria-checked', nextVal ? 'true' : 'false');
      cfg[field] = nextVal;
      syncPanelFooter();
      void savePatch({ [field]: nextVal }, '', { inPlace: true });
      return;
    }

    if (act === 'pick-preset') {
      const nextId = btn.getAttribute('data-preset');
      if (!nextId || nextId === cfg.presetId) return;
      const touchesCustomForm = nextId === 'custom' || cfg.presetId === 'custom';
      if (!touchesCustomForm) {
        for (const row of panel.querySelectorAll('.ps-item[data-preset]')) {
          const isTarget = row.getAttribute('data-preset') === nextId;
          row.setAttribute('data-active', isTarget ? '1' : '0');
          const right = row.querySelector('.ps-item-right');
          const oldSvg = right?.querySelector('svg');
          if (!isTarget && oldSvg) oldSvg.remove();
          if (isTarget && right && !oldSvg) right.appendChild(createIconSvg('check', 13));
        }
        cfg.presetId = nextId;
        void savePatch({ presetId: nextId }, '', { inPlace: true });
      } else {
        void savePatch({ presetId: nextId });
      }
      return;
    }

    if (act === 'save-custom-prompt') {
      const ta = panel.querySelector('[data-role="custom-prompt-ta"]');
      if (ta) void savePatch({ presetId: 'custom', customPrompt: ta.value }, '自定义规则已保存');
      return;
    }

    if (act === 'view-provider') {
      const pid = btn.getAttribute('data-provider-tab');
      if (!pid) return;
      state.providerFormMode = '';
      state.confirmingDeleteId = '';
      state.viewingProviderId = pid;
      if (!state.benchReqId) state.panelStatus = { text: '', isErr: false };
      renderPanel();
      return;
    }

    if (act === 'toggle-add-provider') {
      state.providerFormMode = state.providerFormMode === 'add' ? '' : 'add';
      state.confirmingDeleteId = '';
      state.panelStatus = { text: '', isErr: false };
      renderPanel();
      return;
    }

    if (act === 'edit-provider') {
      state.providerFormMode = state.providerFormMode === 'edit' ? '' : 'edit';
      state.confirmingDeleteId = '';
      state.panelStatus = { text: '', isErr: false };
      renderPanel();
      return;
    }

    if (act === 'cancel-provider-form') {
      state.providerFormMode = '';
      state.confirmingDeleteId = '';
      renderPanel();
      return;
    }

    if (act === 'submit-provider-form') {
      submitProviderForm();
      return;
    }

    if (act === 'delete-provider') {
      const editingProv = getActiveViewingProvider(cfg);
      if (!editingProv || editingProv.isBuiltin || editingProv.id === 'google-ai-studio') return;
      if (state.confirmingDeleteId !== editingProv.id) {
        state.confirmingDeleteId = editingProv.id;
        renderPanel();
        return;
      }
      state.providerFormMode = '';
      state.confirmingDeleteId = '';
      void savePatch({ deleteProviderId: editingProv.id }, `已删除渠道 ${editingProv.name}`);
      return;
    }

    if (act === 'pick-model') {
      const m = btn.getAttribute('data-model-id');
      const viewProv = getActiveViewingProvider(cfg);
      if (!m || !viewProv) return;
      const b = state.benchResults[benchKey(viewProv.id, m)];
      const warnPaid = b?.code === 'quota_locked' || (!b && KNOWN_PAID_TIER_RE.test(m));
      const msg = warnPaid ? `已切换为 ${m}（需确保配额或赠金可用）` : `已切换为 ${m}`;

      // 原地更新激活模型行：0 节点销毁重建、列表滚动位置 0 跳动
      cfg.activeProviderId = viewProv.id;
      cfg.modelOverride = m;
      cfg.effectiveModel = m;
      for (const row of panel.querySelectorAll('.ps-model-list .ps-item')) {
        const mid = row.getAttribute('data-model-id') || '';
        const isActive = mid === m;
        row.setAttribute('data-active', isActive ? '1' : '0');
        applyRowRightContent(row, viewProv.id, mid, isActive);
      }
      const customIn = panel.querySelector('[data-role="custom-model-in"]');
      const applyBtn = panel.querySelector('[data-role="apply-custom-model"]');
      if (customIn) customIn.value = '';
      if (applyBtn) applyBtn.hidden = true;
      state.panelStatus = { text: msg, isErr: false };
      syncPanelFooter();
      updatePanelStatusDom();
      void savePatch({ activeProviderId: viewProv.id, modelOverride: m }, msg, { inPlace: true });
      return;
    }

    if (act === 'apply-custom-model') {
      const customIn = panel.querySelector('[data-role="custom-model-in"]');
      const viewProv = getActiveViewingProvider(cfg);
      const val = String(customIn?.value || '').trim();
      if (val && viewProv) {
        void savePatch({ activeProviderId: viewProv.id, modelOverride: val }, `已切换为 ${val}`);
      }
      return;
    }

    if (act === 'bench-all') {
      const customIn = panel.querySelector('[data-role="custom-model-in"]');
      const viewProv = getActiveViewingProvider(cfg);
      void runBenchAll(cfg, viewProv, customIn?.value || '');
      return;
    }

    if (act === 'sync-models') {
      const viewProv = getActiveViewingProvider(cfg);
      if (!viewProv) return;
      btn.disabled = true;
      btn.setAttribute('data-loading', '1');
      const r = await rpcCall('fetch-models', { providerId: viewProv.id }, 20000);
      btn.disabled = false;
      btn.removeAttribute('data-loading');
      if (r?.ok && r.config) state.config = r.config;
      state.panelStatus = r?.ok
        ? { text: `已同步 ${r.models?.length || 0} 个可用模型`, isErr: false }
        : { text: r?.error || '同步失败', isErr: true };
      if (!isUserTypingInPanel()) renderPanel();
      else updatePanelStatusDom();
      return;
    }

    if (act === 'switch-fastest') {
      const target = state.fastestBench;
      if (!target) return;
      state.fastestBench = null;
      void savePatch(
        { activeProviderId: target.providerId, modelOverride: target.model },
        `已切换为最快模型 ${target.model}`
      );
    }
  });

  panel.addEventListener('input', (ev) => {
    const t = ev.target;
    const cfg = state.config;
    if (!t || !cfg) return;
    if (t.getAttribute?.('data-role') === 'custom-model-in') {
      const applyBtn = panel.querySelector('[data-role="apply-custom-model"]');
      const viewProv = getActiveViewingProvider(cfg);
      const val = String(t.value || '').trim();
      if (applyBtn) {
        applyBtn.hidden = !val || Boolean(viewProv && cfg.activeProviderId === viewProv.id && val === cfg.effectiveModel);
      }
    }
  });

  panel.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t?.getAttribute?.('data-field') === 'prov-proto') {
      const inUrl = panel.querySelector('[data-field="prov-url"]');
      if (inUrl) {
        inUrl.placeholder = t.value === 'openai-compat'
          ? '必填，如 https://api.openai.com/v1'
          : '选填，留空使用官方默认接口地址';
      }
    }
  });

  panel.addEventListener('keydown', (ev) => {
    const t = ev.target;
    if (!t) return;
    if (t.classList?.contains('ps-seg-btn') && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
      ev.preventDefault();
      switchTab(state.panelTab === 'style' ? 'model' : 'style', true);
      return;
    }
    if (ev.key === 'Enter' && t.tagName === 'INPUT') {
      if (t.getAttribute('data-role') === 'custom-model-in') {
        ev.preventDefault();
        const viewProv = getActiveViewingProvider(state.config);
        const val = String(t.value || '').trim();
        if (val && viewProv) void savePatch({ activeProviderId: viewProv.id, modelOverride: val }, `已切换为 ${val}`);
      } else if (t.closest('[data-role="provider-form"]')) {
        ev.preventDefault();
        submitProviderForm();
      }
    }
  });

  // ==================== 作用域收敛事件与零回流观测体系 ====================
  sparkBtn.addEventListener('mouseenter', () => {
    state.hoveringBtn = true;
    renderFloatTip();
  });
  sparkBtn.addEventListener('mouseleave', () => {
    state.hoveringBtn = false;
    renderFloatTip();
  });

  floatTip.addEventListener('click', (ev) => {
    if (state.notice?.openModelOnClick) {
      ev.preventDefault();
      ev.stopPropagation();
      clearNotice();
      renderFloatTip();
      openPanel('model');
    }
  });

  const keepEditorFocusOnBtnDown = (ev) => {
    // 阻止按下双星按钮时抢走当前输入框焦点，避免打开侧边栏时因失焦瞬移到侧边栏且丢失点击
    ev.preventDefault();
  };
  sparkBtn.addEventListener('pointerdown', keepEditorFocusOnBtnDown);
  sparkBtn.addEventListener('mousedown', keepEditorFocusOnBtnDown);

  sparkBtn.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    void triggerEnhance();
  });

  sparkBtn.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (state.panelOpen) closePanel();
    else openPanel();
  });

  function isFocusInsideComposerOrPanel(ev) {
    const path = isFn(ev?.composedPath) ? ev.composedPath() : [];
    if (path.includes(host) || ev?.target === host) return true;
    const ae = document.activeElement;
    return Boolean(ae && state.composer?.box?.contains(ae));
  }

  function hasActiveIdeOverlayPopup() {
    return Boolean(
      document.querySelector(
        '.quick-input-widget:not([style*="display: none"]), .suggest-widget.visible, .monaco-menu-container, [role="listbox"][data-state="open"]'
      )
    );
  }

  const onKeyDown = (ev) => {
    if (state.destroyed || state.dormant || !ev || ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === 'Escape') {
      if (state.panelOpen) {
        ev.preventDefault();
        ev.stopPropagation();
        closePanel();
      } else if (state.runningReqId && isFocusInsideComposerOrPanel(ev) && !hasActiveIdeOverlayPopup()) {
        ev.preventDefault();
        void triggerEnhance();
      }
      return;
    }
    if (
      ev.altKey && ev.shiftKey && !ev.ctrlKey && !ev.metaKey &&
      String(ev.key || '').toLowerCase() === 'e'
    ) {
      if (state.config?.shortcutEnabled === false) return;
      if (!isFocusInsideComposerOrPanel(ev) || hasActiveIdeOverlayPopup()) return;
      ev.preventDefault();
      void triggerEnhance({ force: true });
    }
  };

  function isEventInsideOwnUi(ev) {
    if (!ev) return false;
    const path = isFn(ev.composedPath) ? ev.composedPath() : [];
    return ev.target === host || path.includes(host) || path.includes(panel) || path.includes(sparkBtn);
  }

  const onPointerDown = (ev) => {
    if (!state.panelOpen) return;
    if (!isEventInsideOwnUi(ev)) closePanel();
  };

  let rafPending = false;
  let rafForceFull = false;
  const scheduleSync = (forceFull = false) => {
    if (forceFull === true) rafForceFull = true;
    if (rafPending || state.destroyed || state.dormant) return;
    rafPending = true;
    requestAnimationFrame(() => {
      const full = rafForceFull;
      rafPending = false;
      rafForceFull = false;
      syncPosition(full);
    });
  };

  const onPointerUp = (ev) => {
    // 点击自身双星按钮或设置面板时不强制重扫，避免多输入框场景瞬移
    if (isEventInsideOwnUi(ev)) return;
    // 用户点击打开/关闭弹窗或切换会话后，下一帧强制重校验焦点与遮挡态
    scheduleSync(true);
  };

  const onFocusIn = (ev) => {
    if (isEventInsideOwnUi(ev)) return;
    scheduleSync(true);
  };

  const onResize = () => {
    scheduleSync(false);
  };

  // 无关容器（Monaco 代码区、聊天消息历史流、面板内部列表）滚动 0 开销早退
  const onScrollScoped = (ev) => {
    if (state.destroyed || state.dormant) return;
    const t = ev?.target;
    if (t && t !== document && t !== document.documentElement && t !== document.body) {
      const box = state.composer?.box;
      if (!box || !t.contains?.(box)) return;
    }
    scheduleSync(false);
  };

  // 局部 input 监听：仅读 textContent 零回流判空，Monaco 代码编辑器打字 0 几何读取
  const onInputScoped = (ev) => {
    if (state.destroyed || state.dormant) return;
    if (state.runningOrigin?.ed && (ev.target === state.runningOrigin.ed || state.runningOrigin.ed.contains?.(ev.target))) {
      if (ev.isTrusted !== false) state.runningOrigin.editedByUser = true;
    }
    const ed = state.composer?.ed;
    if (!ed || (ev.target !== ed && !ed.contains?.(ev.target))) return;
    state.hasDraft = hasEditorDraft(ed);
    sparkBtn.setAttribute('data-has-draft', state.hasDraft ? '1' : '0');
    if (state.undo && !hasActiveUndo()) syncButtonVisual();
  };

  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointerup', onPointerUp, { capture: true, passive: true });
  document.addEventListener('input', onInputScoped, true);
  window.addEventListener('focusin', onFocusIn, true);
  window.addEventListener('resize', onResize, { capture: true, passive: true });
  window.addEventListener('scroll', onScrollScoped, { capture: true, passive: true });

  // 仅监听 html 根节点主题属性变化（兼容 document_start 延迟挂载与 SPA 替换 body 自愈）
  const themeMo = new MutationObserver(() => scheduleSync(false));
  let observedThemeRoot = null;

  function ensureHostMounted() {
    if (state.destroyed) return false;
    const rootEl = document.documentElement;
    if (rootEl && observedThemeRoot !== rootEl) {
      T(() => themeMo.disconnect());
      T(() => themeMo.observe(rootEl, {
        attributes: true,
        subtree: false,
        attributeFilter: ['class', 'data-ag-cs-theme', 'data-theme'],
      }));
      observedThemeRoot = rootEl;
    }
    const body = document.body;
    if (!body) return false;
    if (!host.isConnected) {
      T(() => {
        const stale = document.getElementById(HOST_ID);
        if (stale && stale !== host) stale.remove();
      });
      host.setAttribute('data-theme', detectTheme());
      body.appendChild(host);
    }
    return true;
  }

  // 极轻量脱树自愈检查：折叠聊天栏无编辑器时 0 全树重扫
  const COMPOSER_EXIST_SEL = '[contenteditable="true"][data-lexical-editor="true"], [data-testid="agent-input-box"], .surface-composer-card';
  const mountGuardTimer = setInterval(() => {
    if (state.destroyed || state.dormant || document.hidden) return;
    const wasDisconnected = !host.isConnected;
    if (!ensureHostMounted()) return;
    if (wasDisconnected) {
      scheduleSync(true);
      return;
    }
    const comp = state.composer;
    if (!comp) {
      if (document.querySelector(COMPOSER_EXIST_SEL)) scheduleSync(true);
      return;
    }
    if (!comp.ed?.isConnected || (comp.rightAnchor && !activeSlot?.isConnected)) {
      scheduleSync(true);
    }
  }, 2500);

  // ==================== Windows 强杀自愈兜底：失联休眠守卫（复用业务 RPC 心跳，休眠态零轮询） ====================
  let missedPings = 0;
  function enterDormantMode() {
    if (state.dormant) return;
    state.dormant = true;
    closePanel();
    clearNotice();
    anchor.hidden = true;
    removeAllComposerSlots();
    bindComposerResizeTargets(null, null);
  }

  function wakeFromDormantMode() {
    missedPings = 0;
    if (!state.dormant) return;
    state.dormant = false;
    state.lastAnchorLeft = -1;
    state.lastAnchorTop = -1;
    scheduleSync(true);
    void refreshConfig();
  }

  const watchdogTimer = setInterval(async () => {
    if (state.destroyed || state.dormant || document.hidden) return;
    if (Date.now() - lastRpcOkAt < 14000) {
      missedPings = 0;
      return;
    }
    const res = await rpcCall('ping', {}, 1500);
    if (res?.ok) {
      missedPings = 0;
    } else if (++missedPings >= 2) {
      enterDormantMode();
    }
  }, 15000);

  function onBridgeReady() {
    if (state.destroyed) return;
    wakeFromDormantMode();
    if (!state.config) {
      void refreshConfig().then(() => syncButtonVisual());
    }
  }

  const bootTimers = [];
  function scheduleBootProbes() {
    for (const ms of [80, 260, 650, 1300]) {
      bootTimers.push(setTimeout(() => {
        if (state.destroyed || state.dormant || !ensureHostMounted()) return;
        if (!state.composer?.ed?.isConnected || (state.composer.rightAnchor && !activeSlot?.isConnected)) {
          syncPosition(true);
        }
      }, ms));
    }
  }

  function onBootReady() {
    if (state.destroyed) return;
    cleanupLegacyPulseBarGap();
    if (ensureHostMounted()) {
      syncPosition(true);
      if (!state.composer?.ed?.isConnected) scheduleBootProbes();
    }
  }

  function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;

    if (state.runningReqId) {
      void rpcCall('cancel', { requestId: state.runningReqId }, 800);
      state.runningReqId = '';
      state.runningOrigin = null;
    }
    if (state.benchReqId) {
      void rpcCall('cancel', { requestId: state.benchReqId }, 800);
      state.benchReqId = '';
    }
    flushPendingRpc('前端实例已卸载');

    for (const tid of bootTimers) clearTimeout(tid);
    bootTimers.length = 0;
    window.removeEventListener('DOMContentLoaded', onBootReady);
    window.removeEventListener('load', onBootReady);
    clearInterval(mountGuardTimer);
    clearInterval(watchdogTimer);
    clearNotice();
    removeAllComposerSlots();
    cleanupLegacyPulseBarGap();

    ro.disconnect();
    slotMo.disconnect();
    themeMo.disconnect();

    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('pointerup', onPointerUp, true);
    document.removeEventListener('input', onInputScoped, true);
    window.removeEventListener('focusin', onFocusIn, true);
    window.removeEventListener('resize', onResize, true);
    window.removeEventListener('scroll', onScrollScoped, true);

    host.remove();
    try {
      if (G.__agyPromptSpark?.instance === api) delete G.__agyPromptSpark;
    } catch {}
  }

  const api = Object.freeze({
    version: CLIENT_VERSION,
    destroy,
    sync: scheduleSync,
    refreshConfig,
    onBridgeReady,
    triggerEnhance,
    openPanel,
    closePanel,
    getState: () => ({
      version: CLIENT_VERSION,
      dormant: state.dormant,
      mounted: host.isConnected && !anchor.hidden,
      hasSlot: Boolean(activeSlot?.isConnected),
      theme: host.getAttribute('data-theme'),
      running: Boolean(state.runningReqId),
      benching: Boolean(state.benchReqId),
      benchSummary: { total: state.benchTotal, done: state.benchDone, results: state.benchResults },
      fastestBench: state.fastestBench,
      progressPhase: state.progressPhase,
      iconMode: state.renderedIconMode,
      panelOpen: state.panelOpen,
      panelTab: state.panelTab,
      providerFormMode: state.providerFormMode,
      shortcutEnabled: state.config?.shortcutEnabled !== false,
      effectiveModel: state.config?.effectiveModel || '',
      activeProviderId: state.config?.activeProviderId || '',
      presetId: state.config?.presetId || '',
      hasUndo: hasActiveUndo(),
    }),
  });

  G.__agyPromptSpark = Object.freeze({
    version: CLIENT_VERSION,
    resolve: resolveRpc,
    progress: handleProgressPush,
    benchUpdate: handleBenchUpdatePush,
    instance: api,
  });

  if (ensureHostMounted()) {
    syncPosition(true);
    if (!state.composer?.ed?.isConnected) scheduleBootProbes();
  } else {
    window.addEventListener('DOMContentLoaded', onBootReady, { once: true });
    window.addEventListener('load', onBootReady, { once: true });
  }
  // 初始化拉取配置（若页面 Ctrl+R 刷新时 addScriptToEvaluateOnNewDocument 早于 addBinding 到达，自动退避重试）
  void (async () => {
    for (const delay of [0, 150, 500]) {
      if (state.destroyed || state.config) break;
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      if (!state.destroyed && !state.config) await refreshConfig();
    }
    if (!state.destroyed) syncButtonVisual();
  })();
})(typeof globalThis !== 'undefined' ? globalThis : window);
