import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ExternalLink, Plus, Trash2 } from 'lucide-react';
import { api, formatError } from '../api';
import { formatPageLabel } from '../shared/format';
import type { ExcerptCard, SourceRelation, SourceRecord, TestimonyRecord } from '../shared/types';
import '../workspace.css';
import { ConfirmButton, Modal, ReviewBadge, useToast } from '../components/workspace/common';
import {
  asDict, asList, boardColumnsFromRaw, normalizeBoard, normalizeBoardRow, normalizeColumnRef,
  str, type BoardColumnRef, type BoardRecord, type BoardRowRecord,
} from '../components/workspace/types';

interface HydratedColumn {
  ref: BoardColumnRef;
  excerpt: ExcerptCard | null;
  testimony: TestimonyRecord | null;
  source: Record<string, unknown>;
}

const SUGGESTED_LABELS = ['时间', '地点', '人物称谓', '核心动作', '数字/税额', '关键措辞', '异文/缺载'];

export default function CompareView({ projectId, onOpenItem }: {
  projectId: string;
  onOpenItem: (itemId: string, anchorId?: string) => void;
}) {
  const { push: notify, node: toastNode } = useToast();
  const pBase = `/api/projects/${projectId}`;

  const [boards, setBoards] = useState<BoardRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [board, setBoard] = useState<BoardRecord | null>(null);
  const [hydrated, setHydrated] = useState<HydratedColumn[]>([]);
  const [rows, setRows] = useState<BoardRowRecord[]>([]);
  const [notes, setNotes] = useState('');
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [relations, setRelations] = useState<SourceRelation[]>([]);
  const [sources, setSources] = useState<SourceRecord[]>([]);

  const [newBoardOpen, setNewBoardOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newColSearch, setNewColSearch] = useState('');
  const [newColResults, setNewColResults] = useState<ExcerptCard[]>([]);
  const [newColSelected, setNewColSelected] = useState<Record<string, ExcerptCard>>({});

  const [addColOpen, setAddColOpen] = useState(false);
  const [colSearch, setColSearch] = useState('');
  const [colResults, setColResults] = useState<ExcerptCard[]>([]);
  const [colSelected, setColSelected] = useState<Record<string, ExcerptCard>>({});

  const [newRowLabel, setNewRowLabel] = useState('');
  const [toClaimOpen, setToClaimOpen] = useState(false);
  const [claimStatement, setClaimStatement] = useState('');
  const [claimWarrant, setClaimWarrant] = useState('');
  const [claimStance, setClaimStance] = useState<'support' | 'contradict' | 'qualify' | 'context'>('support');
  const [claimExcerptIds, setClaimExcerptIds] = useState<string[]>([]);
  const [claimBusy, setClaimBusy] = useState(false);

  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});

  const loadBoards = useCallback(async (isCancelled?: () => boolean) => {
    try {
      const res = await api.get<unknown>(`${pBase}/boards`);
      if (isCancelled && isCancelled()) return;
      const list = asList(res).map(normalizeBoard);
      setBoards(list);
      setSelectedId((prev) => prev && list.some((b) => b.id === prev) ? prev : (list[0]?.id || null));
    } catch (e) {
      if (!(isCancelled && isCancelled())) notify(formatError(e), 'error');
    }
  }, [pBase, notify]);

  useEffect(() => {
    let cancelled = false;
    setBoard(null);
    setSelectedId(null);
    void loadBoards(() => cancelled);
    api.get<unknown>(`${pBase}/relations`).then((r) => { if (!cancelled) setRelations(asList(r) as unknown as SourceRelation[]); }).catch(() => undefined);
    api.get<unknown>(`${pBase}/sources`).then((r) => { if (!cancelled) setSources(asList(r) as unknown as SourceRecord[]); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [pBase, loadBoards]);

  const loadBoardDetail = useCallback(async (boardId: string, isCancelled?: () => boolean) => {
    setLoadingDetail(true);
    try {
      const [detailRaw, rawBoard] = await Promise.all([
        api.get<unknown>(`${pBase}/boards/${boardId}/detail`),
        api.get<unknown>(`${pBase}/boards/${boardId}`).catch(() => null),
      ]);
      if (isCancelled && isCancelled()) return;
      const dd = asDict(detailRaw);
      const boardInfo = normalizeBoard(dd.board || rawBoard || { id: boardId });

      const rawCols = rawBoard ? boardColumnsFromRaw(rawBoard) : [];
      const detailCols = asList(dd.columns).map((entry) => {
        const e = asDict(entry);
        const ref = normalizeColumnRef(entry);
        const excerpt = (e.excerpt && typeof e.excerpt === 'object' ? e.excerpt : null) as ExcerptCard | null;
        const testimony = (e.testimony && typeof e.testimony === 'object' ? e.testimony : null) as TestimonyRecord | null;
        const source = asDict(e.source || excerpt?.source || testimony?.excerpts?.[0]?.source || {});
        return { ref, excerpt, testimony, source };
      }).filter((c): c is HydratedColumn => Boolean(c.ref));

      let ordered: HydratedColumn[];
      if (rawCols.length > 0) {
        const used = new Set<number>();
        ordered = rawCols.map((rc) => {
          let idx = detailCols.findIndex((dc, i) => !used.has(i) && dc.ref.id === rc.id);
          if (idx < 0) idx = detailCols.findIndex((dc, i) => !used.has(i) && dc.ref.refId === rc.refId && dc.ref.kind === rc.kind);
          if (idx < 0) return { ref: rc, excerpt: null, testimony: null, source: {} };
          used.add(idx);
          const found = detailCols[idx];
          return { ...found, ref: { id: rc.id, kind: rc.kind, refId: rc.refId } };
        });
      } else {
        ordered = detailCols;
      }

      const finalBoard = { ...boardInfo, id: boardId, columns: ordered.map((c) => c.ref) };
      if (rawBoard) {
        const rb = normalizeBoard(rawBoard);
        finalBoard.title = rb.title || finalBoard.title;
        finalBoard.notes = rb.notes || finalBoard.notes;
      }

      setBoard(finalBoard);
      setHydrated(ordered);
      setNotes(finalBoard.notes);
      const normalizedRows = asList(dd.rows).map(normalizeBoardRow);
      setRows(normalizedRows);
      const nd: Record<string, string> = {};
      for (const c of ordered) {
        if (c.excerpt) nd[c.excerpt.id] = c.excerpt.note || '';
      }
      setNoteDrafts(nd);
    } catch (e) {
      if (!(isCancelled && isCancelled())) notify(formatError(e), 'error');
    } finally {
      if (!(isCancelled && isCancelled())) setLoadingDetail(false);
    }
  }, [pBase, notify]);

  useEffect(() => {
    if (!selectedId) { setBoard(null); setHydrated([]); setRows([]); return; }
    let cancelled = false;
    void loadBoardDetail(selectedId, () => cancelled);
    return () => { cancelled = true; };
  }, [selectedId, loadBoardDetail]);

  useEffect(() => {
    if (!newBoardOpen) return;
    let cancelled = false;
    const t = window.setTimeout(() => {
      api.get<unknown>(`${pBase}/excerpts${api.qs({ query: newColSearch, limit: 50 })}`)
        .then((r) => { if (!cancelled) setNewColResults(asList(r) as unknown as ExcerptCard[]); })
        .catch((e) => { if (!cancelled) notify(formatError(e), 'error'); });
    }, 220);
    return () => { cancelled = true; window.clearTimeout(t); };
  }, [newBoardOpen, newColSearch, pBase, notify]);

  useEffect(() => {
    if (!addColOpen) return;
    let cancelled = false;
    const t = window.setTimeout(() => {
      api.get<unknown>(`${pBase}/excerpts${api.qs({ query: colSearch, limit: 50 })}`)
        .then((r) => { if (!cancelled) setColResults(asList(r) as unknown as ExcerptCard[]); })
        .catch((e) => { if (!cancelled) notify(formatError(e), 'error'); });
    }, 220);
    return () => { cancelled = true; window.clearTimeout(t); };
  }, [addColOpen, colSearch, pBase, notify]);

  const saveColumns = async (nextCols: BoardColumnRef[]) => {
    if (!board) return;
    try {
      await api.patch(`${pBase}/boards/${board.id}`, { columns: nextCols.map((c) => ({ id: c.id, kind: c.kind, refId: c.refId })) });
      await loadBoardDetail(board.id);
    } catch (e) { notify(formatError(e), 'error'); }
  };

  const moveColumn = (index: number, dir: -1 | 1) => {
    if (!board) return;
    const next = [...board.columns];
    const target = index + dir;
    if (target < 0 || target >= next.length) return;
    const tmp = next[index]; next[index] = next[target]; next[target] = tmp;
    setBoard({ ...board, columns: next });
    void saveColumns(next);
  };

  const saveRow = async (row: BoardRowRecord, overrideCells?: Record<string, string>, label?: string) => {
    if (!board) return;
    const cells = overrideCells || row.cells;
    try {
      await api.patch(`${pBase}/boards/${board.id}/rows/${row.id}`, { label: label ?? row.label, cells });
    } catch (e) { notify(formatError(e), 'error'); }
  };

  const addRow = async (label: string) => {
    if (!board || !label.trim()) return;
    const cells: Record<string, string> = {};
    for (const c of board.columns) cells[c.id] = '';
    try {
      await api.post(`${pBase}/boards/${board.id}/rows`, { label: label.trim(), cells });
      setNewRowLabel('');
      await loadBoardDetail(board.id);
    } catch (e) { notify(formatError(e), 'error'); }
  };

  const moveRow = async (index: number, dir: -1 | 1) => {
    if (!board) return;
    const target = index + dir;
    if (target < 0 || target >= rows.length) return;
    const next = [...rows];
    const tmp = next[index]; next[index] = next[target]; next[target] = tmp;
    setRows(next);
    try {
      await Promise.all([
        api.patch(`${pBase}/boards/${board.id}/rows/${next[index].id}`, { label: next[index].label, cells: next[index].cells, sortOrder: index, order: index }),
        api.patch(`${pBase}/boards/${board.id}/rows/${target}.id`, { label: next[target].label, cells: next[target].cells, sortOrder: target, order: target }),
      ]);
    } catch (e) { notify(formatError(e), 'error'); }
  };

  const createBoard = async () => {
    if (!newTitle.trim()) { notify('请填写对读板标题', 'error'); return; }
    const cols = Object.values(newColSelected).map((ex) => ({ id: crypto.randomUUID(), kind: 'excerpt', refId: ex.id }));
    try {
      const created = asDict(await api.post(`${pBase}/boards`, { title: newTitle.trim(), columns: cols }));
      setNewBoardOpen(false);
      setNewTitle('');
      setNewColSelected({});
      await loadBoards();
      const id = str(created.id);
      if (id) setSelectedId(id);
      notify('对读板已创建', 'success');
    } catch (e) { notify(formatError(e), 'error'); }
  };

  const addSelectedColumns = async () => {
    if (!board) return;
    const additions: BoardColumnRef[] = Object.values(colSelected).map((ex) => ({
      id: crypto.randomUUID(), kind: 'excerpt', refId: ex.id,
    }));
    await saveColumns([...board.columns, ...additions]);
    setAddColOpen(false);
    setColSelected({});
  };

  const boardExcerptIds = useMemo(() => hydrated.filter((h) => h.excerpt).map((h) => h.excerpt!.id), [hydrated]);

  const convertToClaim = async () => {
    if (!claimStatement.trim()) { notify('请填写论点陈述', 'error'); return; }
    setClaimBusy(true);
    try {
      const created = asDict(await api.post(`${pBase}/claims`, { statement: claimStatement.trim() }));
      const claimId = str(created.id);
      if (claimId) {
        for (const eid of claimExcerptIds) {
          await api.post(`${pBase}/claims/${claimId}/evidence`, {
            targetType: 'excerpt', targetId: eid, stance: claimStance, warrant: claimWarrant || '由对读考证台分歧对齐表转写',
          });
        }
      }
      notify('已创建论点并挂载所选摘录', 'success');
      setToClaimOpen(false);
      setClaimStatement('');
      setClaimWarrant('');
    } catch (e) { notify(formatError(e), 'error'); } finally { setClaimBusy(false); }
  };

  const depHintFor = (itemId: string | undefined): string[] => {
    if (!itemId) return [];
    const shortTitle = (id: string) => {
      const t = sources.find((s) => s.id === id)?.title || '相关材料';
      return t.length > 14 ? `${t.slice(0, 13)}…` : t;
    };
    const hints: string[] = [];
    for (const r of relations) {
      if (r.fromItemId === itemId) {
        hints.push(r.relationType === 'common_source'
          ? `与《${shortTitle(r.toItemId)}》可能同源（待考）`
          : `本材料${r.relationType === 'cites' ? '引用' : '取材自'}《${shortTitle(r.toItemId)}》`);
      } else if (r.toItemId === itemId) {
        hints.push(r.relationType === 'common_source'
          ? `与《${shortTitle(r.fromItemId)}》可能同源（待考）`
          : `被《${shortTitle(r.fromItemId)}》${r.relationType === 'cites' ? '引用' : '取材'}（不计独立互证）`);
      }
    }
    return hints;
  };

  return (
    <div className="ws-root">
      {toastNode}
      <div className="ws-row" style={{ justifyContent: 'space-between' }}>
        <div>
          <h2 className="page-header" style={{ margin: 0 }}>对读考证台</h2>
          <div className="ws-hint">将同一事件的多份材料并排比对原文、版本与措辞分歧，再把考证结论沉淀为论点。</div>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setNewBoardOpen(true)}><Plus size={14} style={{ verticalAlign: '-2px' }} /> 新建对读板</button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '220px minmax(0, 1fr)', gap: 14, alignItems: 'start' }} className="ws-compare-outer">
        <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="ws-h3">对读板（{boards.length}）</div>
          {boards.length === 0 && <div className="ws-hint">尚无对读板</div>}
          {boards.map((b) => (
            <div key={b.id} className={`ws-claim-item${selectedId === b.id ? ' active' : ''}`}>
              <div className="ws-row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
                <span style={{ cursor: 'pointer', flex: 1, fontWeight: 500, fontSize: 13 }} onClick={() => setSelectedId(b.id)}>{b.title || '未命名对读板'}</span>
                <ConfirmButton
                  label="×" confirmLabel="删？"
                  className="btn btn-sm btn-ghost"
                  onConfirm={async () => {
                    try {
                      await api.del(`${pBase}/boards/${b.id}`);
                      await loadBoards();
                    } catch (e) { notify(formatError(e), 'error'); }
                  }}
                />
              </div>
            </div>
          ))}
        </div>

        <div style={{ minWidth: 0 }}>
          {!selectedId || !board ? (
            <div className="ws-card empty-state">{loadingDetail ? '加载对读板…' : '请新建或选择一个对读板开始并排考证。'}</div>
          ) : (
            <div className="ws-compare-layout">
              <div className="ws-card">
                <div className="ws-row" style={{ justifyContent: 'space-between' }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: 17 }}>{board.title}</h3>
                    <span className="ws-hint">{hydrated.length} 列 · {rows.length} 行对齐要素</span>
                  </div>
                  <div className="ws-row-tight">
                    <button type="button" className="btn btn-sm" onClick={() => setAddColOpen(true)}>添加列</button>
                    <button type="button" className="btn btn-sm btn-primary" onClick={() => {
                      setClaimExcerptIds(boardExcerptIds);
                      setToClaimOpen(true);
                    }}>将分歧结论转为论点</button>
                  </div>
                </div>
              </div>

              <div className="ws-columns-scroll">
                {hydrated.map((col, index) => {
                  const ex = col.excerpt;
                  const te = col.testimony;
                  const src = col.source || {};
                  const itemSourceTitle = col.ref.kind === 'item' ? sources.find((s) => s.id === col.ref.refId)?.title : undefined;
                  const title = str(ex?.source?.title, src.title, itemSourceTitle, '未加载来源');
                  const genre = str(ex?.source?.genre, src.genre);
                  const year = str(ex?.source?.publishYear, src.publishYear);
                  const edition = str(ex?.source?.editionTitle, src.editionTitle);
                  const itemId = ex?.itemId || (str(src.itemId) || undefined);
                  const loc = ex ? (ex.source?.locatorLabel || (ex.anchor?.pageLabel ? formatPageLabel(ex.anchor.pageLabel) : ex.anchor?.pdfPage ? `PDF 第 ${ex.anchor.pdfPage} 页` : '')) : '';
                  const deps = depHintFor(itemId);
                  return (
                    <div key={col.ref.id} className="ws-col-card">
                      <div className="ws-row-tight" style={{ justifyContent: 'space-between' }}>
                        <span className="ws-muted-xs">列 {index + 1} · {col.ref.kind === 'excerpt' ? '摘录' : col.ref.kind === 'testimony' ? '证词' : '材料'}</span>
                        <div className="ws-row-tight" style={{ gap: 2 }}>
                          <button type="button" className="icon-btn" title="左移列" disabled={index === 0} onClick={() => moveColumn(index, -1)}><ArrowLeft size={14} /></button>
                          <button type="button" className="icon-btn" title="右移列" disabled={index === hydrated.length - 1} onClick={() => moveColumn(index, 1)}><ArrowRight size={14} /></button>
                          <ConfirmButton
                            label="移除" confirmLabel="确认？" className="btn btn-sm btn-ghost"
                            onConfirm={() => saveColumns(board.columns.filter((c) => c.id !== col.ref.id))}
                          />
                        </div>
                      </div>

                      <div style={{ fontWeight: 600, fontSize: 14, lineHeight: 1.4 }}>{title}</div>
                      <div className="ws-row-tight">
                        {genre && <span className="badge badge-blue">{genre}</span>}
                        {year && <span className="badge badge-muted">{year}</span>}
                        {edition && <span className="ws-muted-xs">{edition}</span>}
                      </div>
                      {loc && <div className="small" style={{ color: '#496987' }}>{loc}</div>}

                      {(deps.length > 0 || /方志|县志|通志|志书/.test(genre + title)) && (
                        <div className="ws-warn-banner" style={{ padding: '5px 8px', fontSize: 11.5 }} title={deps.join('\n')}>
                          来源依赖提示：{deps[0] || '方志类文本常转引奏议/旧志，请核对来源取材关系'}
                        </div>
                      )}

                      {ex && (
                        <>
                          <blockquote className="ws-quote">{ex.quoteText}</blockquote>
                          <div className="ws-row-tight" style={{ justifyContent: 'space-between' }}>
                            <ReviewBadge state={ex.reviewState} />
                            <button type="button" className="btn btn-sm btn-ghost" onClick={() => onOpenItem(ex.itemId, ex.anchorId)}>
                              <ExternalLink size={12} /> 回原页
                            </button>
                          </div>
                          <label className="field" style={{ margin: 0 }}>
                            <span className="ws-muted-xs">本摘录笔记（直接写入原摘录）</span>
                            <textarea
                              className="input textarea ws-textarea-sm"
                              value={noteDrafts[ex.id] ?? ex.note ?? ''}
                              onChange={(e) => setNoteDrafts({ ...noteDrafts, [ex.id]: e.target.value })}
                              onBlur={async (e) => {
                                if (e.target.value !== (ex.note || '')) {
                                  try {
                                    await api.patch(`${pBase}/excerpts/${ex.id}`, { note: e.target.value });
                                    notify('摘录笔记已保存', 'success');
                                    ex.note = e.target.value;
                                  } catch (err) { notify(formatError(err), 'error'); }
                                }
                              }}
                            />
                          </label>
                        </>
                      )}

                      {te && (
                        <>
                          <blockquote className="ws-quote">{te.proposition}</blockquote>
                          <div className="ws-muted-xs">证词 · {te.modality} · <ReviewBadge state={te.reviewState} /></div>
                          {te.excerpts && te.excerpts.length > 0 && (
                            <details>
                              <summary className="small" style={{ cursor: 'pointer' }}>关联原文（{te.excerpts.length}）</summary>
                              {te.excerpts.map((sub) => (
                                <div key={sub.id} style={{ marginTop: 6 }}>
                                  <blockquote className="ws-quote" style={{ fontSize: 13 }}>{sub.quoteText}</blockquote>
                                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => onOpenItem(sub.itemId, sub.anchorId)}>回原页</button>
                                </div>
                              ))}
                            </details>
                          )}
                        </>
                      )}

                      {!ex && !te && (
                        <div className="ws-hint">
                          引用对象（{col.ref.refId}）未在详情中展开。
                          {itemId && <button type="button" className="btn btn-sm btn-ghost" onClick={() => onOpenItem(itemId)}>打开材料</button>}
                        </div>
                      )}
                    </div>
                  );
                })}
                {hydrated.length === 0 && <div className="ws-card ws-hint">此对读板暂无列，点击右上角“添加列”加入摘录。</div>}
              </div>

              <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="ws-row" style={{ justifyContent: 'space-between' }}>
                  <h3 className="section-title" style={{ margin: 0 }}>分歧与要素对齐表</h3>
                  <div className="ws-row-tight">
                    <input className="input ws-input-sm" placeholder="自定义行标签" value={newRowLabel} onChange={(e) => setNewRowLabel(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void addRow(newRowLabel); }} />
                    <button type="button" className="btn btn-sm" disabled={!newRowLabel.trim()} onClick={() => void addRow(newRowLabel)}>新增行</button>
                  </div>
                </div>
                <div className="chip-row">
                  {SUGGESTED_LABELS.map((s) => <button key={s} type="button" className="tag" style={{ cursor: 'pointer', border: '1px solid #e4dfd5' }} onClick={() => void addRow(s)}>+ {s}</button>)}
                </div>

                <div className="ws-table-wrap">
                  <table className="ws-align-table">
                    <thead>
                      <tr>
                        <th style={{ width: 190 }}>要素 \ 材料列</th>
                        {hydrated.map((c, i) => (
                          <th key={c.ref.id}>
                            <div>列 {i + 1}：{str(c.excerpt?.source?.title, c.source?.title, c.ref.refId.slice(0, 8))}</div>
                            <div className="ws-muted-xs">{c.excerpt?.source?.locatorLabel || ''}</div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, ri) => (
                        <tr key={row.id}>
                          <td>
                            <input
                              className="input ws-input-sm" style={{ fontWeight: 600 }}
                              value={row.label}
                              onChange={(e) => setRows((prev) => prev.map((r) => r.id === row.id ? { ...r, label: e.target.value } : r))}
                              onBlur={(e) => void saveRow(row, undefined, e.target.value)}
                            />
                            <div className="ws-row-tight" style={{ marginTop: 4, gap: 2 }}>
                              <button type="button" className="icon-btn" title="上移" disabled={ri === 0} onClick={() => void moveRow(ri, -1)}><ArrowUp size={13} /></button>
                              <button type="button" className="icon-btn" title="下移" disabled={ri === rows.length - 1} onClick={() => void moveRow(ri, 1)}><ArrowDown size={13} /></button>
                              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void saveRow(row, undefined, row.label)}>保存</button>
                              <ConfirmButton
                                label="删" confirmLabel="删？" className="btn btn-sm btn-ghost"
                                onConfirm={async () => {
                                  try {
                                    await api.del(`${pBase}/boards/${board.id}/rows/${row.id}`);
                                    setRows((prev) => prev.filter((r) => r.id !== row.id));
                                  } catch (e) { notify(formatError(e), 'error'); }
                                }}
                              />
                            </div>
                          </td>
                          {hydrated.map((c) => (
                            <td key={c.ref.id}>
                              <textarea
                                value={row.cells[c.ref.id] ?? ''}
                                placeholder="记录该列在此要素上的对应内容或异文…"
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setRows((prev) => prev.map((r) => r.id === row.id ? { ...r, cells: { ...r.cells, [c.ref.id]: val } } : r));
                                }}
                                onBlur={(e) => void saveRow(row, { ...row.cells, [c.ref.id]: e.target.value }, row.label)}
                              />
                            </td>
                          ))}
                        </tr>
                      ))}
                      {rows.length === 0 && (
                        <tr><td colSpan={hydrated.length + 1} className="muted small">暂无对齐行，点击上方建议标签（时间、地点、数字/税额等）快速创建。</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>

                <label className="field" style={{ margin: 0 }}>
                  <span className="small muted">对读总评（notes）</span>
                  <div className="ws-row-tight" style={{ alignItems: 'flex-start' }}>
                    <textarea className="input textarea" rows={3} style={{ flex: 1 }} placeholder="总结本组材料的分歧性质、来源承袭关系与考证倾向…" value={notes} onChange={(e) => setNotes(e.target.value)} />
                    <button type="button" className="btn btn-sm btn-primary" onClick={async () => {
                      try {
                        await api.patch(`${pBase}/boards/${board.id}`, { notes });
                        notify('对读总评已保存', 'success');
                      } catch (e) { notify(formatError(e), 'error'); }
                    }}>保存总评</button>
                  </div>
                </label>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* New board modal */}
      {newBoardOpen && (
        <Modal title="新建对读板" onClose={() => setNewBoardOpen(false)} wide>
          <label className="field">对读标题
            <input className="input" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="如：贞观三年青溪县户部定额争议" />
          </label>
          <div className="ws-h4">初始选择摘录列（已选 {Object.keys(newColSelected).length} 条）</div>
          <input className="input" placeholder="搜索摘录原文或来源…" value={newColSearch} onChange={(e) => setNewColSearch(e.target.value)} />
          <div className="ws-list-scroll" style={{ maxHeight: 260 }}>
            {newColResults.map((ex) => {
              const checked = Boolean(newColSelected[ex.id]);
              return (
                <div key={ex.id} className={`ws-pick-item${checked ? ' selected' : ''}`} onClick={() => {
                  const next = { ...newColSelected };
                  if (checked) delete next[ex.id]; else next[ex.id] = ex;
                  setNewColSelected(next);
                }}>
                  <input type="checkbox" checked={checked} readOnly style={{ marginTop: 3 }} />
                  <div style={{ flex: 1 }}>
                    <div className="small ws-clamp-2">{ex.quoteText}</div>
                    <div className="ws-muted-xs">{ex.source?.title} · {ex.source?.locatorLabel}</div>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="ws-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={() => setNewBoardOpen(false)}>取消</button>
            <button type="button" className="btn btn-primary" onClick={() => void createBoard()}>创建对读板</button>
          </div>
        </Modal>
      )}

      {/* Add column modal */}
      {addColOpen && (
        <Modal title="添加摘录列" onClose={() => setAddColOpen(false)} wide>
          <input className="input" placeholder="搜索摘录原文、标签、笔记…" value={colSearch} onChange={(e) => setColSearch(e.target.value)} />
          <div className="ws-grid-2">
            <div className="ws-list-scroll" style={{ maxHeight: 340 }}>
              {colResults.map((ex) => {
                const checked = Boolean(colSelected[ex.id]);
                return (
                  <div key={ex.id} className={`ws-pick-item${checked ? ' selected' : ''}`} onClick={() => {
                    const next = { ...colSelected };
                    if (checked) delete next[ex.id]; else next[ex.id] = ex;
                    setColSelected(next);
                  }}>
                    <input type="checkbox" checked={checked} readOnly style={{ marginTop: 3 }} />
                    <div style={{ flex: 1 }}>
                      <div className="small ws-clamp-2">{ex.quoteText}</div>
                      <div className="ws-muted-xs">{ex.source?.title} · {ex.source?.locatorLabel}</div>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="ws-card-soft">
              <strong className="small">待加入 {Object.keys(colSelected).length} 列</strong>
              {Object.values(colSelected).map((ex) => (
                <div key={ex.id} className="ws-muted-xs" style={{ marginTop: 6 }}>• {ex.quoteText.slice(0, 36)}…</div>
              ))}
            </div>
          </div>
          <div className="ws-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={() => setAddColOpen(false)}>取消</button>
            <button type="button" className="btn btn-primary" disabled={Object.keys(colSelected).length === 0} onClick={() => void addSelectedColumns()}>加入所选列</button>
          </div>
        </Modal>
      )}

      {/* Convert to claim modal */}
      {toClaimOpen && (
        <Modal title="将对读分歧结论转为论点" onClose={() => setToClaimOpen(false)}>
          <label className="field">论点陈述
            <textarea className="textarea" rows={3} value={claimStatement} onChange={(e) => setClaimStatement(e.target.value)} placeholder="综合各列异文与要素对齐后得出的考证结论…" />
          </label>
          <label className="field">证据立场（挂到这些摘录上）
            <select className="select" value={claimStance} onChange={(e) => setClaimStance(e.target.value as typeof claimStance)}>
              <option value="support">支持 support</option>
              <option value="contradict">反对/冲突 contradict</option>
              <option value="qualify">限定/修正 qualify</option>
              <option value="context">背景 context</option>
            </select>
          </label>
          <label className="field">推理担保 warrant
            <textarea className="textarea" rows={2} value={claimWarrant} onChange={(e) => setClaimWarrant(e.target.value)} placeholder="说明这些对读原文如何支撑上述结论" />
          </label>
          <div className="ws-card-soft">
            <div className="ws-h4">挂载本板摘录（{claimExcerptIds.length} 条）</div>
            <div className="ws-list-scroll" style={{ maxHeight: 180 }}>
              {hydrated.filter((h) => h.excerpt).map((h) => {
                const ex = h.excerpt!;
                const checked = claimExcerptIds.includes(ex.id);
                return (
                  <label key={ex.id} className="ws-row-tight small" style={{ cursor: 'pointer' }}>
                    <input type="checkbox" checked={checked} onChange={() => {
                      setClaimExcerptIds((prev) => checked ? prev.filter((id) => id !== ex.id) : [...prev, ex.id]);
                    }} />
                    <span>{ex.source?.title}：{ex.quoteText.slice(0, 32)}…</span>
                  </label>
                );
              })}
            </div>
          </div>
          <div className="ws-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={() => setToClaimOpen(false)}>取消</button>
            <button type="button" className="btn btn-primary" disabled={claimBusy} onClick={() => void convertToClaim()}>{claimBusy ? '提交中…' : '创建论点并挂证据'}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
