import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import citeproc from 'citeproc';
import type { ProjectHandle } from '../db.ts';
import { parseJson } from '../db.ts';
import { getExcerpt, getSource } from '../read-model.ts';
import type { ExcerptCard, SourceRecord } from '../../src/shared/types.ts';
import { s } from './common.ts';
import { formatPageLabel } from '../../src/shared/format.ts';

type Row = Record<string, unknown>;

export const DEFAULT_STYLE_ID = 'china-national-standard-gb-t-7714-2015-note';
export const STYLE_IDS = [
  DEFAULT_STYLE_ID,
  'china-national-standard-gb-t-7714-2015-numeric',
  'china-national-standard-gb-t-7714-2015-author-date',
  'chicago-notes-bibliography',
  'chicago-author-date',
];

const DEFAULT_ASSETS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../assets/csl');
const localeCache = new Map<string, string>();

function assetsDir(): string {
  const envDir = process.env.HW_CSL_DIR;
  if (envDir && fs.existsSync(path.join(envDir, `${DEFAULT_STYLE_ID}.csl`))) return envDir;
  return DEFAULT_ASSETS_DIR;
}

export function resolveStyleId(styleId?: string): string {
  const candidate = s(styleId).trim();
  if (!candidate) return DEFAULT_STYLE_ID;
  if (/^[a-zA-Z0-9-]+$/.test(candidate) && fs.existsSync(path.join(assetsDir(), `${candidate}.csl`))) {
    return candidate;
  }
  return DEFAULT_STYLE_ID;
}

function getLocaleXml(locale: string): string {
  const file = String(locale || '').toLowerCase().startsWith('en') ? 'en-US.xml' : 'zh-CN.xml';
  let xml = localeCache.get(file);
  if (!xml) {
    xml = fs.readFileSync(path.join(assetsDir(), file), 'utf8');
    localeCache.set(file, xml);
  }
  return xml;
}

const VALID_CSL_TYPES = new Set([
  'article', 'article-journal', 'article-magazine', 'article-newspaper', 'bill', 'book', 'booklet',
  'broadcast', 'chapter', 'classic', 'collection', 'dataset', 'document', 'entry', 'entry-dictionary',
  'entry-encyclopedia', 'event', 'figure', 'graphic', 'hearing', 'interview', 'legal_case', 'legislation',
  'manuscript', 'map', 'motion_picture', 'musical_score', 'pamphlet', 'paper-conference', 'patent',
  'personal_communication', 'play', 'post', 'post-weblog', 'report', 'review', 'review-book', 'song',
  'speech', 'standard', 'thesis', 'webpage',
]);

export function mapCslType(workType: string, genre: string): string {
  if (VALID_CSL_TYPES.has(workType)) return workType;
  const text = `${workType} ${genre}`;
  if (/章|节|chapter/i.test(text)) return 'chapter';
  if (/论文|期刊|article|journal/i.test(text)) return 'article-journal';
  if (/奏|档|手稿|manuscript|尺牍|信札/i.test(text)) return 'manuscript';
  if (/辞|百科|encyclopedia/i.test(text)) return 'entry-encyclopedia';
  if (/会议|conference/i.test(text)) return 'paper-conference';
  if (/报告|report/i.test(text)) return 'report';
  if (/学位|thesis/i.test(text)) return 'thesis';
  if (/碑|金石|铭文|scripture/i.test(text)) return 'document';
  return 'book';
}

function extractYear(publishYear: string): number | null {
  const m = String(publishYear || '').match(/\d{3,4}/);
  return m ? Number(m[0]) : null;
}

