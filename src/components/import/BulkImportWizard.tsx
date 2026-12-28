import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  FileUp,
  RotateCcw,
  Save,
  Table2,
} from 'lucide-react';
import { api, formatError } from '../../api';
import { IMPORT_TARGET_FIELDS, autoMapImportColumns } from '../../shared/import-kinds';
import { Modal, Spinner, useToast } from '../common';
import '../../import.css';

export interface BulkImportWizardProps {
  open: boolean;
  projectId: string;
  initialFile?: File | null;
  onClose: () => void;
  onImported: () => void;
}

interface TablePreview {
  kind: 'table';
  fileName: string;
  sheets: string[];
  activeSheet: string;
  headers: string[];
  sampleRows: string[][];
  totalRows: number;
  delimiter?: string;
  encoding?: string;
  autoMapping: Record<string, number>;
  note?: string;
}

interface BiblioEntry {
  title?: string;
  author?: string;
  genre?: string;
  publishYear?: string;
  publisher?: string;
  editionTitle?: string;
}

interface BiblioPreview {
  kind: 'biblio';
  fileName?: string;
  format: 'ris' | 'bibtex' | 'csl-json';
  totalCount: number;
  sampleEntries: BiblioEntry[];
  warnings?: string[];
}

type PreviewResponse = TablePreview | BiblioPreview;

interface ImportPreset {
  id: string;
  name: string;
  mapping: Record<string, number>;
  headerMap?: Record<string, string>;
  options?: Record<string, unknown>;
  updatedAt?: string;
}

type CommitResult =
  | {
      kind: 'table';
      created: number;
      attachedFiles: number;
      skipped: number;
      errors: Array<{ row: number; message: string }>;
      warnings: string[];
    }
  | {
      kind: 'biblio';
      imported: number;
      updated: number;
      skipped: number;
      warnings: string[];
    };

function buildFullMapping(partial: Record<string, number> | undefined, headers: string[]): Record<string, number> {
  const source = partial && Object.keys(partial).length > 0 ? partial : autoMapImportColumns(headers);
  const next: Record<string, number> = {};
  for (const field of IMPORT_TARGET_FIELDS) {
    const v = source[field.key];
    next[field.key] = typeof v === 'number' && v >= 0 && v < headers.length ? v : -1;
  }
  return next;
}

function normalizePresets(raw: unknown): ImportPreset[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { presets?: unknown }).presets)
      ? ((raw as { presets: unknown[] }).presets as unknown[])
      : [];
  const result: ImportPreset[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Partial<ImportPreset>;
    if (typeof p.name !== 'string' || !p.name.trim()) continue;
    result.push({
      id: typeof p.id === 'string' && p.id ? p.id : p.name,
      name: p.name,
      mapping: p.mapping && typeof p.mapping === 'object' ? p.mapping : {},
      headerMap: p.headerMap && typeof p.headerMap === 'object' ? p.headerMap : undefined,
      options: p.options && typeof p.options === 'object' ? p.options : undefined,
      updatedAt: p.updatedAt,
    });
  }
  return result;
}

