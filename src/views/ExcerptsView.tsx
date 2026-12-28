import { useCallback, useEffect, useRef, useState } from 'react';
import { formatPageLabel } from '../shared/format';
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  Link2,
  Quote,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { api, formatError } from '../api';
import type { ExcerptCard, SourceRecord } from '../shared/types';
import {
  ConfirmDialog,
  EmptyState,
  LinkEvidenceModal,
  Spinner,
  StatusBadge,
  Tag,
  parseTags,
  useToast,
} from '../components/common';

export interface ExcerptsViewProps {
  projectId: string;
  onOpenItem: (itemId: string, anchorId?: string) => void;
}

const PAGE_SIZE = 100;

function locatorText(ex: ExcerptCard): string {
  if (ex.source?.locatorLabel) return ex.source.locatorLabel;
  const a = ex.anchor;
  if (a?.pageLabel) return formatPageLabel(a.pageLabel);
  if (a?.pdfPage !== null && a?.pdfPage !== undefined) return `PDF 第 ${a.pdfPage} 页`;
  return a?.kind === 'region' ? '图版选区' : '';
}

function contextParts(ex: ExcerptCard): { before: string; after: string } {
  const ext = ex as ExcerptCard & { contextBefore?: string; contextAfter?: string };
  return {
    before: ext.contextBefore || ex.anchor?.contextBefore || ex.anchor?.prefix || '',
    after: ext.contextAfter || ex.anchor?.contextAfter || ex.anchor?.suffix || '',
  };
}

