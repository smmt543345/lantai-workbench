import express from 'express';
import multer from 'multer';
import type { ProjectManager } from '../db.ts';
import type { KernelApi } from '../kernel-api.ts';
import { HttpError, errorMiddleware } from './util.ts';
import { bibtexToNormalized, normalizeCslItem, parseBibtex, upsertBibliographicEntries } from './import-helper.ts';
import { syncZotero } from './zotero.ts';
import { exportObsidianVault, importObsidianVault } from './obsidian.ts';
import { proposeTestimonies, publicAiSettings, updateAiSettings } from './ai.ts';
import { MCP_TOOLS, createMcpRouter, getOrCreateMcpToken } from './mcp.ts';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });

function getHandle(manager: ProjectManager, projectId: unknown) {
  const pid = projectId ? String(projectId) : '';
  if (!pid) throw new HttpError(400, '缺少 projectId 参数');
  try {
    return manager.getProject(pid);
  } catch {
    throw new HttpError(400, `项目不存在：${pid}`);
  }
}

function filesOf(req: express.Request): Express.Multer.File[] {
  if (Array.isArray(req.files)) return req.files;
  if (req.file) return [req.file];
  return [];
}

function extractCslItems(req: express.Request): Record<string, unknown>[] {
  const body = (req.body || {}) as Record<string, unknown>;
  let rawItems: unknown = body.items;

  if (typeof rawItems === 'string' && rawItems.trim()) {
    try {
      const parsed = JSON.parse(rawItems);
      rawItems = parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Array.isArray((parsed as any).items)
        ? (parsed as any).items
        : parsed;
    } catch {
      throw new HttpError(400, 'items 字段不是合法的 JSON 字符串');
    }
  }

  if (!rawItems && filesOf(req).length) {
    for (const file of filesOf(req)) {
      const parsed = JSON.parse(file.buffer.toString('utf8')) as unknown;
      if (Array.isArray(parsed)) {
        rawItems = parsed;
        break;
      }
      if (parsed && typeof parsed === 'object' && Array.isArray((parsed as any).items)) {
        rawItems = (parsed as any).items;
        break;
      }
      if (parsed && typeof parsed === 'object') {
        rawItems = [parsed];
        break;
      }
    }
  }

  if (!rawItems && body.cslJson) {
    try {
      rawItems = JSON.parse(String(body.cslJson));
    } catch {
      throw new HttpError(400, 'cslJson 内容不是合法 JSON');
    }
  }

  if (rawItems && !Array.isArray(rawItems) && typeof rawItems === 'object' && Array.isArray((rawItems as any).items)) {
    rawItems = (rawItems as any).items;
  }
  if (!Array.isArray(rawItems)) {
    throw new HttpError(400, '请提供 CSL JSON 条目数组（body.items 或上传 JSON 文件）');
  }
  return rawItems.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object' && !Array.isArray(x));
}

export function createIntegrationRouter({ manager, kernel }: { manager: ProjectManager; kernel: KernelApi }): express.Router {
  const router = express.Router();
  router.use(express.json({ limit: '20mb' }));

  router.post('/integrations/import/csl-json', upload.any(), async (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const h = getHandle(manager, body.projectId || req.query.projectId);
    const rawItems = extractCslItems(req);
    const normalized = rawItems.map((raw, idx) => normalizeCslItem(raw, idx));
    const result = upsertBibliographicEntries(h, normalized);
    res.json(result);
  });

  router.post('/integrations/import/bibtex', upload.any(), async (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const h = getHandle(manager, body.projectId || req.query.projectId);
    let text = typeof body.text === 'string' ? body.text : (typeof body.bibtex === 'string' ? body.bibtex : '');
    if (!text && filesOf(req).length) {
      text = filesOf(req).map((f) => f.buffer.toString('utf8')).join('\n');
    }
    if (!text.trim()) throw new HttpError(400, '请提供 BibTeX 文本（text）或上传 .bib 文件');
    const parsed = parseBibtex(text);
    const result = upsertBibliographicEntries(h, parsed.entries.map(bibtexToNormalized));
    result.warnings = [...parsed.warnings, ...result.warnings];
    res.json(result);
  });

  router.post('/integrations/zotero/sync', async (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const h = getHandle(manager, body.projectId || req.query.projectId);
    const result = await syncZotero(h, kernel, body);
    res.json(result);
  });

  router.post('/integrations/obsidian/export', async (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const h = getHandle(manager, body.projectId || req.query.projectId);
    res.json(exportObsidianVault(h, body));
  });

  router.post('/integrations/obsidian/import', async (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const h = getHandle(manager, body.projectId || req.query.projectId);
    res.json(importObsidianVault(h, body));
  });

  router.get('/settings/ai', (_req, res) => {
    res.json(publicAiSettings(manager));
  });

  router.put('/settings/ai', (req, res) => {
    res.json(updateAiSettings(manager, (req.body || {}) as Record<string, unknown>));
  });

  router.get('/settings/mcp', (_req, res) => {
    const token = getOrCreateMcpToken(manager);
    res.json({
      endpoint: '/mcp',
      token,
      tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
    });
  });

  router.post('/ai/propose-testimonies', async (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const h = getHandle(manager, body.projectId || req.query.projectId);
    const result = await proposeTestimonies(h, manager, kernel, body);
    res.json(result);
  });

  router.use(errorMiddleware);
  return router;
}

export { createMcpRouter };

export default { createIntegrationRouter, createMcpRouter };
