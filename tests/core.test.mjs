// Prompt Spark v2.3.0 — 零依赖核心架构与安全边界回归测试套件 (node --test)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { cleanEnhancedOutput, resolveModelTuning } from '../prompts.mjs';
import {
  buildRequestSpec,
  classifyErrorDetail,
  curateProviderModels,
  normBaseUrl,
  parseJsonBodySafely,
  readSseStream,
  redactSecrets,
} from '../llm-client.mjs';
import {
  applyConfigPatchAsync,
  buildDisplayModels,
  getPublicConfig,
  loadConfig,
  saveConfig,
} from '../config-store.mjs';
import { acquireDaemonPipeLock } from '../instance-lock.mjs';
import {
  abortInflightForTarget,
  isEligibleTarget,
  isTrustedMainFrameContext,
  normalizeTargetRecord,
  parsePortFileContent,
} from '../daemon.mjs';

test('F-10: resolveModelTuning 与 buildRequestSpec 全世代 Gemini 思考预算零断层', () => {
  const liteLatest = resolveModelTuning('gemini-flash-lite-latest', 'gemini');
  assert.equal(liteLatest.tier, 'gemini-lite');
  assert.equal(liteLatest.geminiThinkingBudget, 256);

  const liteSpec = buildRequestSpec({
    provider: { protocol: 'gemini', baseUrl: '', apiKey: 'AIzaSyTestKey1234567890abcdef' },
    model: 'gemini-flash-lite-latest',
    systemPrompt: 'sys',
    userMessage: 'msg',
    temperature: 0.4,
    tuning: liteLatest,
    stream: true,
  });
  assert.deepEqual(liteSpec.body.generationConfig.thinkingConfig, { thinkingBudget: 256 });

  const flash4 = resolveModelTuning('gemini-4-flash', 'gemini');
  assert.equal(flash4.tier, 'gemini-flash');
  assert.equal(flash4.geminiThinkingBudget, 512);

  const hydrogen = resolveModelTuning('gemini-4-hydrogen', 'gemini');
  assert.equal(hydrogen.geminiThinkingBudget, 0);

  const flagship = resolveModelTuning('gemini-pro-latest', 'gemini');
  assert.equal(flagship.tier, 'gemini-flagship');
  assert.equal(flagship.geminiThinkingBudget, 1024);

  const gemma = resolveModelTuning('gemma-4-27b-it', 'gemini');
  assert.equal(gemma.tier, 'gemma');
  assert.equal(gemma.geminiThinkingBudget, undefined);
  const gemmaSpec = buildRequestSpec({
    provider: { protocol: 'gemini', baseUrl: '', apiKey: '' },
    model: 'gemma-4-27b-it',
    systemPrompt: '',
    userMessage: 'hi',
    temperature: 0.3,
    tuning: gemma,
    stream: false,
  });
  assert.equal(gemmaSpec.body.generationConfig.thinkingConfig, undefined);
});

test('cleanEnhancedOutput: 剥离完整/残片 <think>、引导语与外层引号并保留代码反引号', () => {
  const raw1 = '<think>分析用户需求...</think>\n好的，为您优化后的提示词：\n"请检查 `src/main.ts` 并运行 `npm test`。"';
  assert.equal(cleanEnhancedOutput(raw1), '请检查 `src/main.ts` 并运行 `npm test`。');

  const raw2 = '这是一段没有开标签的前置思考残片</think>\n请重构登录表单校验逻辑。';
  assert.equal(cleanEnhancedOutput(raw2), '请重构登录表单校验逻辑。');
});

test('F-02: redactSecrets 密钥脱敏与 normBaseUrl 协议白名单校验', () => {
  const leak = 'key=AIzaSyD1234567890abcdefghijklmnop Bearer sk-proj-1234567890abcdef token=AQ.Ab8RN6xyz1234567890abcdefgh custom=myPrivateKey888';
  const safe = redactSecrets(leak, ['myPrivateKey888']);
  assert.ok(!safe.includes('1234567890abcdef'));
  assert.ok(!safe.includes('myPrivateKey888'));
  assert.ok(safe.includes('****'));

  assert.throws(() => normBaseUrl('file:///C:/Windows/win.ini', 'openai-compat'), /http/);
  assert.throws(() => normBaseUrl('javascript:alert(1)', 'openai-compat'), /http/);
  assert.equal(normBaseUrl('localhost:11434/v1/', 'openai-compat'), 'http://localhost:11434/v1');
  assert.equal(normBaseUrl('api.example.com/v1/', 'openai-compat'), 'https://api.example.com/v1');
});

