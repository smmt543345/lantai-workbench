import { useCallback, useEffect, useMemo, useState } from 'react';
import { GitBranch, Loader2, Plus, Search, Trash2 } from 'lucide-react';
import { api, formatError } from '../../api';
import type { IndependenceResult, SourceRecord, SourceRelation } from '../../shared/types';
import { RELATION_TYPE_LABELS } from './readerUtils';

function asArray<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === 'object' && Array.isArray((data as { items?: unknown }).items)) {
    return (data as { items: T[] }).items;
  }
  return [];
}

export function RelationsPanel({
  projectId,
  itemId,
  itemTitle,
  onOpenItem,
  onToast,
}: {
  projectId: string;
  itemId: string;
  itemTitle: string;
  onOpenItem: (itemId: string, anchorId?: string) => void;
  onToast: (msg: string) => void;
}) {
  const [relations, setRelations] = useState<SourceRelation[]>([]);
  const [titles, setTitles] = useState<Record<string, string>>({ [itemId]: itemTitle });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [searchQuery, setSearchQuery] = useState('');
  const [candidates, setCandidates] = useState<SourceRecord[]>([]);
  const [searching, setSearching] = useState(false);
  const [targetId, setTargetId] = useState('');
  const [targetLabel, setTargetLabel] = useState('');
  const [relationType, setRelationType] = useState<'cites' | 'derives_from' | 'common_source'>('derives_from');
  const [confidence, setConfidence] = useState('medium');
  const [status, setStatus] = useState<'confirmed' | 'tentative'>('confirmed');
  const [note, setNote] = useState('');
  const [adding, setAdding] = useState(false);

  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [extraIds, setExtraIds] = useState('');
  const [independence, setIndependence] = useState<IndependenceResult | null>(null);
  const [computingInd, setComputingInd] = useState(false);

  const loadRelations = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get<unknown>(`/api/projects/${projectId}/relations?itemId=${encodeURIComponent(itemId)}`);
      const list = asArray<SourceRelation>(res);
      setRelations(list);
      const otherIds = new Set<string>();
      list.forEach((r) => {
        if (r.fromItemId !== itemId) otherIds.add(r.fromItemId);
        if (r.toItemId !== itemId) otherIds.add(r.toItemId);
      });
      setCheckedIds(new Set(list.flatMap((r) => [r.fromItemId, r.toItemId])));
      setTitles((prev) => {
        const missing = [...otherIds].filter((id) => !prev[id]);
        if (!missing.length) return prev;
        void Promise.all(
          missing.map(async (id) => {
            try {
              const src = await api.get<SourceRecord>(`/api/projects/${projectId}/sources/${id}`);
              return [id, src.title || src.label || id] as const;
            } catch {
              return [id, `材料 ${id.slice(0, 8)}…`] as const;
            }
          }),
        ).then((entries) => {
          setTitles((cur) => {
            const next = { ...cur };
            entries.forEach(([id, t]) => { next[id] = t; });
            return next;
          });
        });
        return prev;
      });
      setIndependence(null);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setLoading(false);
    }
  }, [projectId, itemId]);

  useEffect(() => {
    setTitles({ [itemId]: itemTitle });
    void loadRelations();
  }, [loadRelations, itemTitle]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q || targetId) {
      setCandidates([]);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.get<unknown>(`/api/projects/${projectId}/sources?query=${encodeURIComponent(q)}`);
        if (cancelled) return;
        setCandidates(asArray<SourceRecord>(res).filter((s) => s.id !== itemId).slice(0, 12));
      } catch {
        if (!cancelled) setCandidates([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery, targetId, projectId, itemId]);

  const addRelation = async () => {
    const toId = (targetId || searchQuery).trim();
    if (!toId) {
      setError('请选择或输入目标材料 ID');
      return;
    }
    if (toId === itemId) {
      setError('不能将材料与自身建立来源关系');
      return;
    }
    setAdding(true);
    setError('');
    try {
      await api.post(`/api/projects/${projectId}/relations`, {
        fromItemId: itemId,
        toItemId: toId,
        relationType,
        confidence,
        status,
        note: note.trim(),
      });
      setTargetId('');
      setTargetLabel('');
      setSearchQuery('');
      setNote('');
      setCandidates([]);
      await loadRelations();
      onToast('来源关系已添加');
    } catch (err) {
      setError(formatError(err));
    } finally {
      setAdding(false);
    }
  };

  const deleteRelation = async (id: string) => {
    try {
      await api.del(`/api/projects/${projectId}/relations/${id}`);
      await loadRelations();
      onToast('关系已删除');
    } catch (err) {
      setError(formatError(err));
    }
  };

  const computeInd = async () => {
    const ids = new Set<string>([itemId, ...checkedIds]);
    extraIds.split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean).forEach((id) => ids.add(id));
    setComputingInd(true);
    setError('');
    try {
      const res = await api.get<IndependenceResult>(
        `/api/projects/${projectId}/independence?itemIds=${encodeURIComponent([...ids].join(','))}`,
      );
      setIndependence(res);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setComputingInd(false);
    }
  };

  const nodeLabel = (id: string) => (id === itemId ? `本材料《${itemTitle}》` : titles[id] || id);

  const selectedTargetInfo = useMemo(() => candidates.find((c) => c.id === targetId), [candidates, targetId]);

  return (
    <div className="rw-panel rw-panel-scroll">
      {error && <div className="rw-inline-error">{error}</div>}

      <div className="rw-section-head">
        <h4>来源依赖与引用关系</h4>
        {loading && <Loader2 size={14} className="rw-spin" />}
      </div>
      {!loading && relations.length === 0 && <div className="rw-empty">尚无引用/取材关系记录。</div>}
      <div className="rw-rel-list">
        {relations.map((rel) => (
          <div key={rel.id} className="rw-rel-card">
            <div className="rw-rel-flow">
              <button
                type="button"
                className={`rw-rel-node${rel.fromItemId === itemId ? ' rw-rel-self' : ''}`}
                onClick={() => { if (rel.fromItemId !== itemId) onOpenItem(rel.fromItemId); }}
                title={rel.fromItemId === itemId ? '当前材料' : '打开该材料'}
              >
                {nodeLabel(rel.fromItemId)}
              </button>
              <span className="rw-rel-arrow">{RELATION_TYPE_LABELS[rel.relationType] || rel.relationType} →</span>
              <button
                type="button"
                className={`rw-rel-node${rel.toItemId === itemId ? ' rw-rel-self' : ''}`}
                onClick={() => { if (rel.toItemId !== itemId) onOpenItem(rel.toItemId); }}
                title={rel.toItemId === itemId ? '当前材料' : '打开该材料'}
              >
                {nodeLabel(rel.toItemId)}
              </button>
            </div>
            <div className="rw-rel-meta">
              <span className="rw-badge">{rel.status === 'confirmed' ? '已确认' : rel.status === 'tentative' ? '待定' : rel.status}</span>
              <span className="rw-muted-text">确信度：{rel.confidence === 'high' ? '高' : rel.confidence === 'low' ? '低' : '中'}</span>
            </div>
            {rel.note && <div className="rw-excerpt-note">{rel.note}</div>}
            <div className="rw-rel-footer">
              <label className="rw-inline-check">
                <input
                  type="checkbox"
                  checked={checkedIds.has(rel.fromItemId) && checkedIds.has(rel.toItemId)}
                  onChange={(e) => {
                    setCheckedIds((prev) => {
                      const next = new Set(prev);
                      if (e.target.checked) { next.add(rel.fromItemId); next.add(rel.toItemId); }
                      else { next.delete(rel.fromItemId); next.delete(rel.toItemId); }
                      return next;
                    });
                  }}
                />
                纳入独立性计算
              </label>
              <button type="button" className="rw-link-btn rw-link-danger" onClick={() => deleteRelation(rel.id)}>
                <Trash2 size={12} /> 删除
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="rw-section-head rw-mt-lg">
        <h4><Plus size={14} /> 添加来源关系</h4>
      </div>
      <div className="rw-direction-hint">方向约定：从「引用/取材方」指向「被引用/取材来源方」。下方默认新建「本材料 → 目标材料」的关系。</div>
      <label className="rw-field">
        <span className="rw-field-label">搜索目标材料标题 / 作者（或下方直接填材料 ID）</span>
        <div className="rw-search-row">
          <Search size={14} className="rw-muted-icon" />
          <input
            className="rw-input"
            value={searchQuery}
            onChange={(e) => { setSearchQuery(e.target.value); setTargetId(''); setTargetLabel(''); }}
            placeholder="输入关键词检索…"
          />
        </div>
      </label>
      {searching && <div className="rw-muted-text">检索中…</div>}
      {!targetId && candidates.length > 0 && (
        <div className="rw-candidate-list">
          {candidates.map((c) => (
            <button
              key={c.id}
              type="button"
              className="rw-candidate-item"
              onClick={() => { setTargetId(c.id); setTargetLabel(c.title); setSearchQuery(c.title); setCandidates([]); }}
            >
              <div className="rw-candidate-title">{c.title}</div>
              <div className="rw-muted-text">{c.author} {c.publishYear} · ID {c.id.slice(0, 8)}…</div>
            </button>
          ))}
        </div>
      )}
      {targetId && (
        <div className="rw-selected-target">
          目标：<strong>{selectedTargetInfo?.title || targetLabel}</strong>
          <span className="rw-muted-text">（{targetId}）</span>
          <button type="button" className="rw-link-btn" onClick={() => { setTargetId(''); setSearchQuery(''); setTargetLabel(''); }}>重选</button>
        </div>
      )}
      <label className="rw-field">
        <span className="rw-field-label">目标材料 ID（手填时优先使用）</span>
        <input className="rw-input" value={targetId} onChange={(e) => setTargetId(e.target.value)} placeholder="选择候选后自动填入" />
      </label>
      <div className="rw-form-grid">
        <label className="rw-field">
          <span className="rw-field-label">关系类型</span>
          <select className="rw-select" value={relationType} onChange={(e) => setRelationType(e.target.value as typeof relationType)}>
            <option value="derives_from">取材（from 取材自 to）</option>
            <option value="cites">引用（from 引用 to）</option>
            <option value="common_source">共同来源</option>
          </select>
        </label>
        <label className="rw-field">
          <span className="rw-field-label">确信度</span>
          <select className="rw-select" value={confidence} onChange={(e) => setConfidence(e.target.value)}>
            <option value="high">高</option>
            <option value="medium">中</option>
            <option value="low">低</option>
          </select>
        </label>
      </div>
      <label className="rw-field">
        <span className="rw-field-label">关系状态</span>
        <select className="rw-select" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          <option value="confirmed">已确认</option>
          <option value="tentative">暂定 / 待考</option>
        </select>
      </label>
      <label className="rw-field">
        <span className="rw-field-label">备注</span>
        <input className="rw-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：卷三文字与某书同源，见第X条校勘" />
      </label>
      <button type="button" className="rw-btn rw-btn-primary rw-btn-sm" onClick={addRelation} disabled={adding}>
        {adding && <Loader2 size={13} className="rw-spin" />} 添加关系
      </button>

      <div className="rw-section-head rw-mt-lg">
        <h4><GitBranch size={14} /> 独立来源簇计算</h4>
      </div>
      <div className="rw-muted-text rw-mb-sm">
        已勾选 {checkedIds.size} 个关联材料 ID（当前材料默认计入）。也可输入其他材料 ID（逗号分隔）：
      </div>
      <input className="rw-input rw-mb-sm" value={extraIds} onChange={(e) => setExtraIds(e.target.value)} placeholder="额外材料 ID，以逗号分隔" />
      <button type="button" className="rw-btn rw-btn-sm" onClick={computeInd} disabled={computingInd}>
        {computingInd && <Loader2 size={13} className="rw-spin" />} 计算独立来源簇
      </button>
      {independence && (
        <div className="rw-independence-result">
          <div className="rw-ind-count">推定独立来源簇数：<strong>{independence.clusterCount}</strong></div>
          <div className="rw-muted-text">
            共 {independence.itemCount} 个材料、{independence.relationCount} 条关联关系
          </div>
          <ul className="rw-cluster-list">
            {independence.clusters.map((c, i) => (
              <li key={c.id || i}>簇 {i + 1}：{c.itemIds.map((id) => nodeLabel(id)).join('、')}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
