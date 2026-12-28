import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import AdmZip from 'adm-zip';

const GB18030_WARNING = '原文件不是 UTF-8 编码，已按 GB18030/GBK 自动识别读取（原件未改动）';
const MAX_ZIP_ENTRIES = 5000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;
const DOCX_PAGE_TARGET = 3500;

type DecodedText = {
  text: string;
  encoding: 'utf-8' | 'utf-16le' | 'utf-16be' | 'gb18030';
  warning?: string;
};

type ExtractedPage = { page: number; text: string; pageLabel?: string };

function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/g, (whole, entity: string) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    if (entity === 'nbsp') return ' ';
    const hex = entity.startsWith('#x');
    const codePoint = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return whole;
    try {
      return String.fromCodePoint(codePoint);
    } catch {
      return whole;
    }
  });
}

export function decodeTextBuffer(buf: Buffer): DecodedText {
  if (buf.length === 0) return { text: '', encoding: 'utf-8' };

  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(buf.subarray(3)), encoding: 'utf-8' };
  }
  if (buf[0] === 0xff && buf[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), encoding: 'utf-16le' };
  }
  if (buf[0] === 0xfe && buf[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), encoding: 'utf-16be' };
  }

  const sample = buf.subarray(0, Math.min(100, buf.length));
  let nulCount = 0;
  let evenNuls = 0;
  let oddNuls = 0;
  for (let i = 0; i < sample.length; i += 1) {
    if (sample[i] === 0) {
      nulCount += 1;
      if (i % 2 === 0) evenNuls += 1;
      else oddNuls += 1;
    }
  }
  if (nulCount / sample.length > 0.15) {
    const encoding = evenNuls > oddNuls ? 'utf-16be' : 'utf-16le';
    return { text: new TextDecoder(encoding).decode(buf), encoding };
  }

  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' };
  } catch {
    return {
      text: new TextDecoder('gb18030').decode(buf),
      encoding: 'gb18030',
      warning: GB18030_WARNING,
    };
  }
}

export function htmlToPlainText(html: string): string {
  let text = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br\b[^>]*\/?>/gi, '\n')
    .replace(/<hr\b[^>]*\/?>/gi, '\n\n')
    .replace(/<\/(?:p|div|h[1-6]|tr|li|ul|ol|table|section|article|blockquote)\s*>/gi, '\n')
    .replace(/<(?:li|tr)\b[^>]*>/gi, '\n')
    .replace(/<\/(?:td|th)\s*>/gi, '\t')
    .replace(/<(?:td|th)\b[^>]*>/gi, '')
    .replace(/<[^>]*>/g, '');

  text = decodeXmlEntities(text);

  return text
    .replace(/\r\n?/g, '\n')
    .replace(/ /g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

type ZipCheck = { ok: true; zip: AdmZip; entries: Map<string, AdmZip.IZipEntry> } | { ok: false; reason: string };

function openCheckedZip(buf: Buffer): ZipCheck {
  let zip: AdmZip;
  try {
    zip = new AdmZip(buf);
  } catch (err) {
    return { ok: false, reason: `无法读取 ZIP 文件：${(err as Error).message}` };
  }

  const zipEntries = zip.getEntries();
  if (zipEntries.length > MAX_ZIP_ENTRIES) {
    return { ok: false, reason: `压缩包条目过多（超过 ${MAX_ZIP_ENTRIES} 个）` };
  }

  let totalSize = 0;
  const entries = new Map<string, AdmZip.IZipEntry>();
  for (const entry of zipEntries) {
    if (((entry.attr >>> 16) & 0o170000) === 0o120000) {
      return { ok: false, reason: `压缩包包含不允许的符号链接：${entry.entryName}` };
    }
    totalSize += Math.max(0, Number(entry.header.size) || 0);
    if (totalSize > MAX_ZIP_UNCOMPRESSED_BYTES) {
      return { ok: false, reason: '压缩包声明的解压总大小超过 128MB 限制' };
    }
    entries.set(entry.entryName.replace(/\\/g, '/').replace(/^\/+/, ''), entry);
  }
  return { ok: true, zip, entries };
}

function readZipEntryText(entry: AdmZip.IZipEntry | undefined): string | null {
  if (!entry || entry.isDirectory) return null;
  try {
    const data = entry.getData();
    return new TextDecoder('utf-8').decode(data);
  } catch {
    return null;
  }
}

function extractParagraphText(pXml: string): string {
  const re = /<(?:[A-Za-z_][\w.-]*:)?t\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?t\s*>|<(?:[A-Za-z_][\w.-]*:)?tab\b[^>]*\/?>|<(?:[A-Za-z_][\w.-]*:)?br\b[^>]*\/?>/g;
  let out = '';
  let match: RegExpExecArray | null;
  while ((match = re.exec(pXml)) !== null) {
    if (match[1] !== undefined) out += decodeXmlEntities(match[1]);
    else if (/br\b/i.test(match[0])) out += '\n';
    else out += '\t';
  }
  return out;
}

function extractTableText(tblXml: string): string {
  const rows: string[] = [];
  const rowRe = /<(?:[A-Za-z_][\w.-]*:)?tr\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?tr\s*>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(tblXml)) !== null) {
    const cells: string[] = [];
    const cellRe = /<(?:[A-Za-z_][\w.-]*:)?tc\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?tc\s*>/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(rowMatch[1])) !== null) {
      const pRe = /<(?:[A-Za-z_][\w.-]*:)?p\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?p\s*>/g;
      const paragraphs: string[] = [];
      let pMatch: RegExpExecArray | null;
      while ((pMatch = pRe.exec(cellMatch[1])) !== null) {
        const text = extractParagraphText(pMatch[1]).trim();
        if (text) paragraphs.push(text);
      }
      cells.push(paragraphs.join('\n'));
    }
    if (cells.length > 0) rows.push(cells.join(' | '));
  }
  return rows.join('\n');
}

