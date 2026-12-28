export type Dict = Record<string, unknown>;

export function asDict(v: unknown): Dict {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Dict) : {};
}

export function asList(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  const d = asDict(v);
  for (const key of ['items', 'data', 'rows', 'results', 'list']) {
    if (Array.isArray(d[key])) return d[key] as unknown[];
  }
  return [];
}

export function str(...vals: unknown[]): string {
  for (const v of vals) {
    if (v !== undefined && v !== null && typeof v !== 'object') return String(v);
  }
  return '';
}

export function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function bool(v: unknown, fallback = false): boolean {
  if (typeof v === 'boolean') return v;
  if (v === 1 || v === '1' || v === 'true') return true;
  if (v === 0 || v === '0' || v === 'false') return false;
  return fallback;
}

export function parseJsonMaybe<T = unknown>(v: unknown, fallback: T): T {
  if (v === null || v === undefined || v === '') return fallback;
  if (typeof v !== 'string') return v as T;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

export interface QuestionRecord {
  id: string;
  title: string;
  description: string;
  scopeNote: string;
}

export function normalizeQuestion(v: unknown): QuestionRecord {
  const d = asDict(v);
  return {
    id: str(d.id),
    title: str(d.title, d.name),
    description: str(d.description, d.note),
    scopeNote: str(d.scopeNote, d.scope_note),
  };
}

export interface ConceptRecord {
  id: string;
  name: string;
  definition: string;
  scopeNote: string;
  indicators: string;
  exclusions: string;
}

export function normalizeConcept(v: unknown): ConceptRecord {
  const d = asDict(v);
  const ind = d.indicators;
  return {
    id: str(d.id),
    name: str(d.name),
    definition: str(d.definition),
    scopeNote: str(d.scopeNote, d.scope_note),
    indicators: Array.isArray(ind) ? ind.map(String).join('、') : str(ind, d.indicators_json),
    exclusions: str(d.exclusions),
  };
}

export interface BoardColumnRef {
  id: string;
  kind: 'excerpt' | 'testimony' | 'item';
  refId: string;
}

export interface BoardRecord {
  id: string;
  title: string;
  notes: string;
  columns: BoardColumnRef[];
}

export function normalizeColumnRef(v: unknown): BoardColumnRef | null {
  const outer = asDict(v);
  const inner = outer.column && typeof outer.column === 'object' ? asDict(outer.column) : outer;
  const id = str(inner.id, outer.columnId, outer.column_id);
  const refId = str(inner.refId, inner.ref_id, outer.refId, outer.ref_id);
  let kind: BoardColumnRef['kind'] = 'excerpt';
  const rawKind = str(inner.kind, inner.targetType, inner.target_type);
  if (rawKind === 'excerpt' || rawKind === 'testimony' || rawKind === 'item') kind = rawKind;
  else if (inner.testimonyId || outer.testimonyId) kind = 'testimony';
  if (!refId && !id) return null;
  return { id: id || `col_${refId}`, kind, refId };
}

export function boardColumnsFromRaw(raw: unknown): BoardColumnRef[] {
  const d = asDict(raw);
  const rawCols = d.columns_json !== undefined || d.columnsJson !== undefined
    ? parseJsonMaybe<unknown>(d.columns_json ?? d.columnsJson, [])
    : d.columns;
  return asList(rawCols).map(normalizeColumnRef).filter((c): c is BoardColumnRef => Boolean(c));
}

export function normalizeBoard(v: unknown): BoardRecord {
  const d = asDict(v);
  return {
    id: str(d.id),
    title: str(d.title, d.name),
    notes: str(d.notes, d.note),
    columns: boardColumnsFromRaw(d),
  };
}

export interface BoardRowRecord {
  id: string;
  label: string;
  cells: Record<string, string>;
}

export function normalizeBoardRow(v: unknown): BoardRowRecord {
  const d = asDict(v);
  const rawCells = parseJsonMaybe<unknown>(d.cells ?? d.cells_json, {});
  const cellsDict = asDict(rawCells);
  const cells: Record<string, string> = {};
  for (const [k, val] of Object.entries(cellsDict)) {
    cells[k] = str(val);
  }
  return { id: str(d.id), label: str(d.label, d.name), cells };
}

export const DEFAULT_STYLES = [
  { id: 'china-national-standard-gb-t-7714-2015-note', label: 'GB/T 7714-2015 注释体' },
  { id: 'china-national-standard-gb-t-7714-2015-numeric', label: 'GB/T 7714-2015 顺序编码' },
  { id: 'china-national-standard-gb-t-7714-2015-author-date', label: 'GB/T 7714-2015 著者-出版年' },
  { id: 'chicago-notes-bibliography', label: 'Chicago 脚注' },
  { id: 'chicago-author-date', label: 'Chicago 著者-年份' },
];

export interface DraftRecord {
  id: string;
  title: string;
  contentMd: string;
  styleId: string;
  updatedAt: string;
}

export function normalizeDraft(v: unknown): DraftRecord {
  const d = asDict(v);
  return {
    id: str(d.id),
    title: str(d.title),
    contentMd: str(d.contentMd, d.content_md),
    styleId: str(d.styleId, d.style_id, DEFAULT_STYLES[0].id),
    updatedAt: str(d.updatedAt, d.updated_at),
  };
}

export interface PreflightCheck {
  key: string;
  label: string;
  status: 'ok' | 'warn' | 'error' | string;
  count: number;
  detail?: string;
}

export interface PreflightResult {
  checks: PreflightCheck[];
  summary?: unknown;
}

export function normalizePreflight(v: unknown): PreflightResult {
  const d = asDict(v);
  const rawChecks = Array.isArray(d) ? d : asList(d.checks ?? d.items);
  return {
    checks: rawChecks.map((c) => {
      const row = asDict(c);
      return {
        key: str(row.key, row.id),
        label: str(row.label, row.name, row.key),
        status: str(row.status, 'warn'),
        count: num(row.count),
        detail: str(row.detail, row.message) || undefined,
      };
    }),
    summary: d.summary,
  };
}

export interface PreviewFootnote {
  id: string;
  number: number;
  text: string;
  itemId?: string;
  excerptId?: string;
}

export interface PreviewResult {
  markdown: string;
  footnotes: PreviewFootnote[];
  warnings: string[];
}

export function normalizePreview(v: unknown): PreviewResult {
  const d = asDict(v);
  return {
    markdown: str(d.markdown, d.contentMd),
    footnotes: asList(d.footnotes).map((f, i) => {
      const row = asDict(f);
      if (typeof f === 'string') return { id: `fn_${i + 1}`, number: i + 1, text: f };
      return {
        id: str(row.id, `fn_${i + 1}`),
        number: num(row.number, i + 1),
        text: str(row.text, row.markdown, row.html),
        itemId: str(row.itemId) || undefined,
        excerptId: str(row.excerptId) || undefined,
      };
    }),
    warnings: asList(d.warnings).map((w) => str(w)).filter(Boolean),
  };
}

export interface WorkflowRecord {
  id: string;
  name: string;
  targetType: string;
  condition: Dict;
  actions: Dict[];
  enabled: boolean;
}

export function normalizeWorkflow(v: unknown): WorkflowRecord {
  const d = asDict(v);
  return {
    id: str(d.id),
    name: str(d.name, d.title),
    targetType: str(d.targetType, d.target_type, 'excerpt'),
    condition: asDict(parseJsonMaybe(d.condition ?? d.condition_json, {})),
    actions: asList(parseJsonMaybe(d.actions ?? d.actions_json, [])).map(asDict),
    enabled: bool(d.enabled, true),
  };
}

export interface CorpusSetRecord {
  id: string;
  name: string;
  criteriaNote: string;
  methodNote: string;
  itemIds: string[];
  createdAt: string;
}

export function normalizeCorpusSet(v: unknown): CorpusSetRecord {
  const d = asDict(v);
  return {
    id: str(d.id),
    name: str(d.name),
    criteriaNote: str(d.criteriaNote, d.criteria_note),
    methodNote: str(d.methodNote, d.method_note),
    itemIds: asList(parseJsonMaybe(d.itemIds ?? d.item_ids ?? d.item_ids_json, [])).map(String),
    createdAt: str(d.createdAt, d.created_at),
  };
}
