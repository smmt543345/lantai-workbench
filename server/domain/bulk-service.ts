import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from './common.ts';
import type { ProjectHandle } from '../db.ts';
import { jsonText, nowIso, parseJson, uuid } from '../db.ts';
import type { SourceRecord } from '../../src/shared/types.ts';
import { autoMapImportColumns } from '../../src/shared/import-kinds.ts';
import { safeUnzipToDirectory } from '../utils/safe-zip.ts';
import { decodeTextBuffer, convertOfficeBuffer } from './import-extractors.ts';
import {
  parseDelimited, parseXlsxTable, jsonObjectsToTable, parseBibliographyText, detectBibliographyFormat,
} from '../integrations/tabular-import.ts';
import { upsertBibliographicEntries } from '../integrations/import-helper.ts';
import { createSourceFromJson, importUploadedSource, inferMime, decodeOriginalName } from './sources.ts';

export interface UploadFileLike {
  buffer: Buffer;
  originalname: string;
  mimetype?: string;
}

const cleanName = (file: UploadFileLike) => decodeOriginalName(file.originalname);

function normalizeDelimiter(input?: string): string | undefined {
  if (!input) return undefined;
  if (input === '\\t' || input === 'TAB' || input === 'tab') return '\t';
  return input.length === 1 ? input : undefined;
}

function isCslLikeJson(value: unknown): boolean {
  const arr = Array.isArray(value)
    ? value
    : (value && typeof value === 'object' && Array.isArray((value as Record<string, unknown>).items) ? (value as Record<string, unknown>).items as unknown[] : null);
  if (!arr || !arr.length) return false;
  const sample = arr.filter((x) => x && typeof x === 'object').slice(0, 10) as Record<string, unknown>[];
  const withTitle = sample.filter((o) => 'title' in o).length;
  const cslish = sample.filter((o) => 'title' in o && ('author' in o || 'issued' in o || 'type' in o)).length;
  return withTitle >= Math.max(1, Math.ceil(sample.length * 0.5)) && cslish >= 1;
}

function tableForFile(file: UploadFileLike, sheet?: string, delimiter?: string) {
  const name = cleanName(file);
  const ext = path.extname(name).toLowerCase();
  let buf = file.buffer;
  let note = '';
  if (ext === '.xls') {
    return convertOfficeBuffer(buf, name, 'xlsx', { timeoutMs: 60000 }).then((converted) => {
      if (!converted.ok || !converted.buffer) {
        throw new HttpError(400, `旧版 .xls 表格需借助本机 LibreOffice 转换为 .xlsx 后解析：${converted.error || '转换不可用'}`);
      }
      const parsed = parseXlsxTable(converted.buffer, sheet);
      return { ...parsed, encoding: 'xlsx', delimiter: 'xlsx', note: '旧版 .xls 已由本机 LibreOffice 转换为 .xlsx 后解析' };
    });
  }
  if (ext === '.xlsx') {
    const parsed = parseXlsxTable(buf, sheet);
    return Promise.resolve({ ...parsed, encoding: 'xlsx', delimiter: 'xlsx', note: '' });
  }
  const decoded = decodeTextBuffer(buf);
  const text = decoded.text;
  if (ext === '.json') {
    let parsedJson: unknown;
    try { parsedJson = JSON.parse(text); } catch { throw new HttpError(400, 'JSON 文件语法错误，无法解析为表格或 CSL JSON'); }
    if (isCslLikeJson(parsedJson)) {
      throw new HttpError(400, '这个 JSON 文件看起来是 CSL JSON 书目，请选择“书目导入”或改扩展名为 .json 后由书目向导识别');
    }
    const table = jsonObjectsToTable(parsedJson);
    if (!table.headers.length) throw new HttpError(400, 'JSON 内容不是可识别的对象数组，无法按表格导入');
    return Promise.resolve({ ...table, encoding: decoded.encoding, delimiter: 'json', sheets: [], activeSheet: '', note: decoded.warning || '' });
  }

  const textFormat = detectBibliographyFormat(text);
  if (ext === '.txt' && textFormat !== 'unknown') {
    throw new HttpError(400, `这个 .txt 文件内容是 ${textFormat.toUpperCase()} 书目格式，请按书目批量导入`);
  }
  const parsed = parseDelimited(text, normalizeDelimiter(delimiter));
  if (parsed.headers.length < 2 && ext !== '.csv' && ext !== '.tsv') {
    throw new HttpError(400, '未在文本中识别出两列以上的表格分隔符。若只是单份文字材料，请选择“作为材料导入”；若文件是 BibTeX/RIS 请用书目导入。');
  }
  return Promise.resolve({ ...parsed, encoding: decoded.encoding, sheets: [], activeSheet: '', note: decoded.warning || '' });
}