function extractBodyBlocks(bodyXml: string): string[] {
  const tagRe = /<(\/?)((?:[A-Za-z_][\w.-]*:)?(?:p|tbl))\b[^>]*?>/g;
  const blocks: Array<{ kind: 'p' | 'tbl'; xml: string }> = [];
  const stack: Array<{ kind: 'p' | 'tbl'; start: number }> = [];
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(bodyXml)) !== null) {
    const fullName = match[2];
    const kind = (fullName.includes(':') ? fullName.slice(fullName.lastIndexOf(':') + 1) : fullName) as 'p' | 'tbl';
    const rawTag = match[0];
    const isClosing = match[1] === '/';
    const isSelfClosing = /\/>$/.test(rawTag);

    if (isClosing) {
      const openIdx = stack.map((s) => s.kind).lastIndexOf(kind);
      if (openIdx === -1) continue;
      const open = stack[openIdx];
      stack.length = openIdx;
      if (stack.length === 0) {
        blocks.push({ kind: open.kind, xml: bodyXml.slice(open.start, tagRe.lastIndex) });
      }
    } else if (!isSelfClosing) {
      stack.push({ kind, start: match.index });
    }
  }

  return blocks
    .map((block) => block.kind === 'p' ? extractParagraphText(block.xml).trim() : extractTableText(block.xml).trim())
    .filter(Boolean);
}

export function extractDocxPages(buf: Buffer): { pages: ExtractedPage[]; pageCount: number } {
  const opened = openCheckedZip(buf);
  if (!opened.ok) return { pages: [], pageCount: 0 };

  const documentXml = readZipEntryText(opened.entries.get('word/document.xml'));
  if (documentXml === null) return { pages: [], pageCount: 0 };

  const bodyMatch = documentXml.match(/<(?:[A-Za-z_][\w.-]*:)?body\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?body\s*>/);
  if (!bodyMatch) return { pages: [], pageCount: 0 };

  const blocks = extractBodyBlocks(bodyMatch[1]);
  const chunks: string[] = [];
  let current = '';
  for (const block of blocks) {
    if (current && current.length + block.length + 1 > DOCX_PAGE_TARGET) {
      chunks.push(current);
      current = block;
    } else {
      current = current ? `${current}\n${block}` : block;
    }
  }
  if (current) chunks.push(current);

  const pages: ExtractedPage[] = chunks.map((text, index) => ({
    page: index + 1,
    text,
    pageLabel: chunks.length === 1 ? '' : `正文分段 ${index + 1}`,
  }));
  return { pages, pageCount: pages.length };
}

function parseXmlAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(tag)) !== null) {
    attrs[match[1]] = decodeXmlEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

function stripInnerMarkup(fragment: string): string {
  return htmlToPlainText(fragment.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function extractEpubTitle(rawHtml: string): string {
  const titleMatch = rawHtml.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  if (titleMatch) {
    const title = stripInnerMarkup(titleMatch[1]);
    if (title) return title;
  }
  const headingMatch = rawHtml.match(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]\s*>/i);
  return headingMatch ? stripInnerMarkup(headingMatch[1]) : '';
}

function resolveEpubHref(opfPath: string, href: string): string | null {
  const withoutFragment = href.split('#')[0].split('?')[0];
  if (!withoutFragment) return null;
  let decodedHref = withoutFragment;
  try { decodedHref = decodeURIComponent(withoutFragment); } catch { /* keep raw href */ }
  if (/^[a-z][a-z0-9+.-]*:/i.test(decodedHref)) return null;
  const joined = path.posix.normalize(path.posix.join(path.posix.dirname(opfPath), decodedHref));
  if (joined === '..' || joined.startsWith('../') || path.posix.isAbsolute(joined)) return null;
  return joined.replace(/^\/+/, '');
}

function findEpubOpfPath(containerXml: string): string | null {
  const rootfileMatch = containerXml.match(/<rootfile\b[^>]*>/i);
  if (!rootfileMatch) return null;
  const fullPath = parseXmlAttributes(rootfileMatch[0])['full-path'];
  if (!fullPath || fullPath === '..' || fullPath.startsWith('../') || fullPath.startsWith('/')) return null;
  const normalized = path.posix.normalize(fullPath);
  return normalized.startsWith('../') ? null : normalized;
}

function fallbackEpubHtmlPaths(entries: Map<string, AdmZip.IZipEntry>): string[] {
  return [...entries.keys()]
    .filter((name) => /\.(?:xhtml|html|htm)$/i.test(name))
    .filter((name) => !/(?:^|\/)(?:toc|nav)[^/]*(?:\/|$)/i.test(name))
    .sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}

export function extractEpubPages(buf: Buffer): { pages: ExtractedPage[]; pageCount: number; warnings: string[] } {
  const warnings: string[] = [];
  const opened = openCheckedZip(buf);
  if (!opened.ok) return { pages: [], pageCount: 0, warnings: [opened.reason] };

  let spinePaths: string[] = [];
  let opfPath: string | null = null;
  const containerXml = readZipEntryText(opened.entries.get('META-INF/container.xml'));
  if (containerXml) opfPath = findEpubOpfPath(containerXml);
  const opfXml = opfPath ? readZipEntryText(opened.entries.get(opfPath)) : null;

  if (opfPath && opfXml) {
    const manifest = new Map<string, { href: string; mediaType: string }>();
    const manifestSection = opfXml.match(/<manifest\b[^>]*>([\s\S]*?)<\/manifest\s*>/i)?.[1] ?? '';
    const itemRe = /<item\b[^>]*>/gi;
    let itemMatch: RegExpExecArray | null;
    while ((itemMatch = itemRe.exec(manifestSection)) !== null) {
      const attrs = parseXmlAttributes(itemMatch[0]);
      if (attrs.id && attrs.href) manifest.set(attrs.id, { href: attrs.href, mediaType: attrs['media-type'] || '' });
    }

    const spineSection = opfXml.match(/<spine\b[^>]*>([\s\S]*?)<\/spine\s*>/i)?.[1] ?? '';
    const itemrefRe = /<itemref\b[^>]*>/gi;
    let refMatch: RegExpExecArray | null;
    while ((refMatch = itemrefRe.exec(spineSection)) !== null) {
      const idref = parseXmlAttributes(refMatch[0]).idref;
      const item = idref ? manifest.get(idref) : undefined;
      if (!item) continue;
      const isHtml = /html/i.test(item.mediaType) || /\.(?:xhtml|html|htm)(?:[?#]|$)/i.test(item.href);
      if (!isHtml) continue;
      const resolved = resolveEpubHref(opfPath, item.href);
      if (resolved) spinePaths.push(resolved);
    }
  }

  const collectPages = (paths: string[]): ExtractedPage[] => {
    const collected: ExtractedPage[] = [];
    const seen = new Set<string>();
    for (const zipPath of paths) {
      if (seen.has(zipPath)) continue;
      seen.add(zipPath);
      const html = readZipEntryText(opened.entries.get(zipPath));
      if (html === null) continue;
      const text = htmlToPlainText(html);
      if (!text) continue;
      const rawTitle = extractEpubTitle(html);
      collected.push({
        page: collected.length + 1,
        text,
        pageLabel: rawTitle ? Array.from(rawTitle).slice(0, 40).join('') : `章节 ${collected.length + 1}`,
      });
    }
    return collected;
  };

  let pages = collectPages(spinePaths);
  if (pages.length === 0) pages = collectPages(fallbackEpubHtmlPaths(opened.entries));

  if (pages.length === 0) {
    warnings.push('未能从 EPUB 中提取到可读正文，文件可能损坏或不含 HTML 章节内容。');
  }
  return { pages, pageCount: pages.length, warnings };
}

export function findLibreOffice(customPath?: string): string | null {
  if (customPath && customPath.trim() && fs.existsSync(customPath)) {
    return path.resolve(customPath);
  }
  const envPath = process.env.SOFFICE_PATH;
  if (envPath && envPath.trim() && fs.existsSync(envPath)) {
    return path.resolve(envPath);
  }

  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
        'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
      ]
    : [
        '/usr/bin/soffice',
        '/usr/local/bin/soffice',
        '/Applications/LibreOffice.app/Contents/MacOS/soffice',
      ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return path.resolve(candidate);
  }

  try {
    const command = process.platform === 'win32' ? 'where' : 'which';
    const output = execFileSync(command, ['soffice'], {
      timeout: 3000,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    for (const line of output.split(/\r?\n/)) {
      const found = line.trim();
      if (found && fs.existsSync(found)) return path.resolve(found);
    }
  } catch {
    // PATH lookup is best-effort.
  }
  return null;
}

function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000, windowsHide: true });
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    try { process.kill(pid, 'SIGKILL'); } catch { /* process already exited */ }
  }
}

export async function convertOfficeBuffer(
  inputBuffer: Buffer,
  originalFileName: string,
  targetExt: 'pdf' | 'xlsx',
  options?: { libreOfficePath?: string; timeoutMs?: number },
): Promise<{ ok: boolean; buffer?: Buffer; error?: string }> {
  const soffice = findLibreOffice(options?.libreOfficePath);
  if (!soffice) return { ok: false, error: '未检测到 LibreOffice（soffice），无法转换该格式。请先安装 LibreOffice 或配置 SOFFICE_PATH。' };
  if (targetExt !== 'pdf' && targetExt !== 'xlsx') return { ok: false, error: `不支持的转换目标格式：${String(targetExt)}` };

  const rawExt = path.extname(originalFileName).slice(1).replace(/[^A-Za-z0-9]/g, '').slice(0, 16).toLowerCase() || 'bin';
  const timeoutMs = Math.min(120000, Math.max(1, Math.floor(options?.timeoutMs ?? 45000) || 45000));
  let tmp: string | null = null;

  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-lo-'));
    const inputPath = path.join(tmp, `input.${rawExt}`);
    fs.writeFileSync(inputPath, inputBuffer);

    return await new Promise<{ ok: boolean; buffer?: Buffer; error?: string }>((resolve) => {
      let settled = false;
      let timedOut = false;
      let stderr = '';
      let stdout = '';
      const finish = (value: { ok: boolean; buffer?: Buffer; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };

      const child = spawn(soffice, [
        `-env:UserInstallation=${pathToFileURL(path.join(tmp!, 'lo-profile')).href}`,
        '--headless',
        '--norestore',
        '--nodefault',
        '--nofirststartwizard',
        '--convert-to',
        targetExt,
        '--outdir',
        tmp!,
        inputPath,
      ], { stdio: ['ignore', 'pipe', 'pipe'] });

      const timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child.pid);
        finish({ ok: false, error: `LibreOffice 转换超时（超过 ${Math.round(timeoutMs / 1000)} 秒），已终止转换进程。` });
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => { stdout = (stdout + chunk.toString('utf-8')).slice(-8000); });
      child.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf-8')).slice(-8000); });
      child.on('error', (err) => finish({ ok: false, error: `启动 LibreOffice 失败：${err.message}` }));

      child.on('close', (code) => {
        if (timedOut) return;
        if (code !== 0) {
          const detail = (stderr || stdout).trim().slice(0, 500);
          finish({ ok: false, error: `LibreOffice 转换失败（退出码 ${code}）${detail ? `：${detail}` : ''}` });
          return;
        }
        const outputPath = path.join(tmp!, `input.${targetExt}`);
        try {
          if (!fs.existsSync(outputPath)) {
            finish({ ok: false, error: `LibreOffice 未生成输出文件${stderr.trim() ? `：${stderr.trim().slice(0, 300)}` : ''}` });
            return;
          }
          const buffer = fs.readFileSync(outputPath);
          if (buffer.length === 0) {
            finish({ ok: false, error: 'LibreOffice 生成的输出文件为空' });
            return;
          }
          if (targetExt === 'pdf' && buffer.subarray(0, 4).toString('latin1') !== '%PDF') {
            finish({ ok: false, error: 'LibreOffice 输出文件不是有效的 PDF' });
            return;
          }
          finish({ ok: true, buffer });
        } catch (err) {
          finish({ ok: false, error: `读取转换结果失败：${(err as Error).message}` });
        }
      });
    });
  } catch (err) {
    return { ok: false, error: `LibreOffice 转换异常：${(err as Error).message}` };
  } finally {
    if (tmp) {
      try {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {
        // Cleanup failure must not discard a successful conversion.
      }
    }
  }
}

export function convertOfficeToPdf(
  inputBuffer: Buffer,
  originalFileName: string,
  options?: { libreOfficePath?: string; timeoutMs?: number },
): Promise<{ ok: boolean; buffer?: Buffer; error?: string }> {
  return convertOfficeBuffer(inputBuffer, originalFileName, 'pdf', options);
}
