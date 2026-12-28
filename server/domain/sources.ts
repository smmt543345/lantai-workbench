import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProjectHandle } from '../db.ts';
import { jsonText, nowIso, safeName, sha256 as dbSha256, uuid } from '../db.ts';
import { getExcerpt, getSource, mapAnchor } from '../read-model.ts';
import type { AnchorInput, AnchorRecord, ExcerptCard, SourceRecord } from '../../src/shared/types.ts';
import { classifyImportFile } from '../../src/shared/import-kinds.ts';
import { parseJson } from '../db.ts';
import {
  decodeTextBuffer, htmlToPlainText, extractDocxPages, extractEpubPages, convertOfficeToPdf,
} from './import-extractors.ts';
import {
  HttpError, insertAnchor, parseTags, requireSource, s, syncItemPagesFts, writeOriginalFile,
} from './common.ts';

type Row = Record<string, unknown>;

export function decodeOriginalName(name: string): string {
  if (!name) return 'source';
  try {
    const converted = Buffer.from(name, 'latin1').toString('utf8');
    if (!converted.includes('�') && /[一-龥]/.test(converted)) return converted;
  } catch {
    // keep original
  }
  return name;
}

export function inferMime(fileName: string, fallback = ''): string {
  const ext = path.extname(fileName).toLowerCase();
  const map: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.md': 'text/markdown', '.markdown': 'text/markdown', '.txt': 'text/plain', '.text': 'text/plain', '.log': 'text/plain',
    '.csv': 'text/csv', '.tsv': 'text/tab-separated-values', '.json': 'application/json', '.jsonl': 'application/json',
    '.html': 'text/html', '.htm': 'text/html', '.xml': 'application/xml', '.tei': 'application/xml',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.bmp': 'image/bmp',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.doc': 'application/msword', '.wps': 'application/vnd.ms-works', '.odt': 'application/vnd.oasis.opendocument.text', '.rtf': 'application/rtf',
    '.epub': 'application/epub+zip', '.zip': 'application/zip', '.ris': 'application/x-research-info-systems', '.bib': 'application/x-bibtex',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xls': 'application/vnd.ms-excel',
  };
  return map[ext] || fallback || 'application/octet-stream';
}

const OFFICE_EXTS = new Set(['.doc', '.docx', '.wps', '.odt', '.rtf']);
const HTML_EXTS = new Set(['.html', '.htm', '.xml', '.tei', '.xhtml']);

interface ExtractionOutcome {
  pages: Array<{ page: number; text: string; pageLabel?: string }>;
  pageCount: number;
  textContent: string;
  textStatus: string;
  warnings: string[];
  metaExtra: Record<string, unknown>;
  readingPdfBuffer?: Buffer;
}

