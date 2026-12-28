import { useCallback, useEffect, useState } from 'react';
import { api, formatError } from '../../api';
import type {
  BatchRecord, ChangeOperation, CommandRunResult, InstalledPluginRecord, PluginCommandContribution,
} from '../../shared/types';
import { ConfirmButton, formatTime } from './common';
import { PlainMarkdown } from './markdown';
import { asDict, asList, num, str, type Dict } from './types';

type Notify = (msg: string, kind?: 'info' | 'success' | 'error') => void;

function opSummary(op: ChangeOperation): string {
  const d = op as unknown as Dict;
  switch (op.type) {
    case 'create_excerpt': return `摘录：${(op.quoteText || '').slice(0, 60)}（item ${op.itemId?.slice(0, 8)}）`;
    case 'create_testimony': return `证词：${(op.proposition || '').slice(0, 60)}`;
    case 'create_claim': return `论点：${(op.statement || '').slice(0, 60)}`;
    case 'link_evidence': return `关联证据 → 论点 ${op.claimId?.slice(0, 8)}（${op.stance}，${op.targetType}:${op.targetId?.slice(0, 8)}）`;
    case 'add_item_tags': return `材料 ${op.itemId?.slice(0, 8)} 加标签：${(op.tags || []).join('、')}`;
    case 'update_excerpt': return `更新摘录 ${op.excerptId?.slice(0, 8)}：${(op.note || (op.tags || []).join(',')).slice(0, 50)}`;
    default: return JSON.stringify(d).slice(0, 80);
  }
}

function runtimeLabel(rt: string): { label: string; cls: string } {
  if (rt === 'declarative') return { label: '声明式', cls: 'badge-blue' };
  if (rt.includes('python')) return { label: 'Python 沙箱', cls: 'badge-amber' };
  return { label: rt || '未知', cls: 'badge-muted' };
}

