import { useCallback, useEffect, useMemo, useState } from 'react';
import { BookOpen, ChevronDown, ChevronRight, ExternalLink, Plus, Trash2 } from 'lucide-react';
import { api, formatError } from '../api';
import { formatPageLabel } from '../shared/format';
import type { ClaimDetail, ClaimRecord, EvidenceLink, ExcerptCard, TestimonyRecord } from '../shared/types';
import '../workspace.css';
import {
  ConfirmButton, Modal, OriginBadge, ReviewBadge, useMounted, useToast,
} from '../components/workspace/common';
import {
  asDict, asList, normalizeConcept, normalizeQuestion, str,
  type ConceptRecord, type QuestionRecord,
} from '../components/workspace/types';

const STATUS_LABELS: Record<string, string> = {
  open: '待查',
  tentative: '初步支持',
  disputed: '存疑/有争议',
  supported_qualified: '基本成立但有限定',
  supported: '成立',
  revised: '已修正',
  abandoned: '已放弃',
};

const CONFIDENCE_LABELS: Record<string, string> = { high: '高', medium: '中', low: '低' };

const STANCES: Array<{ key: 'support' | 'contradict' | 'qualify' | 'context'; label: string }> = [
  { key: 'support', label: '支持' },
  { key: 'contradict', label: '反对/冲突' },
  { key: 'qualify', label: '限定/修正' },
  { key: 'context', label: '背景' },
];

const INFERENCE_OPTIONS = [
  { value: 'direct', label: '直证 direct' },
  { value: 'circumstantial', label: '旁证 circumstantial' },
  { value: 'analogy', label: '类比 analogy' },
  { value: 'silence', label: '缺载推知 silence' },
];

function locatorOf(excerpt: ExcerptCard): string {
  if (excerpt.source?.locatorLabel) return excerpt.source.locatorLabel;
  const a = excerpt.anchor;
  if (a?.pageLabel) return formatPageLabel(a.pageLabel);
  if (a?.pdfPage) return `PDF 第 ${a.pdfPage} 页`;
  return '';
}

