// Prompt Spark — 内核级单实例命名管道锁（崩溃由 OS 自动释放，0 PID 复用误杀，支持优雅热交接）
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export function computePipeEndpoint(scopeKey, customTag = 'agy-prompt-spark-daemon') {
  const hash = crypto.createHash('sha256').update(String(scopeKey || '').toLowerCase()).digest('hex').slice(0, 16);
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\${customTag}-${hash}`;
  }
  return path.join(os.tmpdir(), `${customTag}-${hash}.sock`);
}

function probeExistingEndpoint(pipePath, message = 'PING', timeoutMs = 1200) {
  return new Promise((resolve) => {
    let settled = false;
    let reply = '';
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      resolve({ ok, reply: reply.trim() });
    };
    const sock = net.connect(pipePath);
    sock.setEncoding('utf8');
    sock.setTimeout(timeoutMs, () => {
      try { sock.destroy(); } catch {}
      finish(false);
    });
    sock.once('connect', () => {
      try { sock.end(`${message}\n`); } catch { finish(false); }
    });
    sock.on('data', (chunk) => { reply += chunk; });
    sock.once('end', () => finish(true));
    sock.once('close', () => finish(reply.length > 0));
    sock.once('error', () => finish(false));
  });
}

export async function acquireDaemonPipeLock({
  scopeKey,
  replace = false,
  onReplaceRequested,
} = {}) {
  const pipePath = computePipeEndpoint(scopeKey);
  const instanceToken = crypto.randomBytes(8).toString('hex');

  const listenOnce = () => new Promise((resolve, reject) => {
    const server = net.createServer((sock) => {
      sock.setEncoding('utf8');
      let buf = '';
      sock.on('data', (chunk) => {
        buf += chunk;
        if (buf.length > 256 || buf.includes('\n')) {
          const cmd = buf.trim();
          buf = '';
          if (cmd === 'REPLACE') {
            try { sock.end(`REPLACING:${process.pid}\n`); } catch {}
            onReplaceRequested?.();
          } else {
            try { sock.end(`ALIVE:${process.pid}:${instanceToken}\n`); } catch {}
          }
        }
      });
      sock.on('error', () => {});
    });
    server.once('error', reject);
    server.listen(pipePath, () => {
      server.removeListener('error', reject);
      resolve({
        pipePath,
        instanceToken,
        server,
        async close() {
          await new Promise((r) => {
            try { server.close(() => r()); } catch { r(); }
          });
          if (process.platform !== 'win32') {
            try { fs.unlinkSync(pipePath); } catch {}
          }
        },
      });
    });
  });

  try {
    return await listenOnce();
  } catch (err) {
    if (err?.code !== 'EADDRINUSE') throw err;

    // 非 Windows 平台清理崩溃遗留的陈旧 Unix Domain Socket 文件
    if (process.platform !== 'win32') {
      const probe = await probeExistingEndpoint(pipePath, 'PING', 600);
      if (!probe.ok) {
        try { fs.unlinkSync(pipePath); } catch {}
        return await listenOnce();
      }
    }

    if (!replace) {
      return null; // 已有健康守护进程在线，当前实例静默让出
    }

    // 请求旧实例保留前端 UI 并优雅让出管道锁
    await probeExistingEndpoint(pipePath, 'REPLACE', 1600);
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 80));
      try {
        return await listenOnce();
      } catch (retryErr) {
        if (retryErr?.code !== 'EADDRINUSE') throw retryErr;
      }
    }
    throw new Error(`Timed out waiting for previous daemon to release pipe lock (${pipePath})`);
  }
}
