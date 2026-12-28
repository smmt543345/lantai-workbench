import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import YAML from 'yaml';
import type { ProfileRecord, ProjectSummary } from '../src/shared/types.ts';

export const nowIso = () => new Date().toISOString();
export const uuid = () => crypto.randomUUID();
export const sha256 = (data: Buffer | string) => crypto.createHash('sha256').update(data).digest('hex');

export function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function jsonText(value: unknown): string {
  return JSON.stringify(value ?? null);
}

export function safeName(name: string, max = 80): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return (cleaned || 'untitled').slice(0, max);
}

const GLOBAL_SCHEMA = `
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_opened_at TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS plugins (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  name TEXT NOT NULL,
  runtime TEXT NOT NULL,
  install_dir TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'local',
  source_path TEXT NOT NULL DEFAULT '',
  manifest_json TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'enabled',
  error TEXT NOT NULL DEFAULT '',
  package_sha256 TEXT NOT NULL DEFAULT '',
  builtin INTEGER NOT NULL DEFAULT 0,
  installed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_builtin INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 0,
  plugin_enabled_json TEXT NOT NULL DEFAULT '{}',
  patch_yaml TEXT NOT NULL DEFAULT '{}',
  layout_json TEXT NOT NULL DEFAULT '{}',
  preferences_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS global_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

const PROJECT_SCHEMA = `
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS works (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  work_type TEXT NOT NULL DEFAULT 'monograph',
  genre TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT 'zh',
  source_role TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS editions (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id),
  title TEXT NOT NULL DEFAULT '',
  editor TEXT NOT NULL DEFAULT '',
  publisher TEXT NOT NULL DEFAULT '',
  publish_place TEXT NOT NULL DEFAULT '',
  publish_year TEXT NOT NULL DEFAULT '',
  edition_note TEXT NOT NULL DEFAULT '',
  version_kind TEXT NOT NULL DEFAULT 'edition',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  edition_id TEXT NOT NULL REFERENCES editions(id),
  label TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL DEFAULT '',
  relative_path TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL DEFAULT 'text/plain',
  size INTEGER NOT NULL DEFAULT 0,
  page_count INTEGER NOT NULL DEFAULT 0,
  source_url TEXT NOT NULL DEFAULT '',
  external_ids_json TEXT NOT NULL DEFAULT '{}',
  text_content TEXT NOT NULL DEFAULT '',
  text_status TEXT NOT NULL DEFAULT 'none',
  composition_date_raw TEXT NOT NULL DEFAULT '',
  event_date_raw TEXT NOT NULL DEFAULT '',
  archive_no TEXT NOT NULL DEFAULT '',
  source_note TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_items_edition ON items(edition_id);
CREATE INDEX IF NOT EXISTS idx_items_sha ON items(sha256);
CREATE TABLE IF NOT EXISTS item_pages (
  item_id TEXT NOT NULL REFERENCES items(id),
  page INTEGER NOT NULL,
  page_label TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (item_id, page)
);
CREATE TABLE IF NOT EXISTS anchors (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id),
  kind TEXT NOT NULL DEFAULT 'text',
  pdf_page INTEGER,
  page_label TEXT NOT NULL DEFAULT '',
  quote TEXT NOT NULL,
  prefix TEXT NOT NULL DEFAULT '',
  suffix TEXT NOT NULL DEFAULT '',
  start_offset INTEGER,
  end_offset INTEGER,
  rects_json TEXT NOT NULL DEFAULT '[]',
  bbox_json TEXT,
  snapshot_path TEXT NOT NULL DEFAULT '',
  context_before TEXT NOT NULL DEFAULT '',
  context_after TEXT NOT NULL DEFAULT '',
  file_sha256 TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'resolved',
  repaired_from_anchor_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_anchors_item ON anchors(item_id);
CREATE TABLE IF NOT EXISTS excerpts (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id),
  anchor_id TEXT NOT NULL REFERENCES anchors(id),
  quote_text TEXT NOT NULL,
  transcription TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  origin TEXT NOT NULL DEFAULT 'human',
  origin_plugin TEXT NOT NULL DEFAULT '',
  review_state TEXT NOT NULL DEFAULT 'accepted',
  batch_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_excerpts_item ON excerpts(item_id);
CREATE INDEX IF NOT EXISTS idx_excerpts_review ON excerpts(review_state);
CREATE TABLE IF NOT EXISTS testimonies (
  id TEXT PRIMARY KEY,
  proposition TEXT NOT NULL,
  voice TEXT NOT NULL DEFAULT '',
  speech_act TEXT NOT NULL DEFAULT '叙述',
  modality TEXT NOT NULL DEFAULT '实然陈述',
  polarity TEXT NOT NULL DEFAULT '肯定',
  time_raw TEXT NOT NULL DEFAULT '',
  place_raw TEXT NOT NULL DEFAULT '',
  review_state TEXT NOT NULL DEFAULT 'accepted',
  origin TEXT NOT NULL DEFAULT 'human',
  origin_plugin TEXT NOT NULL DEFAULT '',
  batch_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS testimony_excerpts (
  testimony_id TEXT NOT NULL REFERENCES testimonies(id),
  excerpt_id TEXT NOT NULL REFERENCES excerpts(id),
  PRIMARY KEY (testimony_id, excerpt_id)
);
CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  parent_id TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  scope_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS concepts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  definition TEXT NOT NULL DEFAULT '',
  scope_note TEXT NOT NULL DEFAULT '',
  indicators TEXT NOT NULL DEFAULT '',
  exclusions TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY,
  question_id TEXT,
  statement TEXT NOT NULL,
  scope_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  confidence TEXT NOT NULL DEFAULT 'medium',
  origin TEXT NOT NULL DEFAULT 'human',
  batch_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS evidence_links (
  id TEXT PRIMARY KEY,
  claim_id TEXT NOT NULL REFERENCES claims(id),
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  stance TEXT NOT NULL,
  warrant TEXT NOT NULL DEFAULT '',
  inference_type TEXT NOT NULL DEFAULT 'direct',
  scope_fit TEXT NOT NULL DEFAULT '',
  silence_note TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL DEFAULT 'human',
  batch_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_evidence_claim ON evidence_links(claim_id);
CREATE TABLE IF NOT EXISTS alternatives (
  id TEXT PRIMARY KEY,
  claim_id TEXT NOT NULL REFERENCES claims(id),
  explanation TEXT NOT NULL,
  distinguishing_evidence TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS source_relations (
  id TEXT PRIMARY KEY,
  from_item_id TEXT NOT NULL REFERENCES items(id),
  to_item_id TEXT NOT NULL REFERENCES items(id),
  relation_type TEXT NOT NULL,
  basis_excerpt_id TEXT,
  confidence TEXT NOT NULL DEFAULT 'medium',
  status TEXT NOT NULL DEFAULT 'tentative',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS compare_boards (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  columns_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS compare_rows (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES compare_boards(id),
  position INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL DEFAULT '',
  cells_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  content_md TEXT NOT NULL DEFAULT '',
  style_id TEXT NOT NULL DEFAULT 'china-national-standard-gb-t-7714-2015-note',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS corpus_sets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  query_json TEXT NOT NULL DEFAULT '{}',
  item_ids_json TEXT NOT NULL DEFAULT '[]',
  criteria_note TEXT NOT NULL DEFAULT '',
  method_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS plugin_extension_values (
  plugin_id TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  field_key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (plugin_id, target_type, target_id, field_key)
);
CREATE INDEX IF NOT EXISTS idx_plugin_ext_target ON plugin_extension_values(target_type, target_id);
CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  actor_type TEXT NOT NULL DEFAULT 'human',
  actor_id TEXT NOT NULL DEFAULT 'local-user',
  action TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  before_json TEXT NOT NULL DEFAULT '',
  after_json TEXT NOT NULL DEFAULT '',
  batch_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at DESC);
CREATE TABLE IF NOT EXISTS domain_events (
  event_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  delivered INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_domain_events_delivered ON domain_events(delivered, created_at);
CREATE TABLE IF NOT EXISTS change_batches (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'human',
  status TEXT NOT NULL DEFAULT 'applied',
  summary_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  reverted_at TEXT
);
CREATE TABLE IF NOT EXISTS batch_operations (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id TEXT NOT NULL REFERENCES change_batches(id),
  table_name TEXT NOT NULL,
  record_id TEXT NOT NULL,
  op_type TEXT NOT NULL,
  before_json TEXT NOT NULL DEFAULT '',
  after_json TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_batch_ops_batch ON batch_operations(batch_id, seq);
CREATE TABLE IF NOT EXISTS workflow_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  target_type TEXT NOT NULL DEFAULT 'excerpt',
  condition_json TEXT NOT NULL DEFAULT '{}',
  actions_json TEXT NOT NULL DEFAULT '[]',
  origin_plugin TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL,
  status TEXT NOT NULL,
  dry_run INTEGER NOT NULL DEFAULT 1,
  input_summary_json TEXT NOT NULL DEFAULT '{}',
  result_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS entities (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT 'person',
  name TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  external_ids_json TEXT NOT NULL DEFAULT '{}',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS entity_mentions (
  id TEXT PRIMARY KEY,
  entity_id TEXT REFERENCES entities(id),
  excerpt_id TEXT REFERENCES excerpts(id),
  surface_form TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'candidate',
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE VIRTUAL TABLE IF NOT EXISTS item_pages_fts USING fts5(item_id UNINDEXED, page UNINDEXED, content, tokenize='trigram');
CREATE VIRTUAL TABLE IF NOT EXISTS excerpt_fts USING fts5(excerpt_id UNINDEXED, content, tokenize='trigram');
`;

export type RunInfo = { changes: number; lastInsertRowid: number | string };

export class ProjectHandle {
  readonly db: DatabaseSync;
  private txDepth = 0;

  constructor(
    readonly id: string,
    readonly folder: string,
    readonly manager: ProjectManager,
  ) {
    this.db = new DatabaseSync(path.join(folder, 'project.sqlite'));
    this.db.exec(PROJECT_SCHEMA);
    const version = this.get<{ value: string }>("SELECT value FROM meta WHERE key='schema_version'");
    if (!version) this.run("INSERT INTO meta(key, value) VALUES('schema_version', '1')");
  }

  all<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
    return this.db.prepare(sql).all(...(params as never[])) as T[];
  }

  get<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T | undefined {
    return this.db.prepare(sql).get(...(params as never[])) as T | undefined;
  }

  run(sql: string, params: unknown[] = []): RunInfo {
    const info = this.db.prepare(sql).run(...(params as never[]));
    return { changes: Number(info.changes), lastInsertRowid: info.lastInsertRowid as number | string };
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  transaction<T>(fn: () => T): T {
    const depth = this.txDepth;
    const name = `sp_${depth + 1}`;
    this.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${name}`);
    this.txDepth++;
    try {
      const result = fn();
      this.txDepth--;
      this.exec(depth === 0 ? 'COMMIT' : `RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (error) {
      this.txDepth--;
      try {
        this.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${name}`);
        if (depth !== 0) this.exec(`RELEASE SAVEPOINT ${name}`);
      } catch {
        // Preserve original failure.
      }
      throw error;
    }
  }

  audit(input: {
    action: string;
    targetType?: string;
    targetId?: string;
    before?: unknown;
    after?: unknown;
    actorType?: string;
    actorId?: string;
    batchId?: string;
  }): void {
    this.run(
      `INSERT INTO audit_log(id, actor_type, actor_id, action, target_type, target_id, before_json, after_json, batch_id, created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      [
        uuid(), input.actorType ?? 'human', input.actorId ?? 'local-user', input.action,
        input.targetType ?? '', input.targetId ?? '',
        input.before === undefined ? '' : jsonText(input.before),
        input.after === undefined ? '' : jsonText(input.after),
        input.batchId ?? '', nowIso(),
      ],
    );
  }

  emit(type: string, payload: Record<string, unknown>): void {
    const eventId = uuid();
    this.run(
      'INSERT INTO domain_events(event_id, type, payload_json, created_at) VALUES(?,?,?,?)',
      [eventId, type, jsonText(payload), nowIso()],
    );
    queueMicrotask(() => this.manager.events.emit('domain-event', { projectId: this.id, eventId, type, payload }));
  }

  subdir(name: 'originals' | 'derived' | 'snapshots' | 'exports' | 'backups' | 'plugin-data'): string {
    const dir = path.join(this.folder, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  close(): void {
    this.db.close();
  }
}

function mapProject(row: Record<string, unknown>, counts?: ProjectSummary['counts']): ProjectSummary {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ''),
    path: String(row.path),
    createdAt: String(row.created_at),
    lastOpenedAt: String(row.last_opened_at),
    archived: Boolean(row.archived),
    counts,
  };
}

const BUILTIN_PROFILES = [
  {
    id: 'standard',
    name: '标准考据',
    description: '阅读、摘录、对读与论证完整开启；外部网络仅限白名单，本机 Zotero 默认可连。',
    pluginEnabled: {},
    patchYaml: YAML.stringify({
      networkPolicy: 'allowlisted',
      networkAllowlist: ['127.0.0.1', 'localhost'],
      ai: { enabled: false },
      layout: { preset: 'standard' },
      evidence: { requireAnchorForExcerpt: true, countUnreviewedInStats: false },
    }),
  },
  {
    id: 'minimal-offline',
    name: '极简离线考据',
    description: '纯离线网络硬开关；关闭 AI 与脚本 sidecar 命令，只保留本地阅读、摘录、对读与引注。',
    pluginEnabled: { 'com.hw.sample-chronology': false },
    patchYaml: YAML.stringify({
      networkPolicy: 'offline',
      ai: { enabled: false },
      layout: { preset: 'compact' },
      evidence: { requireAnchorForExcerpt: true, countUnreviewedInStats: false },
    }),
  },
  {
    id: 'writing',
    name: '写作与反证',
    description: '默认进入草稿与论点工作区，强调反证检查与脚注核验；网络仍为白名单策略。',
    pluginEnabled: {},
    patchYaml: YAML.stringify({
      networkPolicy: 'allowlisted',
      networkAllowlist: ['127.0.0.1', 'localhost'],
      ai: { enabled: false },
      layout: { preset: 'writing', defaultView: 'draft' },
      evidence: { requireAnchorForExcerpt: true, countUnreviewedInStats: false },
    }),
  },
];

export class ProjectManager {
  readonly events = new EventEmitter();
  readonly globalDb: DatabaseSync;
  private handles = new Map<string, ProjectHandle>();
  readonly projectsRoot: string;
  readonly pluginsRoot: string;

  constructor(readonly dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.projectsRoot = path.join(dataDir, 'projects');
    this.pluginsRoot = path.join(dataDir, 'installed-plugins');
    fs.mkdirSync(this.projectsRoot, { recursive: true });
    fs.mkdirSync(this.pluginsRoot, { recursive: true });
    this.globalDb = new DatabaseSync(path.join(dataDir, 'hw.sqlite'));
    this.globalDb.exec(GLOBAL_SCHEMA);
    this.seedProfiles();
    for (const row of this.globalDb.prepare('SELECT id, path FROM projects WHERE archived=0').all()) {
      const p = String(row.path);
      if (fs.existsSync(path.join(p, 'project.sqlite'))) {
        this.getProject(String(row.id));
      }
    }
  }

  private seedProfiles(): void {
    const now = nowIso();
    for (const p of BUILTIN_PROFILES) {
      const existing = this.globalDb.prepare('SELECT id FROM profiles WHERE id=?').get(p.id);
      if (!existing) {
        this.globalDb.prepare(
          `INSERT INTO profiles(id, name, description, is_builtin, is_active, plugin_enabled_json, patch_yaml, created_at, updated_at)
           VALUES(?,?,?,?,?,?,?,?,?)`,
        ).run(p.id, p.name, p.description, 1, p.id === 'standard' ? 1 : 0, jsonText(p.pluginEnabled), p.patchYaml, now, now);
      }
    }
  }

  createProject(name: string, description = ''): ProjectSummary {
    const id = `p_${uuid().replace(/-/g, '').slice(0, 16)}`;
    const folder = path.join(this.projectsRoot, id);
    fs.mkdirSync(folder, { recursive: true });
    const now = nowIso();
    const handle = new ProjectHandle(id, folder, this);
    handle.close();
    this.handles.delete(id);
    this.globalDb.prepare(
      'INSERT INTO projects(id, name, description, path, created_at, last_opened_at) VALUES(?,?,?,?,?,?)',
    ).run(id, name, description, folder, now, now);
    this.events.emit('project-created', id);
    return this.getProjectSummary(id)!;
  }

  openExistingProject(folder: string, name?: string): ProjectSummary {
    const resolved = path.resolve(folder);
    fs.mkdirSync(resolved, { recursive: true });
    const dbFile = path.join(resolved, 'project.sqlite');
    const existingRow = this.globalDb.prepare('SELECT id FROM projects WHERE path=?').get(resolved) as { id: string } | undefined;
    if (existingRow) {
      this.getProject(existingRow.id);
      return this.getProjectSummary(existingRow.id)!;
    }
    const id = `p_${uuid().replace(/-/g, '').slice(0, 16)}`;
    const handle = new ProjectHandle(id, resolved, this);
    handle.run("INSERT OR REPLACE INTO meta(key, value) VALUES('project_name', ?)", [name || path.basename(resolved)]);
    handle.close();
    const now = nowIso();
    this.globalDb.prepare(
      'INSERT INTO projects(id, name, description, path, created_at, last_opened_at) VALUES(?,?,?,?,?,?)',
    ).run(id, name || path.basename(resolved), '', resolved, now, now);
    return this.getProjectSummary(id)!;
  }

  getProject(id: string): ProjectHandle {
    const cached = this.handles.get(id);
    if (cached) return cached;
    const row = this.globalDb.prepare('SELECT id, path FROM projects WHERE id=?').get(id) as { id: string; path: string } | undefined;
    if (!row) throw new Error(`项目不存在：${id}`);
    fs.mkdirSync(row.path, { recursive: true });
    const handle = new ProjectHandle(id, row.path, this);
    this.handles.set(id, handle);
    this.globalDb.prepare('UPDATE projects SET last_opened_at=? WHERE id=?').run(nowIso(), id);
    return handle;
  }

  getProjectSummary(id: string): ProjectSummary | undefined {
    const row = this.globalDb.prepare('SELECT * FROM projects WHERE id=?').get(id) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    let counts: ProjectSummary['counts'] | undefined;
    try {
      const h = this.getProject(id);
      counts = {
        sources: h.get<{ n: number }>('SELECT COUNT(*) n FROM items WHERE deleted_at IS NULL')?.n ?? 0,
        excerpts: h.get<{ n: number }>('SELECT COUNT(*) n FROM excerpts WHERE deleted_at IS NULL')?.n ?? 0,
        testimonies: h.get<{ n: number }>('SELECT COUNT(*) n FROM testimonies WHERE deleted_at IS NULL')?.n ?? 0,
        claims: h.get<{ n: number }>('SELECT COUNT(*) n FROM claims WHERE deleted_at IS NULL')?.n ?? 0,
        drafts: h.get<{ n: number }>('SELECT COUNT(*) n FROM drafts WHERE deleted_at IS NULL')?.n ?? 0,
      };
    } catch {
      // Project directory may be temporarily unavailable.
    }
    return mapProject(row, counts);
  }

  listProjects(): ProjectSummary[] {
    const rows = this.globalDb.prepare('SELECT id FROM projects WHERE archived=0 ORDER BY last_opened_at DESC').all() as Array<{ id: string }>;
    return rows.map((r) => this.getProjectSummary(r.id)).filter((x): x is ProjectSummary => Boolean(x));
  }

  updateProject(id: string, patch: { name?: string; description?: string; archived?: boolean }): ProjectSummary {
    const old = this.getProjectSummary(id);
    if (!old) throw new Error('项目不存在');
    this.globalDb.prepare('UPDATE projects SET name=?, description=?, archived=? WHERE id=?').run(
      patch.name ?? old.name,
      patch.description ?? old.description,
      patch.archived === undefined ? (old.archived ? 1 : 0) : patch.archived ? 1 : 0,
      id,
    );
    return this.getProjectSummary(id)!;
  }

  setting<T>(key: string, fallback: T): T {
    const row = this.globalDb.prepare('SELECT value_json FROM global_settings WHERE key=?').get(key) as { value_json: string } | undefined;
    return row ? parseJson<T>(row.value_json, fallback) : fallback;
  }

  setSetting(key: string, value: unknown): void {
    this.globalDb.prepare(
      'INSERT INTO global_settings(key, value_json, updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at',
    ).run(key, jsonText(value), nowIso());
  }

  close(): void {
    for (const h of this.handles.values()) {
      try { h.close(); } catch { /* ignore */ }
    }
    this.handles.clear();
    this.globalDb.close();
  }
}

export function mapProfile(row: Record<string, unknown>): ProfileRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ''),
    isBuiltin: Boolean(row.is_builtin),
    isActive: Boolean(row.is_active),
    pluginEnabled: parseJson<Record<string, boolean>>(row.plugin_enabled_json, {}),
    patchYaml: String(row.patch_yaml ?? '{}'),
    layout: parseJson<Record<string, unknown>>(row.layout_json, {}),
    preferences: parseJson<Record<string, unknown>>(row.preferences_json, {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}
