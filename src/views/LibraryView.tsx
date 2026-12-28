import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  FileSpreadsheet,
  FileText,
  FileUp,
  Hash,
  LayoutGrid,
  List,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, formatError } from '../api';
import { IconLibrary } from '../components/BrandIcons';
import { classifyImportFile, type ImportFileCategory, type QueueImportAction } from '../shared/import-kinds';
import type { SourceRecord } from '../shared/types';
import {
  ConfirmDialog,
  EmptyState,
  Field,
  Modal,
  Spinner,
  Tag,
  parseTags,
  useToast,
} from '../components/common';
import { AttachOriginalButton } from '../components/import/AttachOriginalButton';
import { BulkImportWizard } from '../components/import/BulkImportWizard';
import '../import.css';

export interface LibraryViewProps {
  projectId: string;
  onOpenItem: (itemId: string, anchorId?: string) => void;
  onCountsChanged?: () => void;
  createSignal?: number;
  importSignal?: number;
}

interface QueueItem {
  key: string;
  file: File;
  title: string;
  action: QueueImportAction;
  status: 'pending' | 'uploading' | 'done' | 'error';
  error?: string;
}

interface ManualForm {
  title: string;
  author: string;
  genre: string;
  editionTitle: string;
  publisher: string;
  publishYear: string;
  text: string;
  compositionDateRaw: string;
  eventDateRaw: string;
  archiveNo: string;
  sourceNote: string;
  tags: string;
}

interface ImportNotice {
  text: string;
  warnings: string[];
}

const EMPTY_MANUAL: ManualForm = {
  title: '',
  author: '',
  genre: '',
  editionTitle: '',
  publisher: '',
  publishYear: '',
  text: '',
  compositionDateRaw: '',
  eventDateRaw: '',
  archiveNo: '',
  sourceNote: '',
  tags: '',
};

const GENRE_SUGGESTIONS = ['正史', '实录', '奏议', '方志', '档案', '文集', '笔记', '碑刻', '书信', '报刊', '口述', '图谱'];

function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, '');
}

function formatBytes(size: number): string {
  if (!size) return '0 KB';
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function fileKind(s: SourceRecord): string {
  if (s.fileName) {
    const ext = s.fileName.split('.').pop();
    if (ext) return ext.toUpperCase();
  }
  if (s.mimeType.includes('pdf')) return 'PDF';
  if (s.mimeType.startsWith('image/')) return '图像';
  if (s.hasText) return 'TXT';
  return '文本';
}

function isImageSource(s: SourceRecord): boolean {
  return s.mimeType.startsWith('image/') || fileKind(s) === '图像';
}

function actionOptionsFor(category: ImportFileCategory): Array<{ value: QueueImportAction; label: string }> {
  if (category === 'zip') {
    return [
      { value: 'zip-batch', label: '拆包逐个导入内部文件' },
      { value: 'source', label: '整包作为单个文件存档' },
      { value: 'attachment', label: '只作原件附件存档（不抽文本）' },
    ];
  }
  if (category === 'table') {
    return [
      { value: 'table-preview', label: '按行批量导入（列映射向导）' },
      { value: 'source', label: '作为整份文本材料导入' },
      { value: 'attachment', label: '只作原件附件存档' },
    ];
  }
  if (category === 'biblio') {
    return [
      { value: 'biblio-preview', label: '批量解析为书目材料' },
      { value: 'source', label: '作为文本文件导入' },
      { value: 'attachment', label: '只作原件附件存档' },
    ];
  }
  return [
    { value: 'source', label: '作为材料导入（自动抽取）' },
    { value: 'attachment', label: '只作原件附件存档' },
  ];
}

function isWizardAction(action: QueueImportAction): boolean {
  return action === 'table-preview' || action === 'biblio-preview';
}

function collectWarnings(...candidates: unknown[]): string[] {
  const out: string[] = [];
  for (const c of candidates) {
    if (Array.isArray(c)) {
      for (const item of c) {
        if (typeof item === 'string' && item.trim() && !out.includes(item.trim())) out.push(item.trim());
      }
    } else if (typeof c === 'string' && c.trim() && !out.includes(c.trim())) {
      out.push(c.trim());
    }
  }
  return out;
}

function SourceEncodingAndNotes({ source }: { source: SourceRecord }) {
  const warnings = Array.isArray(source.meta?.warnings)
    ? (source.meta.warnings as unknown[]).map(String).filter(Boolean)
    : [];
  const encoding = typeof source.meta?.encoding === 'string' && source.meta.encoding ? source.meta.encoding : '';
  if (!warnings.length && !encoding) return null;
  const title = warnings.length ? warnings.join('\n') : encoding ? `识别编码：${encoding}` : undefined;
  const label = [encoding ? `编码 ${encoding}` : '', warnings.length ? `解析备注 ${warnings.length} 条` : '']
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="imp-meta-line" title={title}>
      {label}
    </div>
  );
}

