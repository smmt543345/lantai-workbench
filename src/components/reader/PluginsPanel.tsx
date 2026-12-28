import { useCallback, useEffect, useMemo, useState } from 'react';
import { Layers, Loader2, Play, Save } from 'lucide-react';
import { api, formatError } from '../../api';
import type {
  CommandRunResult,
  CustomFieldDefinition,
  EffectiveContributions,
  PluginCommandContribution,
} from '../../shared/types';
import { RwModal } from './ui';

interface ExtensionValueItem {
  pluginId: string;
  fieldKey: string;
  value: unknown;
  updatedAt: string;
}

interface ExtensionsResponse {
  values?: ExtensionValueItem[];
  definitions?: CustomFieldDefinition[];
}

export function PluginsPanel({
  projectId,
  itemId,
  contributions,
  selectedText,
  onToast,
  onBatchApplied,
}: {
  projectId: string;
  itemId: string;
  contributions: EffectiveContributions | null;
  selectedText: string;
  onToast: (msg: string) => void;
  onBatchApplied: () => Promise<void>;
}) {
  const [values, setValues] = useState<ExtensionValueItem[]>([]);
  const [apiDefs, setApiDefs] = useState<CustomFieldDefinition[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string | boolean>>({});
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [runningCmd, setRunningCmd] = useState<string | null>(null);
  const [cmdModal, setCmdModal] = useState<{ title: string; label: string; result: CommandRunResult } | null>(null);
  const [applying, setApplying] = useState(false);
  const [appliedDone, setAppliedDone] = useState(false);

  const fieldKeyOf = (d: { pluginId: string; key: string }) => `${d.pluginId}:${d.key}`;

  const loadExtensions = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get<ExtensionsResponse>(`/api/projects/${projectId}/extensions/item/${itemId}`);
      const vals = res.values || [];
      setValues(vals);
      setApiDefs(res.definitions || []);
      const next: Record<string, string | boolean> = {};
      vals.forEach((v) => {
        const k = `${v.pluginId}:${v.fieldKey}`;
        if (Array.isArray(v.value)) next[k] = v.value.join(', ');
        else if (typeof v.value === 'boolean') next[k] = v.value;
        else if (v.value !== null && v.value !== undefined) next[k] = String(v.value);
      });
      setDrafts(next);
      setDirty(new Set());
    } catch (err) {
      setError(formatError(err));
    } finally {
      setLoading(false);
    }
  }, [projectId, itemId]);

  useEffect(() => {
    setDrafts({});
    setDirty(new Set());
    void loadExtensions();
  }, [loadExtensions]);

  const definitions = useMemo(() => {
    const map = new Map<string, CustomFieldDefinition>();
    apiDefs.forEach((d) => map.set(fieldKeyOf(d), d));
    (contributions?.customFields || []).forEach((d) => {
      if (d.appliesTo === 'item' || d.appliesTo === 'source') map.set(fieldKeyOf(d), d);
    });
    return [...map.values()].filter((d) => d.appliesTo === 'item' || d.appliesTo === 'source');
  }, [apiDefs, contributions]);

  const orphanValues = useMemo(() => {
    const known = new Set(definitions.map(fieldKeyOf));
    return values.filter((v) => !known.has(`${v.pluginId}:${v.fieldKey}`));
  }, [values, definitions]);

  const draftFor = (def: CustomFieldDefinition): string | boolean => {
    const k = fieldKeyOf(def);
    if (k in drafts) return drafts[k];
    if (def.type === 'boolean') return Boolean(def.default ?? false);
    if (def.type === 'string-list' && Array.isArray(def.default)) return (def.default as unknown[]).join(', ');
    return def.default !== undefined && def.default !== null ? String(def.default) : '';
  };

  const setDraft = (def: CustomFieldDefinition, val: string | boolean) => {
    const k = fieldKeyOf(def);
    setDrafts((prev) => ({ ...prev, [k]: val }));
    setDirty((prev) => new Set(prev).add(k));
  };

  const saveFields = async () => {
    if (!dirty.size) return;
    setSaving(true);
    setError('');
    try {
      for (const def of definitions) {
        const k = fieldKeyOf(def);
        if (!dirty.has(k)) continue;
        const raw = draftFor(def);
        let value: unknown;
        if (def.type === 'boolean') value = Boolean(raw);
        else if (def.type === 'number') {
          if (raw === '' || raw === undefined) continue;
          value = Number(raw);
          if (Number.isNaN(value)) throw new Error(`字段「${def.label}」需填写数字`);
        } else if (def.type === 'string-list') {
          value = String(raw).split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean);
        } else value = String(raw);

        await api.put(`/api/projects/${projectId}/extensions/${encodeURIComponent(def.pluginId)}/${encodeURIComponent(def.key)}`, {
          targetType: 'item',
          targetId: itemId,
          value,
        });
      }
      await loadExtensions();
      onToast('扩展字段已保存');
    } catch (err) {
      setError(formatError(err));
    } finally {
      setSaving(false);
    }
  };

  const availableCommands = useMemo(
    () => (contributions?.commands || []).filter((c) => c.contextTypes?.includes('item') || c.contextTypes?.includes('selection')),
    [contributions],
  );

  const runCommand = async (cmd: PluginCommandContribution) => {
    setRunningCmd(cmd.id);
    setError('');
    setAppliedDone(false);
    const context: Record<string, unknown> = selectedText.trim()
      ? { selectedText, quoteText: selectedText, itemId }
      : { itemId };
    const body = { projectId, context };
    try {
      let result: CommandRunResult;
      try {
        result = await api.post<CommandRunResult>(`/api/plugins/commands/${encodeURIComponent(cmd.id)}/run`, body);
      } catch (err) {
        if ((err as { status?: number }).status === 404) {
          result = await api.post<CommandRunResult>(`/api/plugins/commands/${encodeURIComponent(`${cmd.pluginId}:${cmd.id}`)}/run`, body);
        } else throw err;
      }
      setCmdModal({ title: cmd.title, label: `${cmd.title}（${new Date().toLocaleTimeString('zh-CN', { hour12: false })}）`, result });
    } catch (err) {
      onToast(`插件命令执行失败：${formatError(err)}`);
    } finally {
      setRunningCmd(null);
    }
  };

  const applyChangeSet = async () => {
    if (!cmdModal?.result.changeSet?.length) return;
    setApplying(true);
    try {
      await api.post(`/api/projects/${projectId}/batches/apply`, {
        label: cmdModal.label,
        origin: 'plugin',
        operations: cmdModal.result.changeSet,
      });
      setAppliedDone(true);
      await onBatchApplied();
      onToast('已写入候选/批次，可在插件页整批撤销');
    } catch (err) {
      onToast(`批次应用失败：${formatError(err)}`);
    } finally {
      setApplying(false);
    }
  };

  const renderFieldControl = (def: CustomFieldDefinition) => {
    const val = draftFor(def);
    switch (def.type) {
      case 'enum':
        return (
          <select className="rw-select" value={String(val)} onChange={(e) => setDraft(def, e.target.value)}>
            <option value="">（未设置）</option>
            {(def.options || []).map((opt) => <option key={opt} value={opt}>{opt}</option>)}
          </select>
        );
      case 'boolean':
        return (
          <label className="rw-inline-check">
            <input type="checkbox" checked={Boolean(val)} onChange={(e) => setDraft(def, e.target.checked)} />
            是 / 勾选启用
          </label>
        );
      case 'number':
        return <input type="number" className="rw-input" value={String(val)} onChange={(e) => setDraft(def, e.target.value)} />;
      case 'text':
        return <textarea className="rw-textarea" rows={3} value={String(val)} onChange={(e) => setDraft(def, e.target.value)} />;
      case 'string-list':
        return <input className="rw-input" placeholder="多项以逗号分隔" value={String(val)} onChange={(e) => setDraft(def, e.target.value)} />;
      default:
        return <input className="rw-input" value={String(val)} onChange={(e) => setDraft(def, e.target.value)} />;
    }
  };

  return (
    <div className="rw-panel rw-panel-scroll">
      {error && <div className="rw-inline-error">{error}</div>}

      <div className="rw-section-head">
        <h4>材料扩展字段</h4>
        {definitions.length > 0 && (
          <button type="button" className="rw-btn rw-btn-primary rw-btn-sm" onClick={saveFields} disabled={saving || dirty.size === 0}>
            {saving ? <Loader2 size={13} className="rw-spin" /> : <Save size={13} />} 保存{dirty.size ? `(${dirty.size})` : ''}
          </button>
        )}
      </div>
      {loading && <div className="rw-muted-text">加载扩展字段…</div>}
      {!loading && definitions.length === 0 && <div className="rw-empty">暂无启用插件提供适用于材料（item）的自定义字段。</div>}
      {definitions.map((def) => (
        <label key={fieldKeyOf(def)} className="rw-field">
          <span className="rw-field-label">
            {def.label}
            {def.pluginId && <span className="rw-field-plugin"> · {def.pluginId}</span>}
          </span>
          {renderFieldControl(def)}
          {def.description && <span className="rw-field-desc">{def.description}</span>}
        </label>
      ))}

      {orphanValues.length > 0 && (
        <>
          <div className="rw-section-head rw-mt-lg"><h4>已停用 / 未注册插件遗留值（只读）</h4></div>
          <div className="rw-orphan-list">
            {orphanValues.map((v) => (
              <div key={`${v.pluginId}:${v.fieldKey}`} className="rw-orphan-item">
                <div className="rw-muted-text">{v.pluginId} · {v.fieldKey}</div>
                <div className="rw-orphan-val">{Array.isArray(v.value) ? v.value.join(', ') : typeof v.value === 'object' ? JSON.stringify(v.value) : String(v.value ?? '')}</div>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="rw-section-head rw-mt-lg"><h4>可用插件命令</h4></div>
      {selectedText.trim() ? (
        <div className="rw-selection-chip" title={selectedText}>当前选区：{selectedText.slice(0, 48)}{selectedText.length > 48 ? '…' : ''}</div>
      ) : (
        <div className="rw-muted-text rw-mb-sm">未选中文字，命令将以当前材料（itemId）为上下文运行。</div>
      )}
      {availableCommands.length === 0 && <div className="rw-empty">没有支持 item 或 selection 上下文的插件命令。</div>}
      <div className="rw-cmd-list">
        {availableCommands.map((cmd) => {
          const needsSel = cmd.contextTypes?.includes('selection') && !cmd.contextTypes?.includes('item');
          return (
            <div key={`${cmd.pluginId}:${cmd.id}`} className="rw-cmd-card">
              <div className="rw-cmd-info">
                <div className="rw-cmd-title">{cmd.title}</div>
                {cmd.description && <div className="rw-muted-text">{cmd.description}</div>}
                {needsSel && !selectedText.trim() && <div className="rw-field-desc">此命令面向选区，当前未选文字时仅传材料 ID。</div>}
              </div>
              <button type="button" className="rw-btn rw-btn-sm" disabled={runningCmd === cmd.id} onClick={() => runCommand(cmd)}>
                {runningCmd === cmd.id ? <Loader2 size={13} className="rw-spin" /> : <Play size={12} />} 运行
              </button>
            </div>
          );
        })}
      </div>

      {cmdModal && (
        <RwModal
          title={`插件命令结果：${cmdModal.title}`}
          width={720}
          onClose={() => { if (!applying) setCmdModal(null); }}
          footer={
            <>
              <button type="button" className="rw-btn" onClick={() => setCmdModal(null)} disabled={applying}>关闭</button>
              {cmdModal.result.changeSet && cmdModal.result.changeSet.length > 0 && (
                <button type="button" className="rw-btn rw-btn-primary" onClick={applyChangeSet} disabled={applying || appliedDone}>
                  {applying ? <Loader2 size={14} className="rw-spin" /> : <Layers size={14} />}
                  {appliedDone ? '已应用到候选区' : '审阅并应用到候选区'}
                </button>
              )}
            </>
          }
        >
          <div className="rw-cmd-summary">{cmdModal.result.summary}</div>
          {cmdModal.result.warnings && cmdModal.result.warnings.length > 0 && (
            <div className="rw-cmd-warnings">
              {cmdModal.result.warnings.map((w, i) => <div key={i}>注意：{w}</div>)}
            </div>
          )}
          {cmdModal.result.markdown && <pre className="rw-md-preview">{cmdModal.result.markdown}</pre>}
          {!cmdModal.result.markdown && cmdModal.result.data && (
            <pre className="rw-md-preview">{JSON.stringify(cmdModal.result.data, null, 2)}</pre>
          )}
          {cmdModal.result.changeSet && cmdModal.result.changeSet.length > 0 && (
            <div className="rw-changeset-box">
              <div>本结果包含 <strong>{cmdModal.result.changeSet.length}</strong> 条变更提案（尚未写入已确认证据）。</div>
              <ul className="rw-changeset-list">
                {cmdModal.result.changeSet.slice(0, 20).map((op, i) => (
                  <li key={i}><code>{op.type}</code> {JSON.stringify(op).slice(0, 160)}</li>
                ))}
              </ul>
              <div className="rw-muted-text">点击「审阅并应用到候选区」后以批次写入，可在插件页整批撤销。</div>
            </div>
          )}
          {appliedDone && <div className="rw-saved-hint rw-mt-sm">已写入候选/批次，可在插件页整批撤销。</div>}
        </RwModal>
      )}
    </div>
  );
}
