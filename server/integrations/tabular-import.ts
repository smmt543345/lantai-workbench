import path from 'node:path';
import AdmZip from 'adm-zip';
import { normalizeCslItem, parseBibtex, bibtexToNormalized } from './import-helper.ts';
import type { NormalizedEntry } from './import-helper.ts';

export { IMPORT_TARGET_FIELDS, autoMapImportColumns } from '../../src/shared/import-kinds.ts';

function decodeXmlEntities(input: string): string {
  return String(input || '').replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (raw, ent: string) => {
    switch (ent) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      default: {
        try {
          const code = ent[1].toLowerCase() === 'x'
            ? parseInt(ent.slice(2), 16)
            : parseInt(ent.slice(1), 10);
          return Number.isFinite(code) ? String.fromCodePoint(code) : raw;
        } catch {
          return raw;
        }
      }
    }
  });
}

function xmlAttr(attrs: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = attrs.match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
  if (!m) return undefined;
  return decodeXmlEntities(m[1] !== undefined ? m[1] : (m[2] ?? ''));
}

function extractTagTexts(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}\\b[^>]*?(?:\\/>|>([\\s\\S]*?)<\\/${tag}>)`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    out.push(decodeXmlEntities(m[1] ?? ''));
  }
  return out;
}

function normalizeHeaders(rawHeaders: string[]): string[] {
  const used = new Set<string>();
  return rawHeaders.map((h, i) => {
    const base = String(h ?? '').trim() || `未命名列${i + 1}`;
    if (!used.has(base)) {
      used.add(base);
      return base;
    }
    let n = 2;
    while (used.has(`${base}_${n}`)) n++;
    const unique = `${base}_${n}`;
    used.add(unique);
    return unique;
  });
}

function tokenizeDelimited(text: string, delimiter: string): string[][] {
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const pushField = () => {
    row.push(field);
    field = '';
  };
  const pushRow = () => {
    pushField();
    if (row.some((c) => c.trim() !== '')) records.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      pushField();
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      pushRow();
      continue;
    }
    field += ch;
  }
  if (field !== '' || row.length > 0) pushRow();
  return records;
}

function detectDelimiter(text: string): string {
  const candidates = [',', '\t', ';', '|'];
  const sample = text.slice(0, 131072);
  const scored: Array<{ delim: string; consistency: number; median: number }> = [];

  for (const delim of candidates) {
    const rows = tokenizeDelimited(sample, delim).slice(0, 10);
    const counts = rows.map((r) => r.length);
    if (!counts.length || counts[0] < 2) continue;
    const freq = new Map<number, number>();
    for (const c of counts) freq.set(c, (freq.get(c) || 0) + 1);
    const modeCount = Math.max(...freq.values());
    const sorted = [...counts].sort((a, b) => a - b);
    const median = (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2;
    scored.push({ delim, consistency: modeCount / counts.length, median });
  }

  if (scored.length) {
    scored.sort((a, b) => (b.consistency - a.consistency) || (b.median - a.median));
    return scored[0].delim;
  }

  let best = '';
  let bestCount = 0;
  for (const delim of candidates) {
    const count = sample.split(delim).length - 1;
    if (count > bestCount) {
      bestCount = count;
      best = delim;
    }
  }
  return best || ',';
}

export function parseDelimited(
  text: string,
  delimiter?: string,
): { headers: string[]; rows: string[][]; delimiter: string; totalRows: number } {
  const cleanText = String(text ?? '').replace(/^\uFEFF/, '');
  const actualDelimiter = delimiter || detectDelimiter(cleanText);
  const records = tokenizeDelimited(cleanText, actualDelimiter);
  if (!records.length) return { headers: [], rows: [], delimiter: actualDelimiter, totalRows: 0 };

  const headers = normalizeHeaders(records[0]);
  const rows = records.slice(1).map((r) => {
    const out = r.slice();
    while (out.length < headers.length) out.push('');
    return out;
  });
  return { headers, rows, delimiter: actualDelimiter, totalRows: rows.length };
}

const MAX_XLSX_ENTRIES = 5000;
const MAX_XLSX_BYTES = 128 * 1024 * 1024;

function resolveWorksheetZipPath(target: string): string {
  const t = String(target || '').replace(/\\/g, '/').trim();
  if (!t) return '';
  if (t.startsWith('/')) return path.posix.normalize(t.slice(1)).replace(/^(?:\.\.\/)+/, '');
  if (t.startsWith('xl/')) return path.posix.normalize(t).replace(/^(?:\.\.\/)+/, '');
  return path.posix.normalize(path.posix.join('xl', t)).replace(/^(?:\.\.\/)+/, '');
}

function colIndexFromCellRef(ref: string): number | undefined {
  const m = ref.match(/^([A-Za-z]+)/);
  if (!m) return undefined;
  let col = 0;
  for (const ch of m[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return col - 1;
}

function parseSharedStrings(xml: string): string[] {
  if (!xml) return [];
  const siRe = /<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml)) !== null) {
    out.push(extractTagTexts(m[1] ?? '', 't').join(''));
  }
  return out;
}

function parseWorksheetRows(xml: string, sharedStrings: string[]): string[][] {
  const rowRe = /<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g;
  const out: string[][] = [];
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(xml)) !== null) {
    const rowXml = rm[1] ?? '';
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    const cells: string[] = [];
    let expectedCol = 0;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(rowXml)) !== null) {
      const attrs = cm[1] || '';
      const inner = cm[2] || '';
      const ref = xmlAttr(attrs, 'r') || '';
      const explicitCol = colIndexFromCellRef(ref);
      const col = explicitCol !== undefined ? explicitCol : expectedCol;
      expectedCol = col + 1;
      const t = xmlAttr(attrs, 't') || '';
      const vMatch = inner.match(/<v\b[^>]*?(?:\/>|>([\s\S]*?)<\/v>)/);
      const vText = vMatch ? decodeXmlEntities(vMatch[1] ?? '') : '';

      let value = '';
      if (t === 's') {
        const idx = Number(vText);
        value = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
      } else if (t === 'inlineStr') {
        value = extractTagTexts(inner, 't').join('');
      } else if (t === 'b') {
        value = vText === '1' ? '1' : vText === '0' ? '0' : vText;
      } else {
        value = vText;
      }
      cells[col] = value;
    }
    const width = cells.length;
    const arr = Array.from({ length: width }, (_, i) => cells[i] ?? '');
    if (arr.some((c) => c.trim() !== '')) out.push(arr);
  }
  return out;
}

export function parseXlsxTable(
  buf: Buffer,
  sheet?: string,
): { sheets: string[]; activeSheet: string; headers: string[]; rows: string[][]; totalRows: number } {
  const zip = new AdmZip(buf);
  const entries = zip.getEntries();
  if (entries.length > MAX_XLSX_ENTRIES) {
    throw new Error(`XLSX 压缩包条目数超过安全上限（${entries.length} > ${MAX_XLSX_ENTRIES}）`);
  }

  const entryMap = new Map<string, (typeof entries)[number]>();
  let declaredTotal = 0;
  for (const entry of entries) {
    const attr = Number(entry.attr || 0);
    const mode = (attr >>> 16) & 0o170000;
    if (mode === 0o120000) {
      throw new Error(`XLSX 压缩包拒绝符号链接条目：${entry.entryName}`);
    }
    const size = Number(entry.header?.size ?? 0);
    if (size > 0) declaredTotal += size;
    if (declaredTotal > MAX_XLSX_BYTES) {
      throw new Error('XLSX 压缩包声明解压总字节超过安全上限（128MB）');
    }
    const name = String(entry.entryName || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (name && !name.endsWith('/')) entryMap.set(name, entry);
  }

  const readEntryText = (name: string): string | undefined => {
    const entry = entryMap.get(name);
    return entry ? entry.getData().toString('utf8') : undefined;
  };

  const workbookXml = readEntryText('xl/workbook.xml');
  if (workbookXml === undefined) throw new Error('无效的 XLSX 文件：缺少 xl/workbook.xml');

  const sheets: Array<{ name: string; rid: string; index: number }> = [];
  const sheetTagRe = /<(?:[\w.-]+:)?sheet\b([^>]*?)(?:\/>|>)/g;
  let sm: RegExpExecArray | null;
  while ((sm = sheetTagRe.exec(workbookXml)) !== null) {
    const attrs = sm[1] || '';
    const name = xmlAttr(attrs, 'name') || '';
    const rid = xmlAttr(attrs, 'r:id')
      || attrs.match(/(?:^|\s)[\w.-]+:id\s*=\s*(?:"([^"]*)"|'([^']*)')/)?.slice(1).find((v) => v !== undefined)
      || '';
    sheets.push({ name, rid, index: sheets.length });
  }

  if (!sheets.length) throw new Error('未在 XLSX 工作簿中找到工作表');
  const sheetNames = sheets.map((s) => s.name);

  let activeIdx = 0;
  if (sheet !== undefined && sheet !== '') {
    activeIdx = sheets.findIndex((s) => s.name === sheet);
    if (activeIdx < 0) {
      throw new Error(`未找到工作表“${sheet}”，可用工作表：${sheetNames.join('、')}`);
    }
  }
  const active = sheets[activeIdx];

  const relTargets = new Map<string, string>();
  const relsXml = readEntryText('xl/_rels/workbook.xml.rels');
  if (relsXml !== undefined) {
    const relRe = /<(?:[\w.-]+:)?Relationship\b([^>]*?)(?:\/>|>)/g;
    let rm: RegExpExecArray | null;
    while ((rm = relRe.exec(relsXml)) !== null) {
      const id = xmlAttr(rm[1] || '', 'Id');
      const target = xmlAttr(rm[1] || '', 'Target');
      if (id && target) relTargets.set(id, target);
    }
  }

  let worksheetPath = active.rid && relTargets.has(active.rid)
    ? resolveWorksheetZipPath(relTargets.get(active.rid)!)
    : '';
  const fallbackPath = `xl/worksheets/sheet${active.index + 1}.xml`;
  if (!worksheetPath || !entryMap.has(worksheetPath)) {
    worksheetPath = entryMap.has(worksheetPath) ? worksheetPath : fallbackPath;
  }

  const sheetXml = readEntryText(worksheetPath);
  if (sheetXml === undefined) throw new Error(`未找到工作表文件：${worksheetPath}`);

  const sharedStrings = parseSharedStrings(readEntryText('xl/sharedStrings.xml') || '');
  const logicalRows = parseWorksheetRows(sheetXml, sharedStrings);
  if (!logicalRows.length) {
    return { sheets: sheetNames, activeSheet: active.name, headers: [], rows: [], totalRows: 0 };
  }

  const headers = normalizeHeaders(logicalRows[0]);
  const rows = logicalRows.slice(1).map((r) =>
    Array.from({ length: headers.length }, (_, i) => r[i] ?? ''),
  );
  return { sheets: sheetNames, activeSheet: active.name, headers, rows, totalRows: rows.length };
}

function cellToString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export function jsonObjectsToTable(input: unknown): { headers: string[]; rows: string[][]; totalRows: number } {
  let list: unknown[] | undefined;
  if (Array.isArray(input)) {
    list = input;
  } else if (input && typeof input === 'object') {
    const obj = input as Record<string, unknown>;
    for (const key of ['items', 'data', 'records']) {
      if (Array.isArray(obj[key])) {
        list = obj[key] as unknown[];
        break;
      }
    }
  }
  if (!list) return { headers: [], rows: [], totalRows: 0 };

  const objects = list.filter((item): item is Record<string, unknown> =>
    item !== null && typeof item === 'object' && !Array.isArray(item));
  const headers: string[] = [];
  const seen = new Set<string>();
  for (const item of objects.slice(0, 200)) {
    for (const key of Object.keys(item)) {
      if (!seen.has(key)) {
        seen.add(key);
        headers.push(key);
      }
    }
  }
  const rows = objects.map((item) => headers.map((h) => cellToString(item[h])));
  return { headers, rows, totalRows: rows.length };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function detectBibliographyFormat(text: string): 'ris' | 'bibtex' | 'csl-json' | 'unknown' {
  const clean = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!clean) return 'unknown';

  try {
    const parsed: unknown = JSON.parse(clean);
    if (Array.isArray(parsed)) {
      if (!parsed.length) return 'unknown';
      const objCount = parsed.filter(isPlainObject).length;
      const withTitle = parsed.filter((x) => isPlainObject(x) && 'title' in x).length;
      if (withTitle * 2 >= parsed.length || objCount === parsed.length) return 'csl-json';
    } else if (isPlainObject(parsed)) {
      if (Array.isArray(parsed.items)) return 'csl-json';
      if ('title' in parsed || 'author' in parsed || 'issued' in parsed || 'DOI' in parsed) return 'csl-json';
    }
  } catch {
    // not JSON, continue sniffing
  }

  const risTagLine = /^(TY|TI|T1|AU|A1|PY|ID|ER)\s{1,3}-\s/m.test(clean);
  const hasEr = /^ER\s{1,3}-\s*$/m.test(clean) || /^ER\s{1,3}-/m.test(clean);
  const tagCount = (clean.match(/^[A-Z0-9]{2}\s{1,3}-/gm) || []).length;
  if (risTagLine && (hasEr || tagCount >= 3)) return 'ris';

  if (/@\w+\s*[{(]/.test(clean)) return 'bibtex';
  return 'unknown';
}

const UNKNOWN_BIBLIO_MESSAGE = '无法识别书目文本格式，支持 BibTeX (@...)、RIS (TY  - ... ER  -) 或 CSL JSON 数组';

const RIS_TYPE_MAP: Record<string, { cslType: string; workType: string; genre: string }> = {
  BOOK: { cslType: 'book', workType: 'monograph', genre: '专著' },
  EDBOOK: { cslType: 'book', workType: 'monograph', genre: '专著' },
  JOUR: { cslType: 'article-journal', workType: 'journal-article', genre: '期刊论文' },
  JFULL: { cslType: 'article-journal', workType: 'journal-article', genre: '期刊论文' },
  CHAP: { cslType: 'chapter', workType: 'chapter', genre: '析出文献' },
  CONF: { cslType: 'paper-conference', workType: 'chapter', genre: '会议论文' },
  CPAPER: { cslType: 'paper-conference', workType: 'chapter', genre: '会议论文' },
  THES: { cslType: 'thesis', workType: 'thesis', genre: '学位论文' },
  RPRT: { cslType: 'report', workType: 'report', genre: '研究报告' },
  MANSCPT: { cslType: 'manuscript', workType: 'manuscript', genre: '手稿' },
  COMP: { cslType: 'computer-program', workType: 'computer-program', genre: '计算机程序' },
  GEN: { cslType: 'generic', workType: 'monograph', genre: '其他' },
};

interface RisRecord {
  fields: Map<string, string[]>;
}

function parseRisRecords(text: string): RisRecord[] {
  const tagRe = /^\s*([A-Z0-9]{2})\s{1,3}-\s?(.*)$/;
  const records: RisRecord[] = [];
  let current: RisRecord | null = null;
  let lastTag = '';

  const hasContent = (rec: RisRecord | null) =>
    rec !== null && [...rec.fields.values()].some((vals) => vals.some((v) => v.trim() !== ''));
  const flush = () => {
    if (hasContent(current)) records.push(current!);
    current = null;
    lastTag = '';
  };

  for (const rawLine of text.split(/\r\n|\n|\r/)) {
    const m = rawLine.match(tagRe);
    if (m) {
      const tag = m[1];
      const value = m[2].trim();
      if (tag === 'TY') {
        flush();
        current = { fields: new Map() };
        current.fields.set('TY', value ? [value] : []);
        lastTag = tag;
        continue;
      }
      if (!current) current = { fields: new Map() };
      if (tag === 'ER') {
        flush();
        continue;
      }
      const arr = current.fields.get(tag) || [];
      arr.push(value);
      current.fields.set(tag, arr);
      lastTag = tag;
    } else {
      const trimmed = rawLine.trim();
      if (trimmed && current && lastTag) {
        const arr = current.fields.get(lastTag);
        if (arr && arr.length) arr[arr.length - 1] = `${arr[arr.length - 1]} ${trimmed}`.trim();
      }
    }
  }
  flush();
  return records;
}

function risToNormalized(rec: RisRecord, index: number): { entry?: NormalizedEntry; warning?: string } {
  const get = (tag: string): string[] => (rec.fields.get(tag) || []).map((v) => v.trim()).filter(Boolean);
  const all = (...tags: string[]): string[] => tags.flatMap((t) => get(t));
  const first = (...tags: string[]): string => {
    for (const t of tags) {
      const vals = get(t);
      if (vals.length) return vals[0];
    }
    return '';
  };

  const title = first('TI', 'T1', 'BT');
  if (!title) return { warning: `跳过第 ${index + 1} 条无题名的 RIS 记录` };

  const ty = first('TY').toUpperCase();
  const mapped = RIS_TYPE_MAP[ty] || { cslType: 'generic', workType: 'monograph', genre: '其他' };
  const authors = all('AU', 'A1');
  const editors = all('A2', 'ED');
  const container = first('JF', 'JO', 'JA', 'T2');

  const rawYear = first('PY', 'Y1', 'DA');
  const yearMatch = rawYear.match(/\d{4}/);
  const publishYear = rawYear ? (yearMatch ? yearMatch[0] : rawYear) : '';
  const issued = yearMatch ? { 'date-parts': [[Number(yearMatch[0])]] } : (rawYear ? { raw: rawYear } : undefined);

  const vl = first('VL');
  const is = first('IS');
  const sp = first('SP');
  const ep = first('EP');
  const et = first('ET');

  const noteParts: string[] = [];
  if (vl) noteParts.push(`卷 ${vl}`);
  if (is) noteParts.push(`期 ${is}`);
  if (sp && ep) noteParts.push(`页码 ${sp}-${ep}`);
  else if (sp) noteParts.push(`页码 ${sp}`);
  else if (ep) noteParts.push(`页码 ${ep}`);
  if (et) noteParts.push(`版次 ${et}`);
  const t2 = first('T2');
  if (t2 && container !== t2) noteParts.push(`丛书/来源：${t2}`);

  const base = normalizeCslItem({
    type: mapped.cslType,
    title,
    author: authors.map((name) => ({ literal: name })),
    editor: editors.map((name) => ({ literal: name })),
    publisher: first('PB'),
    'publisher-place': first('CY'),
    ...(issued ? { issued } : {}),
    'container-title': container,
    volume: vl,
    issue: is,
    page: sp && ep ? `${sp}-${ep}` : (sp || ep),
    ...(et ? { edition: et } : {}),
    URL: first('UR', 'L1'),
    archive_location: first('AN'),
    language: first('LA') || 'zh',
    DOI: first('DO'),
  }, index);

  const externalIds: Record<string, string> = { ...(base.externalIds || {}) };
  if (first('DO')) externalIds.doi = first('DO');
  if (first('ID')) externalIds.ris_id = first('ID');
  if (first('SN')) externalIds.isbn = first('SN');

  const tags = get('KW');
  const sourceNote = [...get('AB'), ...get('N1')].join('；');

  return {
    entry: {
      ...base,
      title: title.trim(),
      author: authors.join('；'),
      editor: editors.join('；'),
      workType: mapped.workType,
      genre: mapped.genre,
      editionTitle: container,
      publisher: first('PB'),
      publishPlace: first('CY'),
      publishYear,
      editionNote: noteParts.join('；'),
      sourceUrl: first('UR', 'L1'),
      archiveNo: first('AN'),
      externalIds,
      ...(tags.length ? { tags } : {}),
      ...(sourceNote ? { sourceNote } : {}),
    },
  };
}

export function parseBibliographyText(
  text: string,
  format?: string,
): { format: 'ris' | 'bibtex' | 'csl-json'; entries: NormalizedEntry[]; warnings: string[] } {
  const clean = String(text ?? '').replace(/^\uFEFF/, '');
  let fmt = !format || format === 'auto' ? detectBibliographyFormat(clean) : format;
  if (fmt === 'unknown' || !['ris', 'bibtex', 'csl-json'].includes(fmt)) {
    throw new Error(UNKNOWN_BIBLIO_MESSAGE);
  }
  const typedFmt = fmt as 'ris' | 'bibtex' | 'csl-json';

  if (typedFmt === 'bibtex') {
    const parsed = parseBibtex(clean);
    return {
      format: 'bibtex',
      entries: parsed.entries.map(bibtexToNormalized),
      warnings: [...parsed.warnings],
    };
  }

  if (typedFmt === 'csl-json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(clean.trim());
    } catch (err) {
      throw new Error(`CSL JSON 解析失败：${err instanceof Error ? err.message : String(err)}`);
    }
    const arr: unknown = Array.isArray(parsed) ? parsed : (isPlainObject(parsed) ? parsed.items : undefined);
    if (!Array.isArray(arr)) throw new Error('CSL JSON 内容必须是数组或包含 items 数组的对象');
    const entries = arr.map((item, idx) => normalizeCslItem(isPlainObject(item) ? item : {}, idx));
    return { format: 'csl-json', entries, warnings: [] };
  }

  const records = parseRisRecords(clean);
  const entries: NormalizedEntry[] = [];
  const warnings: string[] = [];
  records.forEach((rec, idx) => {
    const { entry, warning } = risToNormalized(rec, idx);
    if (warning) warnings.push(warning);
    if (entry) entries.push(entry);
  });
  return { format: 'ris', entries, warnings };
}
