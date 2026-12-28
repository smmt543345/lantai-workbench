import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { ProjectManager } from '../db.ts';
import { jsonText, nowIso, parseJson, uuid } from '../db.ts';
import type { KernelApi } from '../kernel-api.ts';
import {
  computeIndependence, getExcerpt, getSource, getTestimonies, listClaims, listExcerpts, listSources, snippetAround,
} from '../read-model.ts';
import type { ChangeOperation } from '../../src/shared/types.ts';
import {
  HttpError, createExcerptRecord, getHandle, parseTags, requireSource, s, syncExcerptFts, wrap,
} from '../domain/common.ts';
import {
  createSourceFromJson, importUploadedSource, readSourceFilePath, repairAnchor, resolveAnchorQuote,
  updateSource, updateSourcePages, attachFileToSource, buildOfficeReadingCopy,
} from '../domain/sources.ts';
import {
  previewBulkImport, commitBulkImport, importZipArchive, getImportPresets, saveImportPresets,
} from '../domain/bulk-service.ts';
import {
  applyBatch, mapBatchRow, rollbackBatch, runWorkflow,
} from '../domain/batches.ts';
import {
  exportAppendixMd, exportBibtex, exportCslJson, exportEvidenceCsv,
  exportWebAnnotations, previewDraft,
} from '../domain/csl.ts';
import {
  boardDetail, buildPreflight, createAlternative, createBoardRecord, createBoardRow, createClaimRecord,
  createConceptRecord, createCorpusSet, createDraftRecord, createEvidenceLink, createQuestionRecord,
  createRelation, createTestimonyRecord, getClaimDetail, listRelations, listTestimoniesService,
  mapBoard, mapCorpusSet, mapDraft, softDelete, updateBoardRecord, updateBoardRow,
  updateClaimRecord, updateConceptRecord, updateDraftRecord, updateEvidenceLink, updateQuestionRecord,
  updateRelation, updateTestimonyRecord, deleteClaimRecord,
} from '../domain/entities.ts';
import { seedDemoProject } from '../domain/demo.ts';

type Row = Record<string, unknown>;

export interface DomainRouterDeps {
  manager: ProjectManager;
  kernel: KernelApi;
}

function numParam(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function parseObjectOrString<T>(v: unknown, fallback: T): T {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v === 'string') {
    try { return JSON.parse(v) as T; } catch { return fallback; }
  }
  return v as T;
}

function assertExtensionTarget(h: ReturnType<ProjectManager['getProject']>, targetType: string, targetId: string): void {
  const map: Record<string, string> = {
    item: 'items', source: 'items', excerpt: 'excerpts', testimony: 'testimonies',
    claim: 'claims', question: 'questions', concept: 'concepts',
  };
  const table = map[targetType];
  if (!table) throw new HttpError(400, `不支持的扩展目标类型 targetType：${targetType}`);
  if (!h.get(`SELECT id FROM ${table} WHERE id=? AND deleted_at IS NULL`, [targetId])) {
    throw new HttpError(404, `扩展字段目标不存在：${targetType} / ${targetId}`);
  }
}

