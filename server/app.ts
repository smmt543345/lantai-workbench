import express, { type Request, type Response, type NextFunction } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { ProjectManager } from './db.ts';
import { PluginKernel } from './kernel.ts';
import type { KernelApi } from './kernel-api.ts';
import { createDomainRouter } from './routes/domain.ts';
import { createPluginRouter } from './routes/plugins.ts';
import { createIntegrationRouter, createMcpRouter } from './integrations/routes.ts';

export interface WorkbenchServerOptions {
  dataDir?: string;
  pythonExecutable?: string;
  staticDir?: string;
  builtinPluginsDir?: string;
  sdkDir?: string;
}

export async function createWorkbenchApp(options: WorkbenchServerOptions = {}) {
  const dataDir = path.resolve(options.dataDir || process.env.HW_DATA_DIR || 'data');
  const manager = new ProjectManager(dataDir);
  const kernel: KernelApi = new PluginKernel(manager, {
    pythonExecutable: options.pythonExecutable,
    builtinPluginsDir: options.builtinPluginsDir || process.env.HW_BUILTIN_PLUGINS_DIR,
    sdkDir: options.sdkDir || process.env.HW_SDK_DIR,
  });
  await kernel.init();

  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use(express.json({ limit: '40mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, brand: '兰台', name: 'historia-workbench', version: '0.2.1', node: process.version, localFirst: true });
  });

  app.use(createDomainRouter({ manager, kernel }));
  app.use('/api', createPluginRouter({ manager, kernel }));
  app.use('/api', createIntegrationRouter({ manager, kernel }));
  app.use('/mcp', createMcpRouter({ manager, kernel }));

  app.use('/api', (_req, res) => res.status(404).json({ error: '接口不存在' }));

  const distDir = path.resolve(options.staticDir || process.env.HW_STATIC_DIR || 'dist/client');
  if (fs.existsSync(path.join(distDir, 'index.html'))) {
    app.use(express.static(distDir, { maxAge: '1h', index: false }));
    app.get('/{*splat}', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/mcp' || req.path.startsWith('/mcp/')) return next();
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.type('html').send('<h1>兰台 Host 已启动</h1><p>前端尚未构建：请运行 <code>npm run dev</code> 开发模式，或先运行 <code>npm run build</code> 后执行 <code>npm start</code>。</p>');
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const e = err as { status?: number; statusCode?: number; message?: string; type?: string };
    let status = Number(e?.status || e?.statusCode || 500);
    if (!status || status < 400 || status > 599) status = 500;
    if (e?.type === 'entity.parse.failed') status = 400;
    const message = e?.message || '服务器内部错误';
    if (status >= 500) console.error('[host error]', message);
    if (!res.headersSent) res.status(status).json({ error: message, status });
  });

  const close = async () => {
    await kernel.shutdown();
    manager.close();
  };

  return { app, manager, kernel, dataDir, close };
}