test('F-11: parseJsonBodySafely 与 readSseStream 正确识别 HTML 网关页、200 软错误并释放 Reader', async () => {
  assert.throws(
    () => parseJsonBodySafely('openai-compat', '<!DOCTYPE html><html><body>502 Bad Gateway</body></html>'),
    (err) => err?.isGatewayHtml === true
  );

  assert.throws(
    () => parseJsonBodySafely('openai-compat', JSON.stringify({ error: { message: 'You exceeded your current quota', code: 429 } })),
    (err) => {
      const cls = classifyErrorDetail(err.softStatus, err.message);
      return err?.isUpstreamSoftError === true && cls.code === 'quota_locked' && cls.retryable === false;
    }
  );

  let readerCancelled = false;
  const encoder = new TextEncoder();
  const chunks = [
    'data: {"choices":[{"delta":{"reasoning_content":"先思考"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"请优化"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"这段代码"}}]}', // 无尾部换行，验证 tail flush
  ];
  let idx = 0;
  const mockRes = {
    body: {
      getReader() {
        return {
          async read() {
            if (idx >= chunks.length) return { done: true, value: undefined };
            return { done: false, value: encoder.encode(chunks[idx++]) };
          },
          async cancel() {
            readerCancelled = true;
          },
        };
      },
    },
  };

  const phases = [];
  const text = await readSseStream(mockRes, 'openai-compat', {
    onProgress: (p) => phases.push(p.phase),
  });
  assert.equal(text, '请优化这段代码');
  assert.deepEqual(phases, ['thinking', 'writing', 'writing']);
  assert.equal(readerCancelled, true);
});

