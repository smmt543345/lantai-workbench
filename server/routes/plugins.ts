import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import multer from 'multer';
import type { ProjectManager } from '../db.ts';
import type { KernelApi } from '../kernel-api.ts';

export interface PluginRouterDeps {
  manager: ProjectManager;
  kernel: KernelApi;
}

type AsyncHandler = (req: Request, res: Response, next: NextFunction) => Promise<unknown>;

function wrap(fn: AsyncHandler): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function bothPaths(p: string): string[] {
  return [p, `/api${p}`];
}

export function createPluginRouter({ manager: _manager, kernel }: PluginRouterDeps): express.Router {
  const router = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 100 * 1024 * 1024 },
  });
  const uploadMiddleware = upload.fields([
    { name: 'package', maxCount: 1 },
    { name: 'file', maxCount: 1 },
  ]);
  const packageUpload: RequestHandler = (req, res, next) => {
    uploadMiddleware(req, res, (err?: unknown) => {
      if (err) {
        const e = err as Error & { status?: number };
        e.status = e.status ?? 400;
        next(e);
        return;
      }
      next();
    });
  };

  router.get(bothPaths('/plugins'), wrap(async (_req, res) => {
    res.json(await kernel.listPlugins());
  }));

  router.get(bothPaths('/plugins/contributions'), wrap(async (req, res) => {
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
    res.json(await kernel.getContributions(projectId));
  }));

  router.post(bothPaths('/plugins/install'), packageUpload, wrap(async (req, res) => {
    const files = (req.files as Record<string, Express.Multer.File[]> | undefined) ?? {};
    const uploaded = files.package?.[0] ?? files.file?.[0];
    if (uploaded) {
      res.json(await kernel.installFromBuffer(uploaded.buffer, uploaded.originalname));
      return;
    }
    const body = req.body ?? {};
    if (typeof body.directory === 'string' && body.directory.trim()) {
      res.json(await kernel.installFromDirectory(body.directory));
      return;
    }
    if (typeof body.filePath === 'string' && body.filePath.trim()) {
      res.json(await kernel.installFromDirectory(body.filePath));
      return;
    }
    throw Object.assign(new Error('安装插件需要 multipart 字段 package/file 文件，或 JSON { directory }'), { status: 400 });
  }));

  router.post(bothPaths('/plugins/:id/enable'), wrap(async (req, res) => {
    res.json(await kernel.setPluginEnabled(String(req.params.id), true));
  }));

  router.post(bothPaths('/plugins/:id/disable'), wrap(async (req, res) => {
    res.json(await kernel.setPluginEnabled(String(req.params.id), false));
  }));

  router.post(bothPaths('/plugins/:id/reload'), wrap(async (req, res) => {
    res.json(await kernel.reloadPlugin(String(req.params.id)));
  }));

  router.delete(bothPaths('/plugins/:id'), wrap(async (req, res) => {
    const removeData = req.query.removeData === 'true' || req.query.removeData === '1';
    res.json(await kernel.uninstallPlugin(String(req.params.id), removeData));
  }));

  router.get(bothPaths('/plugins/:id/logs'), wrap(async (req, res) => {
    const id = String(req.params.id);
    const getter = (kernel as unknown as { getPluginLogs?: (id: string) => unknown }).getPluginLogs;
    if (typeof getter === 'function') {
      res.json(getter.call(kernel, id));
      return;
    }
    const plugins = await kernel.listPlugins();
    const found = plugins.find((p) => p.id === id);
    if (!found) {
      res.status(404).json({ error: `插件不存在：${id}` });
      return;
    }
    res.json({ logs: [], error: found.error, state: found.state });
  }));

  router.post(bothPaths('/plugins/commands/:commandId/run'), wrap(async (req, res) => {
    const body = req.body ?? {};
    const projectId = typeof body.projectId === 'string' ? body.projectId : '';
    const context = body.context && typeof body.context === 'object' ? body.context as Record<string, unknown> : {};
    res.json(await kernel.runCommand(String(req.params.commandId), { projectId, context }));
  }));

  router.get(bothPaths('/profiles'), wrap(async (_req, res) => {
    res.json(kernel.listProfiles());
  }));

  router.post(bothPaths('/profiles'), wrap(async (req, res) => {
    const body = req.body ?? {};
    res.json(await kernel.createProfile({
      name: String(body.name ?? ''),
      baseProfileId: body.baseProfileId !== undefined ? String(body.baseProfileId) : undefined,
      description: body.description !== undefined ? String(body.description) : undefined,
    }));
  }));

  router.post(bothPaths('/profiles/:id/activate'), wrap(async (req, res) => {
    res.json(await kernel.activateProfile(String(req.params.id)));
  }));

  router.put(bothPaths('/profiles/:id'), wrap(async (req, res) => {
    res.json(await kernel.updateProfile(String(req.params.id), req.body ?? {}));
  }));

  router.get(bothPaths('/config/effective'), wrap(async (req, res) => {
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
    res.json(await kernel.getEffectiveConfig(projectId));
  }));

  router.put(bothPaths('/config/preferences'), wrap(async (req, res) => {
    const patchYaml = typeof req.body?.patchYaml === 'string' ? req.body.patchYaml : '';
    await kernel.savePreferences(patchYaml);
    res.json({ ok: true, config: await kernel.getEffectiveConfig() });
  }));

  router.put(bothPaths('/config/project-policy/:projectId'), wrap(async (req, res) => {
    const patchYaml = typeof req.body?.patchYaml === 'string' ? req.body.patchYaml : '';
    await kernel.saveProjectPolicy(String(req.params.projectId), patchYaml);
    res.json({ ok: true, config: await kernel.getEffectiveConfig(String(req.params.projectId)) });
  }));

  router.put(bothPaths('/config/session'), wrap(async (req, res) => {
    const patch = req.body && 'patch' in req.body ? req.body.patch : null;
    await kernel.saveSessionPatch(patch);
    res.json({ ok: true, config: await kernel.getEffectiveConfig() });
  }));

  router.use((err: Error & { status?: number; statusCode?: number }, _req: Request, res: Response, _next: NextFunction) => {
    void _next;
    let status = Number(err?.status ?? err?.statusCode ?? 500);
    if (!Number.isInteger(status) || status < 400 || status > 599) status = 500;
    res.status(status).json({ error: err?.message || '服务器内部错误' });
  });

  return router;
}

export default createPluginRouter;