function biblioTextForFile(file: UploadFileLike): string {
  return decodeTextBuffer(file.buffer).text;
}

function previewEntries(entries: Array<Record<string, unknown>>) {
  return entries.slice(0, 20).map((e) => ({
    title: String(e.title || ''), author: String(e.author || ''), genre: String(e.genre || ''),
    publishYear: String(e.publishYear || ''), publisher: String(e.publisher || ''), editionTitle: String(e.editionTitle || ''),
  }));
}

export async function previewBulkImport(
  h: ProjectHandle,
  input: { file?: UploadFileLike; text?: string; format?: string; sheet?: string; delimiter?: string },
): Promise<Record<string, unknown>> {
  if (input.file) {
    const name = cleanName(input.file);
    const ext = path.extname(name).toLowerCase();
    const requestedBiblio = ext === '.bib' || ext === '.ris' || ext === '.json';
    if (requestedBiblio && ext !== '.json') {
      const parsed = parseBibliographyText(biblioTextForFile(input.file), 'auto');
      return {
        kind: 'biblio', fileName: name, format: parsed.format, totalCount: parsed.entries.length,
        sampleEntries: previewEntries(parsed.entries as unknown as Array<Record<string, unknown>>), warnings: parsed.warnings,
      };
    }
    if (ext === '.json') {
      const decoded = decodeTextBuffer(input.file.buffer).text;
      let jsonVal: unknown;
      try { jsonVal = JSON.parse(decoded); } catch { throw new HttpError(400, 'JSON 文件语法错误'); }
      if (isCslLikeJson(jsonVal) || isPlainCslObject(jsonVal)) {
        const parsed = parseBibliographyText(decoded, 'csl-json');
        return {
          kind: 'biblio', fileName: name, format: parsed.format, totalCount: parsed.entries.length,
          sampleEntries: previewEntries(parsed.entries as unknown as Array<Record<string, unknown>>), warnings: parsed.warnings,
        };
      }
    }
    if (ext === '.txt') {
      const text = decodeTextBuffer(input.file.buffer).text;
      const fmt = detectBibliographyFormat(text);
      if (fmt !== 'unknown') {
        const parsed = parseBibliographyText(text, fmt);
        return {
          kind: 'biblio', fileName: name, format: parsed.format, totalCount: parsed.entries.length,
          sampleEntries: previewEntries(parsed.entries as unknown as Array<Record<string, unknown>>), warnings: parsed.warnings,
        };
      }
    }
    try {
      const table = await tableForFile(input.file, input.sheet, input.delimiter);
      return {
        kind: 'table', fileName: name, sheets: table.sheets || [], activeSheet: table.activeSheet || input.sheet || '',
        headers: table.headers, sampleRows: table.rows.slice(0, 10), totalRows: table.totalRows,
        delimiter: table.delimiter, encoding: table.encoding, autoMapping: autoMapImportColumns(table.headers),
        note: table.note || '',
      };
    } catch (err) {
      const text = decodeTextBuffer(input.file.buffer).text;
      const fmt = detectBibliographyFormat(text);
      if (fmt !== 'unknown') {
        const parsed = parseBibliographyText(text, fmt);
        return {
          kind: 'biblio', fileName: name, format: parsed.format, totalCount: parsed.entries.length,
          sampleEntries: previewEntries(parsed.entries as unknown as Array<Record<string, unknown>>), warnings: parsed.warnings,
        };
      }
      throw err;
    }
  }

  if (input.text !== undefined) {
    const parsed = parseBibliographyText(input.text, input.format || 'auto');
    return {
      kind: 'biblio', format: parsed.format, totalCount: parsed.entries.length,
      sampleEntries: previewEntries(parsed.entries as unknown as Array<Record<string, unknown>>), warnings: parsed.warnings,
    };
  }
  throw new HttpError(400, '请提供预览文件或粘贴文本');
}

