import fs from 'node:fs';
import path from 'node:path';
import type { ProjectHandle } from '../db.ts';
import { jsonText, nowIso, parseJson, safeName, sha256, uuid } from '../db.ts';
import { getSource } from '../read-model.ts';

export interface NormalizedEntry {
  title: string;
  author?: string;
  workType?: string;
  genre?: string;
  language?: string;
  editionTitle?: string;
  editor?: string;
  publisher?: string;
  publishPlace?: string;
  publishYear?: string;
  editionNote?: string;
  sourceUrl?: string;
  archiveNo?: string;
  externalIds?: Record<string, string>;
  text?: string;
  fileName?: string;
  mimeType?: string;
  tags?: string[];
  sourceNote?: string;
  meta?: Record<string, unknown>;
  sha256?: string;
}

export interface ImportCounts {
  imported: number;
  updated: number;
  skipped: number;
  sourceIds: string[];
  warnings: string[];
}

export function formatCslPerson(person: unknown): string {
  if (!person) return '';
  if (typeof person === 'string') return person.trim();
  if (typeof person !== 'object') return '';
  const p = person as Record<string, unknown>;
  if (p.literal) return String(p.literal).trim();
  const family = p.family ? String(p.family).trim() : '';
  const given = p.given ? String(p.given).trim() : '';
  if (family && given) return `${family} ${given}`;
  return family || given;
}

export function formatCslPersonList(list: unknown): string {
  if (!Array.isArray(list)) return '';
  return list.map(formatCslPerson).filter(Boolean).join('；');
}

export function cslPublishYear(issued: unknown): string {
  if (!issued || typeof issued !== 'object') return '';
  const obj = issued as Record<string, unknown>;
  const parts = obj['date-parts'];
  if (Array.isArray(parts) && Array.isArray(parts[0]) && parts[0].length > 0 && parts[0][0] != null) {
    return String(parts[0][0]);
  }
  if (obj.raw != null && String(obj.raw).trim()) {
    const raw = String(obj.raw).trim();
    const m = raw.match(/\d{4}/);
    return m ? m[0] : raw;
  }
  return '';
}

function cslTypeToWorkType(type: unknown): string {
  const t = String(type || '').toLowerCase();
  if (t === 'book') return 'monograph';
  if (t === 'article-journal' || t === 'journal-article') return 'journal-article';
  if (t === 'chapter' || t === 'paper-conference') return 'chapter';
  if (t === 'thesis') return 'thesis';
  if (t === 'report') return 'report';
  if (t === 'article') return 'journal-article';
  return t || 'monograph';
}

export function normalizeCslItem(raw: Record<string, unknown>, index = 0): NormalizedEntry {
  const container = raw['container-title'] ? String(raw['container-title']) : '';
  const publisher = raw.publisher ? String(raw.publisher) : '';
  const type = cslTypeToWorkType(raw.type);
  const vol = raw.volume ? String(raw.volume) : '';
  const issue = raw.issue ? String(raw.issue) : '';
  const pages = raw.page ? String(raw.page) : '';
  const noteParts: string[] = [];
  if (container) noteParts.push(`刊名/丛书：${container}`);
  if (vol) noteParts.push(`卷 ${vol}`);
  if (issue) noteParts.push(`期 ${issue}`);
  if (pages) noteParts.push(`页码 ${pages}`);
  if (raw.edition != null && raw.edition !== '') noteParts.push(`版次 ${raw.edition}`);
  if (raw.note) noteParts.push(String(raw.note));

  const externalIds: Record<string, string> = {};
  if (raw.id !== undefined && raw.id !== null && String(raw.id) !== '') externalIds.csl_id = String(raw.id);
  if (raw.zotero_key) externalIds.zotero_key = String(raw.zotero_key);
  if (raw.DOI) externalIds.doi = String(raw.DOI);

  const rawAny = raw as Record<string, any>;
  const publishYear = rawAny.issued
    ? cslPublishYear(rawAny.issued)
    : cslPublishYear({ raw: rawAny.issued || rawAny.year || rawAny.date });

  return {
    title: String(raw.title || `未题名条目 ${index + 1}`).trim(),
    author: formatCslPersonList(raw.author),
    editor: formatCslPersonList(raw.editor),
    workType: type,
    language: raw.language ? String(raw.language) : 'zh',
    editionTitle: raw.edition && Number.isNaN(Number(raw.edition)) ? String(raw.edition) : '',
    publisher: publisher || (type === 'journal-article' ? container : ''),
    publishPlace: raw['publisher-place'] ? String(raw['publisher-place']) : '',
    publishYear,
    editionNote: noteParts.join('；'),
    sourceUrl: raw.URL ? String(raw.URL) : '',
    archiveNo: raw.archive_location ? String(raw.archive_location) : (raw.callNumber ? String(raw.callNumber) : ''),
    externalIds,
  };
}