export default function PluginTabEcosystem({ projectId, notify }: { projectId: string; notify: Notify }) {
  const pBase = `/api/projects/${projectId}`;

  const [plugins, setPlugins] = useState<InstalledPluginRecord[]>([]);
  const [loadingPlugins, setLoadingPlugins] = useState(true);
  const [installDir, setInstallDir] = useState('');
  const [fileName, setFileName] = useState('');
  const [fileObj, setFileObj] = useState<File | null>(null);
  const [installBusy, setInstallBusy] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const [commands, setCommands] = useState<PluginCommandContribution[]>([]);
  const [commandId, setCommandId] = useState('');
  const [contextText, setContextText] = useState(JSON.stringify({
    selectedText: '测试：贞观三年春，青溪县奏称户部定额不敷。',
    itemId: '',
  }, null, 2));
  const [contextError, setContextError] = useState('');
  const [runBusy, setRunBusy] = useState(false);
  const [runResult, setRunResult] = useState<CommandRunResult | null>(null);
  const [applyBusy, setApplyBusy] = useState(false);
  const [appliedInfo, setAppliedInfo] = useState<string | null>(null);

  const [batches, setBatches] = useState<BatchRecord[]>([]);
  const [rollbackResults, setRollbackResults] = useState<Record<string, unknown>>({});

  const loadPlugins = useCallback(async (isCancelled?: () => boolean) => {
    try {
      const res = await api.get<unknown>('/api/plugins');
      if (isCancelled && isCancelled()) return;
      setPlugins(asList(res) as InstalledPluginRecord[]);
    } catch (e) {
      if (!(isCancelled && isCancelled())) notify(`读取插件失败：${formatError(e)}`, 'error');
    } finally {
      if (!(isCancelled && isCancelled())) setLoadingPlugins(false);
    }
  }, [notify]);

  const loadBatches = useCallback(async (isCancelled?: () => boolean) => {
    try {
      const res = await api.get<unknown>(`${pBase}/batches`);
      if (isCancelled && isCancelled()) return;
      setBatches(asList(res) as BatchRecord[]);
    } catch (e) {
      if (!(isCancelled && isCancelled())) notify(`读取批次失败：${formatError(e)}`, 'error');
    }
  }, [pBase, notify]);

  const loadContributions = useCallback(async (isCancelled?: () => boolean) => {
    try {
      const res = await api.get<unknown>(`/api/plugins/contributions${api.qs({ projectId })}`);
      if (isCancelled && isCancelled()) return;
      const cmds = asList(asDict(res).commands) as unknown as PluginCommandContribution[];
      setCommands(cmds);
      setCommandId((prev) => prev && cmds.some((c) => c.id === prev) ? prev : (cmds[0]?.id || ''));
    } catch (e) {
      if (!(isCancelled && isCancelled())) notify(`读取插件贡献失败：${formatError(e)}`, 'error');
    }
  }, [projectId, notify]);

  useEffect(() => {
    let cancelled = false;
    void loadPlugins(() => cancelled);
    void loadBatches(() => cancelled);
    void loadContributions(() => cancelled);
    return () => { cancelled = true; };
  }, [loadPlugins, loadBatches, loadContributions]);

  const installPackage = async () => {
    if (!fileObj) { notify('请先选择 .hwpkg 或 .zip 文件', 'error'); return; }
    setInstallBusy(true);
    try {
      const fd = new FormData();
      fd.append('package', fileObj);
      await api.upload('/api/plugins/install', fd);
      notify('插件包安装成功', 'success');
      setFileObj(null); setFileName('');
      await Promise.all([loadPlugins(), loadContributions()]);
    } catch (e) { notify(formatError(e), 'error'); } finally { setInstallBusy(false); }
  };

  const installDirectory = async () => {
    if (!installDir.trim()) { notify('请填写服务器本机插件目录路径', 'error'); return; }
    setInstallBusy(true);
    try {
      await api.post('/api/plugins/install', { directory: installDir.trim() });
      notify('目录插件安装成功', 'success');
      setInstallDir('');
      await Promise.all([loadPlugins(), loadContributions()]);
    } catch (e) { notify(formatError(e), 'error'); } finally { setInstallBusy(false); }
  };

  const togglePlugin = async (p: InstalledPluginRecord) => {
    try {
      await api.post(`/api/plugins/${encodeURIComponent(p.id)}/${p.enabled ? 'disable' : 'enable'}`);
      notify(p.enabled ? `已停用 ${p.name}` : `已启用 ${p.name}`, 'success');
      await Promise.all([loadPlugins(), loadContributions()]);
    } catch (e) { notify(formatError(e), 'error'); }
  };

  const selectedCommand = commands.find((c) => c.id === commandId);

  const runCommand = async () => {
    if (!selectedCommand) { notify('请先选择命令', 'error'); return; }
    let context: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(contextText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('context 必须是 JSON 对象');
      context = parsed as Record<string, unknown>;
      setContextError('');
    } catch (e) {
      setContextError(formatError(e));
      return;
    }
    setRunBusy(true);
    setAppliedInfo(null);
    try {
      const res = await api.post<CommandRunResult>(`/api/plugins/commands/${encodeURIComponent(selectedCommand.id)}/run`, { projectId, context });
      setRunResult(res);
    } catch (e) { notify(formatError(e), 'error'); setRunResult(null); } finally { setRunBusy(false); }
  };

  const applyChangeSet = async () => {
    if (!runResult?.changeSet?.length || !selectedCommand) return;
    setApplyBusy(true);
    try {
      const res = asDict(await api.post(`${pBase}/batches/apply`, {
        label: `插件命令：${selectedCommand.title}`,
        origin: `plugin:${selectedCommand.pluginId}`,
        operations: runResult.changeSet,
      }));
      const bid = str(res.batchId);
      const msg = `已提交为候选变更批次（批次 ID：${bid || '见列表'}，共 ${str(res.count) || runResult.changeSet.length} 项操作），可在下方批次历史中整批撤销。`;
      setAppliedInfo(msg);
      notify('变更批次已应用，可随时整批撤销', 'success');
      await loadBatches();
    } catch (e) { notify(formatError(e), 'error'); } finally { setApplyBusy(false); }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="ws-grid-2">
        <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 className="section-title" style={{ margin: 0 }}>安装插件</h3>
          <div className="ws-card-soft" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label className="small" style={{ fontWeight: 600 }}>方式一：上传插件包（.hwpkg / .zip）</label>
            <input type="file" accept=".hwpkg,.zip" onChange={(e) => {
              const f = e.target.files?.[0] || null;
              setFileObj(f); setFileName(f?.name || '');
            }} />
            {fileName && <span className="ws-hint">已选择：{fileName}</span>}
            <div><button type="button" className="btn btn-primary btn-sm" disabled={installBusy || !fileObj} onClick={() => void installPackage()}>上传并安装</button></div>
          </div>
          <div className="ws-card-soft" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label className="small" style={{ fontWeight: 600 }}>方式二：服务器本机插件目录</label>
            <input className="input" value={installDir} onChange={(e) => setInstallDir(e.target.value)} placeholder="例如 D:\历史工作台\plugins\my-plugin（目录内需含 plugin.yaml）" />
            <div><button type="button" className="btn btn-sm" disabled={installBusy || !installDir.trim()} onClick={() => void installDirectory()}>从目录安装</button></div>
          </div>
          <div className="ws-hint">
            脚手架与打包命令示例（在项目根目录运行）：
            <pre className="ws-pre-light" style={{ marginTop: 4 }}>{`npm run plugin -- init plugins/my-plugin
npm run plugin -- pack plugins/my-plugin -o dist/my-plugin.hwpkg`}</pre>
            仓库内置示例插件位于项目根目录的 <code className="ws-code-inline">plugins/</code> 目录下，可直接查看其中的 <code className="ws-code-inline">plugin.yaml</code> 与声明式字段/导出配方写法，也可用上方“从目录安装”加载 <code className="ws-code-inline">plugins/&lt;示例目录名&gt;</code>。
          </div>
        </div>

        <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="ws-row" style={{ justifyContent: 'space-between' }}>
            <h3 className="section-title" style={{ margin: 0 }}>已安装插件（{plugins.length}）</h3>
            <button type="button" className="btn btn-sm" onClick={() => void loadPlugins()}>刷新</button>
          </div>
          {loadingPlugins && <div className="ws-hint">加载中…</div>}
          <div className="ws-list-scroll" style={{ maxHeight: 420 }}>
            {plugins.map((p) => {
              const rt = runtimeLabel(p.runtime || p.manifest?.runtime || '');
              const perms = p.manifest?.permissions || {};
              const permChips: string[] = [];
              if (perms.network?.length) permChips.push(`网络: ${perms.network.join(', ')}`);
              if (perms.files?.length) permChips.push(`文件: ${perms.files.join(', ')}`);
              if (perms.projectRead?.length) permChips.push(`读域: ${perms.projectRead.join(', ')}`);
              if (perms.projectWrite?.length) permChips.push(`写域: ${perms.projectWrite.join(', ')}`);
              return (
                <div key={p.id} className="ws-card-soft" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div className="ws-row" style={{ justifyContent: 'space-between' }}>
                    <div>
                      <strong>{p.name || p.manifest?.name || p.id}</strong> <span className="ws-muted-xs">v{p.version || p.manifest?.version}</span>
                      <div className="ws-row-tight" style={{ marginTop: 3 }}>
                        <span className="badge badge-muted">{p.id}</span>
                        <span className={`badge ${rt.cls}`}>{rt.label}</span>
                        {p.builtin && <span className="badge badge-blue">内置</span>}
                        <span className={`badge ${p.state === 'error' ? 'badge-red' : p.enabled ? 'badge-green' : 'badge-muted'}`}>{p.state === 'error' ? '错误' : p.enabled ? '启用中' : '已停用'}</span>
                      </div>
                    </div>
                    <button type="button" className={`btn btn-sm ${p.enabled ? '' : 'btn-primary'}`} onClick={() => void togglePlugin(p)}>
                      {p.enabled ? '停用' : '启用'}
                    </button>
                  </div>
                  {p.error && <div className="ws-error-banner" style={{ padding: '6px 8px', fontSize: 12 }}>{p.error}</div>}
                  {permChips.length > 0 && <div className="chip-row">{permChips.map((c, i) => <span key={i} className="tag" style={{ fontSize: 11 }}>{c}</span>)}</div>}
                  <div className="ws-row-tight">
                    <button type="button" className="btn btn-sm btn-ghost" onClick={async () => {
                      try { await api.post(`/api/plugins/${encodeURIComponent(p.id)}/reload`); notify('插件已重载', 'success'); await Promise.all([loadPlugins(), loadContributions()]); }
                      catch (e) { notify(formatError(e), 'error'); }
                    }}>重载</button>
                    {!p.builtin && (
                      <ConfirmButton
                        label="卸载" confirmLabel="确认卸载？" className="btn btn-sm btn-ghost"
                        onConfirm={async () => {
                          try {
                            await api.del(`/api/plugins/${encodeURIComponent(p.id)}?removeData=false`);
                            notify('已卸载插件（保留扩展字段数据）', 'success');
                            await Promise.all([loadPlugins(), loadContributions()]);
                          } catch (e) { notify(formatError(e), 'error'); }
                        }}
                      />
                    )}
                    {p.builtin && (
                      <span className="ws-muted-xs">内置插件不可卸载，可改用停用</span>
                    )}
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => setExpanded((prev) => ({ ...prev, [p.id]: !prev[p.id] }))}>
                      {expanded[p.id] ? '收起清单' : '完整 manifest'}
                    </button>
                  </div>
                  {expanded[p.id] && <pre className="ws-pre">{JSON.stringify(p.manifest, null, 2)}</pre>}
                </div>
              );
            })}
            {!loadingPlugins && plugins.length === 0 && <div className="ws-hint">尚未安装插件</div>}
          </div>
        </div>
      </div>

      <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h3 className="section-title" style={{ margin: 0 }}>运行插件命令（只生成提案，确认后写库）</h3>
        {commands.length === 0 ? <div className="ws-hint">当前没有启用插件贡献的命令。</div> : (
          <>
            <div className="ws-row">
              <select className="select" style={{ minWidth: 280 }} value={commandId} onChange={(e) => setCommandId(e.target.value)}>
                {commands.map((c) => <option key={c.id} value={c.id}>{c.title}（{c.pluginId}）</option>)}
              </select>
              {selectedCommand && (
                <div className="chip-row">
                  {selectedCommand.contextTypes?.map((t) => <span key={t} className="badge badge-blue">{t}</span>)}
                </div>
              )}
            </div>
            {selectedCommand?.description && <div className="small muted">{selectedCommand.description}</div>}
            <label className="field" style={{ margin: 0 }}>
              <span className="small muted">运行上下文 context（JSON 对象）</span>
              <textarea
                className="input textarea" rows={5}
                style={{ fontFamily: 'Consolas, monospace', borderColor: contextError ? '#b44a3d' : undefined }}
                value={contextText}
                onChange={(e) => {
                  setContextText(e.target.value);
                  try {
                    const p: unknown = JSON.parse(e.target.value);
                    setContextError(p && typeof p === 'object' && !Array.isArray(p) ? '' : 'context 必须是 JSON 对象');
                  } catch (err) { setContextError(formatError(err)); }
                }}
              />
            </label>
            {contextError && <div style={{ color: '#a64336', fontSize: 12 }}>JSON 解析失败：{contextError}</div>}
            <div>
              <button type="button" className="btn btn-primary" disabled={runBusy || Boolean(contextError) || !commandId} onClick={() => void runCommand()}>
                {runBusy ? '运行中…' : '运行命令（预览）'}
              </button>
            </div>

            {runResult && (
              <div className="ws-card-soft" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontWeight: 600 }}>{runResult.summary || '（命令未返回摘要）'}</div>
                {runResult.markdown && (
                  <div className="ws-card" style={{ padding: 10 }}>
                    <PlainMarkdown markdown={runResult.markdown} />
                  </div>
                )}
                {runResult.warnings && runResult.warnings.length > 0 && (
                  <div className="ws-warn-banner">{runResult.warnings.map((w, i) => <div key={i}>• {w}</div>)}</div>
                )}
                {runResult.changeSet && runResult.changeSet.length > 0 ? (
                  <>
                    <div className="ws-table-wrap">
                      <table className="table" style={{ width: '100%', fontSize: 12 }}>
                        <thead><tr><th>#</th><th>操作类型</th><th>命题/内容摘要</th></tr></thead>
                        <tbody>
                          {runResult.changeSet.map((op, i) => (
                            <tr key={i}><td>{i + 1}</td><td><code>{op.type}</code></td><td>{opSummary(op)}</td></tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="ws-row">
                      <button type="button" className="btn btn-primary" disabled={applyBusy} onClick={() => void applyChangeSet()}>
                        {applyBusy ? '提交中…' : '审阅无误，提交到项目（候选）'}
                      </button>
                      <span className="ws-hint">提交后形成独立批次，可随时整批撤销。</span>
                    </div>
                  </>
                ) : <div className="ws-hint">changeSet 为空：本次运行无待写入变更。</div>}
              </div>
            )}
            {appliedInfo && <div className="ws-info-banner">{appliedInfo}</div>}
          </>
        )}
      </div>

      <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="ws-row" style={{ justifyContent: 'space-between' }}>
          <h3 className="section-title" style={{ margin: 0 }}>变更批次历史</h3>
          <button type="button" className="btn btn-sm" onClick={() => void loadBatches()}>刷新批次</button>
        </div>
        <div className="ws-table-wrap">
          <table className="table" style={{ width: '100%', fontSize: 12.5 }}>
            <thead><tr><th>时间</th><th>批次标签</th><th>来源 origin</th><th>状态</th><th>操作数</th><th>操作</th></tr></thead>
            <tbody>
              {batches.map((b) => {
                const summary = asDict(b.summary);
                const opCount = b.operationCount ?? (typeof summary.count === 'number' ? summary.count : undefined) ?? (Array.isArray(summary.operations) ? summary.operations.length : undefined) ?? '—';
                return (
                  <tr key={b.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>{formatTime(b.createdAt)}</td>
                    <td>
                      <div>{b.label}</div>
                      <div className="ws-muted-xs">{b.id}</div>
                      {rollbackResults[b.id] !== undefined && (
                        <div className="ws-card-soft" style={{ marginTop: 6, fontSize: 12 }}>
                          <strong>撤销结果：</strong>
                          {(() => {
                            const r = asDict(rollbackResults[b.id]);
                            const rev = r.reverted ?? r.revertedCount ?? r.revertedCount ?? (Array.isArray(r.results) ? r.results.length : undefined);
                            const conflicts = asList(r.conflicts);
                            return (
                              <div>
                                <div>已回滚 {rev !== undefined ? String(rev) : '见原始返回'} 项 · 冲突 {conflicts.length} 项</div>
                                {conflicts.map((c, i) => {
                                  const cd = asDict(c);
                                  return <div key={i} style={{ color: '#983b30' }}>冲突：{str(cd.reason, cd.message, cd.label) || JSON.stringify(c)}</div>;
                                })}
                              </div>
                            );
                          })()}
                        </div>
                      )}
                    </td>
                    <td><span className="badge badge-muted">{b.origin}</span></td>
                    <td>
                      <span className={`badge ${b.status === 'applied' ? 'badge-green' : b.status === 'partially_reverted' ? 'badge-amber' : b.status === 'reverted' ? 'badge-muted' : 'badge-blue'}`}>{b.status}</span>
                    </td>
                    <td>{String(opCount)}</td>
                    <td>
                      {b.status === 'applied' && (
                        <ConfirmButton
                          label="整批撤销" confirmLabel="确认整批撤销？"
                          onConfirm={async () => {
                            try {
                              const res = await api.post<unknown>(`${pBase}/batches/${b.id}/rollback`, {});
                              setRollbackResults((prev) => ({ ...prev, [b.id]: res }));
                              notify('批次撤销完成，详情见该行记录', 'success');
                              await loadBatches();
                            } catch (e) { notify(formatError(e), 'error'); }
                          }}
                        />
                      )}
                    </td>
                  </tr>
                );
              })}
              {batches.length === 0 && <tr><td colSpan={6} className="muted">暂无变更批次</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
