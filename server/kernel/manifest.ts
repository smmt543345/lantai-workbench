import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import YAML from 'yaml';
import type { PluginManifest } from '../../src/shared/types.ts';

export function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

export const ID_PATTERN = /^com\.[a-zA-Z0-9][a-zA-Z0-9-]*(\.[a-zA-Z0-9][a-zA-Z0-9-]*)*$/;

const PERMISSION_ARRAY_FIELDS = ['projectRead', 'projectWrite', 'network', 'subprocess', 'files'] as const;
const CUSTOM_FIELD_TYPES = new Set(['string', 'text', 'number', 'boolean', 'enum', 'string-list']);
const TARGET_TYPES = new Set(['item', 'source', 'excerpt', 'testimony', 'claim']);
const RUNTIMES = new Set(['declarative', 'python-sidecar']);

export function findManifestFile(dir: string): string | null {
  for (const name of ['plugin.yaml', 'plugin.json']) {
    const p = path.join(dir, name);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  return null;
}

export function resolvePackageRoot(dir: string): string {
  if (findManifestFile(dir)) return dir;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.name !== '__MACOSX');
  const dirs = entries.filter((e) => e.isDirectory());
  if (dirs.length === 1 && entries.length === 1) {
    const nested = path.join(dir, dirs[0].name);
    if (findManifestFile(nested)) return nested;
  }
  throw httpError(400, '未找到插件清单文件（根目录需包含 plugin.yaml 或 plugin.json）');
}

export function parseManifestFile(filePath: string): unknown {
  const text = fs.readFileSync(filePath, 'utf8');
  try {
    return filePath.endsWith('.json') ? JSON.parse(text) : YAML.parse(text);
  } catch (err) {
    throw httpError(400, `插件清单解析失败：${(err as Error).message}`);
  }
}

export function validateManifest(raw: unknown, baseDir: string): PluginManifest {
  if (!isPlainObject(raw)) throw httpError(400, '插件清单必须是 YAML/JSON 对象');
  const id = raw.id;
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw httpError(400, `插件 id 不合法（需形如 com.example.xxx）：${String(id ?? '')}`);
  }
  if (typeof raw.name !== 'string' || !raw.name.trim()) throw httpError(400, '插件清单缺少必填字段 name');
  if (typeof raw.version !== 'string' || !raw.version.trim()) throw httpError(400, '插件清单缺少必填字段 version');
  if (typeof raw.runtime !== 'string' || !RUNTIMES.has(raw.runtime)) {
    throw httpError(400, `runtime 必须是 declarative 或 python-sidecar，当前为：${String(raw.runtime)}`);
  }

  const m = raw as unknown as PluginManifest;

  if (raw.permissions !== undefined) {
    if (!isPlainObject(raw.permissions)) throw httpError(400, 'permissions 必须是对象');
    for (const key of PERMISSION_ARRAY_FIELDS) {
      const val = raw.permissions[key];
      if (val !== undefined && (!Array.isArray(val) || val.some((x) => typeof x !== 'string'))) {
        throw httpError(400, `permissions.${key} 必须是字符串数组`);
      }
    }
  }

  if (m.runtime === 'python-sidecar') {
    if (typeof m.entry !== 'string' || !m.entry.trim()) {
      throw httpError(400, `Python sidecar 插件 ${id} 缺少 entry 入口文件声明`);
    }
    const entryAbs = path.resolve(baseDir, m.entry);
    const rel = path.relative(path.resolve(baseDir), entryAbs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw httpError(400, `插件 entry 路径越界：${m.entry}`);
    }
    if (!fs.existsSync(entryAbs) || !fs.statSync(entryAbs).isFile()) {
      throw httpError(400, `插件 entry 文件不存在：${m.entry}`);
    }
  } else if (m.entry !== undefined && typeof m.entry !== 'string') {
    throw httpError(400, 'entry 必须是字符串');
  }

  if (raw.configDefaults !== undefined && !isPlainObject(raw.configDefaults)) {
    throw httpError(400, 'configDefaults 必须是普通对象');
  }

  if (raw.contributes !== undefined) {
    if (!isPlainObject(raw.contributes)) throw httpError(400, 'contributes 必须是对象');
    const c = raw.contributes;
    for (const arrKey of ['customFields', 'checklists', 'exportRecipes', 'commands'] as const) {
      const arr = c[arrKey];
      if (arr !== undefined && !Array.isArray(arr)) throw httpError(400, `contributes.${arrKey} 必须是数组`);
    }
    const customFields = Array.isArray(c.customFields) ? c.customFields as unknown[] : [];
    for (const f of customFields) {
      if (!isPlainObject(f) || typeof f.key !== 'string' || !f.key || typeof f.label !== 'string') {
        throw httpError(400, 'customFields 每项必须包含非空 key 与 label');
      }
      if (typeof f.appliesTo !== 'string' || !TARGET_TYPES.has(f.appliesTo)) {
        throw httpError(400, `扩展字段 ${f.key} 的 appliesTo 不合法`);
      }
      if (typeof f.type !== 'string' || !CUSTOM_FIELD_TYPES.has(f.type)) {
        throw httpError(400, `扩展字段 ${f.key} 的 type 不合法`);
      }
      if (f.type === 'enum' && (!Array.isArray(f.options) || (f.options as unknown[]).some((o) => typeof o !== 'string'))) {
        throw httpError(400, `枚举扩展字段 ${f.key} 必须提供字符串数组 options`);
      }
    }
    const commands = Array.isArray(c.commands) ? c.commands as unknown[] : [];
    for (const cmd of commands) {
      if (!isPlainObject(cmd) || typeof cmd.id !== 'string' || !cmd.id.trim() || typeof cmd.title !== 'string') {
        throw httpError(400, 'commands 每项必须包含非空 id 与 title');
      }
    }
  }

  return m;
}

export function loadAndValidateManifest(dir: string): PluginManifest {
  const file = findManifestFile(dir);
  if (!file) throw httpError(400, `目录中没有 plugin.yaml 或 plugin.json：${dir}`);
  return validateManifest(parseManifestFile(file), dir);
}

export function computeDirectorySha256(dir: string): string {
  const hash = crypto.createHash('sha256');
  const walk = (current: string, relBase: string) => {
    const entries = fs.readdirSync(current, { withFileTypes: true })
      .filter((e) => e.name !== '.git' && e.name !== '__pycache__' && e.name !== 'node_modules' && !e.name.startsWith('.staging-'))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        const contentHash = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
        hash.update(`${rel}\0${contentHash}\n`, 'utf8');
      }
    }
  };
  walk(dir, '');
  return hash.digest('hex');
}

export function copyPluginTree(srcDir: string, destDir: string): void {
  const excluded = new Set(['node_modules', '__pycache__', '.git']);
  fs.cpSync(srcDir, destDir, {
    recursive: true,
    filter: (source) => !excluded.has(path.basename(source)),
  });
}

export function isPathInside(child: string, parent: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