export function buildCslItem(src: SourceRecord): Record<string, unknown> {
  const item: Record<string, unknown> = {
    id: src.id,
    type: mapCslType(src.workType, src.genre),
    title: src.title,
  };
  if (src.author.trim()) {
    item.author = src.author.split(/[;；]/).map((n) => n.trim()).filter(Boolean).map((literal) => ({ literal }));
  }
  if (src.editionNote || src.editionTitle) item.edition = src.editionNote || src.editionTitle;
  if (src.publisher) item.publisher = src.publisher;
  if (src.publishPlace) item['publisher-place'] = src.publishPlace;
  const year = extractYear(src.publishYear);
  if (year !== null) item.issued = { 'date-parts': [[year]] };
  if (src.archiveNo) {
    item.archive = src.archiveNo;
    item['call-number'] = src.archiveNo;
  }
  if (src.sourceUrl) item.URL = src.sourceUrl;
  if (src.language) item.language = src.language;
  const noteBits: string[] = [];
  if (src.sourceNote) noteBits.push(src.sourceNote);
  if (src.publishYear && year === null) noteBits.push(`出版年：${src.publishYear}`);
  if (noteBits.length) item.note = noteBits.join('；');
  return item;
}

export function exportCslJson(h: ProjectHandle): Array<Record<string, unknown>> {
  const ids = h.all<{ id: string }>(
    `SELECT i.id FROM items i JOIN editions e ON e.id=i.edition_id JOIN works w ON w.id=e.work_id
     WHERE i.deleted_at IS NULL ORDER BY w.title ASC`,
  );
  return ids.map((r) => {
    const src = getSource(h, r.id)!;
    return buildCslItem(src);
  }).filter(Boolean);
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#0?39;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCodePoint(parseInt(code, 16)));
}

export function cleanCitationHtml(html: string): string {
  return decodeHtmlEntities(
    String(html || '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ''),
  ).replace(/\s+/g, ' ').trim();
}

interface PreviewCtx {
  h: ProjectHandle;
  itemMap: Map<string, Record<string, unknown>>;
  srcMap: Map<string, SourceRecord>;
  engine: any;
  bibTextById: Map<string, string>;
}

function getPreviewCtx(h: ProjectHandle, styleIdRaw?: string, lang?: string): { ctx: PreviewCtx; styleId: string; lang: string } {
  const styleId = resolveStyleId(styleIdRaw);
  const resolvedLang = lang || (styleId.startsWith('chicago') ? 'en-US' : 'zh-CN');
  const styleXml = fs.readFileSync(path.join(assetsDir(), `${styleId}.csl`), 'utf8');
  const rows = h.all<{ id: string }>('SELECT id FROM items WHERE deleted_at IS NULL');
  const srcMap = new Map<string, SourceRecord>();
  const itemMap = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    const src = getSource(h, r.id);
    if (!src) continue;
    srcMap.set(src.id, src);
    itemMap.set(src.id, buildCslItem(src));
  }
  const sys = {
    retrieveLocale: (locale: string) => getLocaleXml(locale || resolvedLang),
    retrieveItem: (id: string) => itemMap.get(String(id)),
  };
  const engine = new citeproc.Engine(sys, styleXml, resolvedLang, false);
  const ids = [...itemMap.keys()];
  if (ids.length) engine.updateItems(ids);
  const bibTextById = new Map<string, string>();
  if (ids.length) {
    try {
      const bib = engine.makeBibliography();
      const entries: string[] = bib?.[1] || [];
      const entryIds: string[][] = bib?.[0]?.entry_ids || [];
      entries.forEach((entryHtml, idx) => {
        const id = entryIds[idx]?.[0];
        if (id) bibTextById.set(String(id), cleanCitationHtml(entryHtml).replace(/^\[\d+\]\s*/, ''));
      });
    } catch {
      // bibliography generation is best-effort
    }
  }
  return { ctx: { h, itemMap, srcMap, engine, bibTextById }, styleId, lang: resolvedLang };
}

