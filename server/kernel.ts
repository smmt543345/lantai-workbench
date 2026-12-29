import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeUnzipToDirectory } from './utils/safe-zip.ts';
import Mustache from 'mustache';
import YAML from 'yaml';
import { mapProfile, nowIso, parseJson, uuid, type ProjectManager } from './db.ts';
import { getTestimonies, listClaims, listExcerpts, listSources } from './read-model.ts';
import type { KernelApi } from './kernel-api.ts';
import type {
  ChangeOperation, CommandRunResult, CustomFieldDefinition, EffectiveConfig, EffectiveContributions,
  InstalledPluginRecord, PluginCommandContribution, PluginManifest, ProfileRecord,
} from '../src/shared/types.ts';
import { EffectScope } from './kernel/effect-scope.ts';
import {
  computeDirectorySha256, copyPluginTree, findManifestFile, httpError, isPathInside, isPlainObject,
  loadAndValidateManifest, resolvePackageRoot,
} from './kernel/manifest.ts';
import { PythonSidecar, type SidecarLogEntry } from './kernel/sidecar.ts';

const BUILTIN_DEFAULT_CONFIG: Record<string, unknown> = {
  networkPolicy: 'allowlisted',
  networkAllowlist: ['127.0.0.1', 'localhost'],
  ai: { enabled: false },
  plugins: { commandTimeoutMs: 20000 },
  evidence: { requireAnchorForExcerpt: true, countUnreviewedInStats: false },
  layout: { preset: 'standard' },
};

const VALID_CHANGE_OPS = new Set([
  'create_excerpt', 'create_testimony', 'create_claim', 'link_evidence', 'add_item_tags', 'update_excerpt',
]);

type Row = Record<string, unknown>;

function rpcError(code: number, message: string): Error {
  return Object.assign(new Error(message), { rpcCode: code, status: code === -32003 ? 403 : undefined });
}

function toSafeJson(value: unknown, depth = 0): unknown {
  if (depth > 30) return null;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.slice(0, 5000).map((item) => toSafeJson(item, depth + 1));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = toSafeJson(v, depth + 1);
    }
    return out;
  }
  return null;
}

function hostMatchesEntry(hostname: string, entry: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  let e = entry.toLowerCase().trim();
  if (!e) return false;
  if (e.startsWith('*.')) e = e.slice(1);
  if (e.startsWith('.')) return h === e.slice(1) || h.endsWith(e);
  return h === e;
}

function isLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

function parseYamlObject(patchYaml: unknown, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = typeof patchYaml === 'string' ? YAML.parse(patchYaml || '{}') : patchYaml;
  } catch (err) {
    throw httpError(400, `${label} YAML 解析失败：${(err as Error).message}`);
  }
  if (parsed === null || parsed === undefined) return {};
  if (!isPlainObject(parsed)) throw httpError(400, `${label} 必须是 YAML 对象（键值对）`);
  return toSafeJson(parsed) as Record<string, unknown>;
}

export class PluginKernel implements KernelApi {
  readonly manager: ProjectManager;
  readonly builtinPluginsDir: string;
  readonly pythonExecutable: string;
  readonly sdkDir: string;
  readonly configCache = new Map<string, EffectiveConfig>();
  readonly initWarnings: string[] = [];
  readonly configWarnings: string[] = [];

  private scopes = new Map<string, EffectScope>();
  private sidecars = new Map<string, PythonSidecar>();
  private startingSidecars = new Map<string, Promise<PythonSidecar>>();
  private pluginLogs = new Map<string, SidecarLogEntry[]>();
  private sessionPatch: Record<string, unknown> | null = null;
  private shuttingDown = false;

  constructor(manager: ProjectManager, options?: { builtinPluginsDir?: string; pythonExecutable?: string; sdkDir?: string }) {
    this.manager = manager;
    this.builtinPluginsDir = options?.builtinPluginsDir ? path.resolve(options.builtinPluginsDir) : path.resolve('plugins');
    this.pythonExecutable = options?.pythonExecutable || process.env.PYTHON || 'python';
    const cwdSdk = path.resolve('sdk/python');
    const relSdk = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../sdk/python');
    this.sdkDir = options?.sdkDir
      ? path.resolve(options.sdkDir)
      : (fs.existsSync(cwdSdk) ? cwdSdk : relSdk);
  }

  async init(): Promise<void> {
    fs.mkdirSync(this.manager.pluginsRoot, { recursive: true });
    if (fs.existsSync(this.builtinPluginsDir)) {
      const dirs = fs.readdirSync(this.builtinPluginsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => path.join(this.builtinPluginsDir, d.name))
        .sort();
      for (const dir of dirs) {
        if (!findManifestFile(dir)) continue;
        try {
          const manifest = loadAndValidateManifest(dir);
          const sha = computeDirectorySha256(dir);
          const now = nowIso();
          const existing = this.getRow(manifest.id);
          if (existing) {
            this.manager.globalDb.prepare(
              `UPDATE plugins SET version=?, name=?, runtime=?, install_dir=?, source_type='builtin', source_path=?, manifest_json=?, package_sha256=?, builtin=1, updated_at=? WHERE id=?`,
            ).run(manifest.version, manifest.name, manifest.runtime, dir, dir, JSON.stringify(manifest), sha, now, manifest.id);
          } else {
            const enabled = manifest.defaultEnabled !== false ? 1 : 0;
            this.manager.globalDb.prepare(
              `INSERT INTO plugins(id, version, name, runtime, install_dir, source_type, source_path, manifest_json, enabled, state, error, package_sha256, builtin, installed_at, updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`,
            ).run(
              manifest.id, manifest.version, manifest.name, manifest.runtime, dir, 'builtin', dir, JSON.stringify(manifest),
              enabled, enabled ? 'enabled' : 'disabled', '', sha, now, now,
            );
          }
        } catch (err) {
          this.initWarnings.push(`跳过内置插件 ${path.basename(dir)}：${(err as Error).message}`);
        }
      }
    }

    for (const row of this.manager.globalDb.prepare('SELECT id FROM plugins').all() as Row[]) {
      const id = String(row.id);
      if (this.isPluginIdEffective(id)) this.mountPluginScope(id);
    }
    this.configCache.clear();
  }

  private getRow(pluginId: string): Row | undefined {
    return this.manager.globalDb.prepare('SELECT * FROM plugins WHERE id=?').get(pluginId) as Row | undefined;
  }

