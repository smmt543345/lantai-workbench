import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response, NextFunction } from 'express';
import type { ProjectHandle, ProjectManager } from '../db.ts';
import { jsonText, nowIso, parseJson, sha256, uuid } from '../db.ts';
import { getExcerpt, getSource, getTestimony, listClaims, mapAnchor, mapClaimRow } from '../read-model.ts';
import type {
  AnchorInput, AnchorRecord, ClaimRecord, EvidenceLink, ExcerptCard, SourceRecord,
} from '../../src/shared/types.ts';


type Row = Record<string, unknown>;
export const s = (v: unknown, d = ''): string => (v === null || v === undefined ? d : String(v));

export class HttpError extends Error {
  readonly status: number;
  readonly statusCode: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.statusCode = status;
  }
}

export function wrap<T extends Request = Request>(
  fn: (req: T, res: Response, next: NextFunction) => unknown | Promise<unknown>,
) {
  return (req: T, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function getHandle(manager: ProjectManager, pid: string): ProjectHandle {
  const summary = manager.getProjectSummary(pid);
  if (!summary) throw new HttpError(404, `项目不存在：${pid}`);
  return manager.getProject(pid);
}

export function requireSource(h: ProjectHandle, itemId: string): Row {
  const row = h.get<Row>('SELECT * FROM items WHERE id=? AND deleted_at IS NULL', [itemId]);
  if (!row) throw new HttpError(404, `材料不存在：${itemId}`);
  return row;
}

export function parseTags(input: unknown): string[] {
  if (Array.isArray(input)) return [...new Set(input.map((x) => String(x).trim()).filter(Boolean))];
  if (typeof input === 'string' && input.trim()) {
    const t = input.trim();
    if (t.startsWith('[')) {
      try {
        const parsed = JSON.parse(t);
        if (Array.isArray(parsed)) return parseTags(parsed);
      } catch {
        // fall through to delimiter split
      }
    }
    return [...new Set(t.split(/[,，、;；]/).map((x) => x.trim()).filter(Boolean))];
  }
  return [];
}

export function syncExcerptFts(h: ProjectHandle, excerptId: string): void {
  h.run('DELETE FROM excerpt_fts WHERE excerpt_id=?', [excerptId]);
  const row = h.get<Row>('SELECT * FROM excerpts WHERE id=? AND deleted_at IS NULL', [excerptId]);
  if (!row) return;
  const content = [s(row.quote_text), s(row.transcription), s(row.note), s(row.tags_json)].join('\n');
  h.run('INSERT INTO excerpt_fts(excerpt_id, content) VALUES(?,?)', [excerptId, content]);
}

export function syncItemPagesFts(h: ProjectHandle, itemId: string): void {
  h.run('DELETE FROM item_pages_fts WHERE item_id=?', [itemId]);
  const pages = h.all<{ page: number; text: string }>(
    'SELECT page, text FROM item_pages WHERE item_id=? ORDER BY page ASC',
    [itemId],
  );
  for (const p of pages) {
    h.run('INSERT INTO item_pages_fts(item_id, page, content) VALUES(?,?,?)', [itemId, p.page, p.text]);
  }
}

export function writeOriginalFile(h: ProjectHandle, sha: string, originalName: string, data: Buffer): string {
  const dir = path.join(h.subdir('originals'), sha);
  fs.mkdirSync(dir, { recursive: true });
  const clean = originalName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'source.bin';
  const target = path.join(dir, clean.slice(0, 120));
  if (!fs.existsSync(target)) fs.writeFileSync(target, data);
  return path.relative(h.folder, target).split(path.sep).join('/');
}

export interface InsertAnchorOptions {
  transcription?: string;
  status?: string;
  repairedFromAnchorId?: string | null;
}

export function insertAnchor(
  h: ProjectHandle,
  itemId: string,
  input: AnchorInput = { quote: '' },
  opts: InsertAnchorOptions = {},
): AnchorRecord {
  const item = requireSource(h, itemId);
  const anchorId = uuid();
  const kind: AnchorRecord['kind'] = input.kind
    || ((input.rects?.length || input.bbox) ? 'region' : 'text');
  let quote = s(input.quote);
  if (!quote.trim()) {
    quote = kind === 'region'
      ? (opts.transcription || '[图版选区]')
      : (opts.transcription || s(input.quote));
  }

  const pages = h.all<{ page: number; page_label: string; text: string }>(
    'SELECT page, page_label, text FROM item_pages WHERE item_id=? ORDER BY page ASC',
    [itemId],
  );
  let pdfPage: number | null = input.pdfPage === undefined ? null : input.pdfPage;
  let pageRow = pdfPage !== null ? pages.find((p) => p.page === pdfPage) : undefined;
  if (!pageRow && quote && kind !== 'region') {
    const matched = pages.find((p) => p.text.includes(quote));
    if (matched) {
      pageRow = matched;
      const isPdf = s(item.mime_type).includes('pdf');
      if (pdfPage === null && isPdf) pdfPage = matched.page;
    }
  }
  const pageLabel = input.pageLabel !== undefined && input.pageLabel !== ''
    ? s(input.pageLabel)
    : (pageRow?.page_label || '');
  const baseText = pageRow ? pageRow.text : s(item.text_content);
  const idx = quote ? baseText.indexOf(quote) : -1;
  const prefix = input.prefix !== undefined
    ? input.prefix
    : (idx >= 0 ? baseText.slice(Math.max(0, idx - 24), idx) : '');
  const suffix = input.suffix !== undefined
    ? input.suffix
    : (idx >= 0 ? baseText.slice(idx + quote.length, idx + quote.length + 24) : '');
  const contextBefore = input.contextBefore !== undefined
    ? input.contextBefore
    : (idx >= 0 ? baseText.slice(Math.max(0, idx - 60), idx) : '');
  const contextAfter = input.contextAfter !== undefined
    ? input.contextAfter
    : (idx >= 0 ? baseText.slice(idx + quote.length, idx + quote.length + 60) : '');
  const startOffset = input.startOffset !== undefined && input.startOffset !== null
    ? input.startOffset
    : (idx >= 0 ? idx : null);
  const endOffset = input.endOffset !== undefined && input.endOffset !== null
    ? input.endOffset
    : (startOffset !== null ? startOffset + quote.length : null);

  let snapshotPath = '';
  if (input.snapshotBase64) {
    const raw = String(input.snapshotBase64).replace(/^data:image\/[a-zA-Z+]+;base64,/, '');
    const buf = Buffer.from(raw, 'base64');
    if (buf.length) {
      const fileName = `${anchorId}.png`;
      fs.writeFileSync(path.join(h.subdir('snapshots'), fileName), buf);
      snapshotPath = `snapshots/${fileName}`;
    }
  }

  h.run(
    `INSERT INTO anchors(id, item_id, kind, pdf_page, page_label, quote, prefix, suffix, start_offset, end_offset,
      rects_json, bbox_json, snapshot_path, context_before, context_after, file_sha256, status, repaired_from_anchor_id, created_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      anchorId, itemId, kind, pdfPage, pageLabel, quote, prefix, suffix, startOffset, endOffset,
      jsonText(input.rects ?? []), input.bbox ? jsonText(input.bbox) : null, snapshotPath,
      contextBefore, contextAfter, s(item.sha256), opts.status || 'resolved',
      opts.repairedFromAnchorId || null, nowIso(),
    ],
  );
  return mapAnchor(h.get('SELECT * FROM anchors WHERE id=?', [anchorId]))!;
}

export function getClaimWithMeta(h: ProjectHandle, id: string): ClaimRecord | null {
  const row = h.get<Row>('SELECT * FROM claims WHERE id=? AND deleted_at IS NULL', [id]);
  if (!row) return null;
  const all = listClaims(h);
  const found = all.find((c) => c.id === id);
  if (found) return found;
  return mapClaimRow(row);
}

export function mapEvidenceLink(h: ProjectHandle, r: Row): EvidenceLink {
  const targetType = s(r.target_type, 'excerpt') as EvidenceLink['targetType'];
  const targetId = s(r.target_id);
  return {
    id: s(r.id),
    claimId: s(r.claim_id),
    targetType,
    targetId,
    stance: s(r.stance, 'support') as EvidenceLink['stance'],
    warrant: s(r.warrant),
    inferenceType: s(r.inference_type, 'direct'),
    scopeFit: s(r.scope_fit),
    silenceNote: s(r.silence_note),
    origin: s(r.origin, 'human'),
    batchId: s(r.batch_id),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
    excerpt: targetType === 'excerpt' ? getExcerpt(h, targetId) : null,
    testimony: targetType === 'testimony' ? getTestimony(h, targetId) : null,
  };
}

export function excerptItemId(ex: ExcerptCard | null | undefined): string | null {
  return ex?.itemId || null;
}

export function sourceToMarkdownRef(src: SourceRecord): string {
  const parts = [src.author, src.title, src.publisher, src.publishYear].filter(Boolean);
  return parts.join('：');
}

export function hashBuffer(buf: Buffer): string {
  return sha256(buf);
}

export function createExcerptRecord(
  h: ProjectHandle,
  body: {
    itemId?: string; quoteText?: string; note?: string; transcription?: string; tags?: unknown;
    origin?: string; originPlugin?: string; origin_plugin?: string; reviewState?: string;
    anchor?: AnchorInput; pdfPage?: number | null;
  },
  opts: { batchId?: string } = {},
): ExcerptCard {
  const itemId = s(body.itemId);
  requireSource(h, itemId);
  const origin = s(body.origin, 'human') || 'human';
  const quoteText = s(body.quoteText) || s(body.transcription) || (body.anchor?.quote || '');
  if (!quoteText.trim()) throw new HttpError(400, '摘录 quoteText 不能为空');
  const reviewState = s(body.reviewState) || (origin === 'human' ? 'accepted' : 'unreviewed');
  const anchorInput: AnchorInput = body.anchor
    ? { ...body.anchor }
    : { kind: 'text', quote: quoteText, pdfPage: body.pdfPage ?? null };
  if (anchorInput.kind !== 'region' && !s(anchorInput.quote)) anchorInput.quote = quoteText;

  const id = uuid();
  const now = nowIso();
  h.transaction(() => {
    const anchor = insertAnchor(h, itemId, anchorInput, { transcription: s(body.transcription) });
    h.run(
      `INSERT INTO excerpts(id, item_id, anchor_id, quote_text, transcription, note, tags_json, origin, origin_plugin, review_state, batch_id, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id, itemId, anchor.id, quoteText, s(body.transcription), s(body.note),
        jsonText(parseTags(body.tags)), origin, s(body.originPlugin || body.origin_plugin),
        reviewState, s(opts.batchId), now, now,
      ],
    );
    syncExcerptFts(h, id);
    h.audit({
      action: 'excerpt.create', targetType: 'excerpt', targetId: id,
      after: { id, itemId, anchorId: anchor.id, quoteText, origin, reviewState },
    });
  });
  h.emit('excerpt.created', { excerptId: id, itemId });
  return getExcerpt(h, id)!;
}
