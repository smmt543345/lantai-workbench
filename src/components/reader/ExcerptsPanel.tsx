import { useState } from 'react';
import { Check, ChevronDown, ChevronUp, Loader2, Pencil, Trash2, X } from 'lucide-react';
import { api, formatError } from '../../api';
import type { ExcerptCard } from '../../shared/types';
import { anchorLocator, REVIEW_STATE_LABELS } from './readerUtils';

export function ExcerptsPanel({
  projectId,
  excerpts,
  activeExcerptId,
  loading,
  onSelectExcerpt,
  onRefresh,
  onToast,
}: {
  projectId: string;
  excerpts: ExcerptCard[];
  activeExcerptId: string | null;
  loading: boolean;
  onSelectExcerpt: (ex: ExcerptCard) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string) => void;
}) {
  const [filter, setFilter] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftNote, setDraftNote] = useState('');
  const [draftTranscription, setDraftTranscription] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [draftReview, setDraftReview] = useState<ExcerptCard['reviewState']>('accepted');
  const [savingId, setSavingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [contextIds, setContextIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');

  const kw = filter.trim().toLowerCase();
  const filtered = kw
    ? excerpts.filter((ex) =>
        [ex.quoteText, ex.note, ex.transcription, ex.tags.join(' '), ex.anchor?.pageLabel || '', String(ex.anchor?.pdfPage || '')]
          .join(' ')
          .toLowerCase()
          .includes(kw),
      )
    : excerpts;

  const startEdit = (ex: ExcerptCard) => {
    setEditingId(ex.id);
    setDraftNote(ex.note || '');
    setDraftTranscription(ex.transcription || '');
    setDraftTags((ex.tags || []).join(', '));
    setDraftReview(ex.reviewState);
    setConfirmDeleteId(null);
  };

  const saveEdit = async (ex: ExcerptCard) => {
    setSavingId(ex.id);
    setError('');
    try {
      await api.patch(`/api/projects/${projectId}/excerpts/${ex.id}`, {
        note: draftNote,
        transcription: draftTranscription,
        tags: draftTags.split(/[,，、]/).map((t) => t.trim()).filter(Boolean),
        reviewState: draftReview,
      });
      setEditingId(null);
      await onRefresh();
      onToast('摘录已更新');
    } catch (err) {
      setError(formatError(err));
    } finally {
      setSavingId(null);
    }
  };

  const removeExcerpt = async (ex: ExcerptCard) => {
    setSavingId(ex.id);
    setError('');
    try {
      await api.del(`/api/projects/${projectId}/excerpts/${ex.id}`);
      setConfirmDeleteId(null);
      setEditingId(null);
      await onRefresh();
      onToast('摘录已删除');
    } catch (err) {
      setError(formatError(err));
    } finally {
      setSavingId(null);
    }
  };

  const toggleContext = (id: string) => {
    setContextIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  return (
    <div className="rw-panel">
      <div className="rw-panel-toolbar">
        <input
          className="rw-input rw-input-sm"
          placeholder={`筛选本材料 ${excerpts.length} 条摘录…`}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      {error && <div className="rw-inline-error">{error}</div>}
      {loading && excerpts.length === 0 && (
        <div className="rw-empty"><Loader2 size={16} className="rw-spin" /> 正在加载摘录…</div>
      )}
      {!loading && filtered.length === 0 && (
        <div className="rw-empty">{excerpts.length === 0 ? '尚无摘录。选中文字后按 Alt+E 快捷收录，或点击「详细摘录」。' : '没有符合筛选条件的摘录。'}</div>
      )}
      <div className="rw-card-list">
        {filtered.map((ex) => {
          const anchor = ex.anchor;
          const isActive = activeExcerptId === ex.id;
          const ctxOpen = contextIds.has(ex.id);
          const editing = editingId === ex.id;
          const snapshot = anchor?.snapshotUrl || '';
          return (
            <div
              key={ex.id}
              className={`rw-excerpt-card${isActive ? ' rw-card-active' : ''}`}
              onClick={() => { if (!editing) onSelectExcerpt(ex); }}
            >
              <div className="rw-card-meta">
                <span className="rw-locator">{anchorLocator(anchor)}</span>
                <span className={`rw-badge rw-badge-${ex.reviewState}`}>{REVIEW_STATE_LABELS[ex.reviewState] || ex.reviewState}</span>
                {anchor?.status && anchor.status !== 'resolved' && (
                  <span className="rw-badge rw-badge-warn">锚点{anchor.status === 'broken' ? '失效' : '待修'}</span>
                )}
                {ex.origin !== 'human' && <span className="rw-badge">{ex.origin}</span>}
              </div>
              {snapshot && (
                <div className="rw-snap-wrap" onClick={(e) => e.stopPropagation()}>
                  <a href={snapshot} target="_blank" rel="noreferrer" title="查看大图">
                    <img src={snapshot} alt="图版快照" className="rw-snap-thumb" loading="lazy" />
                  </a>
                </div>
              )}
              <blockquote className="rw-excerpt-quote" onDoubleClick={(e) => { e.stopPropagation(); onSelectExcerpt(ex); }}>
                {ex.quoteText}
              </blockquote>
              {ex.transcription && <div className="rw-excerpt-trans">转录：{ex.transcription}</div>}
              {ex.note && <div className="rw-excerpt-note">{ex.note}</div>}
              {ex.tags?.length > 0 && (
                <div className="rw-tag-row">
                  {ex.tags.map((t) => <span key={t} className="rw-tag">{t}</span>)}
                </div>
              )}

              {ctxOpen && anchor && (
                <div className="rw-context-box" onClick={(e) => e.stopPropagation()}>
                  <span className="rw-context-before">{anchor.contextBefore || anchor.prefix}</span>
                  <mark className="rw-context-quote">{anchor.quote || ex.quoteText}</mark>
                  <span className="rw-context-after">{anchor.contextAfter || anchor.suffix}</span>
                </div>
              )}

              {editing ? (
                <div className="rw-inline-edit" onClick={(e) => e.stopPropagation()}>
                  <label className="rw-field">
                    <span className="rw-field-label">备注</span>
                    <textarea className="rw-textarea" rows={2} value={draftNote} onChange={(e) => setDraftNote(e.target.value)} />
                  </label>
                  <label className="rw-field">
                    <span className="rw-field-label">转录</span>
                    <textarea className="rw-textarea" rows={2} value={draftTranscription} onChange={(e) => setDraftTranscription(e.target.value)} />
                  </label>
                  <label className="rw-field">
                    <span className="rw-field-label">标签</span>
                    <input className="rw-input" value={draftTags} onChange={(e) => setDraftTags(e.target.value)} />
                  </label>
                  <label className="rw-field">
                    <span className="rw-field-label">核证状态</span>
                    <select className="rw-select" value={draftReview} onChange={(e) => setDraftReview(e.target.value as ExcerptCard['reviewState'])}>
                      <option value="accepted">已核</option>
                      <option value="unreviewed">待核</option>
                      <option value="modified">已修订</option>
                      <option value="rejected">存疑/弃用</option>
                    </select>
                  </label>
                  <div className="rw-inline-actions">
                    <button type="button" className="rw-btn rw-btn-primary rw-btn-sm" disabled={savingId === ex.id} onClick={() => saveEdit(ex)}>
                      <Check size={13} /> 保存
                    </button>
                    <button type="button" className="rw-btn rw-btn-sm" onClick={() => setEditingId(null)}>
                      <X size={13} /> 取消
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="rw-card-actions" onClick={(e) => e.stopPropagation()}>
                <button type="button" className="rw-link-btn" onClick={() => onSelectExcerpt(ex)}>
                  定位
                </button>
                <button type="button" className="rw-link-btn" onClick={() => toggleContext(ex.id)}>
                  {ctxOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />} 前后文
                </button>
                <button type="button" className="rw-link-btn" onClick={() => startEdit(ex)}>
                  <Pencil size={12} /> 编辑
                </button>
                {confirmDeleteId === ex.id ? (
                  <>
                    <button type="button" className="rw-link-btn rw-link-danger" disabled={savingId === ex.id} onClick={() => removeExcerpt(ex)}>
                      确认删除
                    </button>
                    <button type="button" className="rw-link-btn" onClick={() => setConfirmDeleteId(null)}>保留</button>
                  </>
                ) : (
                  <button type="button" className="rw-link-btn rw-link-danger" onClick={() => setConfirmDeleteId(ex.id)}>
                    <Trash2 size={12} /> 删除
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
