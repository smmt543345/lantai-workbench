import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';

spawnSync(process.execPath, ['scripts/prepare-assets.mjs'], { stdio: 'inherit' });

const children = [];
function launch(label, args, envExtra = {}) {
  const child = spawn(process.execPath, args, {
    cwd: process.cwd(),
    env: { ...process.env, ...envExtra },
    stdio: ['inherit', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => process.stdout.write(`[${label}] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[${label}] ${d}`));
  child.on('exit', (code) => {
    console.log(`[${label}] exited (${code})`);
    if (code && code !== 0) shutdown(code);
  });
  children.push(child);
  return child;
}

let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const c of children) {
    try { c.kill('SIGTERM'); } catch { /* ignore */ }
  }
  setTimeout(() => process.exit(code), 800).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

const tsxCli = path.resolve('node_modules/tsx/dist/cli.mjs');
const viteCli = path.resolve('node_modules/vite/bin/vite.js');

launch('host', [tsxCli, 'server/index.ts', '--port', process.env.PORT || '3780']);
launch('web', [viteCli, '--host', '127.0.0.1', '--port', process.env.WEB_PORT || '5173']);

console.log('开发模式启动中：浏览器请打开 http://127.0.0.1:5173 （API Host 在 3780）');