export function findItemByExternalIds(
  h: ProjectHandle,
  externalIds: Record<string, string>,
  opts: { sha?: string; matchSha?: boolean } = {},
): string | null {
  const entries = Object.entries(externalIds || {}).filter(([, v]) => v !== undefined && v !== null && String(v) !== '');
  const rows = h.all<{ id: string; sha256: string; external_ids_json: string }>(
    'SELECT id, sha256, external_ids_json FROM items WHERE deleted_at IS NULL',
  );
  if (entries.length) {
    for (const [k, v] of entries) {
      const sval = String(v);
      for (const r of rows) {
        const ext = parseJson<Record<string, unknown>>(r.external_ids_json, {});
        if (ext && ext[k] !== undefined && String(ext[k]) === sval) return r.id;
      }
    }
  }
  if (opts.matchSha !== false && opts.sha) {
    const bySha = rows.find((r) => r.sha256 && r.sha256 === opts.sha);
    if (bySha) return bySha.id;
  }
  return null;
}

export function upsertBibliographicEntries(h: ProjectHandle, entries: NormalizedEntry[]): ImportCounts {
  const result: ImportCounts = { imported: 0, updated: 0, skipped: 0, sourceIds: [], warnings: [] };

  for (const entry of entries) {
    const title = String(entry.title || '').trim();
    if (!title) {
      result.warnings.push('跳过一条无题名（title）的书目记录');
      continue;
    }
    const externalIds = { ...(entry.externalIds || {}) };
    const hasExt = Object.values(externalIds).some((v) => v && String(v).trim());
    const sha = entry.sha256 || sha256(`biblio:${JSON.stringify(externalIds)}:${title}:${entry.publishYear || ''}`);
    if (!hasExt && !externalIds.csl_id) {
      externalIds.csl_id = `sha-${sha.slice(0, 16)}`;
    }

    const outcome = h.transaction(() => {
      const now = nowIso();
      const existingId = findItemByExternalIds(h, externalIds, { sha, matchSha: true });
      const author = entry.author ?? '';
      const publisher = entry.publisher ?? '';
      const publishYear = entry.publishYear ?? '';
      const publishPlace = entry.publishPlace ?? '';
      const editionNote = entry.editionNote ?? '';
      const editionTitle = entry.editionTitle ?? '';
      const editor = entry.editor ?? '';
      const workType = entry.workType || 'monograph';
      const genre = entry.genre ?? '';
      const language = entry.language || 'zh';
      const sourceUrl = entry.sourceUrl || '';
      const archiveNo = entry.archiveNo || '';

      if (existingId) {
        const item = h.get<{ edition_id: string; external_ids_json: string; source_url: string; archive_no: string; meta_json: string }>(
          'SELECT edition_id, external_ids_json, source_url, archive_no, meta_json FROM items WHERE id=?', [existingId],
        );
        const edition = item ? h.get<{ work_id: string }>('SELECT work_id FROM editions WHERE id=?', [item.edition_id]) : undefined;
        const mergedExt = { ...parseJson<Record<string, string>>(item?.external_ids_json, {}), ...externalIds };
        if (item && edition) {
          h.run(
            `UPDATE works SET title=?, author=?, work_type=?, genre=?, language=?, updated_at=? WHERE id=?`,
            [title, author, workType, genre, language, now, edition.work_id],
          );
          h.run(
            `UPDATE editions SET title=?, editor=?, publisher=?, publish_place=?, publish_year=?, edition_note=?, updated_at=? WHERE id=?`,
            [editionTitle, editor, publisher, publishPlace, publishYear, editionNote, now, item.edition_id],
          );
          const meta = { ...parseJson<Record<string, unknown>>(item.meta_json, {}), ...(entry.meta || {}) };
          h.run(
            `UPDATE items SET source_url=?, external_ids_json=?, archive_no=?, meta_json=?, updated_at=? WHERE id=?`,
            [sourceUrl || item.source_url || '', jsonText(mergedExt), archiveNo || item.archive_no || '', jsonText(meta), now, existingId],
          );
          h.audit({
            action: 'integration/import-source',
            targetType: 'item',
            targetId: existingId,
            after: { title, author, publishYear, publisher, externalIds: mergedExt },
          });
          h.emit('source.updated', { itemId: existingId, source: 'bibliography' });
          return { id: existingId, status: 'updated' as const };
        }
      }

      const workId = uuid();
      const editionId = uuid();
      const itemId = uuid();
      h.run(
        `INSERT INTO works(id, title, author, work_type, genre, language, source_role, meta_json, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?)`,
        [workId, title, author, workType, genre, language, '', jsonText({}), now, now],
      );
      h.run(
        `INSERT INTO editions(id, work_id, title, editor, publisher, publish_place, publish_year, edition_note, version_kind, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?, 'edition', ?, ?)`,
        [editionId, workId, editionTitle, editor, publisher, publishPlace, publishYear, editionNote, now, now],
      );
      h.run(
        `INSERT INTO items(id, edition_id, label, file_name, relative_path, sha256, mime_type, size, page_count, source_url,
          external_ids_json, text_content, text_status, archive_no, source_note, tags_json, meta_json, created_at, updated_at)
         VALUES(?,?, '', '', '', ?, ?, 0, 0, ?, ?, '', 'none', ?, ?, ?, ?, ?, ?)`,
        [
          itemId, editionId, sha, 'application/x-bibliographic', sourceUrl, jsonText(externalIds), archiveNo,
          entry.sourceNote || '', jsonText(entry.tags || []), jsonText(entry.meta || {}), now, now,
        ],
      );
      h.audit({
        action: 'integration/import-source',
        targetType: 'item',
        targetId: itemId,
        after: { title, author, publishYear, publisher, externalIds },
      });
      h.emit('source.created', { itemId, source: 'bibliography' });
      return { id: itemId, status: 'imported' as const };
    });

    outcome && (outcome.status === 'imported' ? result.imported++ : result.updated++);
    if (outcome) result.sourceIds.push(outcome.id);
  }
  return result;
}

