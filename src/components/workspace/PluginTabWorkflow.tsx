import { useCallback, useEffect, useState } from 'react';
import { api, formatError } from '../../api';
import { ConfirmButton, formatTime } from './common';
import {
  asDict, asList, normalizeCorpusSet, normalizePreflight, normalizeWorkflow, str,
  type CorpusSetRecord, type Dict, type PreflightResult, type WorkflowRecord,
} from './types';

type Notify = (msg: string, kind?: 'info' | 'success' | 'error') => void;

export default function PluginTabWorkflow({ projectId, notify }: { projectId: string; notify: Notify }) {
  const pBase = `/api/projects/${projectId}`;

  const [workflows, setWorkflows] = useState<WorkflowRecord[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: '', tag: '', query: '', regex: '', actionType: 'add_excerpt_tag', actionTag: '', modality: '',
  });
  const [runResults, setRunResults] = useState<Record<string, { dryRun: boolean; data: Dict }>>({});
  const [runningId, setRunningId] = useState<string | null>(null);

  const [preflight, setPreflight] = useState<PreflightResult | null>(null);
  const [preflightBusy, setPreflightBusy] = useState(false);
  const [audit, setAudit] = useState<Dict[]>([]);

  const [corpusSets, setCorpusSets] = useState<CorpusSetRecord[]>([]);
  const [csForm, setCsForm] = useState({ name: '', criteriaNote: '', methodNote: '', query: '' });
  const [csBusy, setCsBusy] = useState(false);

  const loadWorkflows = useCallback(async (isCancelled?: () => boolean) => {
    try {
      const res = await api.get<unknown>(`${pBase}/workflows`);
      if (isCancelled && isCancelled()) return;
      setWorkflows(asList(res).map(normalizeWorkflow));
    } catch (e) {
      if (!(isCancelled && isCancelled())) notify(formatError(e), 'error');
    }
  }, [pBase, notify]);

  const loadAudit = useCallback(async (isCancelled?: () => boolean) => {
    try {
      const res = await api.get<unknown>(`${pBase}/audit${api.qs({ limit: 50 })}`);
      if (isCancelled && isCancelled()) return;
      setAudit(asList(res).map(asDict));
    } catch (e) {
      if (!(isCancelled && isCancelled())) notify(`读取审计日志失败：${formatError(e)}`, 'error');
    }
  }, [pBase, notify]);

  const loadCorpusSets = useCallback(async (isCancelled?: () => boolean) => {
    try {
      const res = await api.get<unknown>(`${pBase}/corpus-sets`);
      if (isCancelled && isCancelled()) return;
      setCorpusSets(asList(res).map(normalizeCorpusSet));
    } catch (e) {
      if (!(isCancelled && isCancelled())) notify(`读取语料快照失败：${formatError(e)}`, 'error');
    }
  }, [pBase, notify]);

  useEffect(() => {
    let cancelled = false;
    void loadWorkflows(() => cancelled);
    void loadAudit(() => cancelled);
    void loadCorpusSets(() => cancelled);
    return () => { cancelled = true; };
  }, [loadWorkflows, loadAudit, loadCorpusSets]);

  const saveWorkflow = async () => {
    if (!form.name.trim()) { notify('请填写规则名称', 'error'); return; }
    const condition: Dict = {};
    if (form.tag.trim()) condition.tag = form.tag.trim();
    if (form.query.trim()) condition.query = form.query.trim();
    if (form.regex.trim()) condition.regex = form.regex.trim();
    const actions: Dict[] = form.actionType === 'add_excerpt_tag'
      ? [{ type: 'add_excerpt_tag', tag: form.actionTag.trim() }]
      : [{ type: 'create_testimony_candidate', ...(form.modality.trim() ? { modality: form.modality.trim() } : {}) }];
    if (form.actionType === 'add_excerpt_tag' && !form.actionTag.trim()) { notify('请填写要添加的标签', 'error'); return; }
    const body = {
      name: form.name.trim(),
      targetType: 'excerpt',
      condition,
      condition_json: JSON.stringify(condition),
      actions,
      actions_json: JSON.stringify(actions),
      enabled: true,
    };
    try {
      if (editingId) {
        await api.patch(`${pBase}/workflows/${editingId}`, body);
        notify('工作流规则已更新', 'success');
      } else {
        await api.post(`${pBase}/workflows`, body);
        notify('工作流规则已创建', 'success');
      }
      setEditingId(null);
      setForm({ name: '', tag: '', query: '', regex: '', actionType: 'add_excerpt_tag', actionTag: '', modality: '' });
      await loadWorkflows();
    } catch (e) { notify(formatError(e), 'error'); }
  };

  const runWorkflow = async (rule: WorkflowRecord, dryRun: boolean) => {
    setRunningId(rule.id);
    try {
      const res = asDict(await api.post<unknown>(`${pBase}/workflows/${rule.id}/run`, { dryRun, limit: dryRun ? 20 : 200 }));
      setRunResults((prev) => ({ ...prev, [rule.id]: { dryRun, data: res } }));
      notify(dryRun ? '干跑预览完成（未写库）' : `正式执行完成${res.batchId ? `，批次 ID：${String(res.batchId)}` : ''}`, 'success');
    } catch (e) { notify(formatError(e), 'error'); } finally { setRunningId(null); }
  };

  const runPreflight = async () => {
    setPreflightBusy(true);
    try {
      setPreflight(normalizePreflight(await api.get<unknown>(`${pBase}/preflight`)));
    } catch (e) { notify(formatError(e), 'error'); } finally { setPreflightBusy(false); }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h3 className="section-title" style={{ margin: 0 }}>自动化工作流规则（目标类型：excerpt 摘录）</h3>
        <div className="ws-grid-2">
          <div className="ws-card-soft" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <strong className="small">{editingId ? '编辑规则' : '新建规则'}</strong>
            <label className="field" style={{ margin: 0 }}><span className="ws-muted-xs">规则名称</span>
              <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="如：给方志中的户口数据加标签" />
            </label>
            <div className="ws-h4">触发条件 condition（可组合）</div>
            <input className="input ws-input-sm" placeholder="tag 标签筛选（可选）" value={form.tag} onChange={(e) => setForm({ ...form, tag: e.target.value })} />
            <input className="input ws-input-sm" placeholder="query 全文关键词（可选）" value={form.query} onChange={(e) => setForm({ ...form, query: e.target.value })} />
            <input className="input ws-input-sm" placeholder="regex 正则表达式（可选，如 \\d+ 户）" value={form.regex} onChange={(e) => setForm({ ...form, regex: e.target.value })} />
          </div>

          <div className="ws-card-soft" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="ws-h4">执行动作 actions</div>
            <label className="ws-row-tight small" style={{ cursor: 'pointer' }}>
              <input type="radio" checked={form.actionType === 'add_excerpt_tag'} onChange={() => setForm({ ...form, actionType: 'add_excerpt_tag' })} />
              给摘录加标签（add_excerpt_tag）
            </label>
            {form.actionType === 'add_excerpt_tag' ? (
              <input className="input" placeholder="要添加的标签，如：待核户口数据" value={form.actionTag} onChange={(e) => setForm({ ...form, actionTag: e.target.value })} />
            ) : null}
            <label className="ws-row-tight small" style={{ cursor: 'pointer' }}>
              <input type="radio" checked={form.actionType === 'create_testimony_candidate'} onChange={() => setForm({ ...form, actionType: 'create_testimony_candidate' })} />
              生成候选证词（create_testimony_candidate，走可撤销批次）
            </label>
            {form.actionType === 'create_testimony_candidate' ? (
              <input className="input" placeholder="语气/模态 modality（可选，如：推测、引用）" value={form.modality} onChange={(e) => setForm({ ...form, modality: e.target.value })} />
            ) : null}
            <div className="ws-hint">后台与自动动作只写标签或创建 unreviewed 候选证词，不会静默修改已确认内容。</div>
            <div className="ws-row-tight">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveWorkflow()}>{editingId ? '保存规则修改' : '创建规则'}</button>
              {editingId && <button type="button" className="btn btn-sm" onClick={() => { setEditingId(null); setForm({ name: '', tag: '', query: '', regex: '', actionType: 'add_excerpt_tag', actionTag: '', modality: '' }); }}>取消编辑</button>}
            </div>
          </div>
        </div>

        <div className="ws-table-wrap">
          <table className="table" style={{ width: '100%', fontSize: 12.5 }}>
            <thead><tr><th>规则</th><th>条件</th><th>动作</th><th>启用</th><th>执行</th></tr></thead>
            <tbody>
              {workflows.map((w) => {
                const rr = runResults[w.id];
                const samples = asList(rr?.data.samples ?? rr?.data.items ?? rr?.data.matches);
                const count = str(rr?.data.count, rr?.data.matched, rr?.data.total, samples.length || '—');
                return (
                  <tr key={w.id}>
                    <td>
                      <strong>{w.name}</strong>
                      <div className="ws-muted-xs">{w.targetType}</div>
                      <div className="ws-row-tight" style={{ marginTop: 4 }}>
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => {
                          setEditingId(w.id);
                          const a = w.actions[0] || {};
                          setForm({
                            name: w.name,
                            tag: str(w.condition.tag), query: str(w.condition.query), regex: str(w.condition.regex),
                            actionType: a.type === 'create_testimony_candidate' ? 'create_testimony_candidate' : 'add_excerpt_tag',
                            actionTag: str(a.tag), modality: str(a.modality),
                          });
                        }}>编辑</button>
                        <ConfirmButton
                          label="删规则" confirmLabel="确认删除？" className="btn btn-sm btn-ghost"
                          onConfirm={async () => {
                            try { await api.del(`${pBase}/workflows/${w.id}`); await loadWorkflows(); }
                            catch (e) { notify(formatError(e), 'error'); }
                          }}
                        />
                      </div>
                    </td>
                    <td><pre className="ws-pre-light" style={{ margin: 0, maxHeight: 100, minWidth: 150 }}>{JSON.stringify(w.condition, null, 2)}</pre></td>
                    <td><pre className="ws-pre-light" style={{ margin: 0, maxHeight: 100, minWidth: 160 }}>{JSON.stringify(w.actions, null, 2)}</pre></td>
                    <td>
                      <button type="button" className={`btn btn-sm ${w.enabled ? 'btn-primary' : ''}`} onClick={async () => {
                        try { await api.patch(`${pBase}/workflows/${w.id}`, { enabled: !w.enabled }); await loadWorkflows(); }
                        catch (e) { notify(formatError(e), 'error'); }
                      }}>{w.enabled ? '已启用' : '已停用'}</button>
                    </td>
                    <td>
                      <div className="ws-row-tight">
                        <button type="button" className="btn btn-sm" disabled={runningId === w.id} onClick={() => void runWorkflow(w, true)}>干跑预览</button>
                        <ConfirmButton
                          label="正式执行" confirmLabel="确认执行写库？" className="btn btn-sm btn-primary"
                          onConfirm={() => runWorkflow(w, false)}
                        />
                      </div>
                      {rr && (
                        <div className="ws-card-soft" style={{ marginTop: 6, minWidth: 200 }}>
                          <div style={{ fontSize: 12 }}>{rr.dryRun ? '干跑（未写库）' : '正式执行'}：命中/处理 <strong>{count}</strong></div>
                          {rr.data.batchId ? <div className="ws-muted-xs">batchId: {str(rr.data.batchId)}</div> : null}
                          {samples.slice(0, 5).map((s, i) => {
                            const sd = asDict(s);
                            return <div key={i} className="ws-muted-xs">• {str(sd.quoteText, sd.quote_text, sd.quote, sd.id, JSON.stringify(s)).slice(0, 60)}</div>;
                          })}
                          <details><summary className="ws-muted-xs">原始结果</summary><pre className="ws-pre-light">{JSON.stringify(rr.data, null, 2)}</pre></details>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
              {workflows.length === 0 && <tr><td colSpan={5} className="muted">暂无工作流规则</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="ws-grid-2">
        <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="ws-row" style={{ justifyContent: 'space-between' }}>
            <h3 className="section-title" style={{ margin: 0 }}>质量复核 · 全项目预检</h3>
            <button type="button" className="btn btn-primary btn-sm" disabled={preflightBusy} onClick={() => void runPreflight()}>{preflightBusy ? '预检中…' : '运行全项目预检'}</button>
          </div>
          {!preflight ? <div className="ws-hint">检查失效锚点、未核验比例、无出处标记、单一来源簇支持、未回应反对证据与推理担保缺失。</div> : (
            preflight.checks.map((c) => (
              <div key={c.key} className="ws-card-soft">
                <div className="ws-row" style={{ justifyContent: 'space-between' }}>
                  <span className="small" style={{ fontWeight: 600 }}>{c.label}</span>
                  <span className={`badge ${c.status === 'ok' ? 'badge-green' : c.status === 'error' ? 'badge-red' : 'badge-amber'}`}>
                    {c.status === 'ok' ? 'OK' : c.status === 'error' ? 'ERROR' : 'WARN'} · {c.count}
                  </span>
                </div>
                <div className="ws-muted-xs">{c.key}{c.detail ? ` — ${c.detail}` : ''}</div>
              </div>
            ))
          )}
        </div>

        <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 className="section-title" style={{ margin: 0 }}>语料快照（冻结研究语料范围）</h3>
          <input className="input ws-input-sm" placeholder="快照名称" value={csForm.name} onChange={(e) => setCsForm({ ...csForm, name: e.target.value })} />
          <input className="input ws-input-sm" placeholder="纳入标准 criteriaNote（什么材料被纳入）" value={csForm.criteriaNote} onChange={(e) => setCsForm({ ...csForm, criteriaNote: e.target.value })} />
          <input className="input ws-input-sm" placeholder="检索方法 methodNote（如何检索与筛选）" value={csForm.methodNote} onChange={(e) => setCsForm({ ...csForm, methodNote: e.target.value })} />
          <input className="input ws-input-sm" placeholder="query 检索关键词（可选，按当前命中材料冻结）" value={csForm.query} onChange={(e) => setCsForm({ ...csForm, query: e.target.value })} />
          <div>
            <button type="button" className="btn btn-primary btn-sm" disabled={csBusy || !csForm.name.trim()} onClick={async () => {
              setCsBusy(true);
              try {
                const res = asDict(await api.post<unknown>(`${pBase}/corpus-sets`, {
                  name: csForm.name.trim(),
                  criteriaNote: csForm.criteriaNote,
                  methodNote: csForm.methodNote,
                  query: csForm.query || undefined,
                  queryJson: csForm.query ? { query: csForm.query } : {},
                }));
                const frozen = asList(res.itemIds ?? res.item_ids ?? res.item_ids_json).length;
                setCsForm({ name: '', criteriaNote: '', methodNote: '', query: '' });
                await loadCorpusSets();
                notify(`语料快照已冻结${frozen ? `，纳入材料 ${frozen} 份` : ''}`, 'success');
              } catch (e) { notify(formatError(e), 'error'); } finally { setCsBusy(false); }
            }}>保存快照</button>
          </div>
          <div className="ws-list-scroll" style={{ maxHeight: 220 }}>
            {corpusSets.map((c) => (
              <div key={c.id} className="ws-card-soft">
                <div className="ws-row" style={{ justifyContent: 'space-between' }}>
                  <strong className="small">{c.name}</strong>
                  <span className="badge badge-blue">冻结材料 {c.itemIds.length} 份</span>
                </div>
                {c.criteriaNote && <div className="ws-muted-xs">标准：{c.criteriaNote}</div>}
                {c.methodNote && <div className="ws-muted-xs">方法：{c.methodNote}</div>}
                <div className="ws-muted-xs">{formatTime(c.createdAt)}</div>
              </div>
            ))}
            {corpusSets.length === 0 && <div className="ws-hint">尚未保存语料快照</div>}
          </div>
        </div>
      </div>

      <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="ws-row" style={{ justifyContent: 'space-between' }}>
          <h3 className="section-title" style={{ margin: 0 }}>审计日志（最近 50 条）</h3>
          <button type="button" className="btn btn-sm" onClick={() => void loadAudit()}>刷新</button>
        </div>
        <div className="ws-table-wrap" style={{ maxHeight: 320, overflow: 'auto' }}>
          <table className="table" style={{ width: '100%', fontSize: 12 }}>
            <thead><tr><th>时间</th><th>action</th><th>targetType</th><th>actorType</th></tr></thead>
            <tbody>
              {audit.map((row, i) => (
                <tr key={str(row.id) || i}>
                  <td style={{ whiteSpace: 'nowrap' }}>{formatTime(str(row.createdAt, row.created_at))}</td>
                  <td><code>{str(row.action)}</code></td>
                  <td>{str(row.targetType, row.target_type)} <span className="ws-muted-xs">{str(row.targetId, row.target_id).slice(0, 8)}</span></td>
                  <td><span className="badge badge-muted">{str(row.actorType, row.actor_type, 'human')}</span></td>
                </tr>
              ))}
              {audit.length === 0 && <tr><td colSpan={4} className="muted">暂无审计日志或后端未开放该接口</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
