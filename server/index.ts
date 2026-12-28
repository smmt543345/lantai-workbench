import type { Server } from 'node:http';
import { createWorkbenchApp } from './app.ts';

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main() {
  const port = Number(argValue('--port') || process.env.PORT || 3780);
  const host = argValue('--host') || process.env.HOST || '127.0.0.1';
  const dataDir = argValue('--data-dir') || process.env.HW_DATA_DIR;
  const ctx = await createWorkbenchApp({ dataDir });

  const server: Server = await new Promise((resolve, reject) => {
    const s = ctx.app.listen(port, host, () => resolve(s));
    s.on('error', reject);
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  console.log(`兰台 Host 已启动：http://${host}:${actualPort}`);
  console.log(`数据目录：${ctx.dataDir}`);

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    server.close();
    try { await ctx.close(); } catch (e) { console.error(e); }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  setTimeout(() => {
    if (closing) process.exit(0);
  }, 5000).unref();
}

main().catch((err) => {
  console.error('启动失败：', err);
  process.exit(1);
});
