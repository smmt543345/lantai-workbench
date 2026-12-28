import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Edit3,
  ExternalLink,
  Link2,
  MessageSquareText,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { api, formatError } from '../api';
import type { ExcerptCard, TestimonyRecord } from '../shared/types';
import {
  ConfirmDialog,
  EmptyState,
  Field,
  LinkEvidenceModal,
  Modal,
  Spinner,
  StatusBadge,
  Tag,
  useToast,
} from '../components/common';

export interface TestimoniesViewProps {
  projectId: string;
  onOpenItem: (itemId: string, anchorId?: string) => void;
}

const SPEECH_ACTS = ['叙述', '规定/命令', '报告', '指控/辩诉', '颂扬/哀悼', '评价', '解释', '传闻转述'];
const MODALITIES = ['实然陈述', '应然规定', '或然推测', '传闻', '意图/计划', '条件句'];
const POLARITIES = ['肯定', '否定'];

interface TestimonyDraft {
  proposition: string;
  voice: string;
  speechAct: string;
  modality: string;
  polarity: string;
  timeRaw: string;
  placeRaw: string;
  reviewState: TestimonyRecord['reviewState'];
}

function TestimonyFormModal({
  projectId,
  initial,
  onClose,
  onSaved,
}: {
  projectId: string;
  initial: TestimonyRecord | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [selectedExcerpts, setSelectedExcerpts] = useState<ExcerptCard[]>(initial?.excerpts || []);
  const [draft, setDraft] = useState<TestimonyDraft>({
    proposition: initial?.proposition || '',
    voice: initial?.voice || '',
    speechAct: initial?.speechAct || '叙述',
    modality: initial?.modality || '实然陈述',
    polarity: initial?.polarity || '肯定',
    timeRaw: initial?.timeRaw || '',
    placeRaw: initial?.placeRaw || '',
    reviewState: initial?.reviewState || 'unreviewed',
  });
  const [propositionTouched, setPropositionTouched] = useState(Boolean(initial));
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [results, setResults] = useState<ExcerptCard[]>([]);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search), 250);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    setSearching(true);
    api
      .get<{ items?: ExcerptCard[] }>(
        `/api/projects/${projectId}/excerpts${api.qs({ query: debouncedSearch, limit: 20 })}`,
      )
      .then((res) => {
        if (!cancelled) setResults(Array.isArray(res?.items) ? res.items : []);
      })
      .catch((err) => {
        if (!cancelled) toast.error(`检索摘录失败：${formatError(err)}`);
      })
      .finally(() => {
        if (!cancelled) setSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, debouncedSearch]);

  const addExcerpt = (ex: ExcerptCard) => {
    if (selectedExcerpts.some((s) => s.id === ex.id)) return;
    const next = [...selectedExcerpts, ex];
    setSelectedExcerpts(next);
    if ((!propositionTouched && selectedExcerpts.length === 0) || !draft.proposition.trim()) {
      setDraft((d) => ({ ...d, proposition: ex.quoteText }));
    }
  };

  const removeExcerpt = (id: string) => {
    const next = selectedExcerpts.filter((s) => s.id !== id);
    setSelectedExcerpts(next);
    if (!propositionTouched) {
      setDraft((d) => ({ ...d, proposition: next[0]?.quoteText || '' }));
    }
  };

  const submit = async () => {
    if (!selectedExcerpts.length) {
      toast.error('请先选择至少 1 条关联摘录作为证词依据');
      return;
    }
    if (!draft.proposition.trim()) {
      toast.error('请填写证词命题（proposition）');
      return;
    }
    setSaving(true);
    try {
      const body = {
        proposition: draft.proposition.trim(),
        excerptIds: selectedExcerpts.map((e) => e.id),
        voice: draft.voice.trim(),
        speechAct: draft.speechAct,
        modality: draft.modality,
        polarity: draft.polarity,
        timeRaw: draft.timeRaw.trim(),
        placeRaw: draft.placeRaw.trim(),
        reviewState: draft.reviewState,
      };
      if (initial) {
        await api.patch(`/api/projects/${projectId}/testimonies/${initial.id}`, body);
        toast.success('证词已更新');
      } else {
        await api.post(`/api/projects/${projectId}/testimonies`, body);
        toast.success('证词已建立');
      }
      onSaved();
      onClose();
    } catch (err) {
      toast.error(`${initial ? '更新' : '新建'}证词失败：${formatError(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const selectedSet = new Set(selectedExcerpts.map((e) => e.id));

  return (
    <Modal
      open
      onClose={() => !saving && onClose()}
      title={initial ? '编辑证词' : '新建证词'}
      width={820}
      footer={
        <>
          <span className="small muted" style={{ marginRight: 'auto' }}>
            已选 {selectedExcerpts.length} 条关联摘录
          </span>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="button" className="btn btn-primary" onClick={submit} disabled={saving}>
            {saving && <Spinner size={15} />} {initial ? '保存修改' : '建立证词'}
          </button>
        </>
      }
    >
      <div className="stack-lg">
        <div className="field">
          <div className="field-label">
            关联摘录 <span className="field-required">*</span>
            <span className="small muted" style={{ fontWeight: 400, marginLeft: 8 }}>
              先选择 1 至多条原句依据，命题会自动预填第一条引文
            </span>
          </div>
          {selectedExcerpts.length > 0 && (
            <div className="stack">
              {selectedExcerpts.map((ex) => (
                <div key={ex.id} className="picker-selected-item">
                  <div style={{ minWidth: 0 }}>
                    <span className="small" style={{ color: 'var(--indigo)', fontWeight: 600 }}>
                      {ex.source?.title || '原材料'}
                    </span>
                    <div className="quote-text" style={{ fontSize: 14, lineHeight: 1.65 }}>
                      {ex.quoteText}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 26, height: 26 }}
                    onClick={() => removeExcerpt(ex.id)}
                    aria-label="移除关联摘录"
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="search-input-wrap">
            <Search size={14} />
            <input
              className="input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索摘录引文或笔记以添加依据……"
            />
          </div>
          <div className="picker-results">
            {searching ? (
              <div className="row-gap" style={{ padding: 12 }}>
                <Spinner size={14} /> <span className="small muted">检索中……</span>
              </div>
            ) : results.length === 0 ? (
              <div className="small muted" style={{ padding: 12 }}>
                未找到摘录。可先在阅读器中划句建立摘录。
              </div>
            ) : (
              results.map((ex) => {
                const chosen = selectedSet.has(ex.id);
                return (
                  <button
                    key={ex.id}
                    type="button"
                    className="picker-result-item"
                    disabled={chosen}
                    onClick={() => addExcerpt(ex)}
                  >
                    <span className="small" style={{ color: chosen ? 'var(--green)' : 'var(--indigo)' }}>
                      {chosen ? '已选 · ' : ''}
                      {ex.source?.title || ''}
                      {ex.anchor?.pageLabel ? ` · 第 ${ex.anchor.pageLabel} 页` : ''}
                    </span>
                    <span className="quote-text" style={{ fontSize: 13.5, lineHeight: 1.65 }}>
                      {ex.quoteText}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <Field
          label="证词命题（proposition）"
          required
          hint="用一句话概括这段材料究竟说了什么；保留说话者的判断，不急于改写成研究者自己的结论。"
        >
          <textarea
            className="textarea"
            rows={3}
            value={draft.proposition}
            onChange={(e) => {
              setPropositionTouched(true);
              setDraft({ ...draft, proposition: e.target.value });
            }}
          />
        </Field>

        <div className="form-grid-3">
          <Field label="说话位置 / 发声主体（voice）">
            <input
              className="input"
              value={draft.voice}
              onChange={(e) => setDraft({ ...draft, voice: e.target.value })}
              placeholder="如：地方官员、士绅、原告"
            />
          </Field>
          <Field label="言语行为（speechAct）">
            <select
              className="select"
              value={draft.speechAct}
              onChange={(e) => setDraft({ ...draft, speechAct: e.target.value })}
            >
              {SPEECH_ACTS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </Field>
          <Field label="模态（modality）">
            <select
              className="select"
              value={draft.modality}
              onChange={(e) => setDraft({ ...draft, modality: e.target.value })}
            >
              {MODALITIES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </Field>
          <Field label="极性（polarity）">
            <select
              className="select"
              value={draft.polarity}
              onChange={(e) => setDraft({ ...draft, polarity: e.target.value })}
            >
              {POLARITIES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </Field>
          <Field label="原始纪年（timeRaw）">
            <input
              className="input"
              value={draft.timeRaw}
              onChange={(e) => setDraft({ ...draft, timeRaw: e.target.value })}
              placeholder="如：万历十年正月"
            />
          </Field>
          <Field label="原始地名（placeRaw）">
            <input
              className="input"
              value={draft.placeRaw}
              onChange={(e) => setDraft({ ...draft, placeRaw: e.target.value })}
              placeholder="如：苏州府吴江县"
            />
          </Field>
        </div>
        <Field label="核验状态">
          <select
            className="select"
            style={{ maxWidth: 240 }}
            value={draft.reviewState}
            onChange={(e) => setDraft({ ...draft, reviewState: e.target.value as TestimonyDraft['reviewState'] })}
          >
            <option value="unreviewed">未核验</option>
            <option value="accepted">已采用</option>
            <option value="rejected">已否决</option>
          </select>
        </Field>
      </div>
    </Modal>
  );
}

export default function TestimoniesView({ projectId, onOpenItem }: TestimoniesViewProps) {
  const toast = useToast();
  const [items, setItems] = useState<TestimonyRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [reviewState, setReviewState] = useState('');
  const [editor, setEditor] = useState<{ open: boolean; item: TestimonyRecord | null }>({ open: false, item: null });
  const [deleteTarget, setDeleteTarget] = useState<TestimonyRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [reviewBusyId, setReviewBusyId] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkTargets, setLinkTargets] = useState<Array<{ id: string; label: string }>>([]);
  const reqSeq = useRef(0);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query), 280);
    return () => window.clearTimeout(t);
  }, [query]);

  const load = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const list = await api.get<TestimonyRecord[]>(
        `/api/projects/${projectId}/testimonies${api.qs({ reviewState, query: debouncedQuery })}`,
      );
      if (seq !== reqSeq.current) return;
      setItems(Array.isArray(list) ? list : []);
    } catch (err) {
      if (seq === reqSeq.current) toast.error(`加载证词失败：${formatError(err)}`);
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [projectId, reviewState, debouncedQuery, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setSelectedIds(new Set());
  }, [projectId, reviewState, debouncedQuery]);

  const changeReview = async (t: TestimonyRecord, state: TestimonyRecord['reviewState']) => {
    setReviewBusyId(t.id);
    try {
      await api.patch(`/api/projects/${projectId}/testimonies/${t.id}`, { reviewState: state });
      setItems((prev) => prev.map((x) => (x.id === t.id ? { ...x, reviewState: state } : x)));
      if (reviewState && reviewState !== state) {
        setItems((prev) => prev.filter((x) => x.id !== t.id));
      }
      toast.success(state === 'accepted' ? '证词已核验采用' : state === 'unreviewed' ? '已退回未核验' : '证词已否决');
    } catch (err) {
      toast.error(`状态更新失败：${formatError(err)}`);
    } finally {
      setReviewBusyId('');
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.del(`/api/projects/${projectId}/testimonies/${deleteTarget.id}`);
      setItems((prev) => prev.filter((x) => x.id !== deleteTarget.id));
      toast.success('证词已删除');
      setDeleteTarget(null);
    } catch (err) {
      toast.error(`删除失败：${formatError(err)}`);
    } finally {
      setDeleting(false);
    }
  };

  const openLink = (records: TestimonyRecord[]) => {
    if (!records.length) return;
    setLinkTargets(records.map((t) => ({ id: t.id, label: t.proposition })));
    setLinkOpen(true);
  };

  const selectedRecords = items.filter((t) => selectedIds.has(t.id));

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>
            <MessageSquareText size={24} color="#a33f30" /> 证词库
          </h1>
          <div className="page-header-sub">
            把“材料说了什么”从引文中析出：标明说话位置、言语行为、模态与极性，并保留支撑命题的原摘录。
          </div>
        </div>
        <div className="page-header-actions">
          <button
            type="button"
            className="btn"
            disabled={selectedRecords.length === 0}
            onClick={() => openLink(selectedRecords)}
          >
            <Link2 size={15} /> 挂接所选{selectedIds.size ? `（${selectedIds.size}）` : ''}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setEditor({ open: true, item: null })}>
            <Plus size={16} /> 新建证词
          </button>
        </div>
      </div>

      <div className="tabs">
        {[
          { value: '', label: '全部证词' },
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

      <div className="toolbar">
        <div className="search-input-wrap">
          <Search size={15} />
          <input
            className="input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索证词命题……"
          />
        </div>
        {query && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setQuery('')}>
            清除
          </button>
        )}
        <div className="toolbar-spacer" />
        <span className="small muted">当前 {items.length} 条</span>
      </div>

      {selectedIds.size > 0 && (
        <div className="batch-bar">
          <span>已选 {selectedIds.size} 条证词</span>
          <div className="row-gap">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelectedIds(new Set())}>
              取消选择
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => openLink(selectedRecords)}>
              <Link2 size={14} /> 挂到论点
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="empty-state">
          <Spinner size={24} />
          <div className="empty-state-desc">正在加载证词……</div>
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<MessageSquareText size={36} />}
          title={query || reviewState ? '没有符合条件的证词' : '尚未析出证词'}
          description="证词是对原始话语的结构化解读。选择一条或多条摘录作为依据，标明说话者位置与言语行为。"
          action={
            <button type="button" className="btn btn-primary" onClick={() => setEditor({ open: true, item: null })}>
              <Plus size={15} /> 新建第一条证词
            </button>
          }
        />
      ) : (
        <div className="excerpt-list">
          {items.map((t) => {
            const busy = reviewBusyId === t.id;
            return (
              <article key={t.id} className={`card testimony-card ${selectedIds.has(t.id) ? 'excerpt-card selected' : ''}`}>
                <div className="excerpt-head" style={{ marginBottom: 6 }}>
                  <input
                    type="checkbox"
                    checked={selectedIds.has(t.id)}
                    onChange={(e) =>
                      setSelectedIds((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(t.id);
                        else next.delete(t.id);
                        return next;
                      })
                    }
                    aria-label="选择此证词"
                  />
                  <div style={{ flex: 1, minWidth: 0 }} />
                  {t.origin && t.origin !== 'human' && <span className="badge badge-blue">来源：{t.origin}</span>}
                  <StatusBadge state={t.reviewState} />
                </div>
                <div className="testimony-proposition">{t.proposition}</div>
                <div className="chip-row">
                  {t.voice && <Tag tone="blue">位置：{t.voice}</Tag>}
                  {t.speechAct && <Tag>{t.speechAct}</Tag>}
                  {t.modality && <Tag>{t.modality}</Tag>}
                  {t.polarity && <Tag tone={t.polarity === '否定' ? 'red' : 'default'}>{t.polarity}</Tag>}
                  {t.timeRaw && <Tag tone="amber">纪年：{t.timeRaw}</Tag>}
                  {t.placeRaw && <Tag tone="green">地望：{t.placeRaw}</Tag>}
                </div>

                {t.excerpts && t.excerpts.length > 0 && (
                  <div className="testimony-excerpts">
                    <div className="small muted">关联原摘录（点击回溯原文锚点）</div>
                    {t.excerpts.map((ex) => (
                      <button
                        key={ex.id}
                        type="button"
                        className="testimony-excerpt-link"
                        onClick={() => onOpenItem(ex.itemId, ex.anchorId)}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div className="quote-text" style={{ fontSize: 14, lineHeight: 1.65 }}>
                            “{ex.quoteText}”
                          </div>
                          <div className="small muted" style={{ marginTop: 2 }}>
                            {ex.source?.title || ''}
                            {ex.source?.locatorLabel ? ` · ${ex.source.locatorLabel}` : ''}
                          </div>
                        </div>
                        <BookOpen size={15} className="muted" style={{ flexShrink: 0, marginTop: 4 }} />
                      </button>
                    ))}
                  </div>
                )}

                <div className="excerpt-card-footer">
                  <div className="row-gap">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setEditor({ open: true, item: t })}
                    >
                      <Edit3 size={13} /> 编辑
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => openLink([t])}>
                      <Link2 size={13} /> 挂到论点
                    </button>
                    {t.excerpts?.[0] && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => onOpenItem(t.excerpts![0].itemId, t.excerpts![0].anchorId)}
                      >
                        <ExternalLink size={13} /> 查看原文
                      </button>
                    )}
                  </div>
                  <div className="row-gap">
                    {t.reviewState !== 'accepted' ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ color: 'var(--green)' }}
                        disabled={busy}
                        onClick={() => void changeReview(t, 'accepted')}
                      >
                        <ShieldCheck size={13} /> 核验采用
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={busy}
                        onClick={() => void changeReview(t, 'unreviewed')}
                      >
                        <RotateCcw size={13} /> 退回未核验
                      </button>
                    )}
                    {t.reviewState !== 'rejected' && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={busy}
                        onClick={() => void changeReview(t, 'rejected')}
                      >
                        否决
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-btn icon-btn-danger"
                      style={{ width: 30, height: 30 }}
                      onClick={() => setDeleteTarget(t)}
                      aria-label="删除证词"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {editor.open && (
        <TestimonyFormModal
          key={editor.item?.id || 'new'}
          projectId={projectId}
          initial={editor.item}
          onClose={() => setEditor({ open: false, item: null })}
          onSaved={() => void load()}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除这条证词？"
        message={deleteTarget ? `将移除证词命题“${deleteTarget.proposition.slice(0, 80)}”，原始摘录仍会保留。` : ''}
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void remove()}
      />

      <LinkEvidenceModal
        open={linkOpen}
        onClose={() => setLinkOpen(false)}
        projectId={projectId}
        targetType="testimony"
        targets={linkTargets}
        onDone={() => setSelectedIds(new Set())}
      />
    </div>
  );
}
