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