export function createDomainRouter({ manager, kernel }: DomainRouterDeps): express.Router {
  const router = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 200 * 1024 * 1024 },
  });

  const hOf = (pid: string) => getHandle(manager, pid);

  // ---------------- 项目 ----------------

  router.get('/api/projects', wrap((_req, res) => {
    res.json(manager.listProjects());
  }));

  router.post('/api/projects', wrap((req, res) => {
    const body = (req.body || {}) as Row;
    const name = s(body.name).trim() || (body.template === 'demo' ? '教学演示项目（虚构史料）' : '未命名项目');
    const description = s(body.description);
    const summary = manager.createProject(name, description);
    if (body.template === 'demo') {
      const h = manager.getProject(summary.id);
      seedDemoProject(h);
    }
    res.status(201).json(manager.getProjectSummary(summary.id) || summary);
  }));

  router.post('/api/projects/demo', wrap((req, res) => {
    const body = (req.body || {}) as Row;
    const summary = manager.createProject(
      s(body.name).trim() || '教学演示项目（虚构史料）',
      s(body.description) || '内置教学演示数据：所有文献均为虚构，展示来源依赖、互证簇、对读与反证链。',
    );
    const h = manager.getProject(summary.id);
    seedDemoProject(h);
    res.status(201).json(manager.getProjectSummary(summary.id) || summary);
  }));

  router.post('/api/projects/open', wrap((req, res) => {
    const body = (req.body || {}) as Row;
    const folder = s(body.path).trim();
    if (!folder) throw new HttpError(400, 'path 不能为空');
    const summary = manager.openExistingProject(path.resolve(folder), body.name ? s(body.name) : undefined);
    res.json(summary);
  }));

  router.get('/api/projects/:pid', wrap((req, res) => {
    const summary = manager.getProjectSummary(String(req.params.pid));
    if (!summary) throw new HttpError(404, '项目不存在');
    res.json(summary);
  }));

  router.patch('/api/projects/:pid', wrap((req, res) => {
    const pid = String(req.params.pid);
    if (!manager.getProjectSummary(pid)) throw new HttpError(404, '项目不存在');
    const body = (req.body || {}) as Row;
    const patch: { name?: string; description?: string; archived?: boolean } = {};
    if ('name' in body) patch.name = s(body.name);
    if ('description' in body) patch.description = s(body.description);
    if ('archived' in body) patch.archived = Boolean(body.archived);
    res.json(manager.updateProject(pid, patch));
  }));

  router.post('/api/projects/:pid/backup', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    try { h.exec('PRAGMA wal_checkpoint(FULL)'); } catch { /* ignore checkpoint race */ }
    const zip = new AdmZip();
    const addDir = (dir: string, prefix: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'backups') continue;
        if (entry.name.endsWith('-wal') || entry.name.endsWith('-shm')) continue;
        const full = path.join(dir, entry.name);
        const zPath = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) addDir(full, zPath);
        else if (entry.isFile()) zip.addFile(zPath, fs.readFileSync(full));
      }
    };
    addDir(h.folder, '');
    const stamp = nowIso().replace(/[:.]/g, '-');
    const fileName = `backup-${stamp}.zip`;
    const outDir = h.subdir('backups');
    const absPath = path.join(outDir, fileName);
    zip.writeZip(absPath);
    h.audit({ action: 'project.backup', targetType: 'project', targetId: h.id, after: { file: fileName } });
    res.json({
      path: absPath,
      fileName,
      relativePath: path.relative(h.folder, absPath).split(path.sep).join('/'),
      size: fs.statSync(absPath).size,
      createdAt: nowIso(),
    });
  }));

  router.get('/api/projects/:pid/audit', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const limit = Math.min(Math.max(numParam(req.query.limit, 100), 1), 2000);
    const rows = h.all<Row>('SELECT * FROM audit_log ORDER BY created_at DESC, rowid DESC LIMIT ?', [limit]);
    res.json(rows.map((r) => ({
      id: s(r.id),
      actorType: s(r.actor_type),
      actorId: s(r.actor_id),
      action: s(r.action),
      targetType: s(r.target_type),
      targetId: s(r.target_id),
      before: r.before_json ? parseJson(r.before_json, null) : null,
      after: r.after_json ? parseJson(r.after_json, null) : null,
      batchId: s(r.batch_id),
      createdAt: s(r.created_at),
    })));
  }));

  router.get('/api/files/snapshot', wrap((req, res) => {
    const qPath = s(req.query.path);
    if (!qPath) throw new HttpError(400, '缺少 path 查询参数');
    const candidates: string[] = [];
    if (path.isAbsolute(qPath)) {
      candidates.push(qPath);
    } else {
      candidates.push(path.resolve(manager.dataDir, qPath));
      if (fs.existsSync(manager.projectsRoot)) {
        for (const dir of fs.readdirSync(manager.projectsRoot)) {
          candidates.push(path.join(manager.projectsRoot, dir, qPath));
        }
      }
    }

    const realDataDir = fs.realpathSync(manager.dataDir);
    const isInside = (real: string) => {
      const rel = path.relative(realDataDir, real);
      return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
    };

    let found: string | null = null;
    for (const cand of candidates) {
      if (!fs.existsSync(cand)) continue;
      const real = fs.realpathSync(cand);
      if (isInside(real) && fs.statSync(real).isFile()) { found = real; break; }
    }
    if (!found) {
      const outsideExisting = candidates.some((c) => {
        if (!fs.existsSync(c)) return false;
        return !isInside(fs.realpathSync(c));
      });
      if (outsideExisting) throw new HttpError(403, '路径越界：仅允许读取数据目录内的快照文件');
      throw new HttpError(404, '快照文件不存在');
    }
    const ext = path.extname(found).toLowerCase();
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'private, max-age=60');
    fs.createReadStream(found).pipe(res);
  }));

  // ---------------- 材料 Sources ----------------

  router.get('/api/projects/:pid/search', wrap((req, res) => {
    const h = getHandle(manager, String(req.params.pid));
    const q = s(req.query.q || req.query.query).trim();
    const limit = Math.min(Math.max(Number(req.query.limit || 50), 1), 200);
    if (!q) return res.json({ query: '', sources: [], pageMatches: [], excerpts: [], testimonies: [], claims: [] });
    const like = `%${q}%`;
    const pageRows = h.all<Row>(
      `SELECT p.item_id, p.page, p.page_label, p.text, w.title, w.author
       FROM item_pages p JOIN items i ON i.id = p.item_id JOIN editions e ON e.id = i.edition_id JOIN works w ON w.id = e.work_id
       WHERE i.deleted_at IS NULL AND p.text LIKE ? ORDER BY p.page ASC LIMIT ?`,
      [like, limit],
    );
    const pageMatches = pageRows.map((r) => ({
      id: `${r.item_id}_${r.page}`,
      itemId: r.item_id,
      title: r.title,
      author: r.author,
      page: r.page,
      pdfPage: Number(r.page),
      pageLabel: r.page_label || `第 ${r.page} 页`,
      snippet: snippetAround(String(r.text), q, 80),
    }));
    res.json({
      query: q,
      sources: listSources(h, { query: q, limit }),
      pageMatches,
      excerpts: listExcerpts(h, { query: q, limit }).items,
      testimonies: getTestimonies(h, { query: q, limit: Math.min(limit, 50) }, false),
      claims: listClaims(h).filter((c) => c.statement.includes(q) || c.scopeNote.includes(q)).slice(0, Math.min(limit, 50)),
    });
  }));

  router.get('/api/projects/:pid/sources', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    let list = listSources(h, {
      query: req.query.query !== undefined ? String(req.query.query) : undefined,
      genre: req.query.genre ? String(req.query.genre) : undefined,
      tag: req.query.tag ? String(req.query.tag) : undefined,
      limit: req.query.limit !== undefined ? Number(req.query.limit) : undefined,
    });
    if (req.query.itemId) list = list.filter((item) => item.id === String(req.query.itemId));
    res.json(list);
  }));

  router.post('/api/projects/:pid/sources', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const body = (req.body || {}) as Row;
    if (body.text !== undefined || body.title || body.workId || body.editionId) {
      res.status(201).json(createSourceFromJson(h, body as Parameters<typeof createSourceFromJson>[1]));
      return;
    }
    throw new HttpError(400, '请提供 title 或 text 以创建材料');
  }));

  router.post('/api/projects/:pid/sources/upload', upload.single('file'), wrap(async (req, res) => {
    const h = hOf(String(req.params.pid));
    if (!req.file) throw new HttpError(400, '请通过 multipart 字段 file 上传文件');
    const src = await importUploadedSource(h, req.file, (req.body || {}) as Row);
    res.status(201).json(src);
  }));

  router.get('/api/projects/:pid/sources/:itemId', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const src = getSource(h, String(req.params.itemId), req.query.includeText !== '0');
    if (!src) throw new HttpError(404, `材料不存在：${req.params.itemId}`);
    res.json(src);
  }));

  router.patch('/api/projects/:pid/sources/:itemId', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(updateSource(h, String(req.params.itemId), (req.body || {}) as Row));
  }));

  router.delete('/api/projects/:pid/sources/:itemId', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const itemId = String(req.params.itemId);
    requireSource(h, itemId);
    h.transaction(() => {
      h.run('UPDATE items SET deleted_at=?, updated_at=? WHERE id=?', [nowIso(), nowIso(), itemId]);
      h.audit({ action: 'source.delete', targetType: 'item', targetId: itemId });
    });
    h.emit('source.deleted', { itemId });
    res.json({ ok: true, id: itemId });
  }));

  router.post('/api/projects/:pid/sources/import-zip', upload.single('file'), wrap(async (req, res) => {
    const h = hOf(String(req.params.pid));
    if (!req.file) throw new HttpError(400, '请通过 multipart 字段 file 上传 ZIP 文件');
    res.status(201).json(await importZipArchive(h, req.file, (req.body || {}) as Row));
  }));

  router.post('/api/projects/:pid/sources/:itemId/attach', upload.single('file'), wrap(async (req, res) => {
    const h = hOf(String(req.params.pid));
    if (!req.file) throw new HttpError(400, '请通过 multipart 字段 file 上传要补传的原件');
    res.json(await attachFileToSource(h, String(req.params.itemId), req.file, (req.body || {}) as Row));
  }));

  router.post('/api/projects/:pid/sources/:itemId/build-reading-copy', wrap(async (req, res) => {
    const h = hOf(String(req.params.pid));
    const libreOfficePath = req.body?.libreOfficePath ? String(req.body.libreOfficePath) : undefined;
    res.json(await buildOfficeReadingCopy(h, String(req.params.itemId), libreOfficePath));
  }));

  router.get('/api/projects/:pid/import-presets', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(getImportPresets(h));
  }));

  router.put('/api/projects/:pid/import-presets', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const list = Array.isArray(req.body) ? req.body : req.body?.presets;
    res.json(saveImportPresets(h, list));
  }));

  router.post('/api/projects/:pid/import/preview', upload.single('file'), wrap(async (req, res) => {
    const h = hOf(String(req.params.pid));
    const body = (req.body || {}) as Row;
    res.json(await previewBulkImport(h, {
      file: req.file ? { buffer: req.file.buffer, originalname: req.file.originalname, mimetype: req.file.mimetype } : undefined,
      text: body.text !== undefined ? String(body.text) : undefined,
      format: body.format !== undefined ? String(body.format) : undefined,
      sheet: body.sheet !== undefined && body.sheet !== '' ? String(body.sheet) : undefined,
      delimiter: body.delimiter !== undefined && body.delimiter !== '' ? String(body.delimiter) : undefined,
    }));
  }));

  router.post('/api/projects/:pid/import/commit', upload.single('file'), wrap(async (req, res) => {
    const h = hOf(String(req.params.pid));
    const body = (req.body || {}) as Row;
    let mapping: Record<string, number> = {};
    if (body.mapping !== undefined) {
      const rawMap = typeof body.mapping === 'string' ? JSON.parse(body.mapping) : body.mapping;
      if (rawMap && typeof rawMap === 'object') {
        for (const [k, v] of Object.entries(rawMap as Record<string, unknown>)) mapping[k] = Number(v);
      }
    }
    const keepUnmappedColumns = body.keepUnmappedColumns === undefined
      ? undefined
      : body.keepUnmappedColumns !== false && body.keepUnmappedColumns !== 'false';
    const attachLocalFiles = body.attachLocalFiles === true || body.attachLocalFiles === 'true';
    res.json(await commitBulkImport(h, {
      file: req.file ? { buffer: req.file.buffer, originalname: req.file.originalname, mimetype: req.file.mimetype } : undefined,
      text: body.text !== undefined ? String(body.text) : undefined,
      kind: body.kind !== undefined ? String(body.kind) : undefined,
      format: body.format !== undefined ? String(body.format) : undefined,
      sheet: body.sheet !== undefined && body.sheet !== '' ? String(body.sheet) : undefined,
      delimiter: body.delimiter !== undefined && body.delimiter !== '' ? String(body.delimiter) : undefined,
      mapping,
      keepUnmappedColumns,
      attachLocalFiles,
    }));
  }));

  router.get('/api/projects/:pid/sources/:itemId/file', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const reading = String(req.query.reading || '') === 'pdf';
    const f = readSourceFilePath(h, String(req.params.itemId), reading);
    res.setHeader('Content-Type', reading ? 'application/pdf' : (f.mimeType || 'application/octet-stream'));
    const asciiFallback = f.fileName.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '');
    res.setHeader('Content-Disposition', `inline; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(f.fileName)}`);
    fs.createReadStream(f.absPath).pipe(res);
  }));

  router.get('/api/projects/:pid/sources/:itemId/pages/:page', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const itemId = String(req.params.itemId);
    requireSource(h, itemId);
    const pageNum = Number(req.params.page);
    const row = h.get<{ text: string; page: number }>(
      'SELECT page, text FROM item_pages WHERE item_id=? AND page=?',
      [itemId, pageNum],
    );
    res.json({ page: pageNum, text: row ? row.text : '' });
  }));

  router.put('/api/projects/:pid/sources/:itemId/pages', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const body = (req.body || {}) as Row;
    const src = updateSourcePages(h, String(req.params.itemId), body.pages as Array<{ page: number; text: string; pageLabel?: string }>, body.pageCount !== undefined ? Number(body.pageCount) : undefined, body.replaceAll === true);
    res.json(src);
  }));

  // ---------------- 锚点与摘录 ----------------

  router.post('/api/projects/:pid/anchors/resolve', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const body = (req.body || {}) as Row;
    const page = body.page !== undefined && body.page !== null && body.page !== '' ? Number(body.page) : undefined;
    res.json(resolveAnchorQuote(h, s(body.itemId), page, s(body.quote)));
  }));

  router.post('/api/projects/:pid/anchors/:anchorId/repair', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const body = (req.body || {}) as Row;
    const page = body.page !== undefined && body.page !== null && body.page !== '' ? Number(body.page) : undefined;
    res.json(repairAnchor(h, String(req.params.anchorId), {
      targetItemId: body.targetItemId ? String(body.targetItemId) : undefined,
      confirm: Boolean(body.confirm),
      page,
    }));
  }));

  router.get('/api/projects/:pid/excerpts', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const result = listExcerpts(h, {
      query: req.query.query ? String(req.query.query) : undefined,
      itemId: req.query.itemId ? String(req.query.itemId) : undefined,
      tag: req.query.tag ? String(req.query.tag) : undefined,
      reviewState: req.query.reviewState ? String(req.query.reviewState) : undefined,
      claimId: req.query.claimId ? String(req.query.claimId) : undefined,
      stance: req.query.stance ? String(req.query.stance) : undefined,
      limit: req.query.limit !== undefined ? Number(req.query.limit) : undefined,
      offset: req.query.offset !== undefined ? Number(req.query.offset) : undefined,
    });
    res.setHeader('X-Total-Count', String(result.total));
    res.json(result);
  }));

  router.post('/api/projects/:pid/excerpts', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const card = createExcerptRecord(h, (req.body || {}) as Parameters<typeof createExcerptRecord>[1]);
    res.status(201).json(card);
  }));

  router.get('/api/projects/:pid/excerpts/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const card = getExcerpt(h, String(req.params.id));
    if (!card) throw new HttpError(404, `摘录不存在：${req.params.id}`);
    res.json(card);
  }));

  router.patch('/api/projects/:pid/excerpts/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const id = String(req.params.id);
    const before = getExcerpt(h, id);
    if (!before) throw new HttpError(404, `摘录不存在：${id}`);
    const body = (req.body || {}) as Row;
    if (body.anchorId !== undefined && !h.get('SELECT id FROM anchors WHERE id=?', [body.anchorId])) {
      throw new HttpError(400, `指定的锚点不存在：${body.anchorId}`);
    }
    h.transaction(() => {
      const map: Record<string, string> = {
        quoteText: 'quote_text', transcription: 'transcription', note: 'note',
        reviewState: 'review_state', origin: 'origin', anchorId: 'anchor_id',
      };
      const cols: string[] = [];
      const vals: unknown[] = [];
      for (const [k, col] of Object.entries(map)) if (k in body) { cols.push(`${col}=?`); vals.push(s(body[k])); }
      if ('tags' in body) { cols.push('tags_json=?'); vals.push(jsonText(parseTags(body.tags))); }
      cols.push('updated_at=?');
      vals.push(nowIso(), id);
      h.run(`UPDATE excerpts SET ${cols.join(', ')} WHERE id=?`, vals);
      syncExcerptFts(h, id);
      h.audit({ action: 'excerpt.update', targetType: 'excerpt', targetId: id, before, after: body });
    });
    h.emit('excerpt.updated', { id });
    res.json(getExcerpt(h, id));
  }));

  router.delete('/api/projects/:pid/excerpts/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const id = String(req.params.id);
    softDelete(h, 'excerpts', id, 'excerpt', 'DELETE FROM excerpt_fts WHERE excerpt_id=?', [id]);
    res.json({ ok: true, id });
  }));

  // ---------------- 关系与互证簇 ----------------

  router.get('/api/projects/:pid/relations', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(listRelations(h, req.query as Row));
  }));

  router.post('/api/projects/:pid/relations', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.status(201).json(createRelation(h, (req.body || {}) as Row));
  }));

  router.patch('/api/projects/:pid/relations/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(updateRelation(h, String(req.params.id), (req.body || {}) as Row));
  }));

  router.delete('/api/projects/:pid/relations/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(softDelete(h, 'source_relations', String(req.params.id), 'relation'));
  }));

  router.get('/api/projects/:pid/independence', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const raw = req.query.itemIds;
    const itemIds = Array.isArray(raw)
      ? raw.map(String).flatMap((x) => x.split(',')).map((x) => x.trim()).filter(Boolean)
      : s(raw).split(',').map((x) => x.trim()).filter(Boolean);
    const includeTentative = req.query.includeTentative !== 'false' && req.query.includeTentative !== '0';
    res.json(computeIndependence(h, itemIds, includeTentative));
  }));

  // ---------------- 证词 ----------------

  router.get('/api/projects/:pid/testimonies', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(listTestimoniesService(h, req.query as Row));
  }));

  router.post('/api/projects/:pid/testimonies', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.status(201).json(createTestimonyRecord(h, (req.body || {}) as Row));
  }));

  router.patch('/api/projects/:pid/testimonies/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(updateTestimonyRecord(h, String(req.params.id), (req.body || {}) as Row));
  }));

  router.delete('/api/projects/:pid/testimonies/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(softDelete(h, 'testimonies', String(req.params.id), 'testimony'));
  }));

  // ---------------- 问题与概念 ----------------

  router.get('/api/projects/:pid/questions', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(h.all<Row>('SELECT * FROM questions WHERE deleted_at IS NULL ORDER BY created_at ASC').map((r) => ({
      id: s(r.id), parentId: r.parent_id ? s(r.parent_id) : null, title: s(r.title),
      description: s(r.description), scopeNote: s(r.scope_note), createdAt: s(r.created_at), updatedAt: s(r.updated_at),
    })));
  }));

  router.post('/api/projects/:pid/questions', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.status(201).json(createQuestionRecord(h, (req.body || {}) as Row));
  }));

  router.patch('/api/projects/:pid/questions/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(updateQuestionRecord(h, String(req.params.id), (req.body || {}) as Row));
  }));

  router.delete('/api/projects/:pid/questions/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(softDelete(h, 'questions', String(req.params.id), 'question', 'UPDATE questions SET parent_id=NULL WHERE parent_id=?', [String(req.params.id)]));
  }));

  router.get('/api/projects/:pid/concepts', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(h.all<Row>('SELECT * FROM concepts WHERE deleted_at IS NULL ORDER BY created_at ASC').map((r) => ({
      id: s(r.id), name: s(r.name), definition: s(r.definition), scopeNote: s(r.scope_note),
      indicators: s(r.indicators), exclusions: s(r.exclusions), createdAt: s(r.created_at), updatedAt: s(r.updated_at),
    })));
  }));

  router.post('/api/projects/:pid/concepts', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.status(201).json(createConceptRecord(h, (req.body || {}) as Row));
  }));

  router.patch('/api/projects/:pid/concepts/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(updateConceptRecord(h, String(req.params.id), (req.body || {}) as Row));
  }));

  router.delete('/api/projects/:pid/concepts/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(softDelete(h, 'concepts', String(req.params.id), 'concept'));
  }));

  // ---------------- 论点、证据与替代解释 ----------------

  router.get('/api/projects/:pid/claims', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const qid = req.query.questionId ? String(req.query.questionId) : '';
    const list = listClaims(h);
    res.json(qid ? list.filter((c) => c.questionId === qid) : list);
  }));

  router.post('/api/projects/:pid/claims', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.status(201).json(createClaimRecord(h, (req.body || {}) as Row));
  }));

  router.get('/api/projects/:pid/claims/:id/detail', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(getClaimDetail(h, String(req.params.id)));
  }));

  router.get('/api/projects/:pid/claims/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const list = listClaims(h).find((c) => c.id === String(req.params.id));
    if (!list) throw new HttpError(404, `论点不存在：${req.params.id}`);
    res.json(list);
  }));

  router.patch('/api/projects/:pid/claims/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(updateClaimRecord(h, String(req.params.id), (req.body || {}) as Row));
  }));

  router.delete('/api/projects/:pid/claims/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(deleteClaimRecord(h, String(req.params.id)));
  }));

  router.post('/api/projects/:pid/claims/:id/evidence', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.status(201).json(createEvidenceLink(h, String(req.params.id), (req.body || {}) as Row));
  }));

  router.patch('/api/projects/:pid/evidence/:linkId', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(updateEvidenceLink(h, String(req.params.linkId), (req.body || {}) as Row));
  }));

  router.delete('/api/projects/:pid/evidence/:linkId', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(softDelete(h, 'evidence_links', String(req.params.linkId), 'evidence'));
  }));

  router.post('/api/projects/:pid/claims/:id/alternatives', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.status(201).json(createAlternative(h, String(req.params.id), (req.body || {}) as Row));
  }));

  router.delete('/api/projects/:pid/alternatives/:altId', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(softDelete(h, 'alternatives', String(req.params.altId), 'alternative'));
  }));

  // ---------------- 对读台 ----------------

  router.get('/api/projects/:pid/boards', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(h.all<Row>('SELECT * FROM compare_boards WHERE deleted_at IS NULL ORDER BY updated_at DESC').map(mapBoard));
  }));

  router.post('/api/projects/:pid/boards', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.status(201).json(createBoardRecord(h, (req.body || {}) as Row));
  }));

  router.get('/api/projects/:pid/boards/:id/detail', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(boardDetail(h, String(req.params.id)));
  }));

  router.get('/api/projects/:pid/boards/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const row = h.get<Row>('SELECT * FROM compare_boards WHERE id=? AND deleted_at IS NULL', [String(req.params.id)]);
    if (!row) throw new HttpError(404, `对读台不存在：${req.params.id}`);
    res.json(mapBoard(row));
  }));

  router.patch('/api/projects/:pid/boards/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(updateBoardRecord(h, String(req.params.id), (req.body || {}) as Row));
  }));

  router.delete('/api/projects/:pid/boards/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const id = String(req.params.id);
    softDelete(h, 'compare_boards', id, 'board', 'UPDATE compare_rows SET deleted_at=?, updated_at=? WHERE board_id=?', [nowIso(), nowIso(), id]);
    res.json({ ok: true, id });
  }));

  router.post('/api/projects/:pid/boards/:id/rows', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.status(201).json(createBoardRow(h, String(req.params.id), (req.body || {}) as Row));
  }));

  router.patch('/api/projects/:pid/boards/:boardId/rows/:rowId', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(updateBoardRow(h, String(req.params.boardId), String(req.params.rowId), (req.body || {}) as Row));
  }));

  router.delete('/api/projects/:pid/boards/:boardId/rows/:rowId', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const boardId = String(req.params.boardId);
    const rowId = String(req.params.rowId);
    if (!h.get('SELECT id FROM compare_rows WHERE id=? AND board_id=? AND deleted_at IS NULL', [rowId, boardId])) {
      throw new HttpError(404, `对读行不存在：${rowId}`);
    }
    softDelete(h, 'compare_rows', rowId, 'boardRow');
    res.json({ ok: true, id: rowId });
  }));

  // ---------------- 语料快照 ----------------

  router.get('/api/projects/:pid/corpus-sets', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(h.all<Row>('SELECT * FROM corpus_sets WHERE deleted_at IS NULL ORDER BY created_at DESC').map(mapCorpusSet));
  }));

  router.post('/api/projects/:pid/corpus-sets', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.status(201).json(createCorpusSet(h, (req.body || {}) as Row));
  }));

  router.delete('/api/projects/:pid/corpus-sets/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(softDelete(h, 'corpus_sets', String(req.params.id), 'corpusSet'));
  }));

  // ---------------- 草稿与导出 ----------------

  router.get('/api/projects/:pid/drafts', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(h.all<Row>('SELECT * FROM drafts WHERE deleted_at IS NULL ORDER BY updated_at DESC').map(mapDraft));
  }));

  router.post('/api/projects/:pid/drafts', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.status(201).json(createDraftRecord(h, (req.body || {}) as Row));
  }));

  router.post('/api/projects/:pid/drafts/preview', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(previewDraft(h, (req.body || {}) as Row));
  }));

  router.get('/api/projects/:pid/drafts/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const row = h.get<Row>('SELECT * FROM drafts WHERE id=? AND deleted_at IS NULL', [String(req.params.id)]);
    if (!row) throw new HttpError(404, `草稿不存在：${req.params.id}`);
    res.json(mapDraft(row));
  }));

  router.patch('/api/projects/:pid/drafts/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(updateDraftRecord(h, String(req.params.id), (req.body || {}) as Row));
  }));

  router.delete('/api/projects/:pid/drafts/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(softDelete(h, 'drafts', String(req.params.id), 'draft'));
  }));

  router.get('/api/projects/:pid/export/csl.json', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(exportCslJson(h));
  }));

  router.get('/api/projects/:pid/export/bibtex', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.setHeader('Content-Type', 'application/x-bibtex; charset=utf-8');
    res.setHeader('Content-Disposition', 'inline; filename="export.bib"');
    res.send(exportBibtex(h));
  }));

  router.get('/api/projects/:pid/export/evidence.csv', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="evidence.csv"');
    res.send(exportEvidenceCsv(h));
  }));

  router.get('/api/projects/:pid/export/appendix.md', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', 'inline; filename="appendix.md"');
    res.send(exportAppendixMd(h));
  }));

  router.get('/api/projects/:pid/export/web-annotations.json', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(exportWebAnnotations(h));
  }));

  router.get('/api/projects/:pid/preflight', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(buildPreflight(h));
  }));

  // ---------------- 扩展字段 ----------------

  router.get('/api/projects/:pid/extensions/:targetType/:targetId', wrap(async (req, res) => {
    const h = hOf(String(req.params.pid));
    const targetType = String(req.params.targetType);
    const targetId = String(req.params.targetId);
    const values = h.all<Row>(
      'SELECT plugin_id, field_key, value_json, updated_at FROM plugin_extension_values WHERE target_type=? AND target_id=? ORDER BY plugin_id, field_key',
      [targetType, targetId],
    ).map((r) => ({
      pluginId: s(r.plugin_id), fieldKey: s(r.field_key),
      value: parseJson(r.value_json, null), updatedAt: s(r.updated_at),
    }));
    let definitions: unknown[] = [];
    try {
      if (typeof kernel.getContributions === 'function') {
        const contrib = await kernel.getContributions(h.id);
        definitions = (contrib?.customFields || []).filter((d) => !d.appliesTo
          || d.appliesTo === targetType
          || (targetType === 'item' && d.appliesTo === 'source')
          || (targetType === 'source' && d.appliesTo === 'item'));
      }
    } catch {
      definitions = [];
    }
    res.json({ values, definitions });
  }));

  router.put('/api/projects/:pid/extensions/:pluginId/:fieldKey', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const pluginId = String(req.params.pluginId);
    const fieldKey = String(req.params.fieldKey);
    const body = (req.body || {}) as Row;
    const targetType = s(body.targetType);
    const targetId = s(body.targetId);
    const value = body.value;
    assertExtensionTarget(h, targetType, targetId);
    if (typeof kernel.validateExtensionValue === 'function') {
      kernel.validateExtensionValue(pluginId, fieldKey, targetType, value);
    }
    const now = nowIso();
    h.transaction(() => {
      h.run(
        `INSERT INTO plugin_extension_values(plugin_id, target_type, target_id, field_key, value_json, updated_at)
         VALUES(?,?,?,?,?,?)
         ON CONFLICT(plugin_id, target_type, target_id, field_key)
         DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`,
        [pluginId, targetType, targetId, fieldKey, jsonText(value), now],
      );
      h.audit({
        action: 'extension.upsert', targetType, targetId,
        after: { pluginId, fieldKey, value },
      });
    });
    h.emit('extension.updated', { pluginId, fieldKey, targetType, targetId });
    res.json({ ok: true, pluginId, fieldKey, targetType, targetId, value, updatedAt: now });
  }));

  // ---------------- 批次与撤销 ----------------

  router.post('/api/projects/:pid/batches/apply', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const body = (req.body || {}) as Row;
    const result = applyBatch(h, {
      label: body.label !== undefined ? String(body.label) : undefined,
      origin: body.origin !== undefined ? String(body.origin) : undefined,
      operations: body.operations as ChangeOperation[],
    });
    res.status(201).json(result);
  }));

  router.get('/api/projects/:pid/batches', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const rows = h.all<Row>(
      `SELECT cb.*, (SELECT COUNT(*) FROM batch_operations bo WHERE bo.batch_id=cb.id) AS operation_count
       FROM change_batches cb ORDER BY cb.created_at DESC, cb.rowid DESC`,
    );
    res.json(rows.map(mapBatchRow));
  }));

  router.post('/api/projects/:pid/batches/:batchId/rollback', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(rollbackBatch(h, String(req.params.batchId)));
  }));

  // ---------------- 工作流 ----------------

  router.get('/api/projects/:pid/workflows', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(h.all<Row>('SELECT * FROM workflow_rules WHERE deleted_at IS NULL ORDER BY created_at DESC').map(mapWorkflow));
  }));

  router.post('/api/projects/:pid/workflows', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const body = (req.body || {}) as Row;
    const name = s(body.name).trim();
    if (!name) throw new HttpError(400, '工作流 name 不能为空');
    const id = uuid();
    const now = nowIso();
    const condition = parseObjectOrString(body.condition ?? body.conditionJson, {});
    const actions = parseObjectOrString(body.actions ?? body.actionsJson, []);
    const enabled = body.enabled === undefined ? 1 : (body.enabled ? 1 : 0);
    h.transaction(() => {
      h.run(
        `INSERT INTO workflow_rules(id, name, enabled, target_type, condition_json, actions_json, origin_plugin, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
        [id, name, enabled, s(body.targetType, 'excerpt') || 'excerpt', jsonText(condition), jsonText(actions), s(body.originPlugin), now, now],
      );
      h.audit({ action: 'workflow.create', targetType: 'workflow', targetId: id, after: { name, condition, actions } });
    });
    h.emit('workflow.created', { id });
    res.status(201).json(mapWorkflow(h.get('SELECT * FROM workflow_rules WHERE id=?', [id])!));
  }));

  router.patch('/api/projects/:pid/workflows/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const id = String(req.params.id);
    const old = h.get<Row>('SELECT * FROM workflow_rules WHERE id=? AND deleted_at IS NULL', [id]);
    if (!old) throw new HttpError(404, `工作流不存在：${id}`);
    const body = (req.body || {}) as Row;
    h.transaction(() => {
      const cols: string[] = [];
      const vals: unknown[] = [];
      if ('name' in body) { cols.push('name=?'); vals.push(s(body.name)); }
      if ('targetType' in body) { cols.push('target_type=?'); vals.push(s(body.targetType)); }
      if ('enabled' in body) { cols.push('enabled=?'); vals.push(body.enabled ? 1 : 0); }
      if ('condition' in body || 'conditionJson' in body) { cols.push('condition_json=?'); vals.push(jsonText(parseObjectOrString(body.condition ?? body.conditionJson, {}))); }
      if ('actions' in body || 'actionsJson' in body) { cols.push('actions_json=?'); vals.push(jsonText(parseObjectOrString(body.actions ?? body.actionsJson, []))); }
      cols.push('updated_at=?');
      vals.push(nowIso(), id);
      h.run(`UPDATE workflow_rules SET ${cols.join(', ')} WHERE id=?`, vals);
      h.audit({ action: 'workflow.update', targetType: 'workflow', targetId: id, before: old, after: body });
    });
    h.emit('workflow.updated', { id });
    res.json(mapWorkflow(h.get('SELECT * FROM workflow_rules WHERE id=?', [id])!));
  }));

  router.delete('/api/projects/:pid/workflows/:id', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    res.json(softDelete(h, 'workflow_rules', String(req.params.id), 'workflow'));
  }));

  router.post('/api/projects/:pid/workflows/:id/run', wrap((req, res) => {
    const h = hOf(String(req.params.pid));
    const row = h.get<Row>('SELECT * FROM workflow_rules WHERE id=? AND deleted_at IS NULL', [String(req.params.id)]);
    if (!row) throw new HttpError(404, `工作流不存在：${req.params.id}`);
    const body = (req.body || {}) as { dryRun?: boolean; limit?: number };
    res.json(runWorkflow(h, row, body));
  }));

  return router;
}

function mapWorkflow(r: Row) {
  return {
    id: s(r.id),
    name: s(r.name),
    enabled: Boolean(r.enabled),
    targetType: s(r.target_type, 'excerpt'),
    condition: parseJson(r.condition_json, {}),
    actions: parseJson(r.actions_json, []),
    originPlugin: s(r.origin_plugin),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export default createDomainRouter;