function EvidenceCard({ link, projectId, onOpenItem, onChanged, notify }: {
  link: EvidenceLink;
  projectId: string;
  onOpenItem: (itemId: string, anchorId?: string) => void;
  onChanged: () => Promise<void>;
  notify: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}) {
  const [warrant, setWarrant] = useState(link.warrant || '');
  const [scopeFit, setScopeFit] = useState(link.scopeFit || '');
  const [silenceNote, setSilenceNote] = useState(link.silenceNote || '');
  const [inferenceType, setInferenceType] = useState(link.inferenceType || 'direct');
  const [busy, setBusy] = useState(false);

  useEffect(() => { setWarrant(link.warrant || ''); }, [link.warrant, link.id]);
  useEffect(() => { setScopeFit(link.scopeFit || ''); }, [link.scopeFit, link.id]);
  useEffect(() => { setSilenceNote(link.silenceNote || ''); }, [link.silenceNote, link.id]);
  useEffect(() => { setInferenceType(link.inferenceType || 'direct'); }, [link.inferenceType, link.id]);

  const patch = async (body: Record<string, unknown>, okMsg?: string) => {
    try {
      await api.patch(`/api/projects/${projectId}/evidence/${link.id}`, body);
      if (okMsg) notify(okMsg, 'success');
    } catch (e) {
      notify(formatError(e), 'error');
    }
  };

  const ex = link.excerpt;
  const te = link.testimony;
  const reviewState = ex?.reviewState || te?.reviewState;

  return (
    <div className="ws-ev-card">
      <div className="ws-row-tight">
        <OriginBadge origin={link.origin || ex?.origin || te?.origin} plugin={ex?.originPlugin || te?.originPlugin} />
        <ReviewBadge state={reviewState} />
        {reviewState === 'unreviewed' && <span className="ws-muted-xs" style={{ color: '#926524' }}>未核验勿当已证</span>}
      </div>

      {ex && (
        <>
          <blockquote className="ws-quote">{ex.quoteText}</blockquote>
          <div className="ws-row-tight">
            <span className="small">{ex.source?.title || '未知材料'}</span>
            <span className="ws-muted-xs">{locatorOf(ex)}</span>
          </div>
          {ex.note && <div className="ws-muted-xs">笔记：{ex.note}</div>}
          <div>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => onOpenItem(ex.itemId, ex.anchorId)}>
              <ExternalLink size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />回原页
            </button>
          </div>
        </>
      )}

      {te && (
        <>
          <div style={{ fontWeight: 600, lineHeight: 1.55 }}>{te.proposition}</div>
          <div className="ws-muted-xs">证词 · {te.modality} · {te.voice || '未标明发声者'}</div>
          {te.excerpts && te.excerpts.length > 0 && (
            <details>
              <summary style={{ cursor: 'pointer', fontSize: 12, color: '#496987' }}>展开关联原文（{te.excerpts.length} 条）</summary>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6 }}>
                {te.excerpts.map((sub) => (
                  <div key={sub.id} className="ws-card-soft">
                    <blockquote className="ws-quote" style={{ fontSize: 13 }}>{sub.quoteText}</blockquote>
                    <div className="ws-row-tight" style={{ marginTop: 4 }}>
                      <span className="ws-muted-xs">{sub.source?.title || ''} {locatorOf(sub)}</span>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => onOpenItem(sub.itemId, sub.anchorId)}>回原页</button>
                    </div>
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      )}

      {!ex && !te && <div className="ws-muted-xs">目标摘录/证词已不可读（{link.targetType}: {link.targetId}）</div>}

      <label className="field" style={{ margin: 0 }}>
        <span className="ws-muted-xs">推理担保（warrant）</span>
        <textarea
          className="input textarea ws-textarea-sm"
          value={warrant}
          placeholder="说明这条材料为何能支持/反对/限定该论点…"
          onChange={(e) => setWarrant(e.target.value)}
          onBlur={() => { if (warrant !== (link.warrant || '')) void patch({ warrant }); }}
        />
      </label>

      <div className="ws-row-tight">
        <span className="ws-muted-xs">推理类型</span>
        <select
          className="select ws-select-sm"
          value={inferenceType}
          onChange={async (e) => {
            const val = e.target.value;
            setInferenceType(val);
            await patch({ inferenceType: val }, '推理类型已保存');
            if (val === 'silence') await onChanged();
          }}
        >
          {INFERENCE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>

      {inferenceType === 'silence' && (
        <div className="ws-warn-banner" style={{ fontSize: 12 }}>
          <div>缺载推知须先回答三个前提，并把判断写入下方：</div>
          <ol style={{ margin: '4px 0', paddingLeft: 18 }}>
            <li>文类预期：该文类正常情况下是否应当记录此事？</li>
            <li>保存是否完整：文献是否有残缺、佚失或节略？</li>
            <li>检索异体是否查全：异体字、异名、通假是否均已检索？</li>
          </ol>
          <textarea
            className="input textarea ws-textarea-sm"
            placeholder="把对上述三个问题的回答写进 silenceNote…"
            value={silenceNote}
            onChange={(e) => setSilenceNote(e.target.value)}
            onBlur={() => { if (silenceNote !== (link.silenceNote || '')) void patch({ silenceNote }, '缺载说明已保存'); }}
          />
        </div>
      )}

      <div className="ws-row-tight" style={{ flexWrap: 'nowrap' }}>
        <input
          className="input ws-input-sm"
          style={{ flex: 1 }}
          placeholder="适用范围契合度 scopeFit（如：仅唐初关中）"
          value={scopeFit}
          onChange={(e) => setScopeFit(e.target.value)}
          onBlur={() => { if (scopeFit !== (link.scopeFit || '')) void patch({ scopeFit }); }}
        />
      </div>

      <div className="ws-row" style={{ justifyContent: 'space-between' }}>
        <span className="ws-muted-xs">仅解除关联，不删原摘录/证词</span>
        <ConfirmButton
          label="移除"
          confirmLabel="确认移除关联？"
          className="btn btn-sm btn-ghost"
          onConfirm={async () => {
            setBusy(true);
            try {
              await api.del(`/api/projects/${projectId}/evidence/${link.id}`);
              notify('已解除证据关联（原摘录/证词保留）', 'success');
              await onChanged();
            } catch (e) {
              notify(formatError(e), 'error');
            } finally { setBusy(false); }
          }}
          disabled={busy}
        />
      </div>
    </div>
  );
}

interface PendingEvidence {
  targetType: 'excerpt' | 'testimony';
  targetId: string;
  title: string;
  sub: string;
}

export default function ClaimsView({ projectId, onOpenItem, initialClaimId }: {
  projectId: string;
  onOpenItem: (itemId: string, anchorId?: string) => void;
  initialClaimId?: string | null;
}) {
  const { push: notify, node: toastNode } = useToast();
  const mounted = useMounted();

  const [claims, setClaims] = useState<ClaimRecord[]>([]);
  const [questions, setQuestions] = useState<QuestionRecord[]>([]);
  const [concepts, setConcepts] = useState<ConceptRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState('');
  const [questionFilter, setQuestionFilter] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(initialClaimId || null);
  const [detail, setDetail] = useState<ClaimDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [scopeOpen, setScopeOpen] = useState(false);
  const [conceptsOpen, setConceptsOpen] = useState(false);
  const [newQuestionTitle, setNewQuestionTitle] = useState('');
  const [editingQuestion, setEditingQuestion] = useState<{ id: string; title: string } | null>(null);
  const [conceptForm, setConceptForm] = useState({ name: '', definition: '', scopeNote: '', indicators: '' });

  const [newClaimOpen, setNewClaimOpen] = useState(false);
  const [newClaimForm, setNewClaimForm] = useState({ statement: '', questionId: '', scopeNote: '' });

  const [editingStatement, setEditingStatement] = useState(false);
  const [statementDraft, setStatementDraft] = useState('');
  const [scopeDraft, setScopeDraft] = useState('');

  const [altForm, setAltForm] = useState({ explanation: '', distinguishingEvidence: '' });

  const [addOpen, setAddOpen] = useState(false);
  const [addStance, setAddStance] = useState<'support' | 'contradict' | 'qualify' | 'context'>('support');
  const [addTab, setAddTab] = useState<'excerpt' | 'testimony'>('excerpt');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Array<ExcerptCard | TestimonyRecord>>([]);
  const [searchBusy, setSearchBusy] = useState(false);
  const [pendingMap, setPendingMap] = useState<Record<string, PendingEvidence>>({});
  const [addWarrant, setAddWarrant] = useState('');
  const [addBusy, setAddBusy] = useState(false);

  const pBase = `/api/projects/${projectId}`;

  const loadLists = useCallback(async (cancelled?: () => boolean) => {
    setListError(null);
    try {
      const [cl, q, c] = await Promise.all([
        api.get<unknown>(`${pBase}/claims`),
        api.get<unknown>(`${pBase}/questions`),
        api.get<unknown>(`${pBase}/concepts`),
      ]);
      if (cancelled && cancelled()) return;
      setClaims(asList(cl).map((x) => {
        const d = asDict(x);
        return {
          id: str(d.id), questionId: d.questionId ? str(d.questionId) : (d.question_id ? str(d.question_id) : null),
          statement: str(d.statement), scopeNote: str(d.scopeNote, d.scope_note),
          status: str(d.status, 'open'), confidence: str(d.confidence, 'medium'),
          origin: str(d.origin), batchId: str(d.batchId), createdAt: str(d.createdAt), updatedAt: str(d.updatedAt),
          counts: (d.counts && typeof d.counts === 'object') ? d.counts as ClaimRecord['counts'] : undefined,
          warnings: Array.isArray(d.warnings) ? d.warnings.map(String) : [],
        };
      }));
      setQuestions(asList(q).map(normalizeQuestion));
      setConcepts(asList(c).map(normalizeConcept));
    } catch (e) {
      if (!(cancelled && cancelled())) setListError(formatError(e));
    } finally {
      if (!(cancelled && cancelled())) setLoading(false);
    }
  }, [pBase]);

  const loadDetail = useCallback(async (id: string, silent = false) => {
    if (!silent) setDetailLoading(true);
    try {
      const res = await api.get<ClaimDetail>(`${pBase}/claims/${id}/detail`);
      if (!mounted.current) return;
      setDetail(res);
      setScopeDraft(res.scopeNote || '');
    } catch (e) {
      if (mounted.current) notify(formatError(e), 'error');
    } finally {
      if (!mounted.current) return;
      if (!silent) setDetailLoading(false);
    }
  }, [pBase, mounted, notify]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setDetail(null);
    setSelectedId(initialClaimId || null);
    void loadLists(() => cancelled);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    if (initialClaimId) setSelectedId(initialClaimId);
  }, [initialClaimId]);

  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    let cancelled = false;
    setDetailLoading(true);
    api.get<ClaimDetail>(`${pBase}/claims/${selectedId}/detail`)
      .then((res) => {
        if (cancelled) return;
        setDetail(res);
        setScopeDraft(res.scopeNote || '');
        setEditingStatement(false);
      })
      .catch((e) => { if (!cancelled) notify(formatError(e), 'error'); })
      .finally(() => { if (!cancelled) setDetailLoading(false); });
    return () => { cancelled = true; };
  }, [selectedId, pBase, notify]);

  const filteredClaims = useMemo(() => claims.filter((c) => {
    if (statusFilter && c.status !== statusFilter) return false;
    if (questionFilter && c.questionId !== questionFilter) return false;
    return true;
  }), [claims, statusFilter, questionFilter]);

  useEffect(() => {
    if (!selectedId && filteredClaims.length > 0) setSelectedId(filteredClaims[0].id);
  }, [selectedId, filteredClaims]);

  const runSearch = useCallback(async (q: string, tab: 'excerpt' | 'testimony') => {
    setSearchBusy(true);
    try {
      const url = tab === 'excerpt'
        ? `${pBase}/excerpts${api.qs({ query: q, limit: 60 })}`
        : `${pBase}/testimonies${api.qs({ query: q })}`;
      const res = await api.get<unknown>(url);
      setSearchResults(asList(res) as Array<ExcerptCard | TestimonyRecord>);
    } catch (e) {
      notify(formatError(e), 'error');
    } finally { setSearchBusy(false); }
  }, [pBase, notify]);

  useEffect(() => {
    if (!addOpen) return;
    let cancelled = false;
    setSearchBusy(true);
    const timer = window.setTimeout(() => {
      const url = addTab === 'excerpt'
        ? `${pBase}/excerpts${api.qs({ query: searchQuery, limit: 60 })}`
        : `${pBase}/testimonies${api.qs({ query: searchQuery })}`;
      api.get<unknown>(url)
        .then((res) => { if (!cancelled) setSearchResults(asList(res) as Array<ExcerptCard | TestimonyRecord>); })
        .catch((e) => { if (!cancelled) notify(formatError(e), 'error'); })
        .finally(() => { if (!cancelled) setSearchBusy(false); });
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [addOpen, addTab, searchQuery, pBase, notify]);

  const patchClaim = async (patch: Record<string, unknown>, msg?: string) => {
    if (!detail) return;
    try {
      await api.patch(`${pBase}/claims/${detail.id}`, patch);
      if (msg) notify(msg, 'success');
      await Promise.all([loadDetail(detail.id, true), loadLists()]);
    } catch (e) {
      notify(formatError(e), 'error');
    }
  };

  const createClaim = async () => {
    if (!newClaimForm.statement.trim()) { notify('请填写论点陈述', 'error'); return; }
    try {
      const created = asDict(await api.post(`${pBase}/claims`, {
        statement: newClaimForm.statement.trim(),
        questionId: newClaimForm.questionId || undefined,
        scopeNote: newClaimForm.scopeNote || undefined,
      }));
      const id = str(created.id);
      setNewClaimOpen(false);
      setNewClaimForm({ statement: '', questionId: '', scopeNote: '' });
      await loadLists();
      if (id) setSelectedId(id);
      notify('已新建论点', 'success');
    } catch (e) { notify(formatError(e), 'error'); }
  };

  const addPendingItems = async () => {
    const items = Object.values(pendingMap);
    if (!detail || items.length === 0) return;
    setAddBusy(true);
    let ok = 0;
    const errors: string[] = [];
    for (const item of items) {
      try {
        await api.post(`${pBase}/claims/${detail.id}/evidence`, {
          targetType: item.targetType,
          targetId: item.targetId,
          stance: addStance,
          warrant: addWarrant,
          inferenceType: 'direct',
        });
        ok++;
      } catch (e) {
        errors.push(`${item.title.slice(0, 20)}：${formatError(e)}`);
      }
    }
    setAddBusy(false);
    if (errors.length) notify(`已加入 ${ok} 条，${errors.length} 条失败：${errors[0]}`, 'error');
    else {
      notify(`已加入 ${ok} 条证据到“${STANCES.find((s) => s.key === addStance)?.label}”`, 'success');
      setAddOpen(false);
      setPendingMap({});
    }
    await Promise.all([loadDetail(detail.id, true), loadLists()]);
  };

  const supportGroup = detail?.groups?.support || [];
  const fallbackItemIds = new Set(supportGroup.flatMap((l) => {
    if (l.excerpt?.itemId) return [l.excerpt.itemId];
    if (l.testimony?.excerpts) return l.testimony.excerpts.map((e) => e.itemId);
    return [];
  }));
  const indep = detail?.independence;
  const supportCount = indep?.supportItemCount ?? fallbackItemIds.size;
  const clusterCount = indep?.supportClusterCount ?? (fallbackItemIds.size > 0 ? fallbackItemIds.size : 0);
  const supportLinks = supportGroup.length;
  const singleMaterialNote = Boolean(indep) && supportCount === 1 && supportLinks >= 2;
  const dependentSourcesWarn = Boolean(indep) && supportCount >= 2 && clusterCount < supportCount;
  const sameSourceWarn = dependentSourcesWarn;
  const claimWarnings = detail ? (detail.warnings?.length ? detail.warnings : (claims.find((c) => c.id === detail.id)?.warnings || [])) : [];

  return (
    <div className="ws-root">
      {toastNode}
      <div className="ws-row" style={{ justifyContent: 'space-between' }}>
        <div>
          <h2 className="page-header" style={{ margin: 0 }}>论点与证据</h2>
          <div className="ws-hint">围绕可检验的论点组织支持、反对、限定与背景证据，核对来源独立性与推理担保。</div>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setNewClaimOpen(true)}>
          <Plus size={14} style={{ verticalAlign: '-2px', marginRight: 4 }} />新建论点
        </button>
      </div>

      {listError && <div className="ws-error-banner"><span>{listError}</span><button type="button" className="btn btn-sm" onClick={() => void loadLists()}>重试</button></div>}

      <div className="ws-claims-layout">
        {/* Left column */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button type="button" className="btn btn-sm" style={{ width: '100%' }} onClick={() => setNewClaimOpen(true)}>
              <Plus size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />新建论点
            </button>
            <div className="ws-row-tight">
              <select className="select ws-select-sm" style={{ flex: 1 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="">全部状态</option>
                {Object.entries(STATUS_LABELS).filter(([k]) => k !== 'supported').map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                <option value="supported">成立</option>
              </select>
              <select className="select ws-select-sm" style={{ flex: 1 }} value={questionFilter} onChange={(e) => setQuestionFilter(e.target.value)}>
                <option value="">全部问题</option>
                {questions.map((q) => <option key={q.id} value={q.id}>{q.title.slice(0, 14)}</option>)}
              </select>
            </div>

            {loading ? <div className="ws-hint">加载论点中…</div> : filteredClaims.length === 0 ? (
              <div className="empty-state small">暂无符合条件的论点</div>
            ) : filteredClaims.map((c) => {
              const counts = c.counts || { support: 0, contradict: 0, qualify: 0, context: 0 };
              return (
                <button
                  key={c.id}
                  type="button"
                  className={`ws-claim-item${selectedId === c.id ? ' active' : ''}`}
                  onClick={() => setSelectedId(c.id)}
                >
                  <div className="ws-clamp-2" style={{ fontWeight: 500, fontSize: 13 }}>{c.statement}</div>
                  <div className="ws-row-tight" style={{ justifyContent: 'space-between' }}>
                    <span className="badge badge-muted" style={{ fontSize: 11 }}>{STATUS_LABELS[c.status] || c.status}</span>
                    <span className="ws-row-tight" style={{ gap: 4 }}>
                      <span className="badge badge-green" title="支持">支 {counts.support}</span>
                      <span className="badge badge-red" title="反对">反 {counts.contradict}</span>
                      <span className="badge badge-amber" title="限定">限 {counts.qualify}</span>
                      {c.warnings && c.warnings.length > 0 && (
                        <span style={{ color: '#a64336', fontWeight: 700, fontSize: 12 }} title={c.warnings.join('\n')}>●</span>
                      )}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="ws-card">
            <button type="button" className="ws-row" style={{ justifyContent: 'space-between', width: '100%', background: 'none', border: 'none', padding: 0, cursor: 'pointer' }} onClick={() => setScopeOpen((v) => !v)}>
              <strong className="small">研究问题（{questions.length}）</strong>
              {scopeOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            </button>
            {scopeOpen && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
                <div className="ws-row-tight">
                  <input className="input ws-input-sm" style={{ flex: 1 }} placeholder="新问题标题" value={newQuestionTitle} onChange={(e) => setNewQuestionTitle(e.target.value)} />
                  <button type="button" className="btn btn-sm" disabled={!newQuestionTitle.trim()} onClick={async () => {
                    try {
                      await api.post(`${pBase}/questions`, { title: newQuestionTitle.trim() });
                      setNewQuestionTitle('');
                      await loadLists();
                    } catch (e) { notify(formatError(e), 'error'); }
                  }}>添加</button>
                </div>
                {questions.map((q) => (
                  <div key={q.id} className="ws-card-soft" style={{ padding: '6px 8px' }}>
                    {editingQuestion?.id === q.id ? (
                      <input
                        className="input ws-input-sm" autoFocus value={editingQuestion.title}
                        onChange={(e) => setEditingQuestion({ id: q.id, title: e.target.value })}
                        onBlur={async () => {
                          const title = editingQuestion.title.trim();
                          setEditingQuestion(null);
                          if (title && title !== q.title) {
                            try { await api.patch(`${pBase}/questions/${q.id}`, { title }); await loadLists(); }
                            catch (e) { notify(formatError(e), 'error'); }
                          }
                        }}
                        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                      />
                    ) : (
                      <div className="ws-row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
                        <span className="small" style={{ cursor: 'text', flex: 1 }} title="点击重命名" onClick={() => setEditingQuestion({ id: q.id, title: q.title })}>{q.title}</span>
                        <ConfirmButton
                          label="删" confirmLabel="确认？" className="btn btn-sm btn-ghost"
                          onConfirm={async () => {
                            try { await api.del(`${pBase}/questions/${q.id}`); await loadLists(); }
                            catch (e) { notify(formatError(e), 'error'); }
                          }}
                        />
                      </div>
                    )}
                    {q.scopeNote && <div className="ws-muted-xs">{q.scopeNote}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="ws-card">
            <button type="button" className="ws-row" style={{ justifyContent: 'space-between', width: '100%', background: 'none', border: 'none', padding: 0, cursor: 'pointer' }} onClick={() => setConceptsOpen((v) => !v)}>
              <strong className="small">概念表（{concepts.length}）</strong>
              {conceptsOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            </button>
            {conceptsOpen && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
                <div className="ws-hint">明确概念的操作化定义与时空适用范围，防止把现代概念时代错置。</div>
                {concepts.map((c) => (
                  <div key={c.id} className="ws-card-soft">
                    <div className="small" style={{ fontWeight: 600 }}>{c.name}</div>
                    <div className="ws-muted-xs">定义：{c.definition || '—'}</div>
                    {c.scopeNote && <div className="ws-muted-xs">适用范围：{c.scopeNote}</div>}
                    {c.indicators && <div className="ws-muted-xs">可观察指标：{c.indicators}</div>}
                  </div>
                ))}
                <input className="input ws-input-sm" placeholder="概念名称（如：坊郭户）" value={conceptForm.name} onChange={(e) => setConceptForm({ ...conceptForm, name: e.target.value })} />
                <textarea className="input textarea ws-textarea-sm" placeholder="定义" value={conceptForm.definition} onChange={(e) => setConceptForm({ ...conceptForm, definition: e.target.value })} />
                <input className="input ws-input-sm" placeholder="适用范围（时空）" value={conceptForm.scopeNote} onChange={(e) => setConceptForm({ ...conceptForm, scopeNote: e.target.value })} />
                <input className="input ws-input-sm" placeholder="可观察指标（如：在籍、纳课、住城）" value={conceptForm.indicators} onChange={(e) => setConceptForm({ ...conceptForm, indicators: e.target.value })} />
                <button type="button" className="btn btn-sm btn-primary" disabled={!conceptForm.name.trim()} onClick={async () => {
                  try {
                    await api.post(`${pBase}/concepts`, conceptForm);
                    setConceptForm({ name: '', definition: '', scopeNote: '', indicators: '' });
                    await loadLists();
                    notify('概念已新建', 'success');
                  } catch (e) { notify(formatError(e), 'error'); }
                }}>新建概念</button>
              </div>
            )}
          </div>
        </div>

        {/* Right workspace */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
          {!selectedId ? (
            <div className="ws-card empty-state">请选择左侧论点，或点击“新建论点”开始组织证据链。</div>
          ) : detailLoading && !detail ? (
            <div className="ws-card ws-hint">正在加载论点详情…</div>
          ) : detail ? (
            <>
              {claimWarnings.length > 0 && (
                <div>
                  <div className="ws-h4" style={{ color: '#875f22' }}>论点提醒（{claimWarnings.length}）</div>
                  <ul className="ws-warning-list">
                    {claimWarnings.map((w, i) => <li key={i}>{w}</li>)}
                  </ul>
                </div>
              )}

              <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {editingStatement ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <textarea className="input textarea" rows={3} value={statementDraft} onChange={(e) => setStatementDraft(e.target.value)} />
                    <div className="ws-row-tight">
                      <button type="button" className="btn btn-sm btn-primary" onClick={async () => {
                        if (!statementDraft.trim()) return;
                        await patchClaim({ statement: statementDraft.trim() }, '论点陈述已更新');
                        setEditingStatement(false);
                      }}>保存陈述</button>
                      <button type="button" className="btn btn-sm" onClick={() => { setEditingStatement(false); setStatementDraft(detail.statement); }}>取消</button>
                    </div>
                  </div>
                ) : (
                  <div className="ws-row" style={{ alignItems: 'flex-start', justifyContent: 'space-between' }}>
                    <h3 style={{ margin: 0, fontSize: 19, lineHeight: 1.55, flex: 1 }}>{detail.statement}</h3>
                    <button type="button" className="btn btn-sm" onClick={() => { setStatementDraft(detail.statement); setEditingStatement(true); }}>编辑陈述</button>
                  </div>
                )}

                <div className="ws-row">
                  <label className="ws-row-tight">状态
                    <select className="select" value={detail.status} onChange={(e) => void patchClaim({ status: e.target.value }, '状态已保存')}>
                      {Object.entries(STATUS_LABELS).filter(([k]) => k !== 'supported' || detail.status === 'supported').map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </label>
                  <label className="ws-row-tight">确信度
                    <select className="select" value={detail.confidence} onChange={(e) => void patchClaim({ confidence: e.target.value }, '确信度已保存')}>
                      {Object.entries(CONFIDENCE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </label>
                  <label className="ws-row-tight">关联问题
                    <select className="select ws-select-sm" value={detail.questionId || ''} onChange={(e) => void patchClaim({ questionId: e.target.value || null })}>
                      <option value="">未关联</option>
                      {questions.map((q) => <option key={q.id} value={q.id}>{q.title}</option>)}
                    </select>
                  </label>
                </div>

                <div className="field" style={{ margin: 0 }}>
                  <span className="small muted">时空 / 范围边界（scopeNote）</span>
                  <div className="ws-row-tight" style={{ alignItems: 'flex-start' }}>
                    <textarea className="input textarea" rows={2} style={{ flex: 1 }} placeholder="写明适用朝代、地域、人群与制度范围…" value={scopeDraft} onChange={(e) => setScopeDraft(e.target.value)} />
                    <button type="button" className="btn btn-sm" disabled={scopeDraft === (detail.scopeNote || '')} onClick={() => void patchClaim({ scopeNote: scopeDraft }, '范围边界已保存')}>保存范围</button>
                  </div>
                </div>

                <div className={`ws-independence${sameSourceWarn ? ' ws-independence-warn' : ''}`}>
                  <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <BookOpen size={15} />
                    支持材料涉及 {supportCount} 份材料，去重后推定 {clusterCount} 个独立来源簇（已考虑来源取材/转引关系）
                  </div>
                  {dependentSourcesWarn && <div style={{ fontWeight: 600 }}>多份支持材料之间存在取材或引用关系，不能全部算作独立互证；请到“关系”或“对读考证台”核对。</div>}
                  {singleMaterialNote && <div className="small muted">多条支持摘录出自同一份材料，属于同一出处的多处文字，本身不等于多方独立互证。</div>}
                  {supportCount === 0 && <div className="small">暂无支持证据或支持证据尚未绑定材料。</div>}
                </div>

                <div className="ws-row" style={{ justifyContent: 'space-between' }}>
                  <span className="small muted">共 {Object.values(detail.groups || {}).reduce((s, arr) => s + (arr?.length || 0), 0)} 条证据链接</span>
                  <button type="button" className="btn btn-sm" onClick={() => { setPendingMap({}); setAddOpen(true); }}>添加证据</button>
                </div>
              </div>

              <div className="ws-lanes">
                {STANCES.map((s) => {
                  const links = detail.groups?.[s.key] || [];
                  return (
                    <div key={s.key} className={`ws-lane ws-lane-${s.key}`}>
                      <div className="ws-row" style={{ justifyContent: 'space-between' }}>
                        <strong>{s.label}</strong>
                        <span className="badge badge-muted">{links.length}</span>
                      </div>
                      {links.length === 0 && <div className="ws-hint">暂无{s.label}证据</div>}
                      {links.map((link) => (
                        <EvidenceCard
                          key={link.id}
                          link={link}
                          projectId={projectId}
                          onOpenItem={onOpenItem}
                          onChanged={() => loadDetail(detail.id, true)}
                          notify={notify}
                        />
                      ))}
                    </div>
                  );
                })}
              </div>

              <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <h3 className="section-title" style={{ margin: 0 }}>替代解释</h3>
                <div className="ws-hint">记录同样能解释现有材料的其他解释路径，以及什么证据能区分主解释与替代解释。</div>
                {(detail.alternatives || []).map((alt) => (
                  <div key={alt.id} className="ws-card-soft ws-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{alt.explanation}</div>
                      <div className="small muted">区分证据：{alt.distinguishingEvidence || '尚未填写'}</div>
                    </div>
                    <ConfirmButton
                      label="删除" confirmLabel="确认删除？"
                      onConfirm={async () => {
                        try {
                          await api.del(`${pBase}/alternatives/${alt.id}`);
                          await loadDetail(detail.id, true);
                        } catch (e) { notify(formatError(e), 'error'); }
                      }}
                    />
                  </div>
                ))}
                <textarea className="input textarea" rows={2} placeholder="替代解释内容…" value={altForm.explanation} onChange={(e) => setAltForm({ ...altForm, explanation: e.target.value })} />
                <input className="input" placeholder="什么证据能区分主解释与该替代解释？" value={altForm.distinguishingEvidence} onChange={(e) => setAltForm({ ...altForm, distinguishingEvidence: e.target.value })} />
                <div>
                  <button type="button" className="btn btn-sm btn-primary" disabled={!altForm.explanation.trim()} onClick={async () => {
                    try {
                      await api.post(`${pBase}/claims/${detail.id}/alternatives`, altForm);
                      setAltForm({ explanation: '', distinguishingEvidence: '' });
                      await loadDetail(detail.id, true);
                    } catch (e) { notify(formatError(e), 'error'); }
                  }}>新增替代解释</button>
                </div>
              </div>
            </>
          ) : (
            <div className="ws-card empty-state">未能加载论点详情</div>
          )}
        </div>
      </div>

      {newClaimOpen && (
        <Modal title="新建论点" onClose={() => setNewClaimOpen(false)}>
          <label className="field">论点陈述（statement）
            <textarea className="textarea" rows={3} value={newClaimForm.statement} onChange={(e) => setNewClaimForm({ ...newClaimForm, statement: e.target.value })} placeholder="用一句可检验的陈述表达论点" />
          </label>
          <label className="field">关联研究问题
            <select className="select" value={newClaimForm.questionId} onChange={(e) => setNewClaimForm({ ...newClaimForm, questionId: e.target.value })}>
              <option value="">暂不关联</option>
              {questions.map((q) => <option key={q.id} value={q.id}>{q.title}</option>)}
            </select>
          </label>
          <label className="field">时空/范围边界
            <input className="input" value={newClaimForm.scopeNote} onChange={(e) => setNewClaimForm({ ...newClaimForm, scopeNote: e.target.value })} placeholder="如：唐贞观年间（627–649）关中地区" />
          </label>
          <div className="ws-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={() => setNewClaimOpen(false)}>取消</button>
            <button type="button" className="btn btn-primary" onClick={() => void createClaim()}>创建</button>
          </div>
        </Modal>
      )}

      {addOpen && detail && (
        <Modal title={`为论点添加证据：${detail.statement.slice(0, 36)}`} onClose={() => setAddOpen(false)} wide>
          <div className="ws-row">
            <span className="small">证据立场</span>
            <select className="select" value={addStance} onChange={(e) => setAddStance(e.target.value as typeof addStance)}>
              {STANCES.map((s) => <option key={s.key} value={s.key}>{s.label}（{s.key}）</option>)}
            </select>
            <div className="tabs" style={{ marginLeft: 12 }}>
              <button type="button" className={`tab${addTab === 'excerpt' ? ' active' : ''}`} onClick={() => setAddTab('excerpt')}>摘录</button>
              <button type="button" className={`tab${addTab === 'testimony' ? ' active' : ''}`} onClick={() => setAddTab('testimony')}>证词</button>
            </div>
          </div>
          <div className="ws-row-tight">
            <input className="input" style={{ flex: 1 }} placeholder={addTab === 'excerpt' ? '搜索摘录原文、笔记、标签…' : '搜索证词命题…'} value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} />
            <button type="button" className="btn btn-sm" onClick={() => void runSearch(searchQuery, addTab)} disabled={searchBusy}>搜索</button>
          </div>

          <div className="ws-grid-2" style={{ gridTemplateColumns: '1.3fr 1fr' }}>
            <div className="ws-list-scroll" style={{ maxHeight: 360 }}>
              {searchBusy && <div className="ws-hint">搜索中…</div>}
              {!searchBusy && searchResults.length === 0 && <div className="empty-state small">未找到匹配条目</div>}
              {!searchBusy && searchResults.map((item) => {
                const isEx = addTab === 'excerpt';
                const ex = item as ExcerptCard;
                const te = item as TestimonyRecord;
                const targetId = item.id;
                const key = `${isEx ? 'excerpt' : 'testimony'}:${targetId}`;
                const selected = Boolean(pendingMap[key]);
                return (
                  <div
                    key={key}
                    className={`ws-pick-item${selected ? ' selected' : ''}`}
                    onClick={() => {
                      const next = { ...pendingMap };
                      if (selected) delete next[key];
                      else next[key] = {
                        targetType: isEx ? 'excerpt' : 'testimony',
                        targetId,
                        title: isEx ? ex.quoteText : te.proposition,
                        sub: isEx ? (ex.source?.title || '') : `证词 · ${te.reviewState === 'accepted' ? '已核验' : '未核验'}`,
                      };
                      setPendingMap(next);
                    }}
                  >
                    <input type="checkbox" checked={selected} readOnly style={{ marginTop: 4 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12.5, lineHeight: 1.5 }} className="ws-clamp-2">{isEx ? ex.quoteText : te.proposition}</div>
                      <div className="ws-muted-xs">{isEx ? `${ex.source?.title || ''} ${ex.source?.locatorLabel || ''} · ${ex.reviewState === 'unreviewed' ? '未核验' : '已核'}` : `证词 · ${te.reviewState === 'unreviewed' ? '未核验' : te.reviewState}`}</div>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="ws-card-soft" style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 360, overflow: 'auto' }}>
              <strong className="small">待添加清单（{Object.keys(pendingMap).length}）</strong>
              {Object.entries(pendingMap).map(([key, item]) => (
                <div key={key} className="ws-row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
                  <span className="ws-muted-xs" style={{ flex: 1 }}>{item.title.slice(0, 44)}</span>
                  <button type="button" className="ws-icon-btn" onClick={() => {
                    const next = { ...pendingMap }; delete next[key]; setPendingMap(next);
                  }}><Trash2 size={12} /></button>
                </div>
              ))}
              {Object.keys(pendingMap).length === 0 && <div className="ws-hint">点击左侧条目勾选，可批量选择多条。</div>}
            </div>
          </div>

          <label className="field">统一推理担保（warrant）
            <textarea className="textarea" rows={3} placeholder="说明这批证据如何指向该论点（后续可逐条修改）" value={addWarrant} onChange={(e) => setAddWarrant(e.target.value)} />
          </label>
          <div className="ws-row" style={{ justifyContent: 'space-between' }}>
            <span className="ws-hint">将以“{STANCES.find((s) => s.key === addStance)?.label}”立场逐条提交到当前论点</span>
            <div className="ws-row-tight">
              <button type="button" className="btn" onClick={() => setAddOpen(false)}>取消</button>
              <button type="button" className="btn btn-primary" disabled={addBusy || Object.keys(pendingMap).length === 0} onClick={() => void addPendingItems()}>
                {addBusy ? '提交中…' : `添加 ${Object.keys(pendingMap).length} 条证据`}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