  private requireRow(pluginId: string): Row {
    const row = this.getRow(pluginId);
    if (!row) throw httpError(404, `插件不存在：${pluginId}`);
    return row;
  }

  private rowToRecord(row: Row, profile?: ProfileRecord): InstalledPluginRecord {
    const p = profile ?? this.getActiveProfile();
    const enabled = Boolean(row.enabled);
    const manifest = parseJson<PluginManifest>(row.manifest_json, {} as PluginManifest);
    return {
      id: String(row.id),
      name: String(row.name),
      version: String(row.version),
      runtime: String(row.runtime),
      installDir: String(row.install_dir),
      sourceType: String(row.source_type ?? 'local'),
      manifest,
      enabled,
      effectiveEnabled: enabled && (p.pluginEnabled[String(row.id)] ?? true),
      state: String(row.state) as InstalledPluginRecord['state'],
      error: String(row.error ?? ''),
      packageSha256: String(row.package_sha256 ?? ''),
      builtin: Boolean(row.builtin),
      installedAt: String(row.installed_at),
      updatedAt: String(row.updated_at),
    };
  }

  private isPluginIdEffective(pluginId: string): boolean {
    const row = this.getRow(pluginId);
    if (!row) return false;
    return Boolean(row.enabled) && (this.getActiveProfile().pluginEnabled[pluginId] ?? true);
  }

  private mountPluginScope(pluginId: string): EffectScope {
    const existing = this.scopes.get(pluginId);
    if (existing && !existing.isDisposed) return existing;
    const scope = new EffectScope();
    this.scopes.set(pluginId, scope);
    return scope;
  }

  private async disposePluginScope(pluginId: string): Promise<void> {
    const scope = this.scopes.get(pluginId);
    if (scope) {
      this.scopes.delete(pluginId);
      await scope.dispose();
    }
    const sc = this.sidecars.get(pluginId);
    if (sc) {
      this.sidecars.delete(pluginId);
      this.pluginLogs.set(pluginId, sc.getLogs());
      sc.dispose();
    }
  }

  async listPlugins(): Promise<InstalledPluginRecord[]> {
    const profile = this.getActiveProfile();
    const rows = this.manager.globalDb.prepare('SELECT * FROM plugins ORDER BY builtin DESC, id ASC').all() as Row[];
    return rows.map((r) => this.rowToRecord(r, profile));
  }