function isPlainCslObject(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && 'title' in (value as object) && ('author' in (value as object) || 'type' in (value as object)));
}

function mapRowToFields(
  headers: string[],
  row: string[],
  mapping: Record<string, number>,
  keepUnmapped: boolean,
): { fields: Record<string, unknown>; localFilePath: string } {
  const fields: Record<string, unknown> = {};
  const usedIndices = new Set<number>();
  for (const [key, rawIdx] of Object.entries(mapping || {})) {
    const idx = Number(rawIdx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= headers.length) continue;
    usedIndices.add(idx);
    const raw = row[idx];
    const val = raw === undefined || raw === null ? '' : String(raw).trim();
    if (!val) continue;
    if (key === 'tags') {
      fields.tags = [...new Set(val.split(/[,，、;；|]+/).map((t) => t.trim()).filter(Boolean))];
    } else if (key !== 'filePath') {
      fields[key] = val;
    }
  }

  const extras: string[] = [];
  if (keepUnmapped) {
    headers.forEach((h, i) => {
      if (usedIndices.has(i)) return;
      const v = row[i] === undefined || row[i] === null ? '' : String(row[i]).trim();
      if (v) extras.push(`${h}：${v}`);
    });
  }
  const existingNote = String(fields.sourceNote || '').trim();
  const joinedExtras = extras.join('\n').slice(0, 8000);
  fields.sourceNote = [existingNote, joinedExtras].filter(Boolean).join('\n');

  const fileIdx = mapping?.filePath;
  const localFilePath = Number.isInteger(fileIdx) && fileIdx >= 0 ? String(row[fileIdx] || '').trim() : '';
  return { fields, localFilePath };
}

