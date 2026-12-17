// 无窗后台拉起 Prompt Spark 守护进程（0 黑框）
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const daemonPath = path.join(__dirname, 'daemon.mjs');

const child = spawn(
  process.execPath,
  ['--max-old-space-size=32', '--max-semi-space-size=2', '--expose-gc', daemonPath, '--replace'],
  {
    cwd: __dirname,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  }
);
child.unref();
console.log(JSON.stringify({ spawned: true, pid: child.pid }));