async function extractUploadContent(buf: Buffer, originalName: string, mimeType: string, parseMode?: string, libreOfficePath?: string): Promise<ExtractionOutcome> {
  const ext = path.extname(originalName).toLowerCase();
  const category = classifyImportFile(originalName, mimeType).category;
  const warnings: string[] = [];
  const metaExtra: Record<string, unknown> = { fileCategory: category };

  if (parseMode === 'attachment') {
    metaExtra.attachmentOnly = true;
    return { pages: [], pageCount: 0, textContent: '', textStatus: 'none', warnings: [], metaExtra };
  }

  if (category === 'pdf' || ext === '.pdf') {
    const extracted = await extractPdfPages(buf);
    warnings.push(...extracted.warnings);
    const pages = extracted.pages;
    const pageCount = extracted.pageCount || pages.length;
    const padded = !pages.length && pageCount > 0 ? Array.from({ length: pageCount }, (_, i) => ({ page: i + 1, text: '' })) : pages;
    const textContent = padded.map((p) => p.text).join('\n\n');
    return { pages: padded, pageCount, textContent, textStatus: textContent.trim() ? 'ready' : 'empty', warnings, metaExtra };
  }

  if (OFFICE_EXTS.has(ext)) {
    const converted = await convertOfficeToPdf(buf, originalName, { libreOfficePath, timeoutMs: 60000 });
    if (converted.ok && converted.buffer) {
      const extracted = await extractPdfPages(converted.buffer);
      const pdfPages = extracted.pages.map((p, idx) => ({ page: p.page || idx + 1, text: p.text, pageLabel: `阅读版第 ${p.page || idx + 1} 页` }));
      const pageCount = extracted.pageCount || pdfPages.length;
      const padded = !pdfPages.length && pageCount > 0 ? Array.from({ length: pageCount }, (_, i) => ({ page: i + 1, text: '', pageLabel: `阅读版第 ${i + 1} 页` })) : pdfPages;
      const textContent = padded.map((p) => p.text).join('\n\n');
      metaExtra.readingCopyConverter = 'libreoffice';
      metaExtra.readingCopyNote = '分页与页码对应由本机 LibreOffice 从原件转换的派生 PDF 阅读版；原始办公文件完整保留，正式引用时请核对原书页码。';
      warnings.push('办公文件已在本地转成派生 PDF 阅读版（页码以阅读版为准，原件未改动）');
      if (!textContent.trim()) warnings.push('转换后的阅读版未抽取到文本层，可在原图模式框选摘录');
      return { pages: padded, pageCount, textContent, textStatus: textContent.trim() ? 'ready' : 'empty', warnings, metaExtra, readingPdfBuffer: converted.buffer };
    }

    if (ext === '.docx') {
      const docx = extractDocxPages(buf);
      if (docx.pages.length) {
        const textContent = docx.pages.map((p) => p.text).join('\n\n');
        warnings.push(`未生成分页 PDF 阅读版（${converted.error || 'LibreOffice 不可用'}），已直接抽取 DOCX 正文供检索；分段标签非原书页码`);
        return { pages: docx.pages, pageCount: docx.pageCount, textContent, textStatus: 'ready', warnings, metaExtra };
      }
    }
    warnings.push(`办公文件原件已保存，但暂未生成阅读版（${converted.error || '未安装 LibreOffice'}）。可下载原件查看，或在卡片上重试生成阅读版`);
    return { pages: [], pageCount: 0, textContent: '', textStatus: 'none', warnings, metaExtra };
  }

  if (category === 'epub' || ext === '.epub') {
    const epub = extractEpubPages(buf);
    warnings.push(...(epub.warnings || []));
    const textContent = epub.pages.map((p) => p.text).join('\n\n');
    if (epub.pages.length) metaExtra.epubChapterCount = epub.pages.length;
    return {
      pages: epub.pages, pageCount: epub.pageCount || epub.pages.length, textContent,
      textStatus: textContent.trim() ? 'ready' : 'empty', warnings, metaExtra,
    };
  }

  const isHtml = HTML_EXTS.has(ext) || mimeType.includes('html');
  const isPlain = category === 'text' || isHtml || mimeType.startsWith('text/');
  if (isPlain) {
    const decoded = decodeTextBuffer(buf);
    metaExtra.encoding = decoded.encoding;
    if (decoded.warning) warnings.push(decoded.warning);
    const clean = isHtml ? htmlToPlainText(decoded.text) : decoded.text;
    const pages = clean ? [{ page: 1, text: clean }] : [];
    return { pages, pageCount: 1, textContent: clean, textStatus: clean.trim() ? 'ready' : 'empty', warnings, metaExtra };
  }

  if (category === 'image') {
    return { pages: [], pageCount: 0, textContent: '', textStatus: 'none', warnings, metaExtra };
  }

  warnings.push('该格式原件已完整保存（暂未自动抽取正文）。可在材料卡上下载查看，或补传/转换阅读版后再做锚点摘录');
  return { pages: [], pageCount: 0, textContent: '', textStatus: 'none', warnings, metaExtra };
}

function resolvePdfjsRoot(): string {
  const candidates = [
    process.env.HW_PDFJS_DIR,
    path.resolve('node_modules/pdfjs-dist'),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../node_modules/pdfjs-dist'),
  ].filter((p): p is string => Boolean(p));
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'cmaps'))) return dir;
  }
  return candidates[candidates.length - 1] || path.resolve('node_modules/pdfjs-dist');
}

export function extractPdfPages(buf: Buffer): Promise<{ pages: Array<{ page: number; text: string }>; pageCount: number; warnings: string[] }> {
  const warnings: string[] = [];
  return (async () => {
    try {
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const pdfjsRoot = resolvePdfjsRoot();
      const loadingTask = (pdfjs as any).getDocument({
        data: new Uint8Array(buf),
        isEvalSupported: false,
        useWorkerFetch: false,
        cMapUrl: path.join(pdfjsRoot, 'cmaps') + '/',
        cMapPacked: true,
        standardFontDataUrl: path.join(pdfjsRoot, 'standard_fonts') + '/',
        verbosity: 0,
      });
      const pdf = await loadingTask.promise;
      const pages: Array<{ page: number; text: string }> = [];
      for (let p = 1; p <= pdf.numPages; p++) {
        const page = await pdf.getPage(p);
        const tc = await page.getTextContent();
        let text = '';
        for (const item of tc.items as any[]) {
          if (typeof item?.str !== 'string') continue;
          text += item.str;
          if (item.hasEOL) text += '\n';
          else text += ' ';
        }
        text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
        pages.push({ page: p, text });
      }
      const pageCount = pdf.numPages;
      await loadingTask.destroy();
      const nonEmpty = pages.filter((p) => p.text.length > 0).length;
      if (nonEmpty === 0) warnings.push('PDF 未抽取到文本（可能为扫描件），可在阅读器中框图建立选区锚点或回传页文本');
      return { pages, pageCount, warnings };
    } catch (err) {
      warnings.push(`PDF 文本抽取失败：${err instanceof Error ? err.message : String(err)}`);
      return { pages: [], pageCount: 0, warnings };
    }
  })();
}