function renderNoteText(ctx: PreviewCtx, itemId: string, locator?: string): string {
  const loc = locator && locator.trim() ? locator.trim() : undefined;
  let clusterText = '';
  try {
    const cluster: Record<string, unknown> = { id: itemId };
    if (loc) cluster.locator = loc;
    clusterText = cleanCitationHtml(ctx.engine.makeCitationCluster([cluster]));
  } catch {
    clusterText = '';
  }
  const isBareNumber = !clusterText || /^\[?\d+\]?$/.test(clusterText);
  const srcTitle = ctx.srcMap.get(itemId)?.title || '';
  const isParentheticalOnly = /^\(.+\)$/.test(clusterText) && (srcTitle === '' || !clusterText.includes(srcTitle));
  if (isBareNumber || isParentheticalOnly) {
    const bib = ctx.bibTextById.get(itemId);
    if (bib) {
      clusterText = loc && !bib.endsWith(loc) ? `${bib}（定位：${loc}）` : bib;
    } else {
      const src = ctx.srcMap.get(itemId);
      clusterText = src ? `${src.author ? src.author + '：' : ''}${src.title}${loc ? '，' + loc : ''}` : '';
    }
  }
  return clusterText || (ctx.srcMap.get(itemId)?.title || itemId);
}

function excerptLocator(ex: ExcerptCard): string | undefined {
  const a = ex.anchor;
  if (!a) return undefined;
  if (a.pageLabel && a.pageLabel.trim()) return formatPageLabel(a.pageLabel);
  if (a.pdfPage !== null && a.pdfPage !== undefined) return `第 ${a.pdfPage} 页`;
  return undefined;
}

export function previewDraft(h: ProjectHandle, body: { contentMd?: string; content_md?: string; styleId?: string; lang?: string }) {
  const content = body.contentMd !== undefined ? body.contentMd : s(body.content_md);
  const { ctx, styleId, lang } = getPreviewCtx(h, body.styleId, body.lang);
  const warnings: string[] = [];
  const footnotes: Array<{ id: string; number: number; text: string; itemId?: string; excerptId?: string }> = [];
  const addedWarning = new Set<string>();
  const warn = (w: string) => { if (!addedWarning.has(w)) { addedWarning.add(w); warnings.push(w); } };

  const markerRe = /\[\[(cite|excerpt|quote):([^\]]*)\]\]/g;
  const replaced = String(content ?? '').replace(markerRe, (whole, kind: string, rest: string) => {
    if (kind === 'cite') {
      const pipeIdx = rest.indexOf('|');
      const itemId = (pipeIdx >= 0 ? rest.slice(0, pipeIdx) : rest).trim();
      const locator = pipeIdx >= 0 ? rest.slice(pipeIdx + 1).trim() : '';
      if (!ctx.itemMap.has(itemId)) {
        warn(`引用标记中的材料不存在：${itemId}`);
        return '';
      }
      if (!locator) warn(`引文无定位：材料「${ctx.srcMap.get(itemId)?.title || itemId}」的 cite 标记未填写定位`);
      const text = renderNoteText(ctx, itemId, locator || undefined);
      const n = footnotes.length + 1;
      footnotes.push({ id: `fn_${n}`, number: n, text, itemId });
      return `[^${n}]`;
    }

    const excerptId = rest.trim();
    const ex = getExcerpt(h, excerptId);
    if (!ex) {
      warn(`标记中的摘录不存在：${excerptId}`);
      return '';
    }
    const loc = excerptLocator(ex);
    let text = renderNoteText(ctx, ex.itemId, loc);
    if (kind === 'excerpt') {
      const n = footnotes.length + 1;
      footnotes.push({ id: `fn_${n}`, number: n, text, itemId: ex.itemId, excerptId });
      return `[^${n}]`;
    }

    // quote block
    const itemRow = h.get<{ text_content: string; mime_type: string }>(
      'SELECT text_content, mime_type FROM items WHERE id=? AND deleted_at IS NULL',
      [ex.itemId],
    );
    const pageRow = ex.anchor?.pdfPage !== null && ex.anchor?.pdfPage !== undefined
      ? h.get<{ text: string }>('SELECT text FROM item_pages WHERE item_id=? AND page=?', [ex.itemId, ex.anchor.pdfPage])
      : undefined;
    const corpusText = pageRow ? pageRow.text : (itemRow?.text_content || '');
    if (corpusText && ex.quoteText && !corpusText.includes(ex.quoteText)) {
      warn(`引文与当前原文不一致（摘录 quote 未在材料文本中命中）：${excerptId}`);
    }
    if (ex.anchor && ex.anchor.status !== 'resolved') {
      warn(`引文锚点状态异常（${ex.anchor.status}）：${excerptId}`);
    }
    const n = footnotes.length + 1;
    footnotes.push({ id: `fn_${n}`, number: n, text, itemId: ex.itemId, excerptId });
    const quoteLines = ex.quoteText.split(/\r?\n/).map((line) => `> ${line}`);
    quoteLines[quoteLines.length - 1] += `[^${n}]`;
    return quoteLines.join('\n');
  });

  const unhandled = h.get<{ n: number }>(
    `SELECT COUNT(*) n FROM evidence_links el JOIN claims c ON c.id=el.claim_id
     WHERE el.deleted_at IS NULL AND c.deleted_at IS NULL AND el.stance='contradict'
     AND (c.status='supported' OR (c.status='supported_qualified' AND NOT EXISTS (
       SELECT 1 FROM evidence_links q WHERE q.claim_id=c.id AND q.deleted_at IS NULL AND q.stance='qualify'
     )))`,
  )?.n ?? 0;
  if (unhandled > 0) {
    warn(`项目存在缺少限定或回应的反对证据：共 ${unhandled} 条反对证据关联在无对应限定的强断言上，请在定稿前回应`);
  }

  const defs = footnotes.map((f) => `[^${f.number}]: ${f.text}`).join('\n');
  const markdown = defs ? `${replaced}\n\n${defs}\n` : replaced;
  return { markdown, footnotes, warnings, styleId };
}