  private async installFromPackageRoot(pkgRoot: string, sourceType: string): Promise<InstalledPluginRecord> {
    const manifest = loadAndValidateManifest(pkgRoot);
    const sha = computeDirectorySha256(pkgRoot);
    const safeId = manifest.id.replace(/[^a-zA-Z0-9.-]/g, '_');
    const safeVersion = manifest.version.replace(/[^a-zA-Z0-9.-]/g, '_');
    const shortHash = sha.slice(0, 12);
    const finalDir = path.join(this.manager.pluginsRoot, safeId, `${safeVersion}-${shortHash}`);

    await this.disposePluginScope(manifest.id);

    fs.mkdirSync(path.dirname(finalDir), { recursive: true });
    if (fs.existsSync(finalDir)) {
      fs.rmSync(finalDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
    fs.renameSync(pkgRoot, finalDir);

    const now = nowIso();
    const existing = this.getRow(manifest.id);
    if (existing) {
      this.manager.globalDb.prepare(
        `UPDATE plugins SET version=?, name=?, runtime=?, install_dir=?, source_type=?, source_path=?, manifest_json=?, enabled=1, state='enabled', error='', package_sha256=?, builtin=0, updated_at=? WHERE id=?`,
      ).run(manifest.version, manifest.name, manifest.runtime, finalDir, sourceType, finalDir, JSON.stringify(manifest), sha, now, manifest.id);
    } else {
      this.manager.globalDb.prepare(
        `INSERT INTO plugins(id, version, name, runtime, install_dir, source_type, source_path, manifest_json, enabled, state, error, package_sha256, builtin, installed_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,1,'enabled','',?,0,?,?)`,
      ).run(manifest.id, manifest.version, manifest.name, manifest.runtime, finalDir, sourceType, finalDir, JSON.stringify(manifest), sha, now, now);
    }

    const active = this.getActiveProfile();
    const nextPluginEnabled = { ...active.pluginEnabled, [manifest.id]: true };
    this.manager.globalDb.prepare('UPDATE profiles SET plugin_enabled_json=?, updated_at=? WHERE id=?')
      .run(JSON.stringify(nextPluginEnabled), now, active.id);

    this.pluginLogs.delete(manifest.id);
    if (this.isPluginIdEffective(manifest.id)) this.mountPluginScope(manifest.id);

    const versionRoot = path.join(this.manager.pluginsRoot, safeId);
    for (const entry of fs.readdirSync(versionRoot)) {
      if (entry !== path.basename(finalDir)) {
        try {
          fs.rmSync(path.join(versionRoot, entry), { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
        } catch {
          // Old version cleanup failure is non-fatal.
        }
      }
    }

    return this.rowToRecord(this.requireRow(manifest.id));
  }

  async installFromDirectory(directory: string): Promise<InstalledPluginRecord> {
    if (typeof directory !== 'string' || !directory.trim()) throw httpError(400, '安装目录路径不能为空');
    const resolved = path.resolve(directory);
    if (!fs.existsSync(resolved)) throw httpError(400, `插件目录不存在：${resolved}`);
    const stat = fs.statSync(resolved);
    if (stat.isFile()) {
      if (/\.(hwpkg|zip)$/i.test(resolved)) {
        return this.installFromBuffer(fs.readFileSync(resolved), path.basename(resolved));
      }
      throw httpError(400, `安装路径不是目录也不是 .hwpkg/.zip 包：${resolved}`);
    }

    fs.mkdirSync(this.manager.pluginsRoot, { recursive: true });
    const stagingRoot = fs.mkdtempSync(path.join(this.manager.pluginsRoot, '.staging-'));
    try {
      const stagingPkg = path.join(stagingRoot, 'pkg');
      copyPluginTree(resolved, stagingPkg);
      const pkgRoot = resolvePackageRoot(stagingPkg);
      loadAndValidateManifest(pkgRoot);
      return await this.installFromPackageRoot(pkgRoot, 'directory');
    } finally {
      try { fs.rmSync(stagingRoot, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }); } catch { /* ignore */ }
    }
  }

  async installFromBuffer(buffer: Buffer, filename?: string): Promise<InstalledPluginRecord> {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw httpError(400, '插件安装包内容为空');
    fs.mkdirSync(this.manager.pluginsRoot, { recursive: true });
    const stagingRoot = fs.mkdtempSync(path.join(this.manager.pluginsRoot, '.staging-'));
    try {
      const destRoot = path.join(stagingRoot, 'pkg');
      try {
        safeUnzipToDirectory(buffer, destRoot, { maxEntries: 3000, maxTotalBytes: 128 * 1024 * 1024, maxFileBytes: 32 * 1024 * 1024 });
      } catch (err) {
        throw httpError(400, `插件包安全检查未通过（${filename || 'buffer'}）：${(err as Error).message}`);
      }
      const pkgRoot = resolvePackageRoot(destRoot);
      loadAndValidateManifest(pkgRoot);
      return await this.installFromPackageRoot(pkgRoot, 'package');
    } finally {
      try { fs.rmSync(stagingRoot, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }); } catch { /* ignore */ }
    }
  }

  async setPluginEnabled(pluginId: string, enabled: boolean): Promise<InstalledPluginRecord> {
    const row = this.requireRow(pluginId);
    const now = nowIso();
    this.manager.globalDb.prepare('UPDATE plugins SET enabled=?, state=?, error=?, updated_at=? WHERE id=?')
      .run(enabled ? 1 : 0, enabled ? 'enabled' : 'disabled', enabled ? '' : String(row.error ?? ''), now, pluginId);

    const active = this.getActiveProfile();
    const nextMap = { ...active.pluginEnabled, [pluginId]: Boolean(enabled) };
    this.manager.globalDb.prepare('UPDATE profiles SET plugin_enabled_json=?, updated_at=? WHERE id=?')
      .run(JSON.stringify(nextMap), now, active.id);

    if (enabled && this.isPluginIdEffective(pluginId)) {
      this.mountPluginScope(pluginId);
    } else {
      await this.disposePluginScope(pluginId);
    }
    return this.rowToRecord(this.requireRow(pluginId));
  }

  async reloadPlugin(pluginId: string): Promise<InstalledPluginRecord> {
    const row = this.requireRow(pluginId);
    const installDir = String(row.install_dir);
    const now = nowIso();
    await this.disposePluginScope(pluginId);
    try {
      const manifest = loadAndValidateManifest(installDir);
      const sha = computeDirectorySha256(installDir);
      this.manager.globalDb.prepare(
        `UPDATE plugins SET name=?, version=?, runtime=?, manifest_json=?, package_sha256=?, updated_at=?, state=?, error='' WHERE id=?`,
      ).run(manifest.name, manifest.version, manifest.runtime, JSON.stringify(manifest), sha, now, row.enabled ? 'enabled' : 'disabled', pluginId);
    } catch (err) {
      this.manager.globalDb.prepare(`UPDATE plugins SET state='error', error=?, updated_at=? WHERE id=?`)
        .run((err as Error).message, now, pluginId);
      throw err;
    }
    if (this.isPluginIdEffective(pluginId)) this.mountPluginScope(pluginId);
    return this.rowToRecord(this.requireRow(pluginId));
  }

  async uninstallPlugin(pluginId: string, removeData = false): Promise<{ keptExtensionValues: number }> {
    const row = this.requireRow(pluginId);
    if (Boolean(row.builtin)) {
      throw httpError(400, '内置插件不能删除文件，请改用“停用”（disable）关闭该插件');
    }

    const countValues = (): number => {
      let total = 0;
      for (const p of this.manager.listProjects()) {
        try {
          const h = this.manager.getProject(p.id);
          total += Number(h.get<{ n: number }>('SELECT COUNT(*) n FROM plugin_extension_values WHERE plugin_id=?', [pluginId])?.n ?? 0);
        } catch {
          // Ignore temporarily unavailable projects.
        }
      }
      return total;
    };

    const beforeCount = countValues();
    await this.disposePluginScope(pluginId);

    this.manager.globalDb.prepare('DELETE FROM plugins WHERE id=?').run(pluginId);
    for (const prow of this.manager.globalDb.prepare('SELECT id, plugin_enabled_json FROM profiles').all() as Row[]) {
      const map = parseJson<Record<string, boolean>>(prow.plugin_enabled_json, {});
      if (pluginId in map) {
        delete map[pluginId];
        this.manager.globalDb.prepare('UPDATE profiles SET plugin_enabled_json=?, updated_at=? WHERE id=?')
          .run(JSON.stringify(map), nowIso(), String(prow.id));
      }
    }

    if (removeData) {
      for (const p of this.manager.listProjects()) {
        try {
          this.manager.getProject(p.id).run('DELETE FROM plugin_extension_values WHERE plugin_id=?', [pluginId]);
        } catch { /* ignore */ }
      }
    }

    const installDir = String(row.install_dir);
    if (installDir && isPathInside(installDir, this.manager.pluginsRoot) && path.resolve(installDir) !== path.resolve(this.manager.pluginsRoot)) {
      try { fs.rmSync(installDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* ignore */ }
      try { fs.rmdirSync(path.dirname(installDir)); } catch { /* parent not empty or busy */ }
    }
    this.pluginLogs.delete(pluginId);

    return { keptExtensionValues: removeData ? countValues() : beforeCount };
  }

  async getContributions(_projectId?: string): Promise<EffectiveContributions> {
    const profile = this.getActiveProfile();
    const rows = this.manager.globalDb.prepare('SELECT * FROM plugins ORDER BY id ASC').all() as Row[];
    const customFields: CustomFieldDefinition[] = [];
    const checklists: EffectiveContributions['checklists'] = [];
    const exportRecipes: EffectiveContributions['exportRecipes'] = [];
    const commands: PluginCommandContribution[] = [];

    for (const row of rows) {
      const rec = this.rowToRecord(row, profile);
      if (!rec.effectiveEnabled) continue;
      const c = rec.manifest.contributes;
      if (!c) continue;
      for (const f of c.customFields ?? []) {
        customFields.push({ ...f, pluginId: rec.id });
      }
      for (const cl of c.checklists ?? []) {
        checklists.push({ ...cl, id: cl.id || `${rec.id}-checklist`, title: cl.title || '核查清单', pluginId: rec.id });
      }
      for (const r of c.exportRecipes ?? []) {
        exportRecipes.push({
          ...r, id: r.id || `${rec.id}-recipe`, title: r.title || '导出模板', pluginId: rec.id,
          target: r.target ?? 'sources', format: r.format ?? 'markdown', template: r.template ?? '',
        });
      }
      for (const cmd of c.commands ?? []) {
        const localId = cmd.id.startsWith(`${rec.id}:`) ? cmd.id.slice(rec.id.length + 1) : cmd.id;
        commands.push({
          id: `${rec.id}:${localId}`,
          pluginId: rec.id,
          title: cmd.title,
          description: cmd.description,
          runtime: rec.runtime,
          contextTypes: cmd.contextTypes ?? ['selection', 'excerpt', 'item', 'project'],
          defaultEnabled: cmd.defaultEnabled,
        });
      }
    }
    return { customFields, checklists, exportRecipes, commands };
  }

  async runCommand(commandId: string, input: { projectId: string; context: Record<string, unknown> }): Promise<CommandRunResult> {
    const start = Date.now();
    if (this.shuttingDown) throw httpError(503, '插件内核正在关闭');
    const context = (isPlainObject(toSafeJson(input?.context ?? {})) ? toSafeJson(input.context) : {}) as Record<string, unknown>;
    const projectId = String(input?.projectId || context.projectId || '');

    let pluginId = '';
    let localId = '';
    const sep = commandId.indexOf(':');
    if (sep > 0) {
      pluginId = commandId.slice(0, sep);
      localId = commandId.slice(sep + 1);
    }
    let row = pluginId ? this.getRow(pluginId) : undefined;
    let rec = row ? this.rowToRecord(row) : undefined;

    if (rec) {
      const found = (rec.manifest.contributes?.commands ?? []).find(
        (c) => c.id === localId || c.id === commandId || `${rec!.id}:${c.id}` === commandId,
      );
      if (!found) {
        rec = undefined;
      } else {
        localId = found.id.startsWith(`${rec.id}:`) ? found.id.slice(rec.id.length + 1) : found.id;
      }
    }
    if (!rec) {
      for (const p of await this.listPlugins()) {
        const found = (p.manifest.contributes?.commands ?? []).find((c) => `${p.id}:${c.id}` === commandId || c.id === commandId);
        if (found) {
          rec = p;
          pluginId = p.id;
          localId = found.id.startsWith(`${p.id}:`) ? found.id.slice(p.id.length + 1) : found.id;
          break;
        }
      }
    }
    if (!rec) throw httpError(404, `插件命令不存在：${commandId}`);
    if (!rec.effectiveEnabled) throw httpError(403, `插件未启用或被当前配置档案禁用，无法执行命令：${pluginId}`);

    if (rec.runtime === 'declarative') {
      return this.runDeclarativeCommand(rec, localId, context, start);
    }
    if (rec.runtime === 'python-sidecar') {
      const sidecar = await this.ensureSidecar(pluginId);
      sidecar.lastProjectId = projectId;
      const values = this.computeEffectiveConfig(projectId || undefined).values;
      const manifestTimeout = (rec.manifest as unknown as Record<string, unknown>).commandTimeoutMs;
      const configPlugins = isPlainObject(values.plugins) ? values.plugins : {};
      const rawTimeout = Number(manifestTimeout ?? configPlugins.commandTimeoutMs ?? 20000);
      const timeoutMs = Math.min(Math.max(Number.isFinite(rawTimeout) ? rawTimeout : 20000, 100), 60000);
      try {
        const rawResult = await sidecar.sendRequest('execute', {
          command: localId,
          context,
          projectId,
          settings: values,
        }, timeoutMs);
        this.manager.globalDb.prepare(`UPDATE plugins SET state='enabled', error='', updated_at=? WHERE id=? AND state='error'`)
          .run(nowIso(), pluginId);
        return this.normalizeCommandResult(rawResult, start);
      } catch (err) {
        const e = err as Error & { status?: number; code?: number };
        if (e.status === 504 || /超时/.test(e.message)) {
          throw Object.assign(new Error(e.message), { status: 504 });
        }
        if (e.status === 403 || e.code === -32003) throw Object.assign(new Error(e.message), { status: 403 });
        throw Object.assign(new Error(`插件命令执行失败：${e.message}`), { status: e.status && e.status >= 500 ? e.status : 502 });
      }
    }
    throw httpError(400, `暂不支持 runtime=${rec.runtime} 的插件命令执行`);
  }

  private normalizeCommandResult(raw: unknown, start: number): CommandRunResult {
    const durationMs = Date.now() - start;
    if (typeof raw === 'string') return { summary: '命令执行完成', markdown: raw, changeSet: [], durationMs };
    if (!isPlainObject(raw)) return { summary: '命令执行完成', changeSet: [], data: { result: raw }, durationMs };
    const changeSet = Array.isArray(raw.changeSet)
      ? (raw.changeSet.filter((op): op is ChangeOperation => isPlainObject(op) && typeof op.type === 'string' && VALID_CHANGE_OPS.has(op.type)))
      : [];
    return {
      summary: typeof raw.summary === 'string' ? raw.summary : '命令执行完成',
      ...(raw.markdown !== undefined ? { markdown: String(raw.markdown) } : {}),
      ...(Array.isArray(raw.warnings) ? { warnings: raw.warnings.map(String) } : {}),
      changeSet,
      ...(isPlainObject(raw.data) ? { data: raw.data } : {}),
      durationMs,
    };
  }

  private runDeclarativeCommand(rec: InstalledPluginRecord, localId: string, context: Record<string, unknown>, start: number): CommandRunResult {
    const cmd = (rec.manifest.contributes?.commands ?? []).find(
      (c) => c.id === localId || `${rec.id}:${c.id}` === localId,
    );
    if (!cmd) throw httpError(404, `插件 ${rec.id} 中找不到命令：${localId}`);
    const action = isPlainObject((cmd as unknown as Record<string, unknown>).action)
      ? (cmd as unknown as Record<string, unknown>).action as Record<string, unknown>
      : null;
    if (!action || typeof action.type !== 'string') {
      throw httpError(400, `声明式命令 ${localId} 未声明有效的 action`);
    }

    if (action.type === 'extract-regex') {
      if (typeof action.pattern !== 'string' || !action.pattern) throw httpError(400, 'extract-regex 缺少 pattern');
      const rawFlags = typeof action.flags === 'string' && action.flags ? action.flags : 'g';
      const flags = rawFlags.includes('g') ? rawFlags : `${rawFlags}g`;
      let re: RegExp;
      try {
        re = new RegExp(action.pattern, flags);
      } catch (err) {
        throw httpError(400, `正则表达式无效：${(err as Error).message}`);
      }
      const text = String(context.selectedText ?? context.quoteText ?? '').slice(0, 20000);
      const matches: Array<{ value: string; index: number }> = [];
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null && matches.length < 50) {
        matches.push({ value: m[0], index: m.index });
        if (m[0] === '') re.lastIndex += 1;
      }

      if (action.mode === 'tags' && context.itemId) {
        const tags = [...new Set(matches.map((x) => x.value.trim()).filter(Boolean))];
        return {
          summary: tags.length ? `提取到 ${tags.length} 个去重标签（未写库，待确认）` : '未匹配到标签',
          markdown: tags.length ? tags.map((t) => `- \`${t}\``).join('\n') : '未找到符合正则的匹配内容。',
          changeSet: tags.length ? [{ type: 'add_item_tags', itemId: String(context.itemId), tags }] : [],
          data: { matches: matches.map((x) => x.value), tags },
          durationMs: Date.now() - start,
        };
      }

      const bySentence = new Map<string, Set<string>>();
      for (const match of matches) {
        const before = text.slice(0, match.index);
        const afterStart = match.index + match.value.length;
        const prevBreak = Math.max(
          before.lastIndexOf('。'), before.lastIndexOf('！'), before.lastIndexOf('？'),
          before.lastIndexOf('!'), before.lastIndexOf('?'), before.lastIndexOf('\n'),
        );
        let end = text.length;
        for (const ch of ['。', '！', '？', '!', '?', '\n']) {
          const idx = text.indexOf(ch, afterStart);
          if (idx >= 0 && idx < end) end = idx + (ch === '\n' ? 0 : 1);
        }
        const sentence = text.slice(prevBreak + 1, end).trim();
        if (!sentence) continue;
        if (!bySentence.has(sentence)) bySentence.set(sentence, new Set());
        bySentence.get(sentence)!.add(match.value.trim());
      }

      const excerptId = context.excerptId ? String(context.excerptId) : '';
      const changeSet: ChangeOperation[] = [];
      const lines: string[] = [];
      for (const [sentence, values] of bySentence) {
        const timeRaw = [...values].filter(Boolean).join('、');
        changeSet.push({
          type: 'create_testimony',
          proposition: sentence,
          ...(excerptId ? { excerptIds: [excerptId] } : {}),
          timeRaw,
          reviewState: 'unreviewed',
        });
        lines.push(`- ${sentence}${timeRaw ? `（时间词：${timeRaw}）` : ''}`);
      }
      return {
        summary: changeSet.length ? `找到 ${changeSet.length} 条原句匹配，生成待核验证词提案` : '没有匹配项',
        markdown: lines.length ? lines.join('\n') : '未找到符合正则的匹配内容。',
        changeSet,
        data: { matches: matches.map((x) => x.value), count: changeSet.length },
        durationMs: Date.now() - start,
      };
    }

    if (action.type === 'template-note') {
      if (typeof action.template !== 'string') throw httpError(400, 'template-note 缺少 template 字符串');
      let rendered: string;
      try {
        rendered = Mustache.render(action.template, context);
      } catch (err) {
        throw httpError(400, `模板渲染失败：${(err as Error).message}`);
      }
      const changeSet: ChangeOperation[] = context.excerptId
        ? [{ type: 'update_excerpt', excerptId: String(context.excerptId), note: rendered }]
        : [];
      return {
        summary: context.excerptId ? '已生成摘录札记更新提案（待确认）' : '已生成模板札记预览',
        markdown: rendered,
        changeSet,
        data: { note: rendered },
        durationMs: Date.now() - start,
      };
    }

    throw httpError(400, `不支持的声明式 action 类型：${String(action.type)}`);
  }

  private async ensureSidecar(pluginId: string): Promise<PythonSidecar> {
    if (this.shuttingDown) throw httpError(503, '插件内核正在关闭');
    const existing = this.sidecars.get(pluginId);
    if (existing?.running) return existing;
    if (existing) {
      this.sidecars.delete(pluginId);
      existing.dispose();
    }
    const inFlight = this.startingSidecars.get(pluginId);
    if (inFlight) return inFlight;

    const rec = this.rowToRecord(this.requireRow(pluginId));
    if (!rec.effectiveEnabled) throw httpError(403, `插件未启用：${pluginId}`);

    const task = (async () => {
      const scope = this.mountPluginScope(pluginId);
      const sidecar = new PythonSidecar({
        pluginId,
        manifest: rec.manifest,
        installDir: rec.installDir,
        pythonExecutable: this.pythonExecutable,
        sdkDir: this.sdkDir,
        initialLogs: this.pluginLogs.get(pluginId),
        onHostCall: (method, params, s) => this.handleHostCall(pluginId, method, params, s),
        onFatal: (pid, s, err) => this.handleSidecarFatal(pid, s, err),
      });
      scope.add(() => {
        sidecar.dispose();
      });
      try {
        await sidecar.start();
      } catch (err) {
        sidecar.dispose();
        const e = err as Error & { status?: number };
        const pyMissing = /ENOENT|not found|找不到/i.test(e.message);
        const msg = `插件 sidecar 启动失败：${e.message}${pyMissing ? '（未检测到 Python 可执行程序：请安装 Python 3.10+ 并加入 PATH，或在「插件与扩展」中停用该 Python 插件；不影响其他核心功能）' : ''}`;
        this.manager.globalDb.prepare(`UPDATE plugins SET state='error', error=?, updated_at=? WHERE id=?`)
          .run(msg, nowIso(), pluginId);
        throw Object.assign(new Error(msg), { status: e.status && e.status >= 400 ? e.status : 502 });
      }
      if (this.shuttingDown || !this.isPluginIdEffective(pluginId) || scope.isDisposed || this.scopes.get(pluginId) !== scope) {
        sidecar.dispose();
        throw httpError(403, `插件已停用：${pluginId}`);
      }
      this.sidecars.set(pluginId, sidecar);
      this.manager.globalDb.prepare(`UPDATE plugins SET state='enabled', error='', updated_at=? WHERE id=? AND state='error'`)
        .run(nowIso(), pluginId);
      return sidecar;
    })();

    this.startingSidecars.set(pluginId, task);
    try {
      return await task;
    } finally {
      this.startingSidecars.delete(pluginId);
    }
  }

  private handleSidecarFatal(pluginId: string, sidecar: PythonSidecar, err: Error): void {
    this.pluginLogs.set(pluginId, sidecar.getLogs());
    const wasCurrent = this.sidecars.get(pluginId) === sidecar;
    if (wasCurrent) this.sidecars.delete(pluginId);
    const currentRow = this.getRow(pluginId);
    const db = this.manager.globalDb;
    if (currentRow && Boolean(currentRow.enabled) && (wasCurrent || String(currentRow.state) !== 'enabled')) {
      db.prepare(`UPDATE plugins SET state='error', error=?, updated_at=? WHERE id=?`)
        .run(err.message, nowIso(), pluginId);
    }
  }

  private assertProjectRead(manifest: PluginManifest, domains: string[], label: string): void {
    const readPerms = manifest.permissions?.projectRead ?? [];
    if (!domains.some((d) => readPerms.includes(d)) && !readPerms.includes('*')) {
      throw rpcError(-32003, `权限拒绝：插件未在 permissions.projectRead 中声明读取 ${label}（${domains.join('/')}）权限`);
    }
  }

  private requireProject(projectId: string) {
    if (!projectId) throw rpcError(-32602, '缺少项目上下文 projectId，无法读取项目数据');
    try {
      return this.manager.getProject(projectId);
    } catch (err) {
      throw rpcError(-32602, `项目不存在或无法打开：${(err as Error).message}`);
    }
  }

  private async handleHostCall(pluginId: string, method: string, rawParams: Record<string, unknown>, sidecar: PythonSidecar): Promise<unknown> {
    if (!this.isPluginIdEffective(pluginId)) {
      throw rpcError(-32003, `权限拒绝：插件 ${pluginId} 已停用`);
    }
    const manifest = parseJson<PluginManifest>(this.requireRow(pluginId).manifest_json, {} as PluginManifest);
    const projectId = String(rawParams.projectId || sidecar.lastProjectId || '');
    const params = { ...rawParams };
    delete params.projectId;

    switch (method) {
      case 'sources.list':
        this.assertProjectRead(manifest, ['sources'], 'sources');
        return listSources(this.requireProject(projectId), params as Parameters<typeof listSources>[1]);
      case 'excerpts.list':
        this.assertProjectRead(manifest, ['excerpts'], 'excerpts');
        return listExcerpts(this.requireProject(projectId), params as Parameters<typeof listExcerpts>[1]);
      case 'testimonies.list':
        this.assertProjectRead(manifest, ['testimonies'], 'testimonies');
        return getTestimonies(this.requireProject(projectId), params as Parameters<typeof getTestimonies>[1], false);
      case 'claims.list':
        this.assertProjectRead(manifest, ['claims'], 'claims');
        return listClaims(this.requireProject(projectId));
      case 'search.query': {
        this.assertProjectRead(manifest, ['search', 'sources', 'excerpts'], 'search');
        const h = this.requireProject(projectId);
        const query = String(params.query ?? '').trim();
        const limit = Math.min(Math.max(Number(params.limit) || 50, 1), 200);
        if (!query) return { sources: [], excerpts: [] };
        return {
          sources: listSources(h, { query, limit }),
          excerpts: listExcerpts(h, { query, limit }).items,
        };
      }
      case 'net.fetch': {
        const netPerms = manifest.permissions?.network ?? [];
        if (!Array.isArray(netPerms) || netPerms.length === 0) {
          throw rpcError(-32003, '权限拒绝：插件 permissions.network 为空，不允许发起网络请求');
        }
        const url = String(rawParams.url ?? '');
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(url);
        } catch {
          throw rpcError(-32602, `无效的 URL：${url}`);
        }
        if (!netPerms.some((entry) => hostMatchesEntry(parsedUrl.hostname, entry))) {
          throw rpcError(-32003, `权限拒绝：域名 ${parsedUrl.hostname} 不在插件 permissions.network 声明范围内`);
        }
        const dataClass = (typeof rawParams.dataClass === 'string' ? rawParams.dataClass : 'fulltext') as 'metadata' | 'fulltext' | 'original' | 'note';
        try {
          this.assertNetworkAllowed(projectId || undefined, url, dataClass);
        } catch (err) {
          throw rpcError(-32003, `网络策略拦截：${(err as Error).message}`);
        }
        const headers: Record<string, string> = {};
        if (isPlainObject(rawParams.headers)) {
          for (const [k, v] of Object.entries(rawParams.headers)) headers[k] = String(v);
        }
        const methodName = String(rawParams.method || 'GET').toUpperCase();
        try {
          const resp = await fetch(url, {
            method: methodName,
            headers,
            body: methodName === 'GET' || methodName === 'HEAD' ? undefined : (rawParams.body as string | undefined),
            signal: AbortSignal.timeout(15000),
          });
          const text = (await resp.text()).slice(0, 2 * 1024 * 1024);
          return { status: resp.status, text, headers: Object.fromEntries(resp.headers.entries()) };
        } catch (err) {
          throw rpcError(-32002, `网络请求失败：${(err as Error).message}`);
        }
      }
      default:
        throw rpcError(-32601, `拒绝 host.call 方法 ${method}：插件不能直接写核心库，写库意图请通过 changeSet 返回由用户确认`);
    }
  }

  getPluginLogs(pluginId: string): { logs: SidecarLogEntry[]; error: string; state: string } {
    const row = this.getRow(pluginId);
    const live = this.sidecars.get(pluginId);
    const logs = live ? live.getLogs() : (this.pluginLogs.get(pluginId) ?? []);
    return { logs, error: String(row?.error ?? ''), state: String(row?.state ?? '') };
  }

  listProfiles(): ProfileRecord[] {
    const rows = this.manager.globalDb.prepare('SELECT * FROM profiles ORDER BY is_builtin DESC, created_at ASC').all() as Row[];
    return rows.map((r) => mapProfile(r));
  }

  getActiveProfile(): ProfileRecord {
    const row = (this.manager.globalDb.prepare('SELECT * FROM profiles WHERE is_active=1 LIMIT 1').get() as Row | undefined)
      ?? (this.manager.globalDb.prepare('SELECT * FROM profiles ORDER BY rowid ASC LIMIT 1').get() as Row | undefined);
    if (!row) throw new Error('全局数据库中没有配置档案（profiles）记录');
    return mapProfile(row);
  }

  async activateProfile(id: string): Promise<ProfileRecord> {
    const existing = this.manager.globalDb.prepare('SELECT id FROM profiles WHERE id=?').get(id) as Row | undefined;
    if (!existing) throw httpError(404, `配置档案不存在：${id}`);
    const db = this.manager.globalDb;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE profiles SET is_active=0').run();
      db.prepare('UPDATE profiles SET is_active=1, updated_at=? WHERE id=?').run(nowIso(), id);
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
    this.configCache.clear();
    await this.syncRuntimeToEffectiveState();
    return this.getActiveProfile();
  }

  async createProfile(input: { name: string; baseProfileId?: string; description?: string }): Promise<ProfileRecord> {
    if (!input || typeof input.name !== 'string' || !input.name.trim()) throw httpError(400, '档案名称 name 不能为空');
    let base: ProfileRecord;
    if (input.baseProfileId) {
      const baseRow = this.manager.globalDb.prepare('SELECT * FROM profiles WHERE id=?').get(input.baseProfileId) as Row | undefined;
      if (!baseRow) throw httpError(404, `基础档案不存在：${input.baseProfileId}`);
      base = mapProfile(baseRow);
    } else {
      base = this.getActiveProfile();
    }
    const id = `prof_${uuid().replace(/-/g, '').slice(0, 12)}`;
    const now = nowIso();
    this.manager.globalDb.prepare(
      `INSERT INTO profiles(id, name, description, is_builtin, is_active, plugin_enabled_json, patch_yaml, layout_json, preferences_json, created_at, updated_at)
       VALUES(?,?,?,0,0,?,?,?,?,?,?)`,
    ).run(
      id, input.name.trim(), input.description ?? base.description, JSON.stringify(base.pluginEnabled), base.patchYaml,
      JSON.stringify(base.layout), JSON.stringify(base.preferences), now, now,
    );
    return mapProfile(this.manager.globalDb.prepare('SELECT * FROM profiles WHERE id=?').get(id) as Row);
  }

  async updateProfile(id: string, patch: { name?: string; description?: string; patchYaml?: string; pluginEnabled?: Record<string, boolean> }): Promise<ProfileRecord> {
    const row = this.manager.globalDb.prepare('SELECT * FROM profiles WHERE id=?').get(id) as Row | undefined;
    if (!row) throw httpError(404, `配置档案不存在：${id}`);
    const current = mapProfile(row);
    let patchYaml = current.patchYaml;
    if (patch.patchYaml !== undefined) {
      parseYamlObject(patch.patchYaml, '档案配置补丁');
      patchYaml = patch.patchYaml;
    }
    let pluginEnabled = current.pluginEnabled;
    if (patch.pluginEnabled !== undefined) {
      if (!isPlainObject(patch.pluginEnabled)) throw httpError(400, 'pluginEnabled 必须是对象');
      for (const v of Object.values(patch.pluginEnabled)) {
        if (typeof v !== 'boolean') throw httpError(400, 'pluginEnabled 的值必须是布尔值');
      }
      pluginEnabled = { ...current.pluginEnabled, ...patch.pluginEnabled };
    }
    this.manager.globalDb.prepare(
      `UPDATE profiles SET name=?, description=?, patch_yaml=?, plugin_enabled_json=?, updated_at=? WHERE id=?`,
    ).run(
      patch.name !== undefined ? String(patch.name) : current.name,
      patch.description !== undefined ? String(patch.description) : current.description,
      patchYaml, JSON.stringify(pluginEnabled), nowIso(), id,
    );
    this.configCache.clear();
    await this.syncRuntimeToEffectiveState();
    return mapProfile(this.manager.globalDb.prepare('SELECT * FROM profiles WHERE id=?').get(id) as Row);
  }

  private async syncRuntimeToEffectiveState(): Promise<void> {
    for (const pluginId of [...this.scopes.keys()]) {
      if (!this.isPluginIdEffective(pluginId)) await this.disposePluginScope(pluginId);
    }
  }

  async getEffectiveConfig(projectId?: string): Promise<EffectiveConfig> {
    return this.computeEffectiveConfig(projectId);
  }

  private computeEffectiveConfig(projectId?: string): EffectiveConfig {
    const active = this.getActiveProfile();
    const warnings: string[] = [];
    const parseLayer = (text: unknown, label: string): Record<string, unknown> => {
      try {
        const parsed = typeof text === 'string' ? YAML.parse(text || '{}') : text;
        if (parsed === null || parsed === undefined) return {};
        if (!isPlainObject(parsed)) {
          warnings.push(`${label}不是 YAML 对象，已忽略`);
          return {};
        }
        return parsed;
      } catch (err) {
        warnings.push(`${label}解析失败已忽略：${(err as Error).message}`);
        return {};
      }
    };

    const pluginDefaults: Record<string, unknown> = {};
    const profile = this.getActiveProfile();
    const rows = (this.manager.globalDb.prepare('SELECT * FROM plugins ORDER BY id ASC').all() as Row[]);
    for (const r of rows) {
      const rec = this.rowToRecord(r, profile);
      if (!rec.effectiveEnabled) continue;
      const defaults = rec.manifest.configDefaults;
      if (isPlainObject(defaults) && Object.keys(defaults).length > 0) {
        deepMergeInto(pluginDefaults, defaults, 'pluginDefaults');
      }
    }

    const layers: EffectiveConfig['layers'] = [
      { id: 'builtin', label: '内置默认', patch: BUILTIN_DEFAULT_CONFIG },
      { id: 'plugin-defaults', label: '插件默认配置', patch: pluginDefaults },
      { id: 'profile', label: '当前档案配置', patch: parseLayer(active.patchYaml, '当前档案 patch_yaml ') },
      { id: 'preferences', label: '个人全局偏好', patch: parseLayer(this.manager.setting('preferencesPatchYaml', '{}'), '个人偏好 ') },
      { id: 'project-policy', label: '项目政策', patch: {} },
      { id: 'session', label: '会话临时补丁', patch: this.sessionPatch ?? {} },
    ];

    if (projectId) {
      let folder = '';
      try {
        folder = this.manager.getProjectSummary(projectId)?.path || '';
      } catch {
        folder = '';
      }
      if (folder) {
        const policyPath = path.join(folder, 'project.profile.yml');
        if (fs.existsSync(policyPath)) {
          layers[4].patch = parseLayer(fs.readFileSync(policyPath, 'utf8'), '项目政策 project.profile.yml ');
        }
      }
    }

    const values: Record<string, unknown> = {};
    const sources: Record<string, string> = {};
    for (const layer of layers) {
      if (isPlainObject(layer.patch)) deepMergeInto(values, layer.patch, layer.label, sources);
    }
    this.configWarnings.push(...warnings);
    if (this.configWarnings.length > 200) this.configWarnings.splice(0, this.configWarnings.length - 200);
    const result = { values, sources, layers };
    this.configCache.set(projectId || '__global__', result);
    return result;
  }

  async saveProjectPolicy(projectId: string, patchYaml: string): Promise<void> {
    parseYamlObject(patchYaml, '项目政策');
    let folder = '';
    try {
      folder = this.manager.getProjectSummary(projectId)?.path || '';
    } catch {
      folder = '';
    }
    if (!folder) throw httpError(404, `项目不存在：${projectId}`);
    fs.mkdirSync(folder, { recursive: true });
    const target = path.join(folder, 'project.profile.yml');
    const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, patchYaml || '{}', 'utf8');
    fs.renameSync(tmp, target);
    this.configCache.delete(projectId);
  }