export default function LibraryView({
  projectId,
  onOpenItem,
  onCountsChanged,
  createSignal,
  importSignal,
}: LibraryViewProps) {
  const toast = useToast();
  const [sources, setSources] = useState<SourceRecord[]>([]);
  const [genres, setGenres] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [genre, setGenre] = useState('');
  const [tag, setTag] = useState('');
  const [debouncedTag, setDebouncedTag] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() =>
    localStorage.getItem('hw.library.viewMode') === 'list' ? 'list' : 'grid',
  );
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [sharedMeta, setSharedMeta] = useState({
    author: '',
    genre: '',
    editionTitle: '',
    publisher: '',
    publishYear: '',
    tags: '',
  });
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState({ done: 0, total: 0 });
  const [importNotice, setImportNotice] = useState<ImportNotice | null>(null);

  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardFile, setWizardFile] = useState<File | null>(null);
  const [wizardQueueKey, setWizardQueueKey] = useState<string | null>(null);

  const [manualOpen, setManualOpen] = useState(false);
  const [manual, setManual] = useState<ManualForm>(EMPTY_MANUAL);
  const [manualSaving, setManualSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<SourceRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query), 280);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedTag(tag), 300);
    return () => window.clearTimeout(t);
  }, [tag]);

  useEffect(() => {
    localStorage.setItem('hw.library.viewMode', viewMode);
  }, [viewMode]);

  const loadAllGenres = useCallback(async () => {
    try {
      const all = await api.get<SourceRecord[]>(`/api/projects/${projectId}/sources`);
      if (Array.isArray(all)) {
        setGenres((prev) => [...new Set([...prev, ...all.map((s) => s.genre).filter(Boolean)])].sort());
      }
    } catch {
      // Genre options are also merged from filtered results.
    }
  }, [projectId]);

  useEffect(() => {
    setGenre('');
    setQuery('');
    setTag('');
    setGenres([]);
    setQueue([]);
    setWizardOpen(false);
    void loadAllGenres();
  }, [projectId, loadAllGenres]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    api
      .get<SourceRecord[]>(
        `/api/projects/${projectId}/sources${api.qs({ query: debouncedQuery, genre, tag: debouncedTag })}`,
      )
      .then((list) => {
        if (cancelled) return;
        const arr = Array.isArray(list) ? list : [];
        setSources(arr);
        setGenres((prev) => [...new Set([...prev, ...arr.map((s) => s.genre).filter(Boolean)])].sort());
      })
      .catch((err) => {
        if (!cancelled) setLoadError(formatError(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, debouncedQuery, genre, debouncedTag, reloadTick]);

  useEffect(() => {
    if (createSignal) setManualOpen(true);
  }, [createSignal]);

  useEffect(() => {
    if (importSignal) fileInputRef.current?.click();
  }, [importSignal]);

  const appendFiles = useCallback((files: FileList | File[]) => {
    const incoming = Array.from(files);
    if (!incoming.length) return;
    setQueue((prev) => {
      const existing = new Set(prev.map((q) => `${q.file.name}:${q.file.size}:${q.file.lastModified}`));
      const additions: QueueItem[] = [];
      for (const f of incoming) {
        const sig = `${f.name}:${f.size}:${f.lastModified}`;
        if (existing.has(sig)) continue;
        existing.add(sig);
        additions.push({
          key: `${sig}:${Math.random().toString(36).slice(2, 7)}`,
          file: f,
          title: baseName(f.name),
          action: classifyImportFile(f.name, f.type).defaultAction,
          status: 'pending',
        });
      }
      return [...prev, ...additions];
    });
  }, []);

  const refreshLibrary = useCallback(() => {
    setReloadTick((t) => t + 1);
    void loadAllGenres();
    onCountsChanged?.();
  }, [loadAllGenres, onCountsChanged]);

  const openWizardForQueueItem = (item: QueueItem) => {
    setWizardQueueKey(item.key);
    setWizardFile(item.file);
    setWizardOpen(true);
  };

  const openBlankWizard = () => {
    setWizardQueueKey(null);
    setWizardFile(null);
    setWizardOpen(true);
  };

  const handleWizardImported = useCallback(() => {
    setQueue((prev) => prev.filter((q) => q.key !== wizardQueueKey && (wizardFile ? q.file !== wizardFile : true)));
    setImportNotice(null);
    refreshLibrary();
  }, [refreshLibrary, wizardQueueKey, wizardFile]);

  const handleUploadQueue = async () => {
    const pending = queue.filter((q) => q.status !== 'done' && !isWizardAction(q.action));
    const skippedWizardCount = queue.filter((q) => q.status !== 'done' && isWizardAction(q.action)).length;
    if ((!pending.length && !skippedWizardCount) || uploading) return;

    if (!pending.length && skippedWizardCount > 0) {
      const msg = `有 ${skippedWizardCount} 个表格/书目文件请在向导中确认后导入（点击右侧“配置并导入”）`;
      setImportNotice({ text: msg, warnings: [] });
      toast.info(msg);
      return;
    }

    setUploading(true);
    setUploadProgress({ done: 0, total: pending.length });
    const succeeded = new Set<string>();
    const failedMessages: string[] = [];
    const allWarnings: string[] = [];
    let zipImportedTotal = 0;

    for (let i = 0; i < pending.length; i += 1) {
      const item = pending[i];
      setQueue((prev) => prev.map((q) => (q.key === item.key ? { ...q, status: 'uploading', error: undefined } : q)));
      try {
        const fd = new FormData();
        fd.append('file', item.file);
        const metaFields: Record<string, string> = {
          author: sharedMeta.author,
          genre: sharedMeta.genre,
          editionTitle: sharedMeta.editionTitle,
          publisher: sharedMeta.publisher,
          publishYear: sharedMeta.publishYear,
          tags: sharedMeta.tags,
        };
        for (const [k, v] of Object.entries(metaFields)) {
          if (v.trim()) fd.append(k, v.trim());
        }

        if (item.action === 'zip-batch') {
          const res = await api.upload<{
            imported?: number;
            warnings?: string[];
            items?: Array<{ meta?: Record<string, unknown> }>;
          }>(`/api/projects/${projectId}/sources/import-zip`, fd);
          zipImportedTotal += Number(res.imported ?? 0);
          allWarnings.push(...collectWarnings(res.warnings));
          for (const entry of res.items || []) {
            allWarnings.push(...collectWarnings(entry?.meta?.warnings));
          }
        } else {
          if (item.action === 'source' && item.title.trim()) {
            fd.append('title', item.title.trim());
          }
          if (item.action === 'attachment') {
            fd.append('parseMode', 'attachment');
          }
          const res = await api.upload<SourceRecord & { warnings?: string[] }>(
            `/api/projects/${projectId}/sources/upload`,
            fd,
          );
          allWarnings.push(...collectWarnings(res.warnings, res.meta?.warnings));
        }

        succeeded.add(item.key);
        setQueue((prev) => prev.map((q) => (q.key === item.key ? { ...q, status: 'done' } : q)));
      } catch (err) {
        const msg = formatError(err);
        failedMessages.push(`${item.file.name}：${msg}`);
        setQueue((prev) => prev.map((q) => (q.key === item.key ? { ...q, status: 'error', error: msg } : q)));
      }
      setUploadProgress({ done: i + 1, total: pending.length });
    }

    if (succeeded.size) {
      setQueue((prev) => prev.filter((q) => !succeeded.has(q.key)));
      refreshLibrary();
    }

    const tips = allWarnings.slice(0, 2);
    if (succeeded.size > 0) {
      const parts: string[] = [];
      parts.push(zipImportedTotal > 0 ? `拆包导入内部文件 ${zipImportedTotal} 个（队列处理 ${succeeded.size} 项）` : `已导入 ${succeeded.size} 个文件`);
      if (skippedWizardCount > 0) {
        parts.push(`另有 ${skippedWizardCount} 个表格/书目文件请在向导中确认后导入`);
      }
      if (failedMessages.length > 0) {
        parts.push(`失败 ${failedMessages.length} 个：${failedMessages[0]}`);
      }
      setImportNotice({ text: parts.join('；'), warnings: tips });
      if (failedMessages.length) toast.error(`部分文件导入失败（成功 ${succeeded.size}，失败 ${failedMessages.length}）`);
      else toast.success('队列文件已导入材料库');
    } else if (failedMessages.length) {
      setImportNotice({ text: failedMessages[0], warnings: [] });
      toast.error(`导入失败：${failedMessages[0]}`);
    }

    setUploading(false);
  };

  const submitManual = async () => {
    if (!manual.title.trim()) {
      toast.error('请填写材料题名');
      return;
    }
    setManualSaving(true);
    try {
      await api.post(`/api/projects/${projectId}/sources`, {
        title: manual.title.trim(),
        author: manual.author.trim(),
        genre: manual.genre.trim(),
        editionTitle: manual.editionTitle.trim(),
        publisher: manual.publisher.trim(),
        publishYear: manual.publishYear.trim(),
        ...(manual.text.trim() ? { text: manual.text } : {}),
        compositionDateRaw: manual.compositionDateRaw.trim(),
        eventDateRaw: manual.eventDateRaw.trim(),
        archiveNo: manual.archiveNo.trim(),
        sourceNote: manual.sourceNote.trim(),
        tags: parseTags(manual.tags),
      });
      toast.success(`材料《${manual.title.trim()}》已录入`);
      setManualOpen(false);
      setManual(EMPTY_MANUAL);
      refreshLibrary();
    } catch (err) {
      toast.error(`录入失败：${formatError(err)}`);
    } finally {
      setManualSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.del(`/api/projects/${projectId}/sources/${deleteTarget.id}`);
      setSources((prev) => prev.filter((s) => s.id !== deleteTarget.id));
      toast.success(`已移除《${deleteTarget.title}》`);
      setDeleteTarget(null);
      onCountsChanged?.();
    } catch (err) {
      toast.error(`删除失败：${formatError(err)}`);
    } finally {
      setDeleting(false);
    }
  };

  const hasFilter = Boolean(debouncedQuery || genre || debouncedTag);
  const clearFilters = () => {
    setQuery('');
    setGenre('');
    setTag('');
  };

  const genreOptions = useMemo(() => [...new Set([...GENRE_SUGGESTIONS, ...genres])], [genres]);

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>
            <IconLibrary size={27} /> <span>材料库</span>
          </h1>
          <div className="page-header-sub">
            汇集版本、原文文件与书目信息。支持任意格式原件入库、ZIP 拆包与表格/书目批量映射导入。
          </div>
        </div>
        <div className="page-header-actions">
          <button type="button" className="btn" onClick={openBlankWizard}>
            <FileSpreadsheet size={15} /> 批量表格 / 书目导入
          </button>
          <button type="button" className="btn" onClick={() => fileInputRef.current?.click()}>
            <FileUp size={15} /> 选择文件
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setManualOpen(true)}>
            <Plus size={16} /> 录入材料卡
          </button>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files) appendFiles(e.target.files);
          e.target.value = '';
        }}
      />

      <div
        className={`dropzone ${dragging ? 'dragging' : ''}`}
        onClick={() => fileInputRef.current?.click()}
        onDragEnter={(e) => {
          e.preventDefault();
          dragDepth.current += 1;
          setDragging(true);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={(e) => {
          e.preventDefault();
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          if (e.dataTransfer.files?.length) appendFiles(e.dataTransfer.files);
        }}
      >
        <div className="dropzone-icon">
          <Upload size={20} />
        </div>
        <div className="dropzone-title">
          {dragging ? '松开鼠标，加入待导入队列' : '拖放任何文献或目录文件到这里，或点击选择文件'}
        </div>
        <div className="muted small">
          支持 PDF、扫描图、Word/WPS/ODT/RTF、EPUB、TXT/CSV/HTML/XML（自动识别 GBK 编码）、ZIP 材料包、Excel
          表格、BibTeX/RIS；未识别格式也会作为原件保存，绝不直接丢弃
        </div>
      </div>

      {importNotice && (
        <div className="imp-summary-banner">
          <div>{importNotice.text}</div>
          {importNotice.warnings.map((w, i) => (
            <div key={i} style={{ color: '#7c5a24' }}>
              提示：{w}
            </div>
          ))}
          <button
            type="button"
            className="icon-btn imp-summary-close"
            onClick={() => setImportNotice(null)}
            aria-label="关闭导入结果提示"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {queue.length > 0 && (
        <div className="queue-panel">
          <div className="row-gap" style={{ justifyContent: 'space-between' }}>
            <div>
              <div className="section-title" style={{ marginBottom: 2 }}>
                待导入队列 · {queue.length} 个文件
              </div>
              <div className="small muted">
                下方共享元数据会应用到本次队列；表格、书目与 ZIP 包可在右侧选择各自导入方式。
              </div>
            </div>
            <div className="row-gap">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setQueue([])} disabled={uploading}>
                清空队列
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleUploadQueue()}
                disabled={uploading}
              >
                {uploading ? <Spinner size={15} /> : <Upload size={15} />}
                {uploading
                  ? `正在导入 ${uploadProgress.done}/${uploadProgress.total}`
                  : `导入队列 (${queue.filter((q) => q.status !== 'done').length})`}
              </button>
            </div>
          </div>
          <div className="form-grid-3" style={{ marginTop: 12 }}>
            <input
              className="input"
              placeholder="统一作者 / 编者"
              value={sharedMeta.author}
              onChange={(e) => setSharedMeta({ ...sharedMeta, author: e.target.value })}
            />
            <input
              className="input"
              list="library-genre-options"
              placeholder="文类，如：方志、奏议、档案"
              value={sharedMeta.genre}
              onChange={(e) => setSharedMeta({ ...sharedMeta, genre: e.target.value })}
            />
            <input
              className="input"
              placeholder="版本 / 底本说明"
              value={sharedMeta.editionTitle}
              onChange={(e) => setSharedMeta({ ...sharedMeta, editionTitle: e.target.value })}
            />
            <input
              className="input"
              placeholder="出版社 / 出版机构"
              value={sharedMeta.publisher}
              onChange={(e) => setSharedMeta({ ...sharedMeta, publisher: e.target.value })}
            />
            <input
              className="input"
              placeholder="出版年（可填年代原文）"
              value={sharedMeta.publishYear}
              onChange={(e) => setSharedMeta({ ...sharedMeta, publishYear: e.target.value })}
            />
            <input
              className="input"
              placeholder="统一标签（逗号分隔）"
              value={sharedMeta.tags}
              onChange={(e) => setSharedMeta({ ...sharedMeta, tags: e.target.value })}
            />
          </div>
          <datalist id="library-genre-options">
            {genreOptions.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
          <div className="queue-list" style={{ maxHeight: 420 }}>
            {queue.map((q) => {
              const kind = classifyImportFile(q.file.name, q.file.type);
              const wizardItem = isWizardAction(q.action);
              return (
                <div key={q.key} className="imp-queue-item">
                  <div className="imp-queue-top">
                    <FileText size={15} className="muted" style={{ flexShrink: 0 }} />
                    <div className="imp-queue-file">
                      <div className="imp-queue-name" title={q.file.name}>
                        {q.file.name}
                      </div>
                      <div className="imp-queue-hint">{kind.hint}</div>
                    </div>
                    <span className="badge badge-muted">{kind.badge}</span>
                    <span className="small muted" style={{ flexShrink: 0 }}>
                      {formatBytes(q.file.size)}
                    </span>
                    {q.status === 'uploading' && <Spinner size={14} />}
                    {q.status === 'done' && <span className="badge badge-green">已导入</span>}
                    {q.status === 'error' && (
                      <span className="badge badge-red" title={q.error}>
                        失败
                      </span>
                    )}
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 28, height: 28 }}
                      disabled={uploading}
                      onClick={() => setQueue((prev) => prev.filter((x) => x.key !== q.key))}
                      aria-label="移出队列"
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <div className="imp-queue-action-row">
                    <SlidersHorizontal size={13} className="muted" />
                    <select
                      className="select"
                      value={q.action}
                      disabled={uploading}
                      onChange={(e) =>
                        setQueue((prev) =>
                          prev.map((x) =>
                            x.key === q.key ? { ...x, action: e.target.value as QueueImportAction } : x,
                          ),
                        )
                      }
                    >
                      {actionOptionsFor(kind.category).map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    {q.action === 'source' && (
                      <input
                        className="imp-queue-title-input"
                        value={q.title}
                        onChange={(e) =>
                          setQueue((prev) =>
                            prev.map((x) => (x.key === q.key ? { ...x, title: e.target.value } : x)),
                          )
                        }
                        disabled={uploading || q.status === 'done'}
                        placeholder="材料题名（默认取文件名）"
                        title="材料题名（默认取文件名）"
                      />
                    )}
                    {wizardItem && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={uploading}
                        onClick={() => openWizardForQueueItem(q)}
                      >
                        <TableIcon /> 配置并导入
                      </button>
                    )}
                    {q.status === 'error' && q.error && (
                      <span className="small" style={{ color: 'var(--red)', flexBasis: '100%' }}>
                        {q.error}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="toolbar">
        <div className="search-input-wrap">
          <Search size={15} />
          <input
            className={`input ${query ? 'has-clear' : ''}`}
            placeholder="检索题名、作者、索书号、正文……"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" className="icon-btn search-input-clear" onClick={() => setQuery('')} aria-label="清除">
              <X size={13} />
            </button>
          )}
        </div>
        <select className="select" value={genre} onChange={(e) => setGenre(e.target.value)}>
          <option value="">全部文类</option>
          {genres.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>
        <input
          className="input"
          style={{ width: 160, minWidth: 120 }}
          placeholder="按标签筛选"
          value={tag}
          onChange={(e) => setTag(e.target.value)}
        />
        {hasFilter && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>
            清除筛选
          </button>
        )}
        <div className="toolbar-spacer" />
        <span className="small muted">当前显示 {sources.length} 份</span>
        <div className="row-gap" style={{ border: '1px solid var(--border)', borderRadius: 7, padding: 2, background: 'var(--panel)' }}>
          <button
            type="button"
            className={`icon-btn ${viewMode === 'grid' ? 'btn-ghost' : ''}`}
            style={{ width: 29, height: 27, background: viewMode === 'grid' ? 'var(--paper-deep)' : undefined }}
            onClick={() => setViewMode('grid')}
            title="卡片网格"
            aria-label="卡片网格"
          >
            <LayoutGrid size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 29, height: 27, background: viewMode === 'list' ? 'var(--paper-deep)' : undefined }}
            onClick={() => setViewMode('list')}
            title="紧凑列表"
            aria-label="紧凑列表"
          >
            <List size={16} />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="empty-state">
          <Spinner size={24} />
          <div className="empty-state-desc">正在整理材料目录……</div>
        </div>
      ) : loadError ? (
        <EmptyState
          icon={<IconLibrary size={36} />}
          title="材料目录暂时无法读取"
          description={loadError}
          action={
            <button type="button" className="btn" onClick={() => setReloadTick((t) => t + 1)}>
              重试
            </button>
          }
        />
      ) : sources.length === 0 ? (
        <EmptyState
          icon={<IconLibrary size={38} />}
          title={hasFilter ? '没有符合筛选条件的材料' : '材料库还是空的'}
          description={
            hasFilter
              ? '尝试放宽文类、标签或关键词条件。'
              : '拖入任意格式原件、ZIP 材料包或书目文件，也可以先建只有题录的材料卡稍后再补原件。'
          }
          action={
            hasFilter ? (
              <button type="button" className="btn" onClick={clearFilters}>
                清除筛选
              </button>
            ) : (
              <div className="row-gap">
                <button type="button" className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
                  <Upload size={15} /> 导入文献原件
                </button>
                <button type="button" className="btn" onClick={() => setManualOpen(true)}>
                  <Plus size={15} /> 录入材料卡
                </button>
              </div>
            )
          }
        />
      ) : viewMode === 'grid' ? (
        <div className="source-grid">
          {sources.map((s) => {
            const editionLine = [s.editionTitle, s.publisher, s.publishYear].filter(Boolean).join(' · ');
            const hasOriginal = Boolean(s.relativePath);
            return (
              <article key={s.id} className="card source-card">
                <div className="source-card-top">
                  <div style={{ minWidth: 0 }}>
                    <div className="source-card-title" onClick={() => onOpenItem(s.id)} title="进入精读">
                      {s.title}
                    </div>
                    <div className="source-author">{s.author || '作者未详'}</div>
                  </div>
                  <span className="badge badge-blue">{s.genre || '未分文类'}</span>
                </div>
                <div className="source-edition">{editionLine || s.label || '版本信息待补'}</div>
                <div className="source-file-meta">
                  {hasOriginal && <span>{fileKind(s)}</span>}
                  {s.pageCount > 0 && <span>{s.pageCount} 页</span>}
                  {hasOriginal && s.sha256 && (
                    <span className="hash-code" title={`SHA-256: ${s.sha256}`}>
                      <Hash size={10} style={{ verticalAlign: '-1px' }} />
                      {s.sha256.slice(0, 10)}
                    </span>
                  )}
                  <span>摘录 {s.excerptCount ?? 0}</span>
                  {s.archiveNo && <span>索书号 {s.archiveNo}</span>}
                </div>
                {!hasOriginal && (
                  <div className="imp-card-badges">
                    <span className="badge badge-amber">仅书目 · 待补原件</span>
                  </div>
                )}
                {hasOriginal && !s.hasText && !isImageSource(s) && (
                  <div className="imp-meta-line">原件已存档（未抽取正文）</div>
                )}
                <SourceEncodingAndNotes source={s} />
                {s.tags?.length > 0 && (
                  <div className="chip-row">
                    {s.tags.slice(0, 6).map((t) => (
                      <Tag key={t} tone="default">
                        {t}
                      </Tag>
                    ))}
                    {s.tags.length > 6 && <span className="small muted">+{s.tags.length - 6}</span>}
                  </div>
                )}
                <div className="source-card-footer">
                  <div className="row-gap">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => onOpenItem(s.id)}
                      title={!hasOriginal ? '当前仅书目无原件' : undefined}
                    >
                      <BookOpen size={14} /> 进入精读
                    </button>
                    {!hasOriginal && (
                      <AttachOriginalButton projectId={projectId} source={s} onDone={refreshLibrary} />
                    )}
                  </div>
                  <button
                    type="button"
                    className="icon-btn icon-btn-danger"
                    onClick={() => setDeleteTarget(s)}
                    title="删除材料"
                    aria-label="删除材料"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>题名 / 作者</th>
                <th>文类</th>
                <th>版本信息</th>
                <th>载体</th>
                <th>摘录</th>
                <th>标签</th>
                <th style={{ textAlign: 'right' }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {sources.map((s) => {
                const hasOriginal = Boolean(s.relativePath);
                return (
                  <tr key={s.id}>
                    <td style={{ maxWidth: 300 }}>
                      <button type="button" className="excerpt-source-link" onClick={() => onOpenItem(s.id)}>
                        {s.title}
                      </button>
                      <div className="small muted">{s.author || '作者未详'}</div>
                    </td>
                    <td>
                      <span className="badge badge-blue">{s.genre || '未分文类'}</span>
                    </td>
                    <td className="small">{[s.editionTitle, s.publisher, s.publishYear].filter(Boolean).join(' · ') || '—'}</td>
                    <td className="small muted" style={{ maxWidth: 210 }}>
                      <div>{hasOriginal ? `${fileKind(s)}${s.pageCount ? ` · ${s.pageCount} 页` : ''}` : '暂无文件'}</div>
                      {!hasOriginal && (
                        <div className="imp-card-badges">
                          <span className="badge badge-amber">仅书目 · 待补原件</span>
                        </div>
                      )}
                      {hasOriginal && !s.hasText && !isImageSource(s) && (
                        <div className="imp-meta-line">原件已存档（未抽取正文）</div>
                      )}
                      <SourceEncodingAndNotes source={s} />
                    </td>
                    <td>{s.excerptCount ?? 0}</td>
                    <td style={{ maxWidth: 200 }}>
                      <div className="chip-row">
                        {(s.tags || []).slice(0, 3).map((t) => (
                          <Tag key={t}>{t}</Tag>
                        ))}
                      </div>
                    </td>
                    <td>
                      <div className="row-gap" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => onOpenItem(s.id)}
                          title={!hasOriginal ? '当前仅书目无原件' : undefined}
                        >
                          精读
                        </button>
                        {!hasOriginal && (
                          <AttachOriginalButton projectId={projectId} source={s} onDone={refreshLibrary} />
                        )}
                        <button
                          type="button"
                          className="icon-btn icon-btn-danger"
                          style={{ width: 29, height: 29 }}
                          onClick={() => setDeleteTarget(s)}
                          aria-label="删除材料"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={manualOpen}
        onClose={() => !manualSaving && setManualOpen(false)}
        title="录入材料卡"
        width={780}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setManualOpen(false)} disabled={manualSaving}>
              取消
            </button>
            <button type="button" className="btn btn-primary" onClick={submitManual} disabled={manualSaving}>
              {manualSaving && <Spinner size={15} />} 保存材料卡
            </button>
          </>
        }
      >
        <div className="stack-lg">
          <div className="muted small">
            只填题名与版本信息即可先建书目卡；有正文可直接粘贴，没有原件可稍后用卡片上的‘补传原件’挂接。
          </div>
          <div className="form-grid">
            <Field label="材料题名" required>
              <input
                className="input"
                value={manual.title}
                onChange={(e) => setManual({ ...manual, title: e.target.value })}
                placeholder="如：《筹办夷务始末》卷十二"
              />
            </Field>
            <Field label="作者 / 责任者">
              <input
                className="input"
                value={manual.author}
                onChange={(e) => setManual({ ...manual, author: e.target.value })}
              />
            </Field>
            <Field label="文类">
              <input
                className="input"
                list="manual-genre-list"
                value={manual.genre}
                onChange={(e) => setManual({ ...manual, genre: e.target.value })}
                placeholder="方志 / 奏议 / 文集……"
              />
            </Field>
            <Field label="版本 / 底本题名">
              <input
                className="input"
                value={manual.editionTitle}
                onChange={(e) => setManual({ ...manual, editionTitle: e.target.value })}
                placeholder="如：民国二十六年铅印本"
              />
            </Field>
            <Field label="出版社 / 刊刻机构">
              <input
                className="input"
                value={manual.publisher}
                onChange={(e) => setManual({ ...manual, publisher: e.target.value })}
              />
            </Field>
            <Field label="出版年">
              <input
                className="input"
                value={manual.publishYear}
                onChange={(e) => setManual({ ...manual, publishYear: e.target.value })}
                placeholder="如：1937 或 清光绪六年"
              />
            </Field>
            <Field label="成书时间原文">
              <input
                className="input"
                value={manual.compositionDateRaw}
                onChange={(e) => setManual({ ...manual, compositionDateRaw: e.target.value })}
                placeholder="如：崇祯十年夏五月序"
              />
            </Field>
            <Field label="记事时间原文">
              <input
                className="input"
                value={manual.eventDateRaw}
                onChange={(e) => setManual({ ...manual, eventDateRaw: e.target.value })}
                placeholder="如：万历四十七年三月"
              />
            </Field>
            <Field label="索书号 / 档号">
              <input
                className="input"
                value={manual.archiveNo}
                onChange={(e) => setManual({ ...manual, archiveNo: e.target.value })}
              />
            </Field>
            <Field label="标签" hint="用逗号或空格分隔多个标签">
              <input
                className="input"
                value={manual.tags}
                onChange={(e) => setManual({ ...manual, tags: e.target.value })}
                placeholder="赋役, 江南, 白银"
              />
            </Field>
          </div>
          <Field label="史料备注">
            <input
              className="input"
              value={manual.sourceNote}
              onChange={(e) => setManual({ ...manual, sourceNote: e.target.value })}
              placeholder="抄本来源、缺页情况、整理说明等"
            />
          </Field>
          <Field label="正文文本（选填，可稍后补传 PDF/图片/文件原件）">
            <textarea
              className="textarea"
              rows={9}
              value={manual.text}
              onChange={(e) => setManual({ ...manual, text: e.target.value })}
              placeholder="可在此粘贴校录文本；留空则先建书目卡……"
            />
          </Field>
        </div>
        <datalist id="manual-genre-list">
          {genreOptions.map((g) => (
            <option key={g} value={g} />
          ))}
        </datalist>
      </Modal>

      <BulkImportWizard
        open={wizardOpen}
        projectId={projectId}
        initialFile={wizardFile}
        onClose={() => setWizardOpen(false)}
        onImported={handleWizardImported}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除这份材料？"
        message={
          deleteTarget
            ? `《${deleteTarget.title}》将从材料目录中移除（软删除）。已有摘录与引用不会在其他项目受影响，请确认不再需要浏览此原件。`
            : ''
        }
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}

function TableIcon() {
  return <FileSpreadsheet size={13} />;
}
