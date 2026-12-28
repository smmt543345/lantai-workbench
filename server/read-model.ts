import type { ProjectHandle } from './db.ts';
import { parseJson } from './db.ts';
import type { AnchorRecord, ClaimRecord, ExcerptCard, IndependenceResult, SourceRecord, TestimonyRecord } from '../src/shared/types.ts';
import { formatPageLabel } from '../src/shared/format.ts';

type Row = Record<string, unknown>;
const s = (v: unknown, d = ''): string => (v === null || v === undefined ? d : String(v));

export function locatorLabel(anchor: Partial<AnchorRecord> | null | undefined): string {
  if (!anchor) return '';
  if (anchor.pageLabel) return formatPageLabel(anchor.pageLabel);
  if (anchor.pdfPage !== null && anchor.pdfPage !== undefined) return `PDF 第 ${anchor.pdfPage} 页`;
  return anchor.kind === 'region' ? '图版选区' : '';
}

export function mapAnchor(row: Row | undefined | null): AnchorRecord | null {
  if (!row) return null;
  const itemId = s(row.item_id);
  return {
    id: s(row.id),
    itemId,
    kind: (s(row.kind, 'text') as AnchorRecord['kind']),
    pdfPage: row.pdf_page === null || row.pdf_page === undefined ? null : Number(row.pdf_page),
    pageLabel: s(row.page_label),
    quote: s(row.quote),
    prefix: s(row.prefix),
    suffix: s(row.suffix),
    startOffset: row.start_offset === null || row.start_offset === undefined ? null : Number(row.start_offset),
    endOffset: row.end_offset === null || row.end_offset === undefined ? null : Number(row.end_offset),
    rects: parseJson(row.rects_json, []),
    bbox: parseJson(row.bbox_json, null),
    snapshotPath: s(row.snapshot_path),
    snapshotUrl: row.snapshot_path ? `/api/files/snapshot?path=${encodeURIComponent(s(row.snapshot_path))}` : '',
    contextBefore: s(row.context_before),
    contextAfter: s(row.context_after),
    fileSha256: s(row.file_sha256),
    status: (s(row.status, 'resolved') as AnchorRecord['status']),
    repairedFromAnchorId: row.repaired_from_anchor_id ? s(row.repaired_from_anchor_id) : null,
    createdAt: s(row.created_at),
  };
}

const SOURCE_SELECT = `
SELECT i.id AS id, i.edition_id AS edition_id, e.work_id AS work_id,
  w.title AS title, w.author AS author, w.work_type AS work_type, w.genre AS genre, w.language AS language, w.source_role AS source_role,
  e.title AS edition_title, e.editor AS editor, e.publisher AS publisher, e.publish_place AS publish_place, e.publish_year AS publish_year, e.edition_note AS edition_note,
  i.label AS label, i.file_name AS file_name, i.relative_path AS relative_path, i.sha256 AS sha256, i.mime_type AS mime_type, i.size AS size, i.page_count AS page_count,
  i.source_url AS source_url, i.external_ids_json AS external_ids_json, length(i.text_content) AS text_length, i.text_status AS text_status,
  i.composition_date_raw AS composition_date_raw, i.event_date_raw AS event_date_raw, i.archive_no AS archive_no, i.source_note AS source_note,
  i.tags_json AS tags_json, i.meta_json AS meta_json, i.created_at AS created_at, i.updated_at AS updated_at,
  (SELECT COUNT(*) FROM anchors a WHERE a.item_id=i.id) AS anchor_count,
  (SELECT COUNT(*) FROM excerpts ex WHERE ex.item_id=i.id AND ex.deleted_at IS NULL) AS excerpt_count
FROM items i
JOIN editions e ON e.id = i.edition_id
JOIN works w ON w.id = e.work_id
`;

