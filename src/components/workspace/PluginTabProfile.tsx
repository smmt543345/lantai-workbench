import { useCallback, useEffect, useState } from 'react';
import { api, formatError } from '../../api';
import type { EffectiveConfig, ProfileRecord } from '../../shared/types';
import { ConfirmButton } from './common';
import { asDict, asList } from './types';
import { DEFAULT_NETWORK_POLICY_YAML, displayValue, flattenConfig, mergeTopLevelYaml, toYaml } from './yaml';

type Notify = (msg: string, kind?: 'info' | 'success' | 'error') => void;

const NETWORK_OPTIONS = [
  { value: 'offline', label: '纯离线 offline', desc: '禁止一切外网请求' },
  { value: 'metadata-only', label: '仅元数据 metadata-only', desc: '只允许书目元数据同步' },
  { value: 'allowlisted', label: '白名单 allowlisted', desc: '仅允许白名单域名' },
  { value: 'unrestricted', label: '完全放开 unrestricted', desc: '允许任意外发（含全文）' },
];

export default function PluginTabProfile({ projectId, notify }: { projectId: string; notify: Notify }) {
  const [profiles, setProfiles] = useState<ProfileRecord[]>([]);
  const [patchDrafts, setPatchDrafts] = useState<Record<string, string>>({});
  const [newProfile, setNewProfile] = useState({ name: '', description: '', baseProfileId: '' });

  const [effective, setEffective] = useState<EffectiveConfig | null>(null);
  const [viewMode, setViewMode] = useState<'flat' | 'layers'>('flat');
  const [flatQuery, setFlatQuery] = useState('');

  const [policyYaml, setPolicyYaml] = useState(DEFAULT_NETWORK_POLICY_YAML);
  const [prefYaml, setPrefYaml] = useState('');
  const [sessionJson, setSessionJson] = useState('{}');
  const [sessionError, setSessionError] = useState('');
  const [allowlistText, setAllowlistText] = useState('127.0.0.1, localhost');
  const [policyDirtyNote, setPolicyDirtyNote] = useState(false);

  const loadProfiles = useCallback(async (isCancelled?: () => boolean) => {
    try {
      const res = await api.get<unknown>('/api/profiles');
      if (isCancelled && isCancelled()) return;
      const list = asList(res) as ProfileRecord[];
      setProfiles(list);
      setPatchDrafts((prev) => {
        const next: Record<string, string> = { ...prev };
        for (const p of list) if (!(p.id in next)) next[p.id] = p.patchYaml || '';
        return next;
      });
      setNewProfile((prev) => ({ ...prev, baseProfileId: prev.baseProfileId || list.find((p) => p.isActive)?.id || list[0]?.id || '' }));
    } catch (e) {
      if (!(isCancelled && isCancelled())) notify(formatError(e), 'error');
    }
  }, [notify]);

  const loadEffective = useCallback(async (isCancelled?: () => boolean) => {
    try {
      const res = await api.get<unknown>(`/api/config/effective${api.qs({ projectId })}`);
      if (isCancelled && isCancelled()) return;
      const d = asDict(res);
      const eff: EffectiveConfig = {
        values: asDict(d.values),
        sources: asDict(d.sources) as Record<string, string>,
        layers: asList(d.layers).map((l) => {
          const ld = asDict(l);
          return { id: String(ld.id ?? ''), label: String(ld.label ?? ld.id ?? ''), patch: asDict(ld.patch) };
        }),
      };
      setEffective(eff);
      if (!policyDirtyNote) {
        const projLayer = eff.layers.find((l) => /project|项目/.test(`${l.id} ${l.label}`));
        if (projLayer && Object.keys(projLayer.patch).length > 0) {
          setPolicyYaml(toYaml(projLayer.patch));
        }
      }
      const allow = eff.values.networkAllowlist;
      if (Array.isArray(allow)) setAllowlistText(allow.map(String).join(', '));
      const prefLayer = eff.layers.find((l) => /pref|个人|偏好/.test(`${l.id} ${l.label}`));
      if (prefLayer && !prefYaml) setPrefYaml(toYaml(prefLayer.patch));
    } catch (e) {
      if (!(isCancelled && isCancelled())) notify(formatError(e), 'error');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, notify]);

  useEffect(() => {
    let cancelled = false;
    void loadProfiles(() => cancelled);
    void loadEffective(() => cancelled);
    return () => { cancelled = true; };
  }, [loadProfiles, loadEffective]);

  const savePolicyYaml = async (yaml: string, msg = '项目政策已保存') => {
    try {
      await api.put(`/api/config/project-policy/${projectId}`, { patchYaml: yaml });
      setPolicyDirtyNote(false);
      notify(msg, 'success');
      await loadEffective();
    } catch (e) { notify(formatError(e), 'error'); }
  };

  const setNetworkPolicy = async (mode: string) => {
    const next = mergeTopLevelYaml(policyYaml, 'networkPolicy', mode);
    setPolicyYaml(next);
    await savePolicyYaml(next, `网络策略已设为 ${mode}`);
  };

  const findSourceFor = (sources: Record<string, string>, path: string): string => {
    let cur = path;
    while (cur) {
      if (sources[cur]) return sources[cur];
      const idx = cur.lastIndexOf('.');
      if (idx < 0) break;
      cur = cur.slice(0, idx);
    }
    return '—';
  };

  const activeProfile = profiles.find((p) => p.isActive);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="ws-row" style={{ justifyContent: 'space-between' }}>
          <h3 className="section-title" style={{ margin: 0 }}>Profile 切换与配置补丁</h3>
          <span className="ws-hint">Profile 决定启用哪些插件与预设判断标准，补丁在其上叠加。</span>
        </div>
        <div className="ws-grid-3">
          {profiles.map((p) => (
            <div key={p.id} className="ws-card-soft" style={{ borderColor: p.isActive ? '#496987' : undefined, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="ws-row" style={{ justifyContent: 'space-between' }}>
                <strong>{p.name}</strong>
                {p.isActive ? <span className="badge badge-green">当前启用</span> : (
                  <button type="button" className="btn btn-sm" onClick={async () => {
                    try { await api.post(`/api/profiles/${p.id}/activate`, {}); notify(`已切换到 ${p.name}`, 'success'); await loadProfiles(); await loadEffective(); }
                    catch (e) { notify(formatError(e), 'error'); }
                  }}>启用</button>
                )}
              </div>
              <div className="ws-muted-xs">{p.description || '（无描述）'}{p.isBuiltin ? ' · 内置' : ''}</div>
              <label className="field" style={{ margin: 0 }}>
                <span className="ws-muted-xs">patchYaml（配置补丁 YAML）</span>
                <textarea
                  className="input textarea" rows={4}
                  style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}
                  value={patchDrafts[p.id] ?? p.patchYaml ?? ''}
                  onChange={(e) => setPatchDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))}
                />
              </label>
              <div className="ws-row-tight">
                <button type="button" className="btn btn-sm btn-primary" onClick={async () => {
                  try {
                    await api.put(`/api/profiles/${p.id}`, { patchYaml: patchDrafts[p.id] ?? '' });
                    notify(`Profile「${p.name}」补丁已保存`, 'success');
                    await loadProfiles();
                    await loadEffective();
                  } catch (e) { notify(formatError(e), 'error'); }
                }}>保存补丁</button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPatchDrafts((prev) => ({ ...prev, [p.id]: p.patchYaml || '' }))}>还原</button>
              </div>
            </div>
          ))}
        </div>
        <div className="ws-card-soft ws-row" style={{ alignItems: 'flex-end' }}>
          <label className="field" style={{ margin: 0, flex: 1, minWidth: 160 }}><span className="ws-muted-xs">新 Profile 名称</span>
            <input className="input" value={newProfile.name} onChange={(e) => setNewProfile({ ...newProfile, name: e.target.value })} />
          </label>
          <label className="field" style={{ margin: 0, flex: 1, minWidth: 160 }}><span className="ws-muted-xs">描述</span>
            <input className="input" value={newProfile.description} onChange={(e) => setNewProfile({ ...newProfile, description: e.target.value })} />
          </label>
          <label className="field" style={{ margin: 0, minWidth: 180 }}><span className="ws-muted-xs">复制自（baseProfile）</span>
            <select className="select" value={newProfile.baseProfileId} onChange={(e) => setNewProfile({ ...newProfile, baseProfileId: e.target.value })}>
              {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <button type="button" className="btn btn-primary btn-sm" disabled={!newProfile.name.trim()} onClick={async () => {
            try {
              await api.post('/api/profiles', {
                name: newProfile.name.trim(),
                description: newProfile.description || undefined,
                baseProfileId: newProfile.baseProfileId || activeProfile?.id || undefined,
              });
              setNewProfile((prev) => ({ ...prev, name: '', description: '' }));
              notify('已基于现有 Profile 创建新 Profile', 'success');
              await loadProfiles();
            } catch (e) { notify(formatError(e), 'error'); }
          }}>新建 Profile</button>
        </div>
      </div>

      <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="ws-row" style={{ justifyContent: 'space-between' }}>
          <h3 className="section-title" style={{ margin: 0 }}>分层生效配置查看器（可解释的个人配置）</h3>
          <div className="ws-row-tight">
            <div className="tabs">
              <button type="button" className={`tab${viewMode === 'flat' ? ' active' : ''}`} onClick={() => setViewMode('flat')}>扁平化查看</button>
              <button type="button" className={`tab${viewMode === 'layers' ? ' active' : ''}`} onClick={() => setViewMode('layers')}>按层查看</button>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => void loadEffective()}>刷新</button>
          </div>
        </div>
        {viewMode === 'flat' ? (
          <>
            <input className="input" style={{ maxWidth: 320 }} placeholder="筛选配置点路径（如 network）" value={flatQuery} onChange={(e) => setFlatQuery(e.target.value)} />
            <div className="ws-table-wrap" style={{ maxHeight: 380, overflow: 'auto' }}>
              <table className="table" style={{ width: '100%', fontSize: 12.5 }}>
                <thead><tr><th>配置路径</th><th>当前生效值</th><th>来源层（sources）</th></tr></thead>
                <tbody>
                  {flattenConfig(effective?.values || {})
                    .filter((f) => !flatQuery || f.path.includes(flatQuery))
                    .map((f) => (
                      <tr key={f.path}>
                        <td><code>{f.path}</code></td>
                        <td style={{ wordBreak: 'break-word' }}>{displayValue(f.value)}</td>
                        <td><span className="badge badge-blue">{findSourceFor(effective?.sources || {}, f.path)}</span></td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {(effective?.layers || []).map((layer, idx) => (
              <div key={`${layer.id}-${idx}`} className="ws-card-soft">
                <div className="ws-row" style={{ justifyContent: 'space-between' }}>
                  <strong className="small">{layer.label || layer.id}</strong>
                  <span className="badge badge-muted">#{idx + 1} · {layer.id}</span>
                </div>
                <pre className="ws-pre-light" style={{ marginTop: 6 }}>{toYaml(layer.patch) || '{}'}</pre>
              </div>
            ))}
            {(!effective || effective.layers.length === 0) && <div className="ws-hint">暂无分层数据</div>}
          </div>
        )}
      </div>

      <div className="ws-grid-3">
        <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h3 className="section-title" style={{ margin: 0 }}>项目政策（本项目）</h3>
          <textarea className="input textarea" rows={8} style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }} value={policyYaml} onChange={(e) => { setPolicyYaml(e.target.value); setPolicyDirtyNote(true); }} />
          <div className="ws-row-tight">
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void savePolicyYaml(policyYaml)}>保存项目政策</button>
            <button type="button" className="btn btn-sm" onClick={() => { setPolicyDirtyNote(false); void loadEffective(); }}>从生效配置重载</button>
          </div>

          <div style={{ borderTop: '1px solid #e4dfd5', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="ws-h4">快速网络政策</div>
            <div className="ws-row-tight">
              {NETWORK_OPTIONS.filter((o) => o.value !== 'unrestricted').map((o) => (
                <button key={o.value} type="button" className="btn btn-sm" title={o.desc} onClick={() => void setNetworkPolicy(o.value)}>{o.label}</button>
              ))}
            </div>
            <div className="ws-warn-banner" style={{ fontSize: 11.5 }}>
              完全放开允许向任意域名外发请求。点击按钮即进入二次确认：
              <div style={{ marginTop: 4 }}>
                <ConfirmButton
                  label="完全放开 unrestricted" confirmLabel="确认风险，放开全部网络？"
                  className="btn btn-sm btn-danger"
                  onConfirm={() => setNetworkPolicy('unrestricted')}
                />
              </div>
            </div>
            <label className="field" style={{ margin: 0 }}>
              <span className="ws-muted-xs">白名单域名（逗号分隔）</span>
              <div className="ws-row-tight" style={{ flexWrap: 'nowrap' }}>
                <input className="input ws-input-sm" style={{ flex: 1 }} value={allowlistText} onChange={(e) => setAllowlistText(e.target.value)} placeholder="api.deepseek.com, 127.0.0.1" />
                <button type="button" className="btn btn-sm" onClick={async () => {
                  const list = allowlistText.split(',').map((s) => s.trim()).filter(Boolean);
                  const next = mergeTopLevelYaml(policyYaml, 'networkAllowlist', list);
                  setPolicyYaml(next);
                  await savePolicyYaml(next, 'networkAllowlist 已更新');
                }}>保存白名单</button>
              </div>
            </label>
          </div>
        </div>

        <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h3 className="section-title" style={{ margin: 0 }}>个人全局偏好（跨项目）</h3>
          <div className="ws-hint">写入 preferences 层，对本机所有项目的同类偏好生效。</div>
          <textarea className="input textarea" rows={9} style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }} placeholder="例如：&#10;uiDensity: comfortable" value={prefYaml} onChange={(e) => setPrefYaml(e.target.value)} />
          <div>
            <button type="button" className="btn btn-sm btn-primary" onClick={async () => {
              try {
                await api.put('/api/config/preferences', { patchYaml: prefYaml });
                notify('个人全局偏好已保存', 'success');
                await loadEffective();
              } catch (e) { notify(formatError(e), 'error'); }
            }}>保存个人偏好</button>
          </div>
        </div>

        <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h3 className="section-title" style={{ margin: 0 }}>会话临时覆盖</h3>
          <div className="ws-hint">仅对当前后端会话生效。注意这里传的是 JSON 对象（不是 YAML）。</div>
          <textarea
            className="input textarea" rows={9}
            style={{ fontFamily: 'Consolas, monospace', fontSize: 12, borderColor: sessionError ? '#b44a3d' : undefined }}
            value={sessionJson}
            onChange={(e) => {
              setSessionJson(e.target.value);
              try { JSON.parse(e.target.value); setSessionError(''); } catch (err) { setSessionError(formatError(err)); }
            }}
          />
          {sessionError && <div style={{ color: '#a64336', fontSize: 12 }}>JSON 格式错误：{sessionError}</div>}
          <div className="ws-row-tight">
            <button type="button" className="btn btn-sm btn-primary" disabled={Boolean(sessionError)} onClick={async () => {
              try {
                const patch: unknown = JSON.parse(sessionJson);
                if (!patch || typeof patch !== 'object' || Array.isArray(patch)) { setSessionError('会话 patch 必须是 JSON 对象'); return; }
                await api.put('/api/config/session', { patch });
                notify('会话覆盖已应用', 'success');
                await loadEffective();
              } catch (e) { notify(formatError(e), 'error'); }
            }}>应用会话覆盖</button>
            <button type="button" className="btn btn-sm" onClick={async () => {
              try {
                await api.put('/api/config/session', { patch: null });
                setSessionJson('{}');
                notify('会话覆盖已清除', 'success');
                await loadEffective();
              } catch (e) { notify(formatError(e), 'error'); }
            }}>清除会话覆盖</button>
          </div>
        </div>
      </div>
    </div>
  );
}
