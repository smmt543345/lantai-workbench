import { createWorkbenchApp } from '../server/app.ts';

async function main() {
  const ctx = await createWorkbenchApp({});
  const server = ctx.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  try {
    const existing = await fetch(`http://127.0.0.1:${port}/api/projects`).then((r) => r.json()) as Array<{ name: string; id: string }>;
    const found = existing.find((p) => p.name === '教学演示：赋役争论（虚构语料）');
    if (found) {
      console.log(`演示项目已存在：${found.name}（${found.id}），打开工作台即可选择。`);
      return;
    }
    const created = await fetch(`http://127.0.0.1:${port}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '教学演示：赋役争论（虚构语料）', description: '用于演示版本、摘录锚点、来源依赖、反证与论点修正的虚构史料项目', template: 'demo' }),
    });
    if (!created.ok) throw new Error(await created.text());
    const project = await created.json() as { id: string; name: string };
    console.log(`已创建演示项目：${project.name}（${project.id}），数据在 ${ctx.dataDir}`);
  } finally {
    server.close();
    await ctx.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