export function mapSource(row: Row | undefined | null, includeText?: string): SourceRecord | null {
  if (!row) return null;
  const id = s(row.id);
  const externalIds = parseJson<Record<string, string>>(row.external_ids_json, {});
  const zkey = externalIds.zotero_key || externalIds.Zotero || '';
  const base: SourceRecord = {
    id,
    workId: s(row.work_id),
    editionId: s(row.edition_id),
    title: s(row.title),
    author: s(row.author),
    workType: s(row.work_type, 'monograph'),
    genre: s(row.genre),
    language: s(row.language, 'zh'),
    sourceRole: s(row.source_role),
    editionTitle: s(row.edition_title),
    editor: s(row.editor),
    publisher: s(row.publisher),
    publishPlace: s(row.publish_place),
    publishYear: s(row.publish_year),
    editionNote: s(row.edition_note),
    label: s(row.label),
    fileName: s(row.file_name),
    relativePath: s(row.relative_path),
    fileUrl: `/api/projects/${s(row.project_id)}/sources/${id}/file`,
    readingPdfUrl: parseJson<Record<string, unknown>>(row.meta_json, {}).readingCopy
      ? `/api/projects/${s(row.project_id)}/sources/${id}/file?reading=pdf`
      : undefined,
    sha256: s(row.sha256),
    mimeType: s(row.mime_type),
    size: Number(row.size ?? 0),
    pageCount: Number(row.page_count ?? 0),
    sourceUrl: s(row.source_url),
    externalIds,
    hasText: Number(row.text_length ?? 0) > 0 || s(row.text_status) === 'ready',
    compositionDateRaw: s(row.composition_date_raw),
    eventDateRaw: s(row.event_date_raw),
    archiveNo: s(row.archive_no),
    sourceNote: s(row.source_note),
    tags: parseJson<string[]>(row.tags_json, []),
    meta: parseJson<Record<string, unknown>>(row.meta_json, {}),
    anchorCount: Number(row.anchor_count ?? 0),
    excerptCount: Number(row.excerpt_count ?? 0),
    zoteroSelectUrl: zkey ? `zotero://select/library/items/${zkey}` : undefined,
    createdAt: s(row.created_at),
    updatedAt: s(row.updated_at),
  };
  if (includeText !== undefined) base.textContent = includeText;
  return base;
}

export function listSources(h: ProjectHandle, filters: { query?: string; genre?: string; tag?: string; limit?: number } = {}): SourceRecord[] {
  const clauses = ['i.deleted_at IS NULL'];
  const params: unknown[] = [];
  if (filters.query?.trim()) {
    const q = `%${filters.query.trim()}%`;
    clauses.push('(w.title LIKE ? OR w.author LIKE ? OR i.label LIKE ? OR i.archive_no LIKE ? OR i.text_content LIKE ? OR i.tags_json LIKE ?)');
    params.push(q, q, q, q, q, q);
  }
  if (filters.genre) {
    clauses.push('w.genre = ?');
    params.push(filters.genre);
  }
  if (filters.tag) {
    clauses.push('i.tags_json LIKE ?');
    params.push(`%"${filters.tag.replace(/"/g, '')}"%`);
  }
  params.push(Math.min(Math.max(filters.limit ?? 500, 1), 5000));
  const rows = h.all(`${SOURCE_SELECT} WHERE ${clauses.join(' AND ')} ORDER BY i.updated_at DESC, w.title ASC LIMIT ?`, params);
  return rows.map((r) => mapSource({ ...r, project_id: h.id })!).filter(Boolean);
}

export function getSource(h: ProjectHandle, itemId: string, includeText = false): SourceRecord | null {
  const row = h.get(`${SOURCE_SELECT} WHERE i.id=? AND i.deleted_at IS NULL`, [itemId]);
  if (!row) return null;
  let text: string | undefined;
  if (includeText) {
    text = h.get<{ text_content: string }>('SELECT text_content FROM items WHERE id=?', [itemId])?.text_content ?? '';
  }
  return mapSource({ ...row, project_id: h.id }, text);
}

const EXCERPT_SELECT = `SELECT * FROM excerpts WHERE deleted_at IS NULL`;

export function hydrateExcerpts(h: ProjectHandle, rows: Row[]): ExcerptCard[] {
  if (!rows.length) return [];
  const ids = rows.map((r) => s(r.id));
  const anchorIds = [...new Set(rows.map((r) => s(r.anchor_id)))];
  const itemIds = [...new Set(rows.map((r) => s(r.item_id)))];
  const anchorMap = new Map<string, AnchorRecord>();
  for (const aid of anchorIds) {
    const a = h.get('SELECT * FROM anchors WHERE id=?', [aid]);
    const mapped = mapAnchor(a);
    if (mapped) anchorMap.set(aid, mapped);
  }
  const sourceMap = new Map<string, SourceRecord>();
  for (const iid of itemIds) {
    const src = getSource(h, iid, false);
    if (src) sourceMap.set(iid, src);
  }
  return rows.map((r) => {
    const anchor = anchorMap.get(s(r.anchor_id)) ?? null;
    const src = sourceMap.get(s(r.item_id));
    return {
      id: s(r.id),
      itemId: s(r.item_id),
      anchorId: s(r.anchor_id),
      quoteText: s(r.quote_text),
      transcription: s(r.transcription),
      note: s(r.note),
      tags: parseJson<string[]>(r.tags_json, []),
      origin: s(r.origin, 'human'),
      originPlugin: s(r.origin_plugin),
      reviewState: (s(r.review_state, 'accepted') as ExcerptCard['reviewState']),
      batchId: s(r.batch_id),
      createdAt: s(r.created_at),
      updatedAt: s(r.updated_at),
      anchor,
      source: src ? {
        itemId: src.id,
        title: src.title,
        author: src.author,
        genre: src.genre,
        editionTitle: src.editionTitle,
        publisher: src.publisher,
        publishYear: src.publishYear,
        archiveNo: src.archiveNo,
        locatorLabel: locatorLabel(anchor),
      } : undefined,
    };
  }).map((c, idx) => (ids[idx] ? c : c));
}