function ExcerptItem({
  projectId,
  ex,
  selected,
  onSelect,
  onPatched,
  onDeleted,
  onOpenItem,
  onLinkOne,
}: {
  projectId: string;
  ex: ExcerptCard;
  selected: boolean;
  onSelect: (id: string, checked: boolean) => void;
  onPatched: (card: ExcerptCard) => void;
  onDeleted: (id: string) => void;
  onOpenItem: (itemId: string, anchorId?: string) => void;
  onLinkOne: (ex: ExcerptCard) => void;
}) {
  const toast = useToast();
  const [note, setNote] = useState(ex.note || '');
  const [tagsText, setTagsText] = useState((ex.tags || []).join(', '));
  const [savingMeta, setSavingMeta] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setNote(ex.note || '');
    setTagsText((ex.tags || []).join(', '));
  }, [ex.id, ex.note, ex.tags]);

  const nextTags = parseTags(tagsText);
  const dirty =
    note !== (ex.note || '') ||
    nextTags.join('|') !== (ex.tags || []).join('|');

  const saveMeta = async () => {
    setSavingMeta(true);
    try {
      const tags = parseTags(tagsText);
      const updated = await api.patch<ExcerptCard>(`/api/projects/${projectId}/excerpts/${ex.id}`, {
        note: note.trim(),
        tags,
      });
      onPatched({ ...ex, ...(updated && updated.id ? updated : {}), note: note.trim(), tags });
      toast.success('摘录笔记与标签已保存');
    } catch (err) {
      toast.error(`保存失败：${formatError(err)}`);
    } finally {
      setSavingMeta(false);
    }
  };

  const changeReview = async (state: ExcerptCard['reviewState']) => {
    setReviewBusy(true);
    try {
      const updated = await api.patch<ExcerptCard>(`/api/projects/${projectId}/excerpts/${ex.id}`, {
        reviewState: state,
      });
      onPatched({ ...ex, ...(updated && updated.id ? updated : {}), reviewState: state });
      toast.success(
        state === 'accepted' ? '摘录已核验采用' : state === 'rejected' ? '已标记为否决' : '已退回未核验状态',
      );
    } catch (err) {
      toast.error(`状态更新失败：${formatError(err)}`);
    } finally {
      setReviewBusy(false);
    }
  };

  const remove = async () => {
    setDeleting(true);
    try {
      await api.del(`/api/projects/${projectId}/excerpts/${ex.id}`);
      onDeleted(ex.id);
      toast.success('摘录已删除');
    } catch (err) {
      toast.error(`删除失败：${formatError(err)}`);
    } finally {
      setDeleting(false);
    }
  };

  const ctx = contextParts(ex);
  const anchorBroken = ex.anchor?.status === 'broken';

  return (
    <article className={`card excerpt-card ${selected ? 'selected' : ''}`}>
      <div className="excerpt-head">
        <input
          type="checkbox"
          checked={selected}
          onChange={(e) => onSelect(ex.id, e.target.checked)}
          aria-label="选择此摘录"
          style={{ marginTop: 4 }}
        />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="chip-row">
            <button
              type="button"
              className="excerpt-source-link"
              onClick={() => onOpenItem(ex.itemId, ex.anchorId)}
              title="在原文中打开"
            >
              <BookOpen size={14} />
              {ex.source?.title || '未命名材料'}
            </button>
            {ex.source?.author && <span className="small muted">{ex.source.author}</span>}
            {locatorText(ex) && (
              <span className="excerpt-locator">{locatorText(ex)}</span>
            )}
            {ex.source?.editionTitle && <span className="small muted">{ex.source.editionTitle}</span>}
          </div>
        </div>
        <StatusBadge state={ex.reviewState} />
      </div>

      <div className="excerpt-quote-box quote-text">{ex.quoteText}</div>

      {ex.transcription && ex.transcription !== ex.quoteText && (
        <div className="small muted" style={{ marginBottom: 8 }}>
          校录/转写：{ex.transcription}
        </div>
      )}

      {anchorBroken && (
        <div className="notice-banner">该摘录的原文锚点已失效，建议展开核对上下文并在阅读器中修复锚点。</div>
      )}

      <div className="excerpt-note-box">
        <textarea
          className="inline-note-input"
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="添加考证笔记：异文、修辞、与哪条记载互证……"
        />
        <div className="row-gap">
          <input
            className="inline-tag-input"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="标签（逗号分隔）"
          />
          {dirty && (
            <div className="row-gap" style={{ flexShrink: 0 }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={saveMeta} disabled={savingMeta}>
                {savingMeta ? <Spinner size={13} /> : <Check size={13} />} 保存
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setNote(ex.note || '');
                  setTagsText((ex.tags || []).join(', '));
                }}
              >
                取消
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="excerpt-card-footer">
        <div className="row-gap" style={{ flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setExpanded((v) => !v)}>
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            {expanded ? '收起上下文' : '展开前后文'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onOpenItem(ex.itemId, ex.anchorId)}
            title="打开对应原文与锚点"
          >
            <ExternalLink size={13} /> 在原文中打开
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => onLinkOne(ex)}>
            <Link2 size={13} /> 挂到论点
          </button>
        </div>
        <div className="row-gap" style={{ flexWrap: 'wrap' }}>
          {ex.reviewState !== 'accepted' && (
            <button
              type="button"
              className="btn btn-sm"
              style={{ color: 'var(--green)' }}
              disabled={reviewBusy}
              onClick={() => void changeReview('accepted')}
            >
              <ShieldCheck size={13} /> 核验采用
            </button>
          )}
          {ex.reviewState === 'accepted' && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={reviewBusy}
              onClick={() => void changeReview('unreviewed')}
            >
              <RotateCcw size={13} /> 退回未核验
            </button>
          )}
          {ex.reviewState !== 'rejected' && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={reviewBusy}
              onClick={() => void changeReview('rejected')}
            >
              否决
            </button>
          )}
          <button
            type="button"
            className="icon-btn icon-btn-danger"
            style={{ width: 30, height: 30 }}
            onClick={() => setConfirmDelete(true)}
            title="删除摘录"
            aria-label="删除摘录"
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      {expanded && (
        <div className="context-panel">
          <div className="small muted sans" style={{ fontFamily: 'var(--sans)', marginBottom: 4 }}>
            锚点上下文 · {locatorText(ex) || '位置未标页码'}
          </div>
          <span>{ctx.before}</span>
          <span className="context-quote-highlight">{ex.quoteText}</span>
          <span>{ctx.after}</span>
          {!ctx.before && !ctx.after && (
            <div className="small muted" style={{ fontFamily: 'var(--sans)', marginTop: 8 }}>
              当前记录未附带前后文切片，可点击“在原文中打开”查看完整页面。
            </div>
          )}
          {ex.tags?.length > 0 && (
            <div className="chip-row" style={{ marginTop: 10 }}>
              {ex.tags.map((t) => (
                <Tag key={t}>{t}</Tag>
              ))}
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmDelete}
        title="删除这条摘录？"
        message="软删除后该摘录不再出现在摘录库与证词关联列表中。若它已挂接论点，请先确认是否仍被引用。"
        loading={deleting}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void remove()}
      />
    </article>
  );
}