export function writeTextToItem(
  h: ProjectHandle,
  itemId: string,
  text: string,
  fileName: string,
  mimeType: string,
): { sha: string; relativePath: string } {
  const sha = sha256(Buffer.from(text, 'utf8'));
  const safeFile = safeName(fileName || 'document.txt');
  const dir = path.join(h.subdir('originals'), sha);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, safeFile);
  if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, Buffer.from(text, 'utf8'));
  const relativePath = path.relative(h.folder, filePath).split(path.sep).join('/');
  const now = nowIso();
  h.run(
    `UPDATE items SET file_name=?, relative_path=?, sha256=?, mime_type=?, size=?, page_count=1, text_content=?, text_status='ready', updated_at=? WHERE id=?`,
    [safeFile, relativePath, sha, mimeType, Buffer.byteLength(text, 'utf8'), text, now, itemId],
  );
  h.run('DELETE FROM item_pages WHERE item_id=?', [itemId]);
  h.run('INSERT INTO item_pages(item_id, page, page_label, text) VALUES(?, 1, ?, ?)', [itemId, '1', text]);
  h.run('DELETE FROM item_pages_fts WHERE item_id=?', [itemId]);
  h.run('INSERT INTO item_pages_fts(item_id, page, content) VALUES(?, 1, ?)', [itemId, text]);
  return { sha, relativePath };
}