export function listExcerpts(h: ProjectHandle, filters: {
  query?: string; itemId?: string; tag?: string; reviewState?: string; claimId?: string; stance?: string; limit?: number; offset?: number;
} = {}): { items: ExcerptCard[]; total: number } {
  const clauses = ['ex.deleted_at IS NULL'];
  const params: unknown[] = [];
  if (filters.query?.trim()) {
    const q = `%${filters.query.trim()}%`;
    clauses.push('(ex.quote_text LIKE ? OR ex.transcription LIKE ? OR ex.note LIKE ? OR ex.tags_json LIKE ?)');
    params.push(q, q, q, q);
  }
  if (filters.itemId) { clauses.push('ex.item_id=?'); params.push(filters.itemId); }
  if (filters.tag) { clauses.push('ex.tags_json LIKE ?'); params.push(`%"${filters.tag.replace(/"/g, '')}"%`); }
  if (filters.reviewState) { clauses.push('ex.review_state=?'); params.push(filters.reviewState); }
  if (filters.claimId) {
    clauses.push(`EXISTS (SELECT 1 FROM evidence_links el WHERE el.deleted_at IS NULL AND el.target_type='excerpt' AND el.target_id=ex.id AND el.claim_id=?${filters.stance ? ' AND el.stance=?' : ''})`);
    params.push(filters.claimId);
    if (filters.stance) params.push(filters.stance);
  }
  const where = clauses.join(' AND ');
  const total = h.get<{ n: number }>(`SELECT COUNT(*) n FROM excerpts ex WHERE ${where}`, params)?.n ?? 0;
  const limit = Math.min(Math.max(filters.limit ?? 200, 1), 2000);
  const offset = Math.max(filters.offset ?? 0, 0);
  const rows = h.all(`SELECT ex.* FROM excerpts ex WHERE ${where} ORDER BY ex.created_at DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  return { items: hydrateExcerpts(h, rows), total };
}

export function getExcerpt(h: ProjectHandle, id: string): ExcerptCard | null {
  const row = h.get(`${EXCERPT_SELECT} AND id=?`, [id]);
  return row ? hydrateExcerpts(h, [row])[0] ?? null : null;
}

export function getTestimonies(h: ProjectHandle, filters: { id?: string; reviewState?: string; query?: string; limit?: number } = {}, withExcerpts = true): TestimonyRecord[] {
  const clauses = ['deleted_at IS NULL'];
  const params: unknown[] = [];
  if (filters.id) { clauses.push('id=?'); params.push(filters.id); }
  if (filters.reviewState) { clauses.push('review_state=?'); params.push(filters.reviewState); }
  if (filters.query?.trim()) { clauses.push('proposition LIKE ?'); params.push(`%${filters.query.trim()}%`); }
  params.push(Math.min(filters.limit ?? 500, 5000));
  const rows = h.all(`SELECT * FROM testimonies WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT ?`, params);
  return rows.map((r) => {
    const id = s(r.id);
    const links = h.all<{ excerpt_id: string }>('SELECT excerpt_id FROM testimony_excerpts WHERE testimony_id=?', [id]).map((x) => s(x.excerpt_id));
    const rec: TestimonyRecord = {
      id,
      proposition: s(r.proposition),
      voice: s(r.voice),
      speechAct: s(r.speech_act, '叙述'),
      modality: s(r.modality, '实然陈述'),
      polarity: s(r.polarity, '肯定'),
      timeRaw: s(r.time_raw),
      placeRaw: s(r.place_raw),
      reviewState: (s(r.review_state, 'accepted') as TestimonyRecord['reviewState']),
      origin: s(r.origin, 'human'),
      originPlugin: s(r.origin_plugin),
      batchId: s(r.batch_id),
      createdAt: s(r.created_at),
      updatedAt: s(r.updated_at),
      excerptIds: links,
    };
    if (withExcerpts) {
      rec.excerpts = links.map((eid) => getExcerpt(h, eid)).filter((x): x is ExcerptCard => Boolean(x));
    }
    return rec;
  });
}

export function getTestimony(h: ProjectHandle, id: string, withExcerpts = true): TestimonyRecord | null {
  return getTestimonies(h, { id, limit: 1 }, withExcerpts)[0] ?? null;
}

export function mapClaimRow(r: Row): ClaimRecord {
  return {
    id: s(r.id),
    questionId: r.question_id ? s(r.question_id) : null,
    statement: s(r.statement),
    scopeNote: s(r.scope_note),
    status: s(r.status, 'open'),
    confidence: s(r.confidence, 'medium'),
    origin: s(r.origin, 'human'),
    batchId: s(r.batch_id),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listClaims(h: ProjectHandle): ClaimRecord[] {
  const rows = h.all('SELECT * FROM claims WHERE deleted_at IS NULL ORDER BY updated_at DESC');
  return rows.map((r) => {
    const claim = mapClaimRow(r);
    const counts = { support: 0, contradict: 0, qualify: 0, context: 0 };
    for (const row of h.all<{ stance: string; n: number }>('SELECT stance, COUNT(*) n FROM evidence_links WHERE claim_id=? AND deleted_at IS NULL GROUP BY stance', [claim.id])) {
      if (row.stance in counts) counts[row.stance as keyof typeof counts] = Number(row.n);
    }
    claim.counts = counts;
    const warnings: string[] = [];
    if (!counts.support && !counts.qualify) warnings.push('尚无支持证据');
    if (/普遍|皆|尽|从未|全部|完全/.test(claim.statement) && claim.scopeNote.trim().length < 4) warnings.push('含强范围词，建议写明时空适用范围');
    if (counts.contradict > 0 && (claim.status === 'supported' || (claim.status === 'supported_qualified' && counts.qualify === 0))) {
      warnings.push(`仍有 ${counts.contradict} 条反对证据缺少限定或回应`);
    }
    claim.warnings = warnings;
    return claim;
  });
}

export function computeIndependence(h: ProjectHandle, itemIds: string[], includeTentative = true): IndependenceResult {
  const unique = [...new Set(itemIds.filter(Boolean))];
  const parent = new Map<string, string>(unique.map((id) => [id, id]));
  const find = (x: string): string => {
    let cur = x;
    while (parent.get(cur) && parent.get(cur) !== cur) cur = parent.get(cur)!;
    return cur;
  };
  const union = (a: string, b: string) => {
    const ra = find(a); const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  const statusClause = includeTentative ? "status != 'rejected'" : "status = 'confirmed'";
  const rels = h.all<{ from_item_id: string; to_item_id: string }>(
    `SELECT from_item_id, to_item_id FROM source_relations WHERE deleted_at IS NULL AND ${statusClause}`,
  );
  let relationCount = 0;
  const idSet = new Set(unique);
  for (const r of rels) {
    if (idSet.has(r.from_item_id) && idSet.has(r.to_item_id)) union(r.from_item_id, r.to_item_id);
  }
  // Connect two requested items that derive from the same external source node.
  const byTarget = new Map<string, string[]>();
  for (const r of rels) {
    const list = byTarget.get(r.to_item_id) ?? [];
    list.push(r.from_item_id);
    byTarget.set(r.to_item_id, list);
  }
  for (const group of byTarget.values()) {
    const inSet = group.filter((g) => idSet.has(g));
    for (let i = 1; i < inSet.length; i++) union(inSet[0], inSet[i]);
  }
  const grouped = new Map<string, string[]>();
  for (const id of unique) {
    const root = find(id);
    const list = grouped.get(root) ?? [];
    list.push(id);
    grouped.set(root, list);
  }
  const clusters = [...grouped.values()].map((ids, i) => ({ id: `cluster_${i + 1}`, itemIds: ids }));
  return { requestedIds: unique, clusters, clusterCount: clusters.length, itemCount: unique.length, relationCount: rels.length };
}

export function snippetAround(text: string, query: string, radius = 70): string {
  const clean = text.replace(/\s+/g, ' ');
  const idx = clean.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return clean.slice(0, radius * 2);
  const start = Math.max(0, idx - radius);
  const end = Math.min(clean.length, idx + query.length + radius);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}