function writePagesAndText(
  h: ProjectHandle,
  itemId: string,
  pages: Array<{ page: number; text: string; pageLabel?: string }>,
  options: { replaceAll?: boolean; minPageCount?: number } = {},
): { textContent: string; pageCount: number } {
  if (options.replaceAll) h.run('DELETE FROM item_pages WHERE item_id=?', [itemId]);
  for (const p of pages) {
    const num = Number(p.page);
    if (!Number.isFinite(num) || num < 1) continue;
    const pg = Math.floor(num);
    h.run(
      `INSERT INTO item_pages(item_id, page, page_label, text) VALUES(?,?,?,?)
       ON CONFLICT(item_id, page) DO UPDATE SET
         text=excluded.text,
         page_label=CASE WHEN excluded.page_label != '' THEN excluded.page_label ELSE item_pages.page_label END`,
      [itemId, pg, p.pageLabel || '', s(p.text)],
    );
  }
  const rows = h.all<{ page: number; text: string }>('SELECT page, text FROM item_pages WHERE item_id=? ORDER BY page ASC', [itemId]);
  const textContent = rows.map((r) => r.text).join('\n\n');
  const prev = h.get<{ page_count: number; text_status: string }>('SELECT page_count, text_status FROM items WHERE id=?', [itemId]);
  const maxRowPage = rows.length ? Math.max(...rows.map((r) => Number(r.page))) : 0;
  const pageCount = Math.max(Number(prev?.page_count || 0), Number(options.minPageCount || 0), maxRowPage);
  const textStatus = textContent.trim() ? 'ready' : (prev?.text_status || 'empty');
  h.run('UPDATE items SET text_content=?, page_count=?, text_status=?, updated_at=? WHERE id=?', [
    textContent, pageCount, textStatus, nowIso(), itemId,
  ]);
  syncItemPagesFts(h, itemId);
  return { textContent, pageCount };
}

export interface CreateSourceInput {
  workId?: string;
  editionId?: string;
  title?: string;
  author?: string;
  workType?: string;
  genre?: string;
  language?: string;
  sourceRole?: string;
  editionTitle?: string;
  editor?: string;
  publisher?: string;
  publishPlace?: string;
  publishYear?: string;
  editionNote?: string;
  label?: string;
  fileName?: string;
  relativePath?: string;
  sha256?: string;
  mimeType?: string;
  sourceUrl?: string;
  externalIds?: Record<string, string>;
  compositionDateRaw?: string;
  eventDateRaw?: string;
  archiveNo?: string;
  sourceNote?: string;
  tags?: unknown;
  meta?: Record<string, unknown>;
  text?: string;
  pages?: Array<{ page: number; text: string; pageLabel?: string }>;
  pageCount?: number;
  textStatus?: string;
  size?: number;
  existingSha256?: string;
}

function findDuplicateBySha(h: ProjectHandle, sha: string): SourceRecord | null {
  if (!sha) return null;
  const row = h.get<{ id: string }>(
    'SELECT id FROM items WHERE sha256=? AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1',
    [sha],
  );
  return row ? getSource(h, row.id, false) : null;
}

function deduplicatedResult(src: SourceRecord, warnings?: string[]): SourceRecord {
  const out: SourceRecord & { warnings?: string[] } = {
    ...src,
    meta: { ...src.meta, deduplicated: true },
  };
  if (warnings?.length) out.warnings = warnings;
  return out;
}

