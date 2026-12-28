import AdmZip from 'adm-zip';
import fs from 'node:fs';
import path from 'node:path';

export interface SafeUnzipLimits {
  maxEntries?: number;
  maxTotalBytes?: number;
  maxFileBytes?: number;
}

const isDirectoryEntry = (attr: number): boolean => (attr & 0x10) === 0x10;

export function safeUnzipToDirectory(
  zipBuffer: Buffer,
  destination: string,
  limits: SafeUnzipLimits = {},
): { fileCount: number; totalBytes: number } {
  const maxEntries = limits.maxEntries ?? 3000;
  const maxTotalBytes = limits.maxTotalBytes ?? 256 * 1024 * 1024;
  const maxFileBytes = limits.maxFileBytes ?? 64 * 1024 * 1024;

  const zip = new AdmZip(zipBuffer);
  const entries = zip.getEntries();
  if (entries.length > maxEntries) throw new Error(`插件包文件数超过上限（${maxEntries}）`);

  const root = path.resolve(destination);
  fs.mkdirSync(root, { recursive: true });
  const seen = new Set<string>();
  const planned: Array<{ rel: string; abs: string; dir: boolean; entry: ReturnType<AdmZip['getEntries']>[number] }> = [];
  let declaredTotal = 0;

  for (const entry of entries) {
    const raw = String(entry.entryName || '').replace(/\\/g, '/');
    if (!raw || raw.includes('\0')) throw new Error('插件包包含空文件名或非法字符');
    if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) throw new Error(`插件包拒绝绝对路径条目：${raw}`);
    const parts = raw.split('/').filter((p) => p !== '' && p !== '.');
    if (!parts.length || parts.some((p) => p === '..')) throw new Error(`插件包拒绝路径穿越条目：${raw}`);
    const rel = parts.join('/');
    const key = rel.toLowerCase();
    if (seen.has(key)) throw new Error(`插件包包含重复或大小写冲突条目：${rel}`);
    seen.add(key);

    const attr = Number(entry.attr || 0);
    const mode = (attr >>> 16) & 0o170000;
    if (mode === 0o120000) throw new Error(`插件包拒绝符号链接条目：${rel}`);
    if (mode !== 0 && mode !== 0o100000 && !isDirectoryEntry(attr)) {
      throw new Error(`插件包拒绝特殊文件类型：${rel}`);
    }

    const abs = path.resolve(root, ...parts);
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(`条目越界：${rel}`);

    const dir = isDirectoryEntry(attr) || raw.endsWith('/');
    const size = Number(entry.header?.size ?? 0);
    if (size < 0 || size > maxFileBytes) throw new Error(`单个文件过大（>${maxFileBytes} 字节）：${rel}`);
    declaredTotal += size;
    if (declaredTotal > maxTotalBytes) throw new Error('插件包声明解压体积超过安全上限');

    planned.push({ rel, abs, dir, entry });
  }

  let actualTotal = 0;
  let fileCount = 0;
  for (const item of planned) {
    if (item.dir) {
      fs.mkdirSync(item.abs, { recursive: true, mode: 0o755 });
      continue;
    }
    fs.mkdirSync(path.dirname(item.abs), { recursive: true, mode: 0o755 });
    const data = item.entry.getData();
    if (data.length > maxFileBytes) throw new Error(`解压后文件超过上限：${item.rel}`);
    actualTotal += data.length;
    if (actualTotal > maxTotalBytes) throw new Error('解压后总体积超过安全上限');
    fs.writeFileSync(item.abs, data, { flag: 'wx', mode: 0o644 });
    fileCount++;
  }
  return { fileCount, totalBytes: actualTotal };
}