test('F-01 & F-06 & F-19: 串行配置事务并发零丢写、内置渠道防删、第 8+ 位激活模型钉选与 NTFS ACL 硬化', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-spark-test-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  try {
    saveConfig({
      activeProviderId: 'google-ai-studio',
      providers: [
        {
          id: 'google-ai-studio',
          name: 'Google AI Studio',
          protocol: 'gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
          apiKey: 'AIzaSyDummySecretForAclTest123456',
          defaultModel: 'gemini-3.5-flash-lite',
          models: [
            'gemini-3.5-flash-lite',
            'gemini-3-flash-preview',
            'gemini-3.1-flash-lite',
            'gemini-flash-lite-latest',
            'gemini-4-hydrogen',
            'gemini-4-neon',
            'gemini-4-carbon',
            'gemini-3.1-pro-preview',
            'gemini-2.5-flash-tts',
          ],
        },
        {
          id: 'temp-custom',
          name: 'Temp Custom',
          protocol: 'openai-compat',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-test-1234567890abcdef',
          defaultModel: 'gpt-4.1-mini',
          models: ['gpt-4.1-mini'],
        },
      ],
    }, cfgPath);

    // 1) 验证并发事务不互相覆盖
    await Promise.all([
      applyConfigPatchAsync({ presetId: 'coding' }, cfgPath),
      applyConfigPatchAsync({ shortcutEnabled: false }, cfgPath),
      applyConfigPatchAsync({ modelOverride: 'gemini-3.1-pro-preview' }, cfgPath),
      applyConfigPatchAsync({ deleteProviderId: 'google-ai-studio' }, cfgPath), // 内置渠道不可被删除
      applyConfigPatchAsync({ deleteProviderId: 'temp-custom' }, cfgPath), // 自定义渠道可删除
    ]);

    const finalCfg = loadConfig(cfgPath);
    assert.equal(finalCfg.presetId, 'coding');
    assert.equal(finalCfg.shortcutEnabled, false);
    assert.equal(finalCfg.modelOverride, 'gemini-3.1-pro-preview');
    assert.equal(finalCfg.providers.length, 1);
    assert.equal(finalCfg.providers[0].id, 'google-ai-studio');

    // 2) 验证排第 8 位的激活模型被自动钉入 7 项 displayModels，且 TTS 模型被过滤
    const pub = getPublicConfig(finalCfg);
    const disp = pub.providers[0].displayModels;
    assert.equal(disp.length, 7);
    assert.ok(disp.includes('gemini-3.1-pro-preview'));
    assert.ok(!curateProviderModels(pub.providers[0].models).includes('gemini-2.5-flash-tts'));

    // 3) Windows NTFS ACL 继承剥离验证
    if (process.platform === 'win32') {
      const aclOut = execFileSync('icacls.exe', [cfgPath], { encoding: 'utf8', windowsHide: true });
      assert.ok(!aclOut.includes('CodexSandboxUsers'), `ACL should not expose to CodexSandboxUsers: ${aclOut}`);
      assert.ok(!aclOut.includes('(I)'), `ACL should strip parent inheritance: ${aclOut}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('F-04: acquireDaemonPipeLock 单实例互斥与 REPLACE 优雅交接', async () => {
  const scopeKey = `test-scope-${crypto.randomBytes(6).toString('hex')}`;
  let replaceTriggered = false;
  const lock1 = await acquireDaemonPipeLock({
    scopeKey,
    replace: false,
    onReplaceRequested: () => {
      replaceTriggered = true;
      void lock1.close();
    },
  });
  assert.ok(lock1, 'First instance should acquire pipe lock');

  try {
    const duplicate = await acquireDaemonPipeLock({ scopeKey, replace: false });
    assert.equal(duplicate, null, 'Second non-replace instance should yield null');

    const lock2 = await acquireDaemonPipeLock({ scopeKey, replace: true });
    assert.ok(lock2, 'Replace instance should take over pipe lock');
    assert.equal(replaceTriggered, true);
    await lock2.close();
  } finally {
    await lock1.close().catch(() => {});
  }
});

test('F-02 & F-05 & F-18: 主 Frame 执行上下文鉴权、Target 过滤与级联任务中止', () => {
  const entry = {
    mainFrameId: 'MAIN_FRAME_1',
    contexts: new Map([
      [1, { frameId: 'MAIN_FRAME_1', isDefault: true }],
      [2, { frameId: 'MAIN_FRAME_1', isDefault: false }], // 扩展隔离世界
      [3, { frameId: 'SUB_IFRAME_9', isDefault: true }],  // 子 iframe
    ]),
  };
  assert.equal(isTrustedMainFrameContext(entry, 1), true);
  assert.equal(isTrustedMainFrameContext(entry, 2), false);
  assert.equal(isTrustedMainFrameContext(entry, 3), false);
  assert.equal(isTrustedMainFrameContext(entry, 999), false);

  const parsedPort = parsePortFileContent('8610\n/devtools/browser/abc-123\n');
  assert.deepEqual(parsedPort, {
    port: 8610,
    wsPath: '/devtools/browser/abc-123',
    browserWsUrl: 'ws://127.0.0.1:8610/devtools/browser/abc-123',
  });

  const wbTarget = normalizeTargetRecord({ targetId: 't1', type: 'page', title: 'Antigravity', url: 'vscode-file://vscode-app/workbench.html' }, 8610);
  const viewerTarget = normalizeTargetRecord({ targetId: 't2', type: 'page', title: 'Antigravity', url: 'http://127.0.0.1:4321/viewer/index.html' }, 8610);
  const devtoolsTarget = normalizeTargetRecord({ targetId: 't3', type: 'page', title: 'DevTools', url: 'devtools://devtools/bundled/inspector.html' }, 8610);
  assert.equal(isEligibleTarget(wbTarget), true);
  assert.equal(isEligibleTarget(viewerTarget), false);
  assert.equal(isEligibleTarget(devtoolsTarget), false);

  const c1 = new AbortController();
  const c2 = new AbortController();
  const map = new Map([
    ['r1', { ctl: c1, targetId: 'winA' }],
    ['r2', { ctl: c2, targetId: 'winB' }],
  ]);
  const abortedCount = abortInflightForTarget('winA', 'cdp_closed', map);
  assert.equal(abortedCount, 1);
  assert.equal(c1.signal.aborted, true);
  assert.equal(c2.signal.aborted, false);
  assert.equal(map.has('r1'), false);
  assert.equal(map.has('r2'), true);
});

test('v2.3.1 & v2.4.0 Compact Compositor & Heap Discipline: 零强制回流、零离屏模糊、根委托过渡与紧凑 V8 堆', () => {
  const rootDir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const clientSrc = fs.readFileSync(path.join(rootDir, 'client.js'), 'utf8');
  assert.ok(clientSrc.includes("CLIENT_VERSION = '3.3.1'"));
  assert.ok(!clientSrc.includes('ps-btn-wrap'), 'Redundant .ps-btn-wrap wrapper should be removed');
  assert.ok(!clientSrc.includes('ps-status-anchor'), 'Redundant .ps-status-anchor node should be removed');
  assert.ok(!clientSrc.includes('offsetHeight'), 'Should eliminate synchronous offsetHeight forced reflow');
  assert.ok(!clientSrc.includes('offsetWidth'), 'Should eliminate synchronous offsetWidth forced reflow');
  assert.ok(!clientSrc.includes('backdrop-filter'), 'Should eliminate offscreen backdrop-filter GPU pass');
  assert.ok(!clientSrc.includes('transition: all'), 'Should eliminate broad transition: all');
  const hostCssBlock = clientSrc.match(/:host\s*\{([^}]*)\}/)?.[1] || '';
  assert.ok(hostCssBlock.includes('contain: size style'), '0x0 :host must use size/style containment without layout/paint so fixed children stay viewport-anchored');
  assert.ok(!/contain:[^;]*(?:layout|paint)/.test(hostCssBlock), '0x0 :host must never trap position:fixed containing block');
  assert.ok(clientSrc.includes('contain: layout paint style'), 'Panel should isolate layout/paint/style');
  assert.ok(clientSrc.includes('cloneCachedSvg'), 'SVG icons should clone cached prototype nodes');
  assert.ok(clientSrc.includes("panel.addEventListener('click'"), 'Panel should use root event delegation');
  assert.ok(clientSrc.includes('panel.replaceChildren()'), 'closePanel should release panel child DOM nodes');
  assert.ok(clientSrc.includes('onScrollScoped'), 'Scroll listener should short-circuit unrelated containers');

  const sidecarCfg = JSON.parse(fs.readFileSync(path.join(rootDir, 'sidecars', 'daemon', 'sidecar.json'), 'utf8'));
  assert.ok(sidecarCfg.args.includes('--max-old-space-size=32'), 'Sidecar should cap V8 old space');
  assert.ok(sidecarCfg.args.includes('--max-semi-space-size=2'), 'Sidecar should cap V8 semi space');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-spark-overwrite-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  try {
    saveConfig({ presetId: 'workbuddy' }, cfgPath);
    saveConfig({ presetId: 'debug' }, cfgPath);
    const leftovers = fs.readdirSync(tmpDir).filter((n) => n.endsWith('.tmp'));
    assert.equal(leftovers.length, 0, 'No .tmp files should remain after atomic overwrite');
    assert.equal(loadConfig(cfgPath).presetId, 'debug');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v2.4.1 Regression: Ctrl+R document_start (document.body === null) 零崩溃引导与 DOMContentLoaded 自动挂载', () => {
  const rootDir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const clientSrc = fs.readFileSync(path.join(rootDir, 'client.js'), 'utf8');

  const winListeners = new Map();
  const docListeners = new Map();
  const makeNode = (tag) => {
    const attrs = new Map();
    const children = [];
    const node = {
      nodeType: 1,
      tagName: String(tag || 'DIV').toUpperCase(),
      id: '',
      className: '',
      hidden: false,
      style: { setProperty() {}, cssText: '' },
      children,
      childNodes: children,
      parentElement: null,
      isConnected: false,
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') this.id = String(v);
      },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(ch) {
        ch.parentElement = this;
        ch.isConnected = this.isConnected;
        children.push(ch);
        return ch;
      },
      append(...list) { for (const x of list) if (typeof x === 'object' && x) this.appendChild(x); },
      replaceChildren(...list) { children.length = 0; this.append(...list); },
      remove() { this.isConnected = false; this.parentElement = null; },
      addEventListener() {},
      removeEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      attachShadow() {
        const sr = makeNode('#shadow-root');
        sr.activeElement = null;
        return sr;
      },
      cloneNode() { return makeNode(this.tagName); },
      getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    };
    return node;
  };

  const fakeDoc = {
    readyState: 'loading',
    hidden: false,
    documentElement: null, // 模拟极端早期 document_start: 连 documentElement 与 body 均未就绪
    body: null,
    activeElement: null,
    createElement: (t) => makeNode(t),
    createElementNS: (_ns, t) => makeNode(t),
    createTextNode: (txt) => ({ nodeType: 3, nodeValue: txt }),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    elementsFromPoint: () => [],
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener() {},
  };

  const fakeWin = {
    document: fakeDoc,
    innerWidth: 1280,
    innerHeight: 900,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', gap: '0px', columnGap: '0px' }),
    requestAnimationFrame: () => 1,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  };
  fakeWin.window = fakeWin;
  fakeWin.top = fakeWin;
  fakeWin.globalThis = fakeWin;

  const runner = new Function(
    'window',
    'document',
    'globalThis',
    'MutationObserver',
    'ResizeObserver',
    'getComputedStyle',
    'requestAnimationFrame',
    clientSrc
  );

  // 1) 在 document.body === null 阶段执行不得抛出任何异常，且全局实例立即就绪
  runner(
    fakeWin,
    fakeDoc,
    fakeWin,
    fakeWin.MutationObserver,
    fakeWin.ResizeObserver,
    fakeWin.getComputedStyle,
    fakeWin.requestAnimationFrame
  );
  assert.equal(fakeWin.__agyPromptSpark?.version, '3.3.1');

  try {
    // 2) 模拟 HTML 解析完成生成 html/body 并派发 DOMContentLoaded
    fakeDoc.documentElement = makeNode('html');
    fakeDoc.documentElement.isConnected = true;
    fakeDoc.body = makeNode('body');
    fakeDoc.body.isConnected = true;
    fakeDoc.readyState = 'interactive';

    for (const fn of winListeners.get('DOMContentLoaded') || []) fn();

    assert.equal(fakeDoc.body.children.length, 1, 'Host element must auto-mount onto document.body on DOMContentLoaded');
    assert.equal(fakeDoc.body.children[0].id, 'agy-prompt-spark-overlay-host');
  } finally {
    fakeWin.__agyPromptSpark?.instance?.destroy?.();
  }
});