export default function ExcerptsView({ projectId, onOpenItem }: ExcerptsViewProps) {
  const toast = useToast();
  const [items, setItems] = useState<ExcerptCard[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [sources, setSources] = useState<SourceRecord[]>([]);

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [reviewState, setReviewState] = useState('');
  const [tag, setTag] = useState('');
  const [debouncedTag, setDebouncedTag] = useState('');
  const [itemId, setItemId] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [linkTargets, setLinkTargets] = useState<Array<{ id: string; label: string }>>([]);
  const [linkOpen, setLinkOpen] = useState(false);
  const reqSeq = useRef(0);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query), 280);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedTag(tag), 300);
    return () => window.clearTimeout(t);
  }, [tag]);

  useEffect(() => {
    let cancelled = false;
    api
      .get<SourceRecord[]>(`/api/projects/${projectId}/sources`)
      .then((list) => {
        if (!cancelled && Array.isArray(list)) setSources(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    setOffset(0);
  }, [projectId, debouncedQuery, reviewState, debouncedTag, itemId]);

  useEffect(() => {
    const seq = ++reqSeq.current;
    const isMore = offset > 0;
    if (isMore) setLoadingMore(true);
    else setLoading(true);
    api
      .get<{ items?: ExcerptCard[]; total?: number }>(
        `/api/projects/${projectId}/excerpts${api.qs({
          query: debouncedQuery,
          itemId,
          tag: debouncedTag,
          reviewState,
          limit: PAGE_SIZE,
          offset,
        })}`,
      )
      .then((res) => {
        if (seq !== reqSeq.current) return;
        const list = Array.isArray(res?.items) ? res.items : [];
        setTotal(Number(res?.total ?? list.length));
        setItems((prev) => {
          if (!isMore) return list;
          const seen = new Set(prev.map((x) => x.id));
          return [...prev, ...list.filter((x) => !seen.has(x.id))];
        });
        if (isMore && list.length === 0) setOffset((o) => (o === 0 ? 0 : o));
      })
      .catch((err) => {
        if (seq === reqSeq.current) toast.error(`加载摘录失败：${formatError(err)}`);
      })
      .finally(() => {
        if (seq === reqSeq.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      });
  }, [projectId, debouncedQuery, reviewState, debouncedTag, itemId, offset]);

  useEffect(() => {
    setSelectedIds(new Set());
  }, [debouncedQuery, reviewState, debouncedTag, itemId, projectId]);

  const hasFilter = Boolean(query || reviewState || tag || itemId);

  const toggleSelect = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const allVisibleSelected = items.length > 0 && items.every((i) => selectedIds.has(i.id));

  const openLinkModal = (targets: Array<{ id: string; label: string }>) => {
    if (!targets.length) return;
    setLinkTargets(targets);
    setLinkOpen(true);
  };

  const selectedTargets = items
    .filter((i) => selectedIds.has(i.id))
    .map((ex) => ({
      id: ex.id,
      label: `${ex.source?.title || ''}：${ex.quoteText.slice(0, 50)}`,
    }));

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>
            <Quote size={24} color="#a33f30" /> 摘录库
          </h1>
          <div className="page-header-sub">
            每条摘录都绑定原文锚点。核验状态区分人工采用与待查候选；可批量挂接到论点并写明推理担保。
          </div>
        </div>
        <div className="page-header-actions">
          <span className="badge badge-muted">共 {total} 条</span>
          <button
            type="button"
            className="btn btn-primary"
            disabled={selectedIds.size === 0}
            onClick={() => openLinkModal(selectedTargets)}
          >
            <Link2 size={15} /> 把所选挂到论点{selectedIds.size ? `（${selectedIds.size}）` : ''}
          </button>
        </div>
      </div>

      <div className="tabs">
        {[
          { value: '', label: '全部' },
          { value: 'accepted', label: '已采用' },
          { value: 'unreviewed', label: '未核验' },
          { value: 'rejected', label: '已否决' },
        ].map((t) => (
          <button
            key={t.value}
            type="button"
            className={`tab ${reviewState === t.value ? 'active' : ''}`}
            onClick={() => setReviewState(t.value)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="filter-panel toolbar" style={{ marginBottom: 16 }}>
        <div className="search-input-wrap">
          <Search size={15} />
          <input
            className="input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="检索引文、笔记或标签……"
          />
        </div>
        <select className="select" value={itemId} onChange={(e) => setItemId(e.target.value)} style={{ minWidth: 200 }}>
          <option value="">全部材料</option>
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title.slice(0, 40)}
            </option>
          ))}
        </select>
        <input
          className="input"
          style={{ width: 170, minWidth: 120 }}
          value={tag}
          onChange={(e) => setTag(e.target.value)}
          placeholder="标签筛选"
        />
        {hasFilter && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setQuery('');
              setReviewState('');
              setTag('');
              setItemId('');
            }}
          >
            重置筛选
          </button>
        )}
        {items.length > 0 && (
          <>
            <div className="toolbar-spacer" />
            <label className="small muted row-gap" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={(e) => {
                  if (e.target.checked) setSelectedIds(new Set(items.map((i) => i.id)));
                  else setSelectedIds(new Set());
                }}
              />
              全选已加载
            </label>
          </>
        )}
      </div>

      {selectedIds.size > 0 && (
        <div className="batch-bar">
          <div className="row-gap">
            <input
              type="checkbox"
              checked={allVisibleSelected}
              onChange={(e) => {
                if (e.target.checked) setSelectedIds(new Set(items.map((i) => i.id)));
                else setSelectedIds(new Set());
              }}
            />
            <span>已选 {selectedIds.size} 条摘录</span>
          </div>
          <div className="row-gap">
            <button type="button" className="btn-ghost btn btn-sm" onClick={() => setSelectedIds(new Set())}>
              取消选择
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => openLinkModal(selectedTargets)}>
              <Link2 size={14} /> 挂到论点
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="empty-state">
          <Spinner size={24} />
          <div className="empty-state-desc">正在检索摘录……</div>
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<FileText size={36} />}
          title={hasFilter ? '没有符合条件的摘录' : '摘录库尚未积累条目'}
          description={
            hasFilter
              ? '调整核验状态、材料来源或关键词筛选后再试。'
              : '进入材料精读视图，在原文中选中句子即可建立带锚点的摘录。'
          }
          action={
            hasFilter ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setQuery('');
                  setReviewState('');
                  setTag('');
                  setItemId('');
                }}
              >
                清除筛选
              </button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="excerpt-list">
            {items.map((ex) => (
              <ExcerptItem
                key={ex.id}
                projectId={projectId}
                ex={ex}
                selected={selectedIds.has(ex.id)}
                onSelect={toggleSelect}
                onPatched={(card) => setItems((prev) => prev.map((x) => (x.id === card.id ? card : x)))}
                onDeleted={(id) => {
                  setItems((prev) => prev.filter((x) => x.id !== id));
                  setTotal((t) => Math.max(0, t - 1));
                  setSelectedIds((prev) => {
                    const next = new Set(prev);
                    next.delete(id);
                    return next;
                  });
                }}
                onOpenItem={onOpenItem}
                onLinkOne={(one) =>
                  openLinkModal([
                    { id: one.id, label: `${one.source?.title || ''}：${one.quoteText.slice(0, 50)}` },
                  ])
                }
              />
            ))}
          </div>
          <div className="load-more-row">
            <div className="small muted">
              已显示 {items.length} / {total} 条
            </div>
            {items.length < total && (
              <button
                type="button"
                className="btn"
                disabled={loadingMore}
                onClick={() => setOffset(items.length)}
              >
                {loadingMore ? <Spinner size={15} /> : null}
                {loadingMore ? '正在加载……' : `加载更多（每次 ${PAGE_SIZE} 条）`}
              </button>
            )}
          </div>
        </>
      )}

      <LinkEvidenceModal
        open={linkOpen}
        onClose={() => setLinkOpen(false)}
        projectId={projectId}
        targetType="excerpt"
        targets={linkTargets}
        onDone={() => setSelectedIds(new Set())}
      />
    </div>
  );
}