function makePresetId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `preset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatDelimiter(d?: string): string {
  if (!d) return '';
  if (d === '\t' || d === '\\t') return '制表符 Tab';
  if (d === ',') return '逗号（,）';
  if (d === ';') return '分号（;）';
  return `分隔符（${d}）`;
}

function biblioFormatLabel(format: BiblioPreview['format']): string {
  if (format === 'ris') return 'RIS';
  if (format === 'bibtex') return 'BibTeX';
  return 'CSL JSON';
}

function truncate80(value: unknown): string {
  const text = value === undefined || value === null ? '' : String(value);
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

export function BulkImportWizard({ open, projectId, initialFile, onClose, onImported }: BulkImportWizardProps) {
  const toast = useToast();
  const pBase = `/api/projects/${projectId}`;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewSeq = useRef(0);

  const [sourceTab, setSourceTab] = useState<'file' | 'text'>('file');
  const [currentFile, setCurrentFile] = useState<File | null>(null);
  const [textInput, setTextInput] = useState('');
  const [previewOrigin, setPreviewOrigin] = useState<'file' | 'text'>('file');
  const [currentText, setCurrentText] = useState('');

  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [preview, setPreview] = useState<PreviewResponse | null>(null);

  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [activeSheet, setActiveSheet] = useState('');
  const [delimiter, setDelimiter] = useState<string | undefined>(undefined);
  const [keepUnmappedColumns, setKeepUnmappedColumns] = useState(true);
  const [attachLocalFiles, setAttachLocalFiles] = useState(false);
  const [showSample, setShowSample] = useState(true);

  const [presets, setPresets] = useState<ImportPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState('');
  const [presetName, setPresetName] = useState('');
  const [presetBusy, setPresetBusy] = useState(false);

  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState('');
  const [result, setResult] = useState<CommitResult | null>(null);

  const runFilePreview = useCallback(
    async (file: File, sheet?: string, delim?: string, keepOldPreview = false) => {
      const seq = ++previewSeq.current;
      setPreviewLoading(true);
      setPreviewError('');
      setCommitError('');
      setResult(null);
      if (!keepOldPreview) setPreview(null);
      try {
        const fd = new FormData();
        fd.append('file', file);
        if (sheet) fd.append('sheet', sheet);
        if (delim !== undefined && delim !== '') fd.append('delimiter', delim);
        const res = await api.upload<PreviewResponse>(`${pBase}/import/preview`, fd);
        if (seq !== previewSeq.current) return;
        setPreview(res);
        setPreviewOrigin('file');
        setCurrentFile(file);
        if (res.kind === 'table') {
          setMapping(buildFullMapping(res.autoMapping, res.headers || []));
          setActiveSheet(res.activeSheet || res.sheets?.[0] || '');
          setDelimiter(res.delimiter);
        }
      } catch (err) {
        if (seq !== previewSeq.current) return;
        if (!keepOldPreview) setPreview(null);
        setPreviewError(formatError(err));
      } finally {
        if (seq === previewSeq.current) setPreviewLoading(false);
      }
    },
    [pBase],
  );

  const resetWizard = useCallback(
    (file: File | null) => {
      previewSeq.current += 1;
      setSourceTab('file');
      setCurrentFile(file);
      setTextInput('');
      setCurrentText('');
      setPreviewOrigin('file');
      setPreview(null);
      setPreviewError('');
      setPreviewLoading(false);
      setMapping({});
      setActiveSheet('');
      setDelimiter(undefined);
      setKeepUnmappedColumns(true);
      setAttachLocalFiles(false);
      setShowSample(true);
      setSelectedPresetId('');
      setPresetName('');
      setCommitting(false);
      setCommitError('');
      setResult(null);
      if (file) void runFilePreview(file);
    },
    [runFilePreview],
  );

  useEffect(() => {
    if (!open) return;
    resetWizard(initialFile ?? null);
  }, [open, initialFile, projectId, resetWizard]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .get<unknown>(`${pBase}/import-presets`)
      .then((res) => {
        if (!cancelled) setPresets(normalizePresets(res));
      })
      .catch(() => {
        if (!cancelled) setPresets([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, pBase]);

  const runTextPreview = async () => {
    if (!textInput.trim()) {
      toast.error('请先粘贴 RIS、BibTeX 或 CSL JSON 书目文本');
      return;
    }
    const seq = ++previewSeq.current;
    setPreviewLoading(true);
    setPreviewError('');
    setCommitError('');
    setResult(null);
    setPreview(null);
    try {
      const text = textInput;
      const res = await api.post<PreviewResponse>(`${pBase}/import/preview`, { text, format: 'auto' });
      if (seq !== previewSeq.current) return;
      setPreview(res);
      setPreviewOrigin('text');
      setCurrentText(text);
      if (res.kind === 'table') {
        setMapping(buildFullMapping(res.autoMapping, res.headers || []));
        setActiveSheet(res.activeSheet || '');
        setDelimiter(res.delimiter);
      }
    } catch (err) {
      if (seq !== previewSeq.current) return;
      setPreviewError(formatError(err));
    } finally {
      if (seq === previewSeq.current) setPreviewLoading(false);
    }
  };

  const handleClose = useCallback(() => {
    if (!committing) onClose();
  }, [committing, onClose]);

  const applyPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    if (!presetId) return;
    const preset = presets.find((p) => p.id === presetId);
    if (!preset || preview?.kind !== 'table') return;
    const headers = preview.headers || [];
    const headerMap = preset.headerMap
      || (preset.options?.headerMap && typeof preset.options.headerMap === 'object'
        ? (preset.options.headerMap as Record<string, string>)
        : undefined);
    const next: Record<string, number> = {};
    for (const field of IMPORT_TARGET_FIELDS) {
      const savedHeader = headerMap?.[field.key];
      if (savedHeader) {
        const exact = headers.findIndex((h) => h === savedHeader);
        next[field.key] = exact >= 0 ? exact : headers.findIndex((h) => h.trim() === savedHeader.trim());
      } else if (preset.mapping && typeof preset.mapping[field.key] === 'number') {
        const idx = preset.mapping[field.key];
        next[field.key] = idx >= 0 && idx < headers.length ? idx : -1;
      } else {
        next[field.key] = -1;
      }
    }
    setMapping(next);
    if (typeof preset.options?.keepUnmappedColumns === 'boolean') {
      setKeepUnmappedColumns(preset.options.keepUnmappedColumns);
    }
    toast.success(`已应用预设「${preset.name}」，请核对列映射`);
  };

  const savePreset = async () => {
    if (preview?.kind !== 'table') return;
    const name = presetName.trim() || presets.find((p) => p.id === selectedPresetId)?.name || '';
    if (!name) {
      toast.error('请先输入预设名称');
      return;
    }
    const headerMap: Record<string, string> = {};
    const cleanMapping: Record<string, number> = {};
    for (const field of IMPORT_TARGET_FIELDS) {
      const idx = mapping[field.key];
      const col = typeof idx === 'number' && idx >= 0 && idx < preview.headers.length ? idx : -1;
      cleanMapping[field.key] = col;
      if (col >= 0) headerMap[field.key] = preview.headers[col];
    }
    const existing = presets.find((p) => p.name === name);
    const entry: ImportPreset & { headerMap: Record<string, string> } = {
      id: existing?.id || makePresetId(),
      name,
      mapping: cleanMapping,
      headerMap,
      options: { keepUnmappedColumns },
      updatedAt: new Date().toISOString(),
    };
    const nextList = existing
      ? presets.filter((p) => p.name !== name || p.id === existing.id).map((p) => (p.id === existing.id ? entry : p))
      : [...presets.filter((p) => p.name !== name), entry];
    setPresetBusy(true);
    try {
      const res = await api.put<unknown>(`${pBase}/import-presets`, { presets: nextList });
      const normalized = normalizePresets(res);
      setPresets(normalized.length || nextList.length ? normalized : nextList);
      setSelectedPresetId(entry.id);
      setPresetName('');
      toast.success(`列映射预设「${name}」已保存`);
    } catch (err) {
      toast.error(`保存预设失败：${formatError(err)}`);
    } finally {
      setPresetBusy(false);
    }
  };

  const normalizedMapping = () => {
    const out: Record<string, number> = {};
    for (const field of IMPORT_TARGET_FIELDS) {
      const v = mapping[field.key];
      out[field.key] = typeof v === 'number' && v >= 0 ? v : -1;
    }
    return out;
  };

  const handleTableCommit = async () => {
    if (preview?.kind !== 'table' || !currentFile || committing) return;
    const m = normalizedMapping();
    if (m.title < 0) return;
    setCommitting(true);
    setCommitError('');
    try {
      const fd = new FormData();
      fd.append('file', currentFile);
      fd.append('kind', 'table');
      if (activeSheet) fd.append('sheet', activeSheet);
      if (delimiter) fd.append('delimiter', delimiter);
      fd.append('mapping', JSON.stringify(m));
      fd.append('keepUnmappedColumns', keepUnmappedColumns ? 'true' : 'false');
      fd.append('attachLocalFiles', attachLocalFiles ? 'true' : 'false');
      fd.append('format', 'auto');
      const res = await api.upload<{
        created?: number;
        imported?: number;
        attachedFiles?: number;
        skipped?: number;
        errors?: Array<{ row: number; message: string }>;
        warnings?: string[];
      }>(`${pBase}/import/commit`, fd);
      setResult({
        kind: 'table',
        created: Number(res.created ?? res.imported ?? 0),
        attachedFiles: Number(res.attachedFiles ?? 0),
        skipped: Number(res.skipped ?? 0),
        errors: Array.isArray(res.errors) ? res.errors : [],
        warnings: Array.isArray(res.warnings) ? res.warnings.map(String) : [],
      });
    } catch (err) {
      setCommitError(formatError(err));
    } finally {
      setCommitting(false);
    }
  };

  const handleBiblioCommit = async () => {
    if (preview?.kind !== 'biblio' || committing) return;
    setCommitting(true);
    setCommitError('');
    try {
      let res: { imported?: number; created?: number; updated?: number; skipped?: number; warnings?: string[] };
      if (previewOrigin === 'text') {
        res = await api.post(`${pBase}/import/commit`, {
          kind: 'biblio',
          text: currentText,
          format: preview.format,
        });
      } else {
        if (!currentFile) throw new Error('当前会话已失效，请重新选择书目文件');
        const fd = new FormData();
        fd.append('file', currentFile);
        fd.append('kind', 'biblio');
        fd.append('format', preview.format);
        res = await api.upload(`${pBase}/import/commit`, fd);
      }
      setResult({
        kind: 'biblio',
        imported: Number(res.imported ?? res.created ?? 0),
        updated: Number(res.updated ?? 0),
        skipped: Number(res.skipped ?? 0),
        warnings: Array.isArray(res.warnings) ? res.warnings.map(String) : [],
      });
    } catch (err) {
      setCommitError(formatError(err));
    } finally {
      setCommitting(false);
    }
  };

  const titleMapped = preview?.kind === 'table' && (mapping.title ?? -1) >= 0;

  let footer: ReactNode;
  if (result) {
    footer = (
      <>
        <button
          type="button"
          className="btn"
          onClick={() => {
            onImported();
            resetWizard(null);
          }}
        >
          <RotateCcw size={14} /> 继续导入另一个文件
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            onImported();
            onClose();
          }}
        >
          <CheckCircle2 size={15} /> 完成并刷新材料库
        </button>
      </>
    );
  } else if (preview?.kind === 'table') {
    footer = (
      <>
        <button type="button" className="btn" onClick={handleClose} disabled={committing}>
          取消
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => fileInputRef.current?.click()}
          disabled={committing || previewLoading}
        >
          重新选择文件
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void handleTableCommit()}
          disabled={committing || previewLoading || !titleMapped}
          title={!titleMapped ? '请先指定哪一列是题名' : undefined}
        >
          {committing ? <Spinner size={15} /> : <Table2 size={15} />}
          {committing ? '正在导入…' : `确认导入 ${preview.totalRows} 行`}
        </button>
      </>
    );
  } else if (preview?.kind === 'biblio') {
    footer = (
      <>
        <button type="button" className="btn" onClick={handleClose} disabled={committing}>
          取消
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void handleBiblioCommit()}
          disabled={committing || previewLoading || preview.totalCount === 0}
        >
          {committing ? <Spinner size={15} /> : <FileUp size={15} />}
          {committing ? '正在导入…' : `确认导入这些书目（共 ${preview.totalCount} 条）`}
        </button>
      </>
    );
  } else {
    footer = (
      <>
        <button type="button" className="btn" onClick={handleClose} disabled={committing}>
          关闭
        </button>
        {previewError && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => fileInputRef.current?.click()}
            disabled={previewLoading}
          >
            <FileUp size={15} /> 重新选择文件
          </button>
        )}
      </>
    );
  }

  return (
    <Modal open={open} onClose={handleClose} title="批量表格 / 书目导入向导" width={980} footer={footer}>
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,.tsv,.xlsx,.xls,.json,.bib,.ris,.txt"
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) {
            setSourceTab('file');
            resetWizard(file);
          }
        }}
      />

      <div className="imp-wizard stack-lg">
        {!result && (
          <div className="tabs imp-source-tabs" style={{ marginBottom: 12 }}>
            <button
              type="button"
              className={`tab ${sourceTab === 'file' ? 'active' : ''}`}
              onClick={() => setSourceTab('file')}
              disabled={committing}
            >
              上传表格或书目文件
            </button>
            <button
              type="button"
              className={`tab ${sourceTab === 'text' ? 'active' : ''}`}
              onClick={() => setSourceTab('text')}
              disabled={committing}
            >
              粘贴书目文本（RIS / BibTeX / CSL JSON）
            </button>
          </div>
        )}

        {!result && sourceTab === 'file' && (
          <div className="stack">
            <div className="imp-drop-pick" onClick={() => fileInputRef.current?.click()}>
              <div className="row-gap" style={{ justifyContent: 'center', marginBottom: 4 }}>
                <FileSpreadsheet size={20} color="#a33f30" />
                <strong>{currentFile ? currentFile.name : '点击选择 Excel / CSV / TSV / RIS / BibTeX / CSL JSON 文件'}</strong>
              </div>
              <div className="small muted">
                {currentFile
                  ? `${(currentFile.size / 1024).toFixed(1)} KB · 点击可更换文件`
                  : '支持 .csv .tsv .xlsx .xls .json .bib .ris .txt，选后自动识别预览'}
              </div>
            </div>
          </div>
        )}

        {!result && sourceTab === 'text' && (
          <div className="stack">
            <textarea
              className="textarea"
              rows={8}
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder={'粘贴 RIS / BibTeX / CSL JSON 文本，例如：\n@book{qian1930,\n  title = {国史大纲},\n  author = {钱穆},\n  year = {1930}\n}'}
              disabled={committing}
            />
            <div className="row-gap">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void runTextPreview()}
                disabled={previewLoading || !textInput.trim() || committing}
              >
                {previewLoading ? <Spinner size={15} /> : null}
                识别并预览
              </button>
              <span className="small muted">自动识别 RIS、BibTeX 或 CSL JSON 格式</span>
            </div>
          </div>
        )}

        {!result && previewLoading && (
          <div className="row-gap" style={{ padding: '10px 0' }}>
            <Spinner size={18} />
            <span className="small muted">正在读取并解析文件，请稍候……</span>
          </div>
        )}

        {!result && previewError && (
          <div className="imp-error-box">
            <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>文件预览失败</div>
              <div>{previewError}</div>
              <div className="row-gap" style={{ marginTop: 8 }}>
                <button type="button" className="btn btn-sm" onClick={() => fileInputRef.current?.click()}>
                  重新选择文件
                </button>
                {currentFile && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => void runFilePreview(currentFile, activeSheet || undefined, delimiter)}
                  >
                    重试预览当前文件
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {!result && preview?.kind === 'table' && (
          <>
            <div className="imp-stats-bar">
              <span className="badge badge-blue">文件：{preview.fileName || currentFile?.name}</span>
              {preview.sheets?.length > 1 ? (
                <label className="row-gap small">
                  <span className="muted">工作表</span>
                  <select
                    className="select"
                    style={{ width: 'auto', minWidth: 130 }}
                    value={activeSheet}
                    disabled={previewLoading || committing}
                    onChange={(e) => {
                      const nextSheet = e.target.value;
                      setActiveSheet(nextSheet);
                      if (currentFile) void runFilePreview(currentFile, nextSheet, delimiter, true);
                    }}
                  >
                    {preview.sheets.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </label>
              ) : activeSheet ? (
                <span className="small muted">工作表：{activeSheet}</span>
              ) : null}
              {preview.encoding && <span className="badge badge-muted">编码 {preview.encoding}</span>}
              {delimiter && <span className="badge badge-muted">{formatDelimiter(delimiter)}</span>}
              <span className="small">共 <strong>{preview.totalRows}</strong> 行数据 · {preview.headers.length} 列</span>
            </div>

            {preview.note && <div className="imp-warn-box">{preview.note}</div>}

            {commitError && (
              <div className="imp-error-box">
                <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>{commitError}</div>
              </div>
            )}

            <div>
              <div className="small muted" style={{ marginBottom: 6 }}>
                将左侧书目字段对应到表格中的列；带 <span className="imp-mapping-required">*</span> 的题名为必填映射。
              </div>
              <div className="imp-mapping-box">
                <div className="imp-mapping-grid">
                  {IMPORT_TARGET_FIELDS.map((field) => (
                    <div key={field.key} style={{ display: 'contents' }}>
                      <div className="imp-mapping-row-label">
                        {field.label}
                        {field.required && <span className="imp-mapping-required">*</span>}
                      </div>
                      <select
                        className="select"
                        value={mapping[field.key] ?? -1}
                        disabled={committing}
                        onChange={(e) => {
                          const idx = Number(e.target.value);
                          setMapping((prev) => ({ ...prev, [field.key]: idx }));
                        }}
                      >
                        <option value={-1}>不映射（-1）</option>
                        {preview.headers.map((h, i) => (
                          <option key={`${field.key}-${i}`} value={i}>
                            {h}（第{i + 1}列）
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>
              {!titleMapped && (
                <div className="small" style={{ color: 'var(--red, #983b30)', marginTop: 8, fontWeight: 600 }}>
                  请先指定哪一列是题名
                </div>
              )}
            </div>

            <div>
              <button type="button" className="imp-preview-toggle" onClick={() => setShowSample((v) => !v)}>
                {showSample ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                数据预览（前 {Math.min(10, preview.sampleRows?.length || 0)} 行）
              </button>
              {showSample && (
                <div className="imp-preview-wrap">
                  <table className="imp-preview-table">
                    <thead>
                      <tr>
                        {preview.headers.map((h, i) => (
                          <th key={i} title={h}>
                            {h || `第${i + 1}列`}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {(preview.sampleRows || []).slice(0, 10).map((row, rIdx) => (
                        <tr key={rIdx}>
                          {preview.headers.map((_, cIdx) => {
                            const cell = row?.[cIdx] ?? '';
                            return (
                              <td key={cIdx} title={String(cell)}>
                                {truncate80(cell)}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="imp-options-box">
              <label>
                <input
                  type="checkbox"
                  checked={keepUnmappedColumns}
                  onChange={(e) => setKeepUnmappedColumns(e.target.checked)}
                  disabled={committing}
                />
                <span>未映射的列合并写入史料备注，不丢列信息</span>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={attachLocalFiles}
                  onChange={(e) => setAttachLocalFiles(e.target.checked)}
                  disabled={committing}
                />
                <span>若映射了‘原件文件路径’列，尝试把本机存在的文件复制入库（只读复制，不改原文件）</span>
              </label>
            </div>

            <div className="imp-preset-row">
              <select
                className="select"
                style={{ width: 220, minWidth: 160 }}
                value={selectedPresetId}
                onChange={(e) => applyPreset(e.target.value)}
                disabled={committing || presetBusy}
              >
                <option value="">不使用预设</option>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <input
                className="input"
                style={{ width: 180, flex: '0 1 180px' }}
                placeholder="预设名称"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                disabled={committing || presetBusy}
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void savePreset()}
                disabled={committing || presetBusy}
              >
                {presetBusy ? <Spinner size={13} /> : <Save size={13} />} 保存为预设
              </button>
              <span className="small muted">按表头名记忆映射，换同结构表格也能套用</span>
            </div>
          </>
        )}

        {!result && preview?.kind === 'biblio' && (
          <>
            <div className="imp-stats-bar">
              <span className="badge badge-blue">识别格式：{biblioFormatLabel(preview.format)}</span>
              <span className="small">
                解析总条数：<strong>{preview.totalCount}</strong> 条
              </span>
              {preview.fileName && <span className="small muted">来源：{preview.fileName}</span>}
            </div>

            {preview.warnings && preview.warnings.length > 0 && (
              <div className="imp-warn-box">
                {preview.warnings.slice(0, 5).map((w, i) => (
                  <div key={i}>· {w}</div>
                ))}
              </div>
            )}

            {commitError && (
              <div className="imp-error-box">
                <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>{commitError}</div>
              </div>
            )}

            {preview.sampleEntries?.length > 0 && (
              <div className="imp-preview-wrap">
                <table className="imp-preview-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>题名</th>
                      <th>作者</th>
                      <th>文类</th>
                      <th>出版年</th>
                      <th>出版社 / 刊名</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.sampleEntries.slice(0, 20).map((entry, i) => {
                      const publisherLine = [entry.publisher, entry.editionTitle].filter(Boolean).join(' / ');
                      return (
                        <tr key={i}>
                          <td>{i + 1}</td>
                          <td title={entry.title || ''}>{truncate80(entry.title)}</td>
                          <td title={entry.author || ''}>{truncate80(entry.author)}</td>
                          <td>{truncate80(entry.genre)}</td>
                          <td>{truncate80(entry.publishYear)}</td>
                          <td title={publisherLine}>{truncate80(publisherLine)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {result && (
          <div className="imp-result-card">
            <div className="row-gap">
              <CheckCircle2 size={22} color="#3d7054" />
              <strong style={{ fontSize: 16 }}>批量导入已完成</strong>
            </div>
            <div className="imp-result-stats">
              {result.kind === 'table' ? (
                <>
                  <div className="imp-result-stat">
                    <strong>{result.created}</strong>
                    <span className="small muted">新建材料</span>
                  </div>
                  <div className="imp-result-stat">
                    <strong>{result.attachedFiles}</strong>
                    <span className="small muted">关联附件</span>
                  </div>
                  <div className="imp-result-stat">
                    <strong>{result.skipped}</strong>
                    <span className="small muted">跳过</span>
                  </div>
                </>
              ) : (
                <>
                  <div className="imp-result-stat">
                    <strong>{result.imported}</strong>
                    <span className="small muted">导入书目</span>
                  </div>
                  <div className="imp-result-stat">
                    <strong>{result.updated}</strong>
                    <span className="small muted">更新已有</span>
                  </div>
                  <div className="imp-result-stat">
                    <strong>{result.skipped}</strong>
                    <span className="small muted">跳过</span>
                  </div>
                </>
              )}
            </div>

            {result.kind === 'table' && result.errors.length > 0 && (
              <div className="imp-warn-box" style={{ marginTop: 10 }}>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>
                  部分行未导入（共 {result.errors.length} 条错误，前 10 条）：
                </div>
                {result.errors.slice(0, 10).map((e, i) => (
                  <div key={i}>
                    第 {e.row} 行：{e.message}
                  </div>
                ))}
              </div>
            )}

            {result.warnings.length > 0 && (
              <div className="imp-warn-box" style={{ marginTop: 10 }}>
                {result.warnings.slice(0, 5).map((w, i) => (
                  <div key={i}>提示：{w}</div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