export function upsertTextMaterial(
  h: ProjectHandle,
  opts: {
    title: string;
    text: string;
    author?: string;
    fileName?: string;
    mimeType?: string;
    externalIds?: Record<string, string>;
    sourceNote?: string;
    matchSha?: boolean;
    skipIfUnchanged?: boolean;
  },
): { itemId: string; status: 'imported' | 'updated' | 'skipped'; sha: string } {
  const text = opts.text ?? '';
  const sha = sha256(Buffer.from(text, 'utf8'));
  const mimeType = opts.mimeType || 'text/plain';
  const fileName = opts.fileName || `${safeName(opts.title || 'untitled', 50)}.${mimeType === 'text/markdown' ? 'md' : 'txt'}`;
  const externalIds = opts.externalIds || {};
  const existingId = findItemByExternalIds(h, externalIds, { sha, matchSha: opts.matchSha !== false });

  if (existingId) {
    const row = h.get<{ sha256: string; edition_id: string }>('SELECT sha256, edition_id FROM items WHERE id=?', [existingId]);
    if (row?.sha256 === sha && opts.skipIfUnchanged !== false) {
      return { itemId: existingId, status: 'skipped', sha };
    }
    h.transaction(() => {
      writeTextToItem(h, existingId, text, fileName, mimeType);
      const item = h.get<{ external_ids_json: string }>('SELECT external_ids_json FROM items WHERE id=?', [existingId]);
      const merged = { ...parseJson<Record<string, string>>(item?.external_ids_json, {}), ...externalIds };
      h.run('UPDATE items SET external_ids_json=? WHERE id=?', [jsonText(merged), existingId]);
      h.audit({
        action: 'integration/import-text',
        targetType: 'item',
        targetId: existingId,
        before: { sha256: row?.sha256 },
        after: { sha256: sha, title: opts.title, externalIds: merged },
      });
      h.emit('source.updated', { itemId: existingId, textUpdated: true });
    });
    return { itemId: existingId, status: 'updated', sha };
  }

  return h.transaction(() => {
    const now = nowIso();
    const workId = uuid();
    const editionId = uuid();
    const itemId = uuid();
    h.run(
      `INSERT INTO works(id, title, author, work_type, genre, language, source_role, meta_json, created_at, updated_at)
       VALUES(?,?,?, 'monograph', '', 'zh', '', '{}', ?, ?)`,
      [workId, opts.title || path.basename(fileName, path.extname(fileName)), opts.author || '', now, now],
    );
    h.run(
      `INSERT INTO editions(id, work_id, title, editor, publisher, publish_place, publish_year, edition_note, version_kind, created_at, updated_at)
       VALUES(?,?, '', '', '', '', '', '', 'edition', ?, ?)`,
      [editionId, workId, now, now],
    );
    h.run(
      `INSERT INTO items(id, edition_id, label, file_name, relative_path, sha256, mime_type, size, page_count, source_url,
        external_ids_json, text_content, text_status, archive_no, source_note, tags_json, meta_json, created_at, updated_at)
       VALUES(?,?, '', '', '', ?, ?, 0, 1, '', ?, ?, 'ready', '', ?, '[]', '{}', ?, ?)`,
      [itemId, editionId, sha, mimeType, jsonText(externalIds), text, opts.sourceNote || '', now, now],
    );
    const written = writeTextToItem(h, itemId, text, fileName, mimeType);
    h.audit({
      action: 'integration/import-text',
      targetType: 'item',
      targetId: itemId,
      after: { title: opts.title, sha256: written.sha, externalIds },
    });
    h.emit('source.created', { itemId, source: 'text-import' });
    return { itemId, status: 'imported' as const, sha };
  });
}

export interface BibtexRecord {
  entryType: string;
  key: string;
  fields: Record<string, string>;
}

function cleanBibValue(value: string): string {
  let s = value.trim();
  while (s.length >= 2 && s.startsWith('{') && s.endsWith('}')) {
    let depth = 0;
    let wraps = true;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '{') depth++;
      else if (s[i] === '}') depth--;
      if (depth === 0 && i < s.length - 1) { wraps = false; break; }
    }
    if (!wraps) break;
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/[{}]/g, '');
  s = s.replace(/\\([&%])/g, '$1').replace(/~/g, ' ').replace(/\\---/g, '—');
  return s.replace(/\s+/g, ' ').trim();
}