function insertSourceRows(h: ProjectHandle, input: CreateSourceInput): string {
  const now = nowIso();
  let workId = input.workId ? s(input.workId) : '';
  if (workId) {
    const w = h.get('SELECT id FROM works WHERE id=? AND deleted_at IS NULL', [workId]);
    if (!w) throw new HttpError(400, `指定的著作 workId 不存在：${workId}`);
  }
  let editionId = input.editionId ? s(input.editionId) : '';
  if (editionId) {
    const ed = h.get<{ work_id: string }>('SELECT work_id FROM editions WHERE id=?', [editionId]);
    if (!ed) throw new HttpError(400, `指定的版本 editionId 不存在：${editionId}`);
    if (!workId) workId = s(ed.work_id);
  }

  if (!workId) {
    workId = uuid();
    h.run(
      `INSERT INTO works(id, title, author, work_type, genre, language, source_role, meta_json, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      [
        workId, s(input.title) || '未命名材料', s(input.author), s(input.workType, 'monograph'),
        s(input.genre), s(input.language, 'zh'), s(input.sourceRole), jsonText({}), now, now,
      ],
    );
  }
  if (!editionId) {
    editionId = uuid();
    h.run(
      `INSERT INTO editions(id, work_id, title, editor, publisher, publish_place, publish_year, edition_note, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      [
        editionId, workId, s(input.editionTitle), s(input.editor), s(input.publisher),
        s(input.publishPlace), s(input.publishYear), s(input.editionNote), now, now,
      ],
    );
  }

  const itemId = uuid();
  const textContent = input.text !== undefined ? String(input.text) : '';
  const hasPagesInput = Array.isArray(input.pages) && input.pages.length > 0;
  const pageCount = hasPagesInput
    ? Math.max(...input.pages!.map((p) => Number(p.page) || 0))
    : (input.pageCount !== undefined ? Number(input.pageCount) : (input.text !== undefined ? 1 : 0));
  const textStatus = input.textStatus || (textContent.trim() || hasPagesInput ? 'ready' : 'none');
  const mimeType = input.mimeType || 'text/plain';
  const relativePath = s(input.relativePath);
  const sha = s(input.sha256 || input.existingSha256);

  h.run(
    `INSERT INTO items(id, edition_id, label, file_name, relative_path, sha256, mime_type, size, page_count,
      source_url, external_ids_json, text_content, text_status, composition_date_raw, event_date_raw,
      archive_no, source_note, tags_json, meta_json, created_at, updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      itemId, editionId, s(input.label), s(input.fileName), relativePath, sha, mimeType,
      Number(input.size ?? (textContent ? Buffer.byteLength(textContent, 'utf8') : 0)), pageCount,
      s(input.sourceUrl), jsonText(input.externalIds ?? {}), textContent, textStatus,
      s(input.compositionDateRaw), s(input.eventDateRaw), s(input.archiveNo), s(input.sourceNote),
      jsonText(parseTags(input.tags)), jsonText(input.meta ?? {}), now, now,
    ],
  );

  if (hasPagesInput) {
    writePagesAndText(h, itemId, input.pages!);
    if (input.pageCount !== undefined) {
      h.run('UPDATE items SET page_count=? WHERE id=?', [Number(input.pageCount), itemId]);
    }
  } else if (input.text !== undefined) {
    writePagesAndText(h, itemId, [{ page: 1, text: textContent }]);
    if (input.pageCount && Number(input.pageCount) !== 1) {
      h.run('UPDATE items SET page_count=? WHERE id=?', [Number(input.pageCount), itemId]);
    }
  }
  return itemId;
}

export function createSourceFromJson(h: ProjectHandle, body: CreateSourceInput): SourceRecord {
  let shaHex = body.sha256 || '';
  let originalRel = '';
  let buf: Buffer | null = null;
  if (body.text !== undefined) {
    buf = Buffer.from(String(body.text), 'utf8');
    shaHex = dbSha256(buf);
    const existing = findDuplicateBySha(h, shaHex);
    if (existing) return deduplicatedResult(existing);
  }

  if (buf && shaHex) {
    const fn = safeName(body.fileName || `${s(body.title) || 'text'}.txt`);
    originalRel = writeOriginalFile(h, shaHex, fn, buf);
  }

  let createdId = '';
  h.transaction(() => {
    createdId = insertSourceRows(h, {
      ...body,
      sha256: shaHex,
      relativePath: originalRel || body.relativePath || '',
      mimeType: body.mimeType || (body.fileName?.endsWith('.md') ? 'text/markdown' : 'text/plain'),
      text: body.text !== undefined ? body.text : undefined,
      textStatus: body.text !== undefined && body.text.trim() ? 'ready' : body.textStatus,
    });
    h.audit({
      action: 'source.create', targetType: 'item', targetId: createdId,
      after: { itemId: createdId, title: body.title, sha256: shaHex },
    });
  });
  h.emit('source.created', { itemId: createdId });
  return getSource(h, createdId, false)!;
}

export interface UploadFields {
  [key: string]: unknown;
}

export async function importUploadedSource(
  h: ProjectHandle,
  file: { buffer: Buffer; originalname: string; mimetype?: string },
  fields: UploadFields,
): Promise<SourceRecord> {
  const buf = file.buffer;
  const originalName = safeName(decodeOriginalName(file.originalname));
  const mimeType = file.mimetype && file.mimetype !== 'application/octet-stream' ? file.mimetype : inferMime(originalName, file.mimetype);
  const parseMode = fields.parseMode !== undefined ? String(fields.parseMode) : undefined;
  const shaHex = dbSha256(buf);
  const existing = fields.skipDedup === true ? null : findDuplicateBySha(h, shaHex);
  if (existing) return deduplicatedResult(existing);

  const relativePath = writeOriginalFile(h, shaHex, originalName, buf);
  const outcome = await extractUploadContent(buf, originalName, mimeType, parseMode, fields.libreOfficePath ? String(fields.libreOfficePath) : undefined);
  const warnings = outcome.warnings;
  const meta: Record<string, unknown> = { ...outcome.metaExtra };
  if (warnings.length) meta.warnings = warnings;

  const pagesForDb = outcome.pages.map((p) => ({ page: p.page, text: p.text, pageLabel: p.pageLabel }));
  const tags = parseTags(fields.tags);

  let createdId = '';
  h.transaction(() => {
    createdId = insertSourceRows(h, {
      workId: fields.workId ? s(fields.workId) : undefined,
      editionId: fields.editionId ? s(fields.editionId) : undefined,
      title: s(fields.title) || originalName.replace(/\.[^.]+$/, ''),
      author: s(fields.author),
      workType: s(fields.workType, 'monograph'),
      genre: s(fields.genre),
      language: s(fields.language, 'zh'),
      sourceRole: s(fields.sourceRole),
      editionTitle: s(fields.editionTitle),
      editor: s(fields.editor),
      publisher: s(fields.publisher),
      publishPlace: s(fields.publishPlace),
      publishYear: s(fields.publishYear),
      editionNote: s(fields.editionNote),
      label: s(fields.label),
      fileName: originalName,
      relativePath,
      sha256: shaHex,
      mimeType,
      size: buf.length,
      sourceUrl: s(fields.sourceUrl),
      compositionDateRaw: s(fields.compositionDateRaw),
      eventDateRaw: s(fields.eventDateRaw),
      archiveNo: s(fields.archiveNo),
      sourceNote: s(fields.sourceNote),
      tags,
      meta,
      textStatus: outcome.textStatus,
      pageCount: outcome.pageCount,
      pages: pagesForDb.length ? pagesForDb : undefined,
      text: pagesForDb.length ? outcome.textContent : undefined,
    });
    if (outcome.pageCount > 0) {
      h.run('UPDATE items SET page_count=? WHERE id=?', [outcome.pageCount, createdId]);
    }
    if (outcome.readingPdfBuffer) {
      const rel = saveReadingCopyPdf(h, createdId, outcome.readingPdfBuffer);
      const nextMeta = { ...meta, readingCopy: rel };
      h.run('UPDATE items SET meta_json=?, updated_at=? WHERE id=?', [jsonText(nextMeta), nowIso(), createdId]);
    }
    h.audit({
      action: 'source.upload', targetType: 'item', targetId: createdId,
      after: { itemId: createdId, sha256: shaHex, fileName: originalName, size: buf.length, category: meta.fileCategory, encoding: meta.encoding },
    });
  });
  h.emit('source.created', { itemId: createdId });
  const src = getSource(h, createdId, false)!;
  if (warnings.length) (src as SourceRecord & { warnings?: string[] }).warnings = warnings;
  return src;
}

function saveReadingCopyPdf(h: ProjectHandle, itemId: string, pdfBuffer: Buffer): string {
  const dir = path.join(h.subdir('derived'), 'reading-copies');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${itemId}.pdf`);
  fs.writeFileSync(target, pdfBuffer);
  return path.relative(h.folder, target).split(path.sep).join('/');
}

export async function attachFileToSource(
  h: ProjectHandle,
  itemId: string,
  file: { buffer: Buffer; originalname: string; mimetype?: string },
  fields: UploadFields = {},
): Promise<{ item: SourceRecord; createdNewCarrier: boolean }> {
  const row = requireSource(h, itemId);
  if (s(row.relative_path)) {
    const src = await importUploadedSource(h, file, {
      ...fields,
      editionId: s(row.edition_id),
      title: s(fields.title) || s(row.title),
      skipDedup: true,
    });
    return { item: src, createdNewCarrier: true };
  }

  const originalName = safeName(decodeOriginalName(file.originalname));
  const shaHex = dbSha256(file.buffer);
  const mimeType = file.mimetype && file.mimetype !== 'application/octet-stream' ? file.mimetype : inferMime(originalName, file.mimetype);
  const outcome = await extractUploadContent(file.buffer, originalName, mimeType, undefined, undefined);
  const relativePath = writeOriginalFile(h, shaHex, originalName, file.buffer);
  const prevMeta = parseJson<Record<string, unknown>>(row.meta_json, {});
  const meta: Record<string, unknown> = { ...prevMeta, ...outcome.metaExtra };
  if (outcome.warnings.length) meta.warnings = outcome.warnings;

  h.transaction(() => {
    writePagesAndText(h, itemId, outcome.pages.map((p) => ({ page: p.page, text: p.text, pageLabel: p.pageLabel })), { replaceAll: true, minPageCount: outcome.pageCount });
    h.run(
      `UPDATE items SET file_name=?, relative_path=?, sha256=?, mime_type=?, size=?, page_count=?, text_status=?, text_content=?, meta_json=?, updated_at=? WHERE id=?`,
      [
        originalName, relativePath, shaHex, mimeType, file.buffer.length, outcome.pageCount,
        outcome.textStatus, outcome.textContent, jsonText(meta), nowIso(), itemId,
      ],
    );
    h.audit({ action: 'source.file.attach', targetType: 'item', targetId: itemId, after: { sha256: shaHex, fileName: originalName } });
  });
  if (outcome.readingPdfBuffer) {
    const rel = saveReadingCopyPdf(h, itemId, outcome.readingPdfBuffer);
    meta.readingCopy = rel;
    h.run('UPDATE items SET meta_json=? WHERE id=?', [jsonText(meta), itemId]);
  }
  h.emit('source.updated', { itemId });
  const item = getSource(h, itemId, false)!;
  if (outcome.warnings.length) (item as SourceRecord & { warnings?: string[] }).warnings = outcome.warnings;
  return { item, createdNewCarrier: false };
}

export async function buildOfficeReadingCopy(h: ProjectHandle, itemId: string, libreOfficePath?: string): Promise<SourceRecord> {
  const f = readSourceFilePath(h, itemId);
  const converted = await convertOfficeToPdf(fs.readFileSync(f.absPath), f.fileName, { libreOfficePath, timeoutMs: 60000 });
  if (!converted.ok || !converted.buffer) throw new HttpError(400, `生成阅读版失败：${converted.error || '未知错误'}`);
  const extracted = await extractPdfPages(converted.buffer);
  const pages = extracted.pages.map((p) => ({ page: p.page, text: p.text, pageLabel: `阅读版第 ${p.page} 页` }));
  const textContent = pages.map((p) => p.text).join('\n\n');
  const row = requireSource(h, itemId);
  const meta: Record<string, unknown> = { ...parseJson<Record<string, unknown>>(row.meta_json, {}), readingCopyConverter: 'libreoffice', readingCopyNote: '页码以派生阅读版 PDF 为准，原件未改动。' };
  delete meta.warnings;

  h.transaction(() => {
    const rel = saveReadingCopyPdf(h, itemId, converted.buffer!);
    meta.readingCopy = rel;
    writePagesAndText(h, itemId, pages, { replaceAll: true, minPageCount: extracted.pageCount });
    h.run('UPDATE items SET page_count=?, text_content=?, text_status=?, meta_json=?, updated_at=? WHERE id=?', [
      extracted.pageCount || pages.length, textContent, textContent.trim() ? 'ready' : 'empty', jsonText(meta), nowIso(), itemId,
    ]);
    h.audit({ action: 'source.reading-copy.build', targetType: 'item', targetId: itemId, after: { pages: pages.length } });
  });
  h.emit('source.updated', { itemId });
  return getSource(h, itemId, false)!;
}

export function updateSource(h: ProjectHandle, itemId: string, body: Record<string, unknown>): SourceRecord {
  requireSource(h, itemId);
  const now = nowIso();
  h.transaction(() => {
    const itemCols: string[] = [];
    const itemVals: unknown[] = [];
    const setItem = (col: string, val: unknown) => { itemCols.push(`${col}=?`); itemVals.push(val); };

    if ('label' in body) setItem('label', s(body.label));
    if ('sourceUrl' in body || 'source_url' in body) setItem('source_url', s(body.sourceUrl ?? body.source_url));
    if ('externalIds' in body) setItem('external_ids_json', jsonText(body.externalIds ?? {}));
    if ('compositionDateRaw' in body) setItem('composition_date_raw', s(body.compositionDateRaw));
    if ('eventDateRaw' in body) setItem('event_date_raw', s(body.eventDateRaw));
    if ('archiveNo' in body) setItem('archive_no', s(body.archiveNo));
    if ('sourceNote' in body) setItem('source_note', s(body.sourceNote));
    if ('tags' in body) setItem('tags_json', jsonText(parseTags(body.tags)));
    if ('meta' in body) setItem('meta_json', jsonText(body.meta ?? {}));
    if ('mimeType' in body) setItem('mime_type', s(body.mimeType));
    itemCols.push('updated_at=?');
    itemVals.push(now);
    itemVals.push(itemId);
    h.run(`UPDATE items SET ${itemCols.join(', ')} WHERE id=?`, itemVals);

    const row = h.get<{ edition_id: string }>('SELECT edition_id FROM editions INNER JOIN items ON items.edition_id=editions.id WHERE items.id=?', [itemId]);
    const editionId = s(row?.edition_id);
    const ed = editionId ? h.get<{ work_id: string }>('SELECT work_id FROM editions WHERE id=?', [editionId]) : undefined;

    const workMap: Record<string, string> = {
      title: 'title', author: 'author', workType: 'work_type', genre: 'genre',
      language: 'language', sourceRole: 'source_role',
    };
    const workCols: string[] = [];
    const workVals: unknown[] = [];
    for (const [k, col] of Object.entries(workMap)) {
      if (k in body) { workCols.push(`${col}=?`); workVals.push(s(body[k])); }
    }
    if (workCols.length && ed) {
      workCols.push('updated_at=?');
      workVals.push(now, ed.work_id);
      h.run(`UPDATE works SET ${workCols.join(', ')} WHERE id=?`, workVals);
    }

    const edMap: Record<string, string> = {
      editionTitle: 'title', editor: 'editor', publisher: 'publisher',
      publishPlace: 'publish_place', publishYear: 'publish_year', editionNote: 'edition_note',
    };
    const edCols: string[] = [];
    const edVals: unknown[] = [];
    for (const [k, col] of Object.entries(edMap)) {
      if (k in body) { edCols.push(`${col}=?`); edVals.push(s(body[k])); }
    }
    if (edCols.length && editionId) {
      edCols.push('updated_at=?');
      edVals.push(now, editionId);
      h.run(`UPDATE editions SET ${edCols.join(', ')} WHERE id=?`, edVals);
    }

    h.audit({ action: 'source.update', targetType: 'item', targetId: itemId, after: getSource(h, itemId) });
  });
  h.emit('source.updated', { itemId });
  return getSource(h, itemId, false)!;
}

export function updateSourcePages(
  h: ProjectHandle,
  itemId: string,
  pages: Array<{ page: number; text: string; pageLabel?: string }>,
  pageCount?: number,
  replaceAll = false,
): SourceRecord {
  requireSource(h, itemId);
  if (!Array.isArray(pages)) throw new HttpError(400, 'pages 必须为数组');
  h.transaction(() => {
    const minPc = pageCount !== undefined ? Number(pageCount) : undefined;
    const { pageCount: pc } = writePagesAndText(h, itemId, pages, { replaceAll, minPageCount: minPc });
    h.audit({ action: 'source.pages.update', targetType: 'item', targetId: itemId, after: { pageCount: pc, pages: pages.length } });
  });
  h.emit('source.pages.updated', { itemId });
  return getSource(h, itemId, false)!;
}

function findAllOccurrences(text: string, needle: string): number[] {
  const out: number[] = [];
  if (!needle) return out;
  let pos = 0;
  while (pos <= text.length) {
    const idx = text.indexOf(needle, pos);
    if (idx < 0) break;
    out.push(idx);
    pos = idx + Math.max(1, needle.length);
  }
  return out;
}

export function resolveAnchorQuote(h: ProjectHandle, itemId: string, page: number | undefined, quote: string) {
  const item = requireSource(h, itemId);
  if (!quote || !quote.trim()) throw new HttpError(400, 'quote 不能为空');
  const allPages = h.all<{ page: number; page_label: string; text: string }>(
    'SELECT page, page_label, text FROM item_pages WHERE item_id=? ORDER BY page ASC',
    [itemId],
  );
  interface Seg { page: number | null; pageLabel: string; text: string }
  let segments: Seg[];
  if (page !== undefined && page !== null) {
    const row = allPages.find((p) => p.page === Number(page));
    segments = [{ page: Number(page), pageLabel: row?.page_label || '', text: row?.text ?? '' }];
  } else if (allPages.length) {
    segments = allPages.map((p) => ({ page: p.page, pageLabel: p.page_label, text: p.text }));
  } else {
    segments = [{ page: null, pageLabel: '', text: s(item.text_content) }];
  }

  const candidates: Array<Record<string, unknown>> = [];
  for (const seg of segments) {
    for (const idx of findAllOccurrences(seg.text, quote)) {
      candidates.push({
        page: seg.page,
        pageLabel: seg.pageLabel,
        startOffset: idx,
        endOffset: idx + quote.length,
        quote,
        prefix: seg.text.slice(Math.max(0, idx - 24), idx),
        suffix: seg.text.slice(idx + quote.length, idx + quote.length + 24),
        contextBefore: seg.text.slice(Math.max(0, idx - 60), idx),
        contextAfter: seg.text.slice(idx + quote.length, idx + quote.length + 60),
      });
    }
  }
  const pageNums = [...new Set(candidates.map((c) => c.page).filter((x): x is number => typeof x === 'number'))].sort((a, b) => a - b);
  const first = candidates[0] as Row | undefined;
  return {
    itemId,
    quote,
    found: candidates.length > 0,
    count: candidates.length,
    candidateCount: candidates.length,
    page: page ?? pageNums[0] ?? null,
    pages: pageNums,
    candidates,
    anchor: first ? {
      kind: 'text',
      quote,
      pdfPage: first.page ?? null,
      pageLabel: s(first.pageLabel),
      prefix: s(first.prefix),
      suffix: s(first.suffix),
      startOffset: first.startOffset,
      endOffset: first.endOffset,
      contextBefore: s(first.contextBefore),
      contextAfter: s(first.contextAfter),
    } : null,
  };
}

function commonSuffixLen(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

function commonPrefixLen(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

export function repairAnchor(
  h: ProjectHandle,
  anchorId: string,
  opts: { targetItemId?: string; confirm?: boolean; page?: number },
): Record<string, unknown> {
  const old = h.get<Row>('SELECT * FROM anchors WHERE id=?', [anchorId]);
  if (!old) throw new HttpError(404, `锚点不存在：${anchorId}`);
  const targetItemId = opts.targetItemId || s(old.item_id);
  const item = requireSource(h, targetItemId);
  const oldQuote = s(old.quote);
  if (!oldQuote) throw new HttpError(400, '原锚点缺少引文文本，无法修复');

  const allPages = h.all<{ page: number; page_label: string; text: string }>(
    'SELECT page, page_label, text FROM item_pages WHERE item_id=? ORDER BY page ASC',
    [targetItemId],
  );
  interface Seg { page: number | null; pageLabel: string; text: string }
  let segments: Seg[];
  if (opts.page !== undefined && opts.page !== null) {
    const row = allPages.find((p) => p.page === Number(opts.page));
    segments = [{ page: Number(opts.page), pageLabel: row?.page_label || '', text: row?.text ?? '' }];
  } else if (allPages.length) {
    segments = allPages.map((p) => ({ page: p.page, pageLabel: p.page_label, text: p.text }));
  } else {
    segments = [{ page: null, pageLabel: '', text: s(item.text_content) }];
  }

  const oldPrefix = s(old.prefix);
  const oldSuffix = s(old.suffix);
  const candidates = [] as Array<{ anchor: AnchorInput; score: number; page: number | null; startOffset: number; endOffset: number }>;
  for (const seg of segments) {
    for (const idx of findAllOccurrences(seg.text, oldQuote)) {
      const beforeText = seg.text.slice(Math.max(0, idx - 40), idx);
      const afterText = seg.text.slice(idx + oldQuote.length, idx + oldQuote.length + 40);
      let score = commonSuffixLen(oldPrefix, beforeText) + commonPrefixLen(oldSuffix, afterText);
      if (old.pdf_page !== null && seg.page !== null && Number(old.pdf_page) === Number(seg.page)) score += 5;
      candidates.push({
        score,
        page: seg.page,
        startOffset: idx,
        endOffset: idx + oldQuote.length,
        anchor: {
          kind: old.kind === 'region' ? 'region' : 'text',
          pdfPage: seg.page ?? opts.page ?? (old.pdf_page === null ? null : Number(old.pdf_page)),
          pageLabel: seg.pageLabel || s(old.page_label),
          quote: oldQuote,
          prefix: seg.text.slice(Math.max(0, idx - 24), idx),
          suffix: seg.text.slice(idx + oldQuote.length, idx + oldQuote.length + 24),
          startOffset: idx,
          endOffset: idx + oldQuote.length,
          contextBefore: seg.text.slice(Math.max(0, idx - 60), idx),
          contextAfter: seg.text.slice(idx + oldQuote.length, idx + oldQuote.length + 60),
        },
      });
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.startOffset - b.startOffset);

  if (opts.confirm !== true) {
    return {
      confirmed: false,
      anchorId,
      targetItemId,
      count: candidates.length,
      candidateCount: candidates.length,
      candidates,
      best: candidates[0]?.anchor ?? null,
      anchor: candidates[0]?.anchor ?? null,
      oldAnchor: mapAnchor(old),
    };
  }

  if (!candidates.length) throw new HttpError(422, '未能在目标材料文本中找到原引文，无法修复锚点');

  const result = h.transaction(() => {
    const newAnchor = insertAnchor(h, targetItemId, candidates[0].anchor, {
      status: 'resolved',
      repairedFromAnchorId: s(old.id),
    });
    const rows = h.all<{ id: string }>(
      'SELECT id FROM excerpts WHERE anchor_id=? AND deleted_at IS NULL',
      [anchorId],
    );
    const now = nowIso();
    for (const r of rows) {
      h.run('UPDATE excerpts SET anchor_id=?, updated_at=? WHERE id=?', [newAnchor.id, now, r.id]);
    }
    h.audit({
      action: 'anchor.repair',
      targetType: 'anchor',
      targetId: newAnchor.id,
      before: { anchor: mapAnchor(old), oldAnchorId: old.id },
      after: { anchor: newAnchor, updatedExcerptIds: rows.map((r) => r.id) },
    });
    return { newAnchor, excerptIds: rows.map((r) => r.id) };
  });
  h.emit('anchor.repaired', { oldAnchorId: old.id, anchorId: result.newAnchor.id, itemId: targetItemId });
  const excerpts: ExcerptCard[] = result.excerptIds
    .map((id) => getExcerpt(h, id))
    .filter((x): x is ExcerptCard => Boolean(x));
  return {
    confirmed: true,
    anchor: result.newAnchor,
    newAnchor: result.newAnchor,
    previousAnchorId: old.id,
    updatedCount: excerpts.length,
    excerpts,
  };
}

export function readSourceFilePath(h: ProjectHandle, itemId: string, readingCopy = false): { absPath: string; mimeType: string; fileName: string } {
  const row = requireSource(h, itemId);
  if (readingCopy) {
    const meta = parseJson<Record<string, unknown>>(row.meta_json, {});
    const relCopy = s(meta.readingCopy);
    if (!relCopy) throw new HttpError(404, '该材料尚无派生 PDF 阅读版');
    const root = path.resolve(h.subdir('derived'));
    const abs = path.resolve(h.folder, relCopy);
    if (!abs.startsWith(root + path.sep)) throw new HttpError(403, '阅读版路径越界');
    if (!fs.existsSync(abs)) throw new HttpError(404, '阅读版文件不存在，请重试生成');
    const origName = s(row.file_name) || 'document';
    return { absPath: abs, mimeType: 'application/pdf', fileName: origName.replace(/\.[^.]+$/, '') + '-阅读版.pdf' };
  }
  let rel = s(row.relative_path);
  if (!rel) throw new HttpError(404, '该材料目前只有书目信息，还没有原件文件；请先在材料卡上补传原件');
  let abs = path.resolve(h.folder, rel);
  const root = path.resolve(h.folder);
  if (!abs.startsWith(root + path.sep) && abs !== root) {
    throw new HttpError(403, '原文件路径越界');
  }
  if (!fs.existsSync(abs)) throw new HttpError(404, `原文件已不在磁盘上：${rel}`);
  return {
    absPath: abs,
    mimeType: s(row.mime_type, 'application/octet-stream'),
    fileName: s(row.file_name) || path.basename(abs),
  };
}

export function getAnchorForExcerpt(h: ProjectHandle, anchorId: string): AnchorRecord | null {
  return mapAnchor(h.get('SELECT * FROM anchors WHERE id=?', [anchorId]));
}