function bibEscape(v: string): string {
  return v.replace(/([&%#_])/g, '\\$1').replace(/[{}]/g, '');
}

export function exportBibtex(h: ProjectHandle): string {
  const items = exportCslJson(h);
  const chunks: string[] = [];
  for (const it of items) {
    const t = String(it.type || 'book');
    let entryType = '@book';
    if (t === 'article-journal' || t === 'article') entryType = '@article';
    else if (t === 'chapter' || t === 'entry-encyclopedia') entryType = '@incollection';
    else if (t === 'manuscript') entryType = '@unpublished';
    else if (t === 'thesis') entryType = '@phdthesis';
    else if (t === 'report') entryType = '@techreport';
    else if (t !== 'book') entryType = '@misc';

    const fields: Array<[string, string]> = [];
    const push = (k: string, v: unknown) => { if (v !== undefined && v !== null && String(v) !== '') fields.push([k, String(v)]); };
    push('title', it.title);
    const authors = Array.isArray(it.author) ? it.author.map((a: any) => a.literal).join(' and ') : '';
    push('author', authors);
    push('publisher', it.publisher);
    const issued = it.issued as { 'date-parts'?: number[][] } | undefined;
    push('year', issued?.['date-parts']?.[0]?.[0]);
    push('address', it['publisher-place']);
    push('pages', it.page);
    push('url', it.URL);
    push('number', it['call-number']);
    push('note', it.note);
    const body = fields.map(([k, v]) => `  ${k} = {${bibEscape(v)}}`).join(',\n');
    chunks.push(`${entryType}{${it.id},\n${body}\n}`);
  }
  return chunks.join('\n\n') + (chunks.length ? '\n' : '');
}

function csvCell(v: unknown): string {
  return `"${s(v).replace(/"/g, '""')}"`;
}

export function exportEvidenceCsv(h: ProjectHandle): string {
  const header = ['论点ID', '论点陈述', '论点状态', '立场', '证据类型', '证据ID', '引文/命题', '材料ID', '材料标题', '作者', '出版者', '出版年', '定位', '推理担保', '核验状态'];
  const lines = [header.map(csvCell).join(',')];
  const claims = h.all<Row>('SELECT * FROM claims WHERE deleted_at IS NULL ORDER BY created_at ASC');
  const stanceNames: Record<string, string> = { support: '支持', contradict: '反对', qualify: '限定', context: '背景' };
  for (const c of claims) {
    const links = h.all<Row>('SELECT * FROM evidence_links WHERE claim_id=? AND deleted_at IS NULL ORDER BY created_at ASC', [c.id]);
    const rows = links.length ? links : [null];
    for (const l of rows) {
      let quote = '';
      let srcTitle = '';
      let itemId = '';
      let author = '';
      let publisher = '';
      let publishYear = '';
      let locator = '';
      let reviewState = '';
      if (l && s(l.target_type) === 'excerpt') {
        const ex = getExcerpt(h, s(l.target_id));
        quote = ex?.quoteText || '';
        reviewState = ex?.reviewState || '';
        if (ex?.source) {
          const src = getSource(h, ex.source.itemId);
          itemId = ex.source.itemId;
          srcTitle = src?.title || ex.source.title;
          author = src?.author || '';
          publisher = src?.publisher || '';
          publishYear = src?.publishYear || '';
          locator = ex.anchor?.pageLabel || (ex.anchor?.pdfPage ? `PDF ${ex.anchor.pdfPage}` : '');
        }
      } else if (l) {
        const t = h.get<Row>('SELECT * FROM testimonies WHERE id=? AND deleted_at IS NULL', [s(l.target_id)]);
        quote = s(t?.proposition);
        reviewState = s(t?.review_state);
        const exRow = t ? h.get<{ excerpt_id: string }>('SELECT excerpt_id FROM testimony_excerpts WHERE testimony_id=? LIMIT 1', [t.id]) : undefined;
        const ex = exRow ? getExcerpt(h, exRow.excerpt_id) : null;
        if (ex?.source) {
          itemId = ex.source.itemId;
          srcTitle = ex.source.title;
          locator = ex.source.locatorLabel || '';
          const src = getSource(h, itemId);
          author = src?.author || '';
          publisher = src?.publisher || '';
          publishYear = src?.publishYear || '';
        }
      }
      lines.push([
        c.id, c.statement, c.status,
        l ? (stanceNames[s(l.stance)] || s(l.stance)) : '',
        l ? s(l.target_type) : '',
        l ? s(l.target_id) : '',
        quote, itemId, srcTitle, author, publisher, publishYear, locator,
        l ? s(l.warrant) : '', reviewState,
      ].map(csvCell).join(','));
    }
  }
  return '\uFEFF' + lines.join('\r\n');
}

export function exportAppendixMd(h: ProjectHandle): string {
  const out: string[] = ['# 史料与证据附录', ''];
  const sources = h.all<{ id: string }>('SELECT id FROM items WHERE deleted_at IS NULL ORDER BY created_at ASC');
  out.push('## 一、材料目录', '');
  sources.forEach((r, i) => {
    const src = getSource(h, r.id);
    if (!src) return;
    out.push(`${i + 1}. **${src.title}**（ID：\`${src.id}\`）`);
    out.push(`   - 作者/责任者：${src.author || '未详'}；文类：${src.genre || '未详'}；出版：${src.publisher || ''} ${src.publishYear || ''}`);
    if (src.archiveNo) out.push(`   - 档号/编号：${src.archiveNo}`);
    if (src.sha256) out.push(`   - SHA256：\`${src.sha256}\``);
  });
  out.push('', '## 二、论点与证据链', '');
  const claims = h.all<Row>('SELECT * FROM claims WHERE deleted_at IS NULL ORDER BY created_at ASC');
  for (const c of claims) {
    out.push(`### ${s(c.statement)}`, '');
    if (s(c.scope_note)) out.push(`- 范围说明：${s(c.scope_note)}`);
    out.push(`- 状态：${s(c.status)}；置信度：${s(c.confidence)}`, '');
    const links = h.all<Row>('SELECT * FROM evidence_links WHERE claim_id=? AND deleted_at IS NULL ORDER BY created_at ASC', [c.id]);
    for (const l of links) {
      out.push(`- **${s(l.stance)}**（${s(l.target_type)}）：`);
      if (s(l.target_type) === 'excerpt') {
        const ex = getExcerpt(h, s(l.target_id));
        if (ex) out.push(`  > ${ex.quoteText}（${ex.source?.title || ''} ${ex.source?.locatorLabel || ''}）`);
      } else {
        const t = h.get<Row>('SELECT proposition FROM testimonies WHERE id=? AND deleted_at IS NULL', [s(l.target_id)]);
        if (t) out.push(`  - 命题：${s(t.proposition)}`);
      }
      if (s(l.warrant)) out.push(`  - 推理担保：${s(l.warrant)}`);
    }
    out.push('');
  }
  return out.join('\n');
}

export function exportWebAnnotations(h: ProjectHandle) {
  const rows = h.all<Row>('SELECT * FROM excerpts WHERE deleted_at IS NULL ORDER BY created_at ASC');
  const items = rows.map((r) => {
    const ex = getExcerpt(h, s(r.id));
    if (!ex) return null;
    const bodyValue = ex.note || ex.transcription || ex.quoteText;
    const selector: Record<string, unknown> = { type: 'TextQuoteSelector', exact: ex.quoteText };
    if (ex.anchor?.prefix) selector.prefix = ex.anchor.prefix;
    if (ex.anchor?.suffix) selector.suffix = ex.anchor.suffix;
    const sourceUrl = `/api/projects/${h.id}/sources/${ex.itemId}/file`;
    return {
      '@context': 'http://www.w3.org/ns/anno.jsonld',
      id: `${sourceUrl}#annotation=${ex.id}`,
      type: 'Annotation',
      body: {
        type: 'TextualBody',
        value: bodyValue,
        format: 'text/plain',
        purpose: 'commenting',
      },
      target: {
        source: sourceUrl,
        selector: ex.anchor?.kind === 'region' && ex.anchor.bbox
          ? {
              type: 'FragmentSelector',
              conformsTo: 'http://www.w3.org/TR/media-frags/',
              value: `xywh=${ex.anchor.bbox.x},${ex.anchor.bbox.y},${ex.anchor.bbox.width},${ex.anchor.bbox.height}`,
            }
          : selector,
      },
      motivation: 'commenting',
      creator: { type: 'Person', name: ex.origin || 'human' },
      created: ex.createdAt,
      modified: ex.updatedAt,
      label: `摘录 ${ex.id}`,
    };
  }).filter(Boolean);
  return {
    '@context': 'http://www.w3.org/ns/anno.jsonld',
    id: `/api/projects/${h.id}/export/web-annotations.json`,
    type: 'AnnotationPage',
    total: items.length,
    items,
  };
}

export function findBrokenCiteMarkers(h: ProjectHandle): Array<{ draftId: string; draftTitle: string; kind: string; refId: string }> {
  const broken: Array<{ draftId: string; draftTitle: string; kind: string; refId: string }> = [];
  const drafts = h.all<Row>('SELECT id, title, content_md FROM drafts WHERE deleted_at IS NULL');
  for (const d of drafts) {
    const text = s(d.content_md);
    const re = /\[\[(cite|excerpt|quote):([^\]]*)\]\]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      if (m[1] === 'cite') {
        const itemId = m[2].split('|')[0].trim();
        if (!h.get('SELECT id FROM items WHERE id=? AND deleted_at IS NULL', [itemId])) {
          broken.push({ draftId: s(d.id), draftTitle: s(d.title), kind: 'cite', refId: itemId });
        }
      } else {
        const exId = m[2].trim();
        if (!h.get('SELECT id FROM excerpts WHERE id=? AND deleted_at IS NULL', [exId])) {
          broken.push({ draftId: s(d.id), draftTitle: s(d.title), kind: m[1], refId: exId });
        }
      }
    }
  }
  return broken;
}

export function parseJsonSafe<T>(v: unknown, fallback: T): T {
  return parseJson<T>(v, fallback);
}