export function parseBibtex(input: string): { entries: BibtexRecord[]; warnings: string[] } {
  const text = String(input || '');
  const entries: BibtexRecord[] = [];
  const warnings: string[] = [];
  let i = 0;
  const n = text.length;

  const skipSpaceAndComments = () => {
    while (i < n) {
      if (/\s/.test(text[i])) { i++; continue; }
      if (text[i] === '%') {
        while (i < n && text[i] !== '\n') i++;
        continue;
      }
      break;
    }
  };

  const skipBalanced = (open: string, close: string) => {
    if (text[i] !== open) {
      while (i < n && text[i] !== '\n') i++;
      return;
    }
    let depth = 0;
    while (i < n) {
      const ch = text[i];
      if (ch === '%') {
        while (i < n && text[i] !== '\n') i++;
        continue;
      }
      if (ch === open) depth++;
      else if (ch === close) {
        depth--;
        if (depth === 0) { i++; return; }
      }
      i++;
    }
    warnings.push('BibTeX 存在未闭合的块');
  };

  while (i < n) {
    skipSpaceAndComments();
    if (i >= n) break;
    if (text[i] !== '@') { i++; continue; }
    i++;
    skipSpaceAndComments();
    const typeStart = i;
    while (i < n && /[A-Za-z]/.test(text[i])) i++;
    const entryType = text.slice(typeStart, i).toLowerCase();
    skipSpaceAndComments();
    if (!entryType || (text[i] !== '{' && text[i] !== '(')) {
      while (i < n && text[i] !== '\n') i++;
      if (entryType) warnings.push(`忽略无法识别的 BibTeX 指令 @${entryType}`);
      continue;
    }
    const open = text[i];
    const close = open === '{' ? '}' : ')';
    if (entryType === 'comment' || entryType === 'preamble' || entryType === 'string') {
      skipBalanced(open, close);
      continue;
    }
    i++;
    skipSpaceAndComments();
    const keyStart = i;
    while (i < n && text[i] !== ',' && text[i] !== close) i++;
    const key = text.slice(keyStart, i).trim();
    if (text[i] === close) { i++; continue; }
    if (text[i] === ',') i++;

    const fields: Record<string, string> = {};
    let closed = false;
    while (i < n) {
      skipSpaceAndComments();
      while (text[i] === ',') { i++; skipSpaceAndComments(); }
      if (text[i] === close) { i++; closed = true; break; }
      if (i >= n) break;
      const fStart = i;
      while (i < n && /[A-Za-z0-9_:-]/.test(text[i])) i++;
      const fieldName = text.slice(fStart, i).toLowerCase();
      skipSpaceAndComments();
      if (!fieldName || text[i] !== '=') {
        if (i < n && text[i] !== close) i++;
        continue;
      }
      i++;
      skipSpaceAndComments();
      let rawValue = '';
      if (text[i] === '{') {
        i++;
        let depth = 1;
        const valStart = i;
        while (i < n && depth > 0) {
          if (text[i] === '\\') { i += 2; continue; }
          if (text[i] === '{') depth++;
          else if (text[i] === '}') depth--;
          i++;
        }
        rawValue = text.slice(valStart, Math.max(valStart, i - 1));
      } else if (text[i] === '"') {
        i++;
        let braceDepth = 0;
        const valStart = i;
        while (i < n) {
          const ch = text[i];
          if (ch === '\\') { i += 2; continue; }
          if (ch === '{') braceDepth++;
          else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
          else if (ch === '"' && braceDepth === 0) break;
          i++;
        }
        rawValue = text.slice(valStart, i);
        if (text[i] === '"') i++;
      } else {
        const valStart = i;
        while (i < n && text[i] !== ',' && text[i] !== close && !/\s/.test(text[i])) i++;
        rawValue = text.slice(valStart, i);
      }
      fields[fieldName] = cleanBibValue(rawValue);
      skipSpaceAndComments();
    }
    if (!closed) warnings.push(`BibTeX 条目 ${key || '(无 key)'} 括号未闭合，已尽力解析`);
    if (key) entries.push({ entryType, key, fields });
  }
  return { entries, warnings };
}

export function bibtexToNormalized(rec: BibtexRecord): NormalizedEntry {
  const f = rec.fields;
  const authors = f.author
    ? f.author.split(/\s+and\s+/i).map((a) => a.trim()).filter(Boolean).join('；')
    : '';
  const typeMap: Record<string, string> = {
    article: 'journal-article',
    book: 'monograph',
    booklet: 'monograph',
    inbook: 'chapter',
    incollection: 'chapter',
    inproceedings: 'chapter',
    conference: 'chapter',
    phdthesis: 'thesis',
    mastersthesis: 'thesis',
    techreport: 'report',
    manual: 'monograph',
    unpublished: 'manuscript',
  };
  const workType = typeMap[rec.entryType] || rec.entryType || 'monograph';
  const noteParts: string[] = [];
  if (f.journal) noteParts.push(`刊名：${f.journal}`);
  if (f.volume) noteParts.push(`卷 ${f.volume}`);
  if (f.number) noteParts.push(`期 ${f.number}`);
  if (f.pages) noteParts.push(`页码 ${f.pages.replace(/---/g, '--')}`);
  if (f.note) noteParts.push(f.note);
  if (f.archive) noteParts.push(`馆藏：${f.archive}`);

  const externalIds: Record<string, string> = { bibtex_key: rec.key };
  if (f.doi) externalIds.doi = f.doi;
  if (f.isbn) externalIds.isbn = f.isbn;

  return {
    title: f.title || rec.key,
    author: authors,
    workType,
    language: f.language || 'zh',
    editionTitle: f.edition || '',
    publisher: f.publisher || (workType === 'journal-article' ? f.journal || '' : ''),
    publishPlace: f.address || f.location || '',
    publishYear: f.year || '',
    editionNote: noteParts.join('；'),
    sourceUrl: f.url || '',
    archiveNo: f.archive || '',
    externalIds,
    meta: rec.entryType ? { bibtexType: rec.entryType } : {},
  };
}

export function getSourceSafe(h: ProjectHandle, itemId: string) {
  return getSource(h, itemId, false);
}