function resolveLocalFile(raw: string): string | null {
  let p = raw.trim().replace(/^["']|["']$/g, '');
  if (!p) return null;
  try {
    if (/^file:\/\//i.test(p)) p = fileURLToPath(p);
  } catch { return null; }
  if (p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(2));
  if (!path.isAbsolute(p)) return null;
  return path.resolve(p);
}

export async function commitBulkImport(
  h: ProjectHandle,
  input: {
    file?: UploadFileLike; text?: string; kind?: string; format?: string; sheet?: string; delimiter?: string;
    mapping?: Record<string, number>; keepUnmappedColumns?: boolean; attachLocalFiles?: boolean;
  },
): Promise<Record<string, unknown>> {
  const keepUnmapped = input.keepUnmappedColumns !== false;
  const attachLocal = input.attachLocalFiles === true;
  let biblioMode = input.kind === 'biblio' || input.kind === 'biblio-preview' || input.format === 'ris' || input.format === 'bibtex' || input.format === 'csl-json';

  let text = '';
  if (input.file) {
    const ext = path.extname(cleanName(input.file)).toLowerCase();
    if (input.kind === 'table') biblioMode = false;
    else if (input.kind === 'biblio') biblioMode = true;
    else if (ext === '.bib' || ext === '.ris') biblioMode = true;
    else if (ext !== '.json' && ext !== '.xlsx' && ext !== '.xls' && ext !== '.csv' && ext !== '.tsv') {
      const probe = decodeTextBuffer(input.file.buffer).text;
      biblioMode = detectBibliographyFormat(probe) !== 'unknown';
    }
    text = decodeTextBuffer(input.file.buffer).text;
  } else if (input.text !== undefined) {
    text = input.text;
    biblioMode = true;
  }

  if (biblioMode) {
    if (!text && input.file) text = biblioTextForFile(input.file);
    const parsed = parseBibliographyText(text, input.format && input.format !== 'auto' ? input.format : undefined);
    const result = upsertBibliographicEntries(h, parsed.entries);
    h.audit({ action: 'import.biblio.commit', targetType: 'project', targetId: h.id, after: { format: parsed.format, imported: result.imported, updated: result.updated, skipped: result.skipped } });
    return { kind: 'biblio', format: parsed.format, ...result, warnings: [...parsed.warnings, ...result.warnings].slice(0, 30) };
  }

  if (!input.file) throw new HttpError(400, '表格导入需要上传表格文件');
  const mapping = input.mapping || {};
  const titleIdx = Number(mapping.title);
  if (!Number.isInteger(titleIdx) || titleIdx < 0) throw new HttpError(400, '请先指定“题名/篇名”列再导入');

  const table = await tableForFile(input.file, input.sheet, input.delimiter);
  if (titleIdx >= table.headers.length) throw new HttpError(400, '题名映射列超出了当前表格列数，请重新预览后再导入');
  if (table.rows.length > 10000) throw new HttpError(400, `单次最多导入 10000 行，当前有 ${table.rows.length} 行，请分批导入`);

  let created = 0;
  let attachedFiles = 0;
  const errors: Array<{ row: number; message: string }> = [];
  const warnings: string[] = [];

  for (let i = 0; i < table.rows.length; i++) {
    const row = table.rows[i];
    const rowNumber = i + 2;
    try {
      const { fields, localFilePath } = mapRowToFields(table.headers, row, mapping, keepUnmapped);
      const title = String(fields.title || '').trim();
      if (!title) {
        errors.push({ row: rowNumber, message: '题名为空，已跳过' });
        continue;
      }

      let src: SourceRecord | null = null;
      if (localFilePath && attachLocal) {
        const abs = resolveLocalFile(localFilePath);
        const ext = path.extname(abs || '').toLowerCase();
        const forbidden = new Set(['.exe', '.bat', '.cmd', '.ps1', '.dll', '.msi', '.scr', '.com']);
        if (!abs) {
          warnings.push(`第 ${rowNumber} 行文件路径不是绝对路径，已仅保留书目：${localFilePath.slice(0, 80)}`);
        } else if (forbidden.has(ext)) {
          warnings.push(`第 ${rowNumber} 行为可执行程序文件，出于安全仅保留书目未复制`);
        } else {
          try {
            const st = fs.statSync(abs);
            if (!st.isFile()) throw new Error('不是普通文件');
            if (st.size > 500 * 1024 * 1024) throw new Error('文件超过 500MB 上限');
            src = await importUploadedSource(
              h,
              { buffer: fs.readFileSync(abs), originalname: path.basename(abs), mimetype: inferMime(path.basename(abs)) },
              fields,
            );
          } catch (err) {
            warnings.push(`第 ${rowNumber} 行附件未读取（${err instanceof Error ? err.message : String(err)}），已保留书目`);
          }
        }
      }

      if (!src) {
        createSourceFromJson(h, {
          ...fields,
          title,
          meta: { importedVia: 'bulk-table', ...(localFilePath ? { externalFilePath: localFilePath } : {}) },
        });
      } else {
        attachedFiles++;
      }
      created++;
    } catch (err) {
      errors.push({ row: rowNumber, message: err instanceof Error ? err.message : String(err) });
    }
  }

  h.audit({
    action: 'import.table.commit', targetType: 'project', targetId: h.id,
    after: { totalRows: table.rows.length, created, attachedFiles, errorCount: errors.length },
  });
  h.emit('import.table.completed', { created, attachedFiles });

  return {
    kind: 'table', created, attachedFiles, skipped: errors.length,
    errors: errors.slice(0, 50), warnings: warnings.slice(0, 30),
  };
}

export async function importZipArchive(
  h: ProjectHandle,
  file: UploadFileLike,
  fields: Record<string, unknown>,
): Promise<{ imported: number; totalFiles: number; items: SourceRecord[]; warnings: string[] }> {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-zip-import-'));
  try {
    const extractRoot = path.join(tmpBase, 'x');
    try {
      safeUnzipToDirectory(file.buffer, extractRoot, { maxEntries: 1500, maxTotalBytes: 512 * 1024 * 1024, maxFileBytes: 200 * 1024 * 1024 });
    } catch (err) {
      throw new HttpError(400, `压缩包安全解包未通过：${err instanceof Error ? err.message : String(err)}`);
    }

    const all: string[] = [];
    const walk = (dir: string, rel: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const r = rel ? `${rel}/${ent.name}` : ent.name;
        if (ent.isDirectory()) walk(path.join(dir, ent.name), r);
        else if (ent.isFile()) all.push(r);
      }
    };
    walk(extractRoot, '');
    const filtered = all.filter((rel) => {
      const segs = rel.split('/');
      const base = segs[segs.length - 1];
      return !segs.some((s) => s === '__MACOSX' || s === '.git' || s === '__pycache__')
        && !base.startsWith('._')
        && !['.DS_Store', 'Thumbs.db', 'desktop.ini'].includes(base);
    }).sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));

    if (!filtered.length) throw new HttpError(400, '压缩包内没有可导入的普通文件');

    const sharedFields: Record<string, unknown> = { ...fields };
    delete sharedFields.title;
    const items: SourceRecord[] = [];
    const warnings: string[] = [];
    for (const rel of filtered) {
      const buf = fs.readFileSync(path.join(extractRoot, ...rel.split('/')));
      const innerDir = rel.includes('/') ? rel.split('/').slice(0, -1).join('/') : '';
      const src = await importUploadedSource(
        h,
        { buffer: buf, originalname: path.basename(rel), mimetype: inferMime(path.basename(rel)) },
        { ...sharedFields, label: fields.label ? String(fields.label) : innerDir },
      );
      items.push(src);
      if (src.meta?.deduplicated) warnings.push(`《${path.basename(rel)}》内容哈希已存在，未重复复制原件`);
    }

    h.audit({ action: 'import.zip.commit', targetType: 'project', targetId: h.id, after: { totalFiles: filtered.length, imported: items.length } });
    return { imported: items.length, totalFiles: filtered.length, items, warnings: warnings.slice(0, 30) };
  } finally {
    try { fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 }); } catch { /* ignore temp cleanup */ }
  }
}