  async savePreferences(patchYaml: string): Promise<void> {
    parseYamlObject(patchYaml, '个人全局偏好');
    this.manager.setSetting('preferencesPatchYaml', patchYaml || '{}');
    this.configCache.clear();
  }

  async saveSessionPatch(patch: Record<string, unknown> | null): Promise<void> {
    if (patch !== null && patch !== undefined) {
      if (!isPlainObject(patch)) throw httpError(400, '会话临时补丁必须是普通对象或 null');
      this.sessionPatch = toSafeJson(patch) as Record<string, unknown>;
    } else {
      this.sessionPatch = null;
    }
    this.configCache.clear();
  }

  assertNetworkAllowed(projectId: string | undefined, url: string, dataClass: 'metadata' | 'fulltext' | 'original' | 'note' = 'fulltext'): void {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw httpError(400, `无效的 URL：${url}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw httpError(400, `只允许 http/https 网络协议，已拒绝：${parsed.protocol}`);
    }
    const values = this.computeEffectiveConfig(projectId).values;
    const policy = String(values.networkPolicy || 'allowlisted');
    const allowlist = Array.isArray(values.networkAllowlist) ? values.networkAllowlist.map(String) : [];
    const host = parsed.hostname;
    const localOk = isLocalHost(host) || allowlist.some((e) => hostMatchesEntry(host, e));

    if (policy === 'offline') {
      throw httpError(403, `项目或当前配置处于纯离线模式，已拦截外发网络请求（${host}）`);
    }
    if (policy === 'metadata-only') {
      if (dataClass !== 'metadata') {
        throw httpError(403, `当前为仅元数据联网策略（metadata-only），禁止外发原文/批注等非元数据内容（dataClass=${dataClass}）`);
      }
      if (!localOk) {
        throw httpError(403, `当前为仅元数据联网策略，且域名 ${host} 不在 networkAllowlist 白名单中`);
      }
      return;
    }
    if (policy === 'unrestricted') return;

    if (!localOk) {
      throw httpError(403, `域名 ${host} 不在网络白名单（networkAllowlist）中，请到设置中添加白名单后再试`);
    }
  }

  validateExtensionValue(pluginId: string, fieldKey: string, targetType: string, value: unknown): void {
    const row = this.getRow(pluginId);
    if (!row) throw httpError(400, `扩展字段所属插件不存在：${pluginId}`);
    const rec = this.rowToRecord(row);
    if (!rec.effectiveEnabled) throw httpError(403, `插件未启用，不能写入其扩展字段：${pluginId}`);
    const field = (rec.manifest.contributes?.customFields ?? []).find((f) => f.key === fieldKey);
    if (!field) throw httpError(400, `插件 ${pluginId} 不存在扩展字段：${fieldKey}`);

    const normTarget = (t: string) => (t === 'source' ? 'item' : t.trim().toLowerCase());
    if (normTarget(String(targetType)) !== normTarget(String(field.appliesTo))) {
      throw httpError(400, `扩展字段 ${fieldKey} 适用于 ${field.appliesTo}，不支持写入目标类型 ${targetType}`);
    }

    switch (field.type) {
      case 'string':
        if (typeof value !== 'string' || value.length > 20000) {
          throw httpError(400, `字段 ${fieldKey} 需要长度不超过 20000 的字符串`);
        }
        return;
      case 'text':
        if (typeof value !== 'string' || value.length > 200000) {
          throw httpError(400, `字段 ${fieldKey} 需要文本字符串`);
        }
        return;
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw httpError(400, `字段 ${fieldKey} 需要有限数值`);
        }
        return;
      case 'boolean':
        if (typeof value !== 'boolean') throw httpError(400, `字段 ${fieldKey} 需要布尔值（true/false）`);
        return;
      case 'enum':
        if (!field.options || !field.options.includes(String(value)) || typeof value !== 'string') {
          throw httpError(400, `字段 ${fieldKey} 的值必须是以下枚举之一：${(field.options ?? []).join('、')}`);
        }
        return;
      case 'string-list':
        if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
          throw httpError(400, `字段 ${fieldKey} 需要字符串数组`);
        }
        return;
      default:
        throw httpError(400, `字段 ${fieldKey} 类型定义不受支持：${field.type}`);
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    const scopes = [...this.scopes.values()].reverse();
    this.scopes.clear();
    for (const s of scopes) {
      try { await s.dispose(); } catch { /* ignore */ }
    }
    for (const sc of this.sidecars.values()) {
      try { this.pluginLogs.set(sc.pluginId, sc.getLogs()); sc.dispose(); } catch { /* ignore */ }
    }
    this.sidecars.clear();
    this.startingSidecars.clear();
    this.configCache.clear();
  }
}

function deepMergeInto(target: Record<string, unknown>, patch: Record<string, unknown>, label: string, sources?: Record<string, string>, prefix = ''): void {
  for (const [key, value] of Object.entries(patch)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const dotted = prefix ? `${prefix}.${key}` : key;
    if (isPlainObject(value) && isPlainObject(target[key])) {
      deepMergeInto(target[key] as Record<string, unknown>, value, label, sources, dotted);
    } else if (isPlainObject(value)) {
      const nested: Record<string, unknown> = {};
      target[key] = nested;
      deepMergeInto(nested, value, label, sources, dotted);
      if (Object.keys(value).length === 0 && sources) sources[dotted] = label;
    } else {
      target[key] = value === undefined ? null : structuredClone(value);
      if (sources) sources[dotted] = label;
    }
  }
}

export default PluginKernel;
