import fs from 'node:fs';
import path from 'node:path';
import type { ProjectHandle } from '../db.ts';
import { getExcerpt, getTestimony, listClaims, listExcerpts, listSources, locatorLabel } from '../read-model.ts';
import { upsertTextMaterial } from './import-helper.ts';
import { HttpError, asStringList } from './util.ts';

function safeSegment(name: string, max: number): string {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
  return cleaned || 'untitled';
}

function fmString(value: unknown): string {
  return JSON.stringify(value === undefined || value === null ? '' : String(value));
}

export function exportObsidianVault(h: ProjectHandle, body: Record<string, unknown>) {
  const vaultPath = body.directory
    ? (path.isAbsolute(String(body.directory))
      ? path.resolve(String(body.directory))
      : path.resolve(h.folder, String(body.directory)))
    : path.join(h.subdir('exports'), 'obsidian-vault');

  const itemIds = asStringList(body.itemIds);
  const claimIds = asStringList(body.claimIds);
  const materialDir = path.join(vaultPath, '材料');
  const claimDir = path.join(vaultPath, '论点');
  fs.mkdirSync(materialDir, { recursive: true });
  fs.mkdirSync(claimDir, { recursive: true });

  const files: string[] = [];
  let sources = listSources(h, { limit: 5000 });
  if (itemIds.length) {
    const set = new Set(itemIds);
    sources = sources.filter((s) => set.has(s.id));
  }

  for (const src of sources) {
    const lines = [
      '---',
      'type: historia-source',
      `uuid: ${fmString(src.id)}`,
      `title: ${fmString(src.title)}`,
      `author: ${fmString(src.author)}`,
      `genre: ${fmString(src.genre)}`,
      `edition: ${fmString(src.editionTitle)}`,
      `publisher: ${fmString(src.publisher)}`,
      `publishYear: ${fmString(src.publishYear)}`,
      `sha256: ${fmString(src.sha256)}`,
      '---',
      '',
      `# ${src.title}`,
      '',
      '## 书目',
      `- 题名：${src.title}`,
      `- 作者：${src.author || '未标注'}`,
      `- 版本：${src.editionTitle || '未标注'}`,
      `- 出版者/出版年：${[src.publisher, src.publishYear].filter(Boolean).join('，') || '未标注'}`,
      `- 载体文件：${src.relativePath || '无'}`,
      '',
      '## 史料备注',
      src.sourceNote || '（暂无史料备注）',
      '',
      '> 由工作台生成的证据投影，原文锚点以工作台为准',
      '',
      '## 摘录',
    ];
    const { items } = listExcerpts(h, { itemId: src.id, limit: 1000 });
    if (!items.length) lines.push('（暂无摘录）', '');
    for (const ex of items) {
      const pageInfo = locatorLabel(ex.anchor) || ex.anchor?.pageLabel || (ex.anchor?.pdfPage ? `PDF 第 ${ex.anchor.pdfPage} 页` : '未标页码');
      lines.push(
        `> ${ex.quoteText}`,
        '',
        `—— 锚点 ID: \`${ex.anchorId}\`，页码: ${pageInfo}，摘录 ID: \`${ex.id}\``,
        '',
      );
    }
    const file = path.join(materialDir, `${safeSegment(src.title, 60)}-${src.id.slice(0, 6)}.md`);
    fs.writeFileSync(file, lines.join('\n'), 'utf8');
    files.push(file);
  }

  let claims = listClaims(h);
  if (claimIds.length) {
    const set = new Set(claimIds);
    claims = claims.filter((c) => set.has(c.id));
  }

  const stanceLabels: Record<string, string> = { support: '支持', contradict: '反对', qualify: '限定', context: '背景' };
  for (const claim of claims) {
    const lines = [
      '---',
      'type: historia-claim',
      `uuid: ${fmString(claim.id)}`,
      `status: ${fmString(claim.status)}`,
      '---',
      '',
      `# ${claim.statement}`,
      '',
      claim.scopeNote ? `> 范围说明：${claim.scopeNote}` : '',
      '',
    ].filter((l, idx, arr) => !(l === '' && arr[idx - 1] === ''));

    const links = h.all<{ id: string; target_type: string; target_id: string; stance: string; warrant: string }>(
      'SELECT id, target_type, target_id, stance, warrant FROM evidence_links WHERE claim_id=? AND deleted_at IS NULL ORDER BY created_at ASC',
      [claim.id],
    );
    for (const stance of ['support', 'contradict', 'qualify', 'context']) {
      const group = links.filter((l) => l.stance === stance);
      if (!group.length && stance === 'context') continue;
      lines.push(`## ${stanceLabels[stance]}（${group.length}）`, '');
      for (const link of group) {
        lines.push(`### 证据 ${link.id}`, '');
        if (link.warrant) lines.push(`推理担保：${link.warrant}`, '');
        if (link.target_type === 'excerpt') {
          const ex = getExcerpt(h, link.target_id);
          if (ex) {
            lines.push(`> ${ex.quoteText}`, '', `原句出处：${ex.source?.title || ''} ${ex.source?.locatorLabel || ''}（锚点 ${ex.anchorId}）`, '');
          }
        } else {
          const t = getTestimony(h, link.target_id);
          if (t) {
            lines.push(`命题：${t.proposition}`, '');
            for (const ex of t.excerpts || []) {
              lines.push(`> ${ex.quoteText}`, '', `原句出处：${ex.source?.title || ''} ${ex.source?.locatorLabel || ''}（锚点 ${ex.anchorId}）`, '');
            }
          }
        }
      }
    }

    const file = path.join(claimDir, `${safeSegment(claim.statement, 20)}-${claim.id.slice(0, 6)}.md`);
    fs.writeFileSync(file, lines.join('\n'), 'utf8');
    files.push(file);
  }

  return {
    files,
    vaultPath,
    count: files.length,
    obsidianUri: 'obsidian://open?path=' + encodeURIComponent(files[0] || vaultPath),
  };
}

function collectMarkdownFiles(dir: string, out: string[], max: number): void {
  if (out.length >= max) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (out.length >= max) break;
    if (entry.name === '.obsidian' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectMarkdownFiles(full, out, max);
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) out.push(full);
  }
}

export function importObsidianVault(h: ProjectHandle, body: Record<string, unknown>) {
  const rawDir = body.directory ? String(body.directory).trim() : '';
  if (!rawDir) throw new HttpError(400, '请提供 Obsidian 库目录（directory）');
  const directory = path.isAbsolute(rawDir) ? path.resolve(rawDir) : path.resolve(h.folder, rawDir);
  if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) {
    throw new HttpError(400, `Obsidian 目录不存在或不是文件夹：${directory}`);
  }
  const mdFiles: string[] = [];
  collectMarkdownFiles(directory, mdFiles, 500);
  const result = { imported: 0, updated: 0, skipped: 0, sourceIds: [] as string[], totalFiles: mdFiles.length };
  for (const file of mdFiles) {
    const absFile = path.resolve(file);
    const text = fs.readFileSync(absFile, 'utf8');
    const res = upsertTextMaterial(h, {
      title: path.basename(absFile, path.extname(absFile)),
      text,
      fileName: path.basename(absFile),
      mimeType: 'text/markdown',
      externalIds: { obsidian_path: absFile },
      matchSha: false,
      skipIfUnchanged: true,
    });
    if (res.status === 'imported') result.imported++;
    else if (res.status === 'updated') result.updated++;
    else result.skipped++;
    if (!result.sourceIds.includes(res.itemId)) result.sourceIds.push(res.itemId);
  }
  return result;
}