export interface ImportPreset {
  id: string;
  name: string;
  mapping: Record<string, number>;
  headerMap?: Record<string, string>;
  options?: Record<string, unknown>;
  updatedAt: string;
}

export function getImportPresets(h: ProjectHandle): ImportPreset[] {
  const row = h.get<{ value: string }>("SELECT value FROM meta WHERE key='import_presets'");
  const parsed = parseJson<unknown>(row?.value, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((p): p is ImportPreset => Boolean(p) && typeof p === 'object' && typeof (p as ImportPreset).id === 'string' && typeof (p as ImportPreset).name === 'string');
}

export function saveImportPresets(h: ProjectHandle, rawList: unknown): ImportPreset[] {
  if (!Array.isArray(rawList)) throw new HttpError(400, 'presets 必须为数组');
  if (rawList.length > 100) throw new HttpError(400, '单个项目最多保存 100 个导入预设');
  const clean: ImportPreset[] = rawList
    .filter((p) => p && typeof p === 'object' && String((p as ImportPreset).name || '').trim())
    .map((p) => {
      const raw = p as Partial<ImportPreset>;
      const mapping: Record<string, number> = {};
      for (const [k, v] of Object.entries(raw.mapping || {})) {
        const n = Number(v);
        if (Number.isInteger(n)) mapping[k] = n;
      }
      const headerMap: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw.headerMap || {})) {
        if (typeof v === 'string' && v) headerMap[k] = v;
      }
      return {
        id: raw.id && typeof raw.id === 'string' ? raw.id : uuid(),
        name: String(raw.name).trim().slice(0, 80),
        mapping,
        headerMap,
        options: raw.options && typeof raw.options === 'object' ? raw.options : {},
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso(),
      };
    });
  h.run(
    "INSERT INTO meta(key, value) VALUES('import_presets', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    [jsonText(clean)],
  );
  h.audit({ action: 'import.presets.save', targetType: 'project', targetId: h.id, after: { count: clean.length } });
  return clean;
}
