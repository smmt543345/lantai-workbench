import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, ExternalLink, FileText, Play, Plus } from 'lucide-react';
import { api, formatError } from '../api';
import type { ExcerptCard, SourceRecord } from '../shared/types';
import '../workspace.css';
import { ConfirmButton, downloadText, ExportLinks, useMounted, useToast } from '../components/workspace/common';
import { MarkdownPreview, ensureFootnoteDefinitions } from '../components/workspace/markdown';
import {
  DEFAULT_STYLES, asDict, asList, normalizeDraft, normalizePreflight, normalizePreview, str,
  type DraftRecord, type PreflightResult, type PreviewFootnote, type PreviewResult,
} from '../components/workspace/types';

export default function DraftView({ projectId, onOpenItem }: {
  projectId: string;
  onOpenItem: (itemId: string, anchorId?: string) => void;
}) {
  const { push: notify, node: toastNode } = useToast();
  const mounted = useMounted();
  const pBase = `/api/projects/${projectId}`;

  const [drafts, setDrafts] = useState<DraftRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [contentMd, setContentMd] = useState('');
  const [styleId, setStyleId] = useState(DEFAULT_STYLES[0].id);
  const [saveState, setSaveState] = useState<'idle' | 'editing' | 'saving' | 'saved'>('idle');
  const [savedAt, setSavedAt] = useState('');
  const [listLoading, setListLoading] = useState(true);

  const editorRef = useRef({ id: '' as string, title: '', contentMd: '', styleId: '' });
  const timerRef = useRef<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [sources, setSources] = useState<SourceRecord[]>([]);
  const [sourceFilter, setSourceFilter] = useState('');
  const [selectedSourceId, setSelectedSourceId] = useState('');
  const [sourceExcerpts, setSourceExcerpts] = useState<ExcerptCard[]>([]);
  const [excerptFilter, setExcerptFilter] = useState('');
  const [selectedExcerptId, setSelectedExcerptId] = useState('');
  const [locator, setLocator] = useState('');

  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewStale, setPreviewStale] = useState(false);

  const [preflight, setPreflight] = useState<PreflightResult | null>(null);
  const [preflightBusy, setPreflightBusy] = useState(false);

  const flushSave = useCallback(async () => {
    const snap = { ...editorRef.current };
    if (!snap.id) return;
    setSaveState('saving');
    try {
      await api.patch(`${pBase}/drafts/${snap.id}`, { title: snap.title, contentMd: snap.contentMd, styleId: snap.styleId });
      if (!mounted.current) return;
      const now = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      if (editorRef.current.id === snap.id) {
        setSaveState('saved');
        setSavedAt(now);
      }
      setDrafts((prev) => prev.map((d) => d.id === snap.id ? { ...d, title: snap.title, contentMd: snap.contentMd, styleId: snap.styleId } : d));
    } catch (e) {
      if (mounted.current) {
        setSaveState('editing');
        notify(`自动保存失败：${formatError(e)}`, 'error');
      }
    }
  }, [pBase, mounted, notify]);

  const scheduleSave = useCallback(() => {
    setSaveState('editing');
    setPreviewStale(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void flushSave();
    }, 800);
  }, [flushSave]);

  const loadDrafts = useCallback(async (isCancelled?: () => boolean) => {
    try {
      const res = await api.get<unknown>(`${pBase}/drafts`);
      if (isCancelled && isCancelled()) return;
      const list = asList(res).map(normalizeDraft);
      setDrafts(list);
      setSelectedId((prev) => prev && list.some((d) => d.id === prev) ? prev : (list[0]?.id || null));
    } catch (e) {
      if (!(isCancelled && isCancelled())) notify(formatError(e), 'error');
    } finally {
      if (!(isCancelled && isCancelled())) setListLoading(false);
    }
  }, [pBase, notify]);

  useEffect(() => {
    let cancelled = false;
    setListLoading(true);
    setSelectedId(null);
    setPreview(null);
    void loadDrafts(() => cancelled);
    api.get<unknown>(`${pBase}/sources`).then((r) => { if (!cancelled) setSources(asList(r) as unknown as SourceRecord[]); }).catch(() => undefined);
    return () => {
      cancelled = true;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [projectId, pBase, loadDrafts]);

  useEffect(() => {
    if (!selectedId) {
      editorRef.current = { id: '', title: '', contentMd: '', styleId: styleId };
      setTitle(''); setContentMd('');
      setPreview(null);
      return;
    }
    let cancelled = false;
    api.get<unknown>(`${pBase}/drafts/${selectedId}`)
      .then((res) => {
        if (cancelled) return;
        const d = normalizeDraft(res);
        editorRef.current = { id: d.id, title: d.title, contentMd: d.contentMd, styleId: d.styleId };
        setTitle(d.title); setContentMd(d.contentMd); setStyleId(d.styleId);
        setSaveState('saved');
        setPreviewStale(true);
      })
      .catch(async () => {
        if (cancelled) return;
        const local = drafts.find((x) => x.id === selectedId);
        if (local) {
          editorRef.current = { id: local.id, title: local.title, contentMd: local.contentMd, styleId: local.styleId };
          setTitle(local.title); setContentMd(local.contentMd); setStyleId(local.styleId);
        }
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, pBase]);

  useEffect(() => {
    if (!selectedSourceId) { setSourceExcerpts([]); setSelectedExcerptId(''); return; }
    let cancelled = false;
    api.get<unknown>(`${pBase}/excerpts${api.qs({ itemId: selectedSourceId, limit: 200 })}`)
      .then((r) => {
        if (cancelled) return;
        const items = asList(r) as unknown as ExcerptCard[];
        setSourceExcerpts(items);
        setSelectedExcerptId(items[0]?.id || '');
      })
      .catch((e) => { if (!cancelled) notify(formatError(e), 'error'); });
    return () => { cancelled = true; };
  }, [selectedSourceId, pBase, notify]);

  const handleTitleChange = (val: string) => {
    setTitle(val);
    editorRef.current.title = val;
    scheduleSave();
  };

  const handleContentChange = (val: string) => {
    setContentMd(val);
    editorRef.current.contentMd = val;
    scheduleSave();
  };

  const handleStyleChange = (val: string) => {
    setStyleId(val);
    editorRef.current.styleId = val;
    scheduleSave();
  };

  const insertToken = (token: string) => {
    const ta = textareaRef.current;
    if (!ta) { handleContentChange(contentMd + token); return; }
    const start = ta.selectionStart ?? contentMd.length;
    const end = ta.selectionEnd ?? contentMd.length;
    const next = contentMd.slice(0, start) + token + contentMd.slice(end);
    handleContentChange(next);
    window.setTimeout(() => {
      ta.focus();
      const pos = start + token.length;
      ta.setSelectionRange(pos, pos);
    }, 0);
  };

  const doPreview = async () => {
    setPreviewBusy(true);
    try {
      if (editorRef.current.id && saveState === 'editing') {
        if (timerRef.current !== null) { window.clearTimeout(timerRef.current); timerRef.current = null; }
        await flushSave();
      }
      const res = await api.post<unknown>(`${pBase}/drafts/preview`, { contentMd, styleId });
      setPreview(normalizePreview(res));
      setPreviewStale(false);
    } catch (e) { notify(formatError(e), 'error'); } finally { setPreviewBusy(false); }
  };

  const runPreflight = async () => {
    setPreflightBusy(true);
    try {
      const res = await api.get<unknown>(`${pBase}/preflight`);
      setPreflight(normalizePreflight(res));
    } catch (e) { notify(formatError(e), 'error'); } finally { setPreflightBusy(false); }
  };

  const openFootnote = async (fn: PreviewFootnote) => {
    if (!fn.itemId) return;
    if (fn.excerptId) {
      try {
        const ex = await api.get<ExcerptCard>(`${pBase}/excerpts/${fn.excerptId}`);
        onOpenItem(ex.itemId || fn.itemId, ex.anchorId || undefined);
        return;
      } catch { /* fall back to itemId */ }
    }
    onOpenItem(fn.itemId);
  };

  const filteredSources = sources.filter((s) => {
    if (!sourceFilter.trim()) return true;
    return `${s.title} ${s.author} ${s.genre}`.toLowerCase().includes(sourceFilter.trim().toLowerCase());
  });

  const filteredSourceExcerpts = sourceExcerpts.filter((ex) => {
    if (!excerptFilter.trim()) return true;
    return ex.quoteText.includes(excerptFilter.trim());
  });

  const currentExcerptId = selectedExcerptId && sourceExcerpts.some((e) => e.id === selectedExcerptId)
    ? selectedExcerptId
    : (filteredSourceExcerpts[0]?.id || selectedExcerptId || '');

  return (
    <div className="ws-root">
      {toastNode}
      <div className="ws-row" style={{ justifyContent: 'space-between' }}>
        <div>
          <h2 className="page-header" style={{ margin: 0 }}>写作与引注</h2>
          <div className="ws-hint">草稿通过标记绑定冻结原文与材料元数据，由后端 CSL 引擎生成规范脚注。</div>
        </div>
        <div className="ws-row-tight">
          <button type="button" className="btn btn-sm" onClick={() => void runPreflight()} disabled={preflightBusy}>
            <CheckCircle2 size={14} style={{ verticalAlign: '-2px', marginRight: 4 }} />{preflightBusy ? '预检中…' : '全项目预检'}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void doPreview()} disabled={previewBusy}>
            <Play size={14} style={{ verticalAlign: '-2px', marginRight: 4 }} />{previewBusy ? '生成中…' : '预览并生成脚注'}
          </button>
        </div>
      </div>

      <div className="ws-draft-layout">
        <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="ws-row" style={{ justifyContent: 'space-between' }}>
            <strong className="small">草稿（{drafts.length}）</strong>
            <button type="button" className="btn btn-sm btn-primary" onClick={async () => {
              try {
                const created = normalizeDraft(await api.post(`${pBase}/drafts`, {
                  title: `新草稿 ${drafts.length + 1}`,
                  contentMd: '# 标题\n\n正文从这里开始。\n',
                  styleId: DEFAULT_STYLES[0].id,
                }));
                setDrafts((prev) => [created, ...prev]);
                setSelectedId(created.id);
              } catch (e) { notify(formatError(e), 'error'); }
            }}><Plus size={13} /> 新建</button>
          </div>
          {listLoading && <div className="ws-hint">加载草稿…</div>}
          {!listLoading && drafts.length === 0 && <div className="ws-hint">暂无草稿</div>}
          {drafts.map((d) => (
            <div key={d.id} className={`ws-claim-item${selectedId === d.id ? ' active' : ''}`}>
              <div className="ws-row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
                <span onClick={() => {
                  if (timerRef.current !== null) { window.clearTimeout(timerRef.current); timerRef.current = null; void flushSave(); }
                  setSelectedId(d.id);
                }} style={{ cursor: 'pointer', flex: 1, fontWeight: 500, fontSize: 13 }} className="ws-clamp-2">
                  <FileText size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />{d.title || '未命名'}
                </span>
                <ConfirmButton
                  label="删" confirmLabel="确认？" className="btn btn-sm btn-ghost"
                  onConfirm={async () => {
                    try {
                      await api.del(`${pBase}/drafts/${d.id}`);
                      const next = drafts.filter((x) => x.id !== d.id);
                      setDrafts(next);
                      if (selectedId === d.id) setSelectedId(next[0]?.id || null);
                    } catch (e) { notify(formatError(e), 'error'); }
                  }}
                />
              </div>
            </div>
          ))}
        </div>

        <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="ws-row">
              <input className="input" style={{ flex: 1, minWidth: 200, fontSize: 16, fontWeight: 600 }} value={title} onChange={(e) => handleTitleChange(e.target.value)} placeholder="草稿标题" disabled={!selectedId} />
              <select className="select" style={{ minWidth: 250 }} value={styleId} onChange={(e) => handleStyleChange(e.target.value)} disabled={!selectedId}>
                {DEFAULT_STYLES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </div>
            <div className="ws-row-tight ws-hint">
              {saveState === 'saving' && '保存中…'}
              {saveState === 'editing' && '编辑中，800ms 后自动保存…'}
              {saveState === 'saved' && `已自动保存${savedAt ? `（${savedAt}）` : ''}`}
              {selectedId && <button type="button" className="btn btn-sm btn-ghost" onClick={() => { if (timerRef.current) window.clearTimeout(timerRef.current); void flushSave(); }}>立即保存</button>}
            </div>

            <div className="ws-card-soft" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="ws-row-tight">
                <strong className="small">引文插入工具条</strong>
                <input className="input ws-input-sm" placeholder="筛选来源标题/作者" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)} style={{ width: 170 }} />
                <select className="select ws-select-sm" style={{ minWidth: 200 }} value={selectedSourceId} onChange={(e) => setSelectedSourceId(e.target.value)}>
                  <option value="">选择来源材料（共 {sources.length}）</option>
                  {filteredSources.map((s) => <option key={s.id} value={s.id}>{s.title}{s.author ? `（${s.author}）` : ''}</option>)}
                </select>
                <input className="input ws-input-sm" placeholder="筛选摘录" value={excerptFilter} onChange={(e) => setExcerptFilter(e.target.value)} style={{ width: 130 }} />
                <select className="select ws-select-sm" style={{ minWidth: 220 }} value={currentExcerptId} onChange={(e) => setSelectedExcerptId(e.target.value)}>
                  <option value="">选择当前来源的摘录（{filteredSourceExcerpts.length}）</option>
                  {filteredSourceExcerpts.map((ex) => <option key={ex.id} value={ex.id}>{ex.source?.locatorLabel ? `[${ex.source.locatorLabel}] ` : ''}{ex.quoteText.slice(0, 36)}</option>)}
                </select>
              </div>
              <div className="ws-row-tight">
                <button type="button" className="btn btn-sm" disabled={!currentExcerptId || !selectedId} title="插入 [[quote:excerptId]]，渲染时展开为冻结原句并自动附脚注" onClick={() => insertToken(`[[quote:${currentExcerptId}]]`)}>插入原句+脚注</button>
                <button type="button" className="btn btn-sm" disabled={!currentExcerptId || !selectedId} title="插入 [[excerpt:excerptId]] 摘录脚注" onClick={() => insertToken(`[[excerpt:${currentExcerptId}]]`)}>插入摘录脚注</button>
                <input className="input ws-input-sm" placeholder="定位（如 卷三，第 42 页 或 12）" value={locator} onChange={(e) => setLocator(e.target.value)} style={{ width: 210 }} />
                <button
                  type="button" className="btn btn-sm" disabled={!selectedSourceId || !selectedId}
                  onClick={() => insertToken(locator.trim() ? `[[cite:${selectedSourceId}|${locator.trim()}]]` : `[[cite:${selectedSourceId}]]`)}
                >插入材料脚注</button>
                {currentExcerptId && (
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => {
                    const ex = sourceExcerpts.find((x) => x.id === currentExcerptId);
                    if (ex) onOpenItem(ex.itemId, ex.anchorId);
                  }}><ExternalLink size={12} /> 核对所选摘录</button>
                )}
              </div>
              <div className="ws-hint">标记说明：<code className="ws-code-inline">[[quote:摘录ID]]</code> 原句+脚注 · <code className="ws-code-inline">[[excerpt:摘录ID]]</code> 摘录脚注 · <code className="ws-code-inline">[[cite:材料ID|定位]]</code> 材料脚注</div>
            </div>

            <textarea
              ref={textareaRef}
              className="ws-md-textarea"
              value={contentMd}
              onChange={(e) => handleContentChange(e.target.value)}
              disabled={!selectedId}
              placeholder="在此撰写论文草稿（支持 Markdown 标题、引用块、粗体与 **强调**）…"
            />
          </div>

          <div className="ws-draft-editor-grid">
            <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="ws-row" style={{ justifyContent: 'space-between' }}>
                <h3 className="section-title" style={{ margin: 0 }}>渲染预览与脚注</h3>
                {previewStale && preview && <span className="badge badge-amber">正文已改，请重新预览</span>}
              </div>
              {!preview ? (
                <div className="empty-state small">点击“预览并生成脚注”查看原句展开与 CSL 排版后的脚注。</div>
              ) : (
                <>
                  {preview.warnings.length > 0 && (
                    <div className="ws-warn-banner">
                      <div style={{ fontWeight: 600, marginBottom: 4 }}>引注与证据预检提示（{preview.warnings.length}）</div>
                      <ul style={{ margin: 0, paddingLeft: 18 }}>
                        {preview.warnings.map((w, i) => <li key={i}>{w}</li>)}
                      </ul>
                    </div>
                  )}
                  <div style={{ maxHeight: 680, overflow: 'auto', paddingRight: 6 }}>
                    <MarkdownPreview markdown={preview.markdown} footnotes={preview.footnotes} />
                  </div>
                  {preview.footnotes.filter((f) => f.itemId).length > 0 && (
                    <div style={{ borderTop: '1px solid #e4dfd5', paddingTop: 8 }}>
                      <div className="ws-h4">关联原文跳转</div>
                      <div className="chip-row">
                        {preview.footnotes.filter((f) => f.itemId).map((fn) => (
                          <button key={fn.id} type="button" className="btn btn-sm btn-ghost" onClick={() => void openFootnote(fn)}>
                            [{fn.number}] 回原页{fn.excerptId ? '' : '（材料）'}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="ws-h3">导出工具栏</div>
                <div className="ws-hint">提示：导出前请先点“预览/预检”，确认无黄色警告后再下载引用。</div>
                <ExportLinks projectId={projectId} />
                <div className="ws-row-tight">
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => {
                    if (!preview) { notify('导出前请先点“预览并生成脚注”', 'error'); return; }
                    const md = ensureFootnoteDefinitions(preview.markdown, preview.footnotes);
                    downloadText(`${(title || 'draft').replace(/[\\/:*?"<>|]/g, '_')}.md`, md, 'text/markdown;charset=utf-8');
                  }}><Download size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />导出当前草稿 Markdown（含脚注）</button>
                  <button type="button" className="btn btn-sm" onClick={() => void runPreflight()}>运行预检</button>
                </div>
              </div>

              {preflight && (
                <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <h3 className="section-title" style={{ margin: 0 }}>全项目核验检查</h3>
                  {preflight.checks.map((c) => {
                    const badgeCls = c.status === 'ok' ? 'badge-green' : c.status === 'error' ? 'badge-red' : 'badge-amber';
                    const badgeLabel = c.status === 'ok' ? '通过' : c.status === 'error' ? '错误' : '提醒';
                    return (
                      <div key={c.key} className="ws-card-soft">
                        <div className="ws-row" style={{ justifyContent: 'space-between' }}>
                          <span className="small" style={{ fontWeight: 600 }}>{c.label}</span>
                          <span className={`badge ${badgeCls}`}>{badgeLabel}{c.status !== 'ok' && c.count ? ` · ${c.count}` : ''}</span>
                        </div>
                        <div className="ws-muted-xs">key: {c.key}</div>
                        {c.detail && <div className="ws-muted-xs" style={{ marginTop: 3 }}>{c.detail}</div>}
                      </div>
                    );
                  })}
                  {preflight.checks.length === 0 && <div className="ws-hint">后端未返回检查项</div>}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
