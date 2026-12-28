import { useEffect, useState } from 'react';
import { api, formatError } from '../../api';
import type { ChangeOperation, ExcerptCard } from '../../shared/types';
import { ReviewBadge } from './common';
import { PlainMarkdown } from './markdown';
import { asDict, asList, bool, str, type Dict } from './types';

type Notify = (msg: string, kind?: 'info' | 'success' | 'error') => void;

const MCP_TOOLS = [
  { name: 'search_evidence', desc: '按关键词检索原文页片段与摘录，返回文本及精确出处（参数：projectId, query, limit）。' },
  { name: 'get_claim_evidence', desc: '返回某论点的支持/反对/限定证据、原句出处与来源独立簇统计（参数：projectId, claimId）。' },
  { name: 'get_excerpt_context', desc: '返回摘录的冻结引文、前后文、版本与页码锚点（参数：projectId, excerptId）。' },
  { name: 'propose_testimony', desc: '只创建 review_state=unreviewed、origin=mcp 的候选证词，须人工核验（参数：projectId, excerptId, proposition 等）。' },
];

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

export default function PluginTabExternal({ projectId, notify }: { projectId: string; notify: Notify }) {
  const pBase = `/api/projects/${projectId}`;

  // Zotero
  const [zotero, setZotero] = useState({
    baseUrl: 'http://127.0.0.1:23119/api', userId: '0', apiKey: '', collectionKey: '', limit: '100',
  });
  const [zoteroBusy, setZoteroBusy] = useState(false);
  const [zoteroResult, setZoteroResult] = useState<Dict | null>(null);
  const [zoteroError, setZoteroError] = useState('');

  // Obsidian
  const [obsExportDir, setObsExportDir] = useState('');
  const [obsItemIds, setObsItemIds] = useState('');
  const [obsClaimIds, setObsClaimIds] = useState('');
  const [obsImportDir, setObsImportDir] = useState('');
  const [obsBusy, setObsBusy] = useState(false);
  const [obsExportResult, setObsExportResult] = useState<Dict | null>(null);
  const [obsImportResult, setObsImportResult] = useState<Dict | null>(null);

  // AI settings
  const [ai, setAi] = useState({ enabled: false, baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' });
  const [aiHasKey, setAiHasKey] = useState(false);
  const [aiKeyInput, setAiKeyInput] = useState('');
  const [aiSaving, setAiSaving] = useState(false);

  // Propose testimonies
  const [excerpts, setExcerpts] = useState<ExcerptCard[]>([]);
  const [selectedExIds, setSelectedExIds] = useState<string[]>([]);
  const [aiPropBusy, setAiPropBusy] = useState(false);
  const [proposalRes, setProposalRes] = useState<Dict | null>(null);
  const [proposalApplyBusy, setProposalApplyBusy] = useState(false);

  // MCP
  const [mcp, setMcp] = useState({ endpoint: '/mcp', token: '' });
  const [showToken, setShowToken] = useState(false);
  const [mcpTesting, setMcpTesting] = useState(false);
  const [mcpTestOut, setMcpTestOut] = useState<{ status: number; tools: Dict[] | null; raw: string; error?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.get<unknown>('/api/settings/ai').then((r) => {
      if (cancelled) return;
      const d = asDict(r);
      setAi({
        enabled: bool(d.enabled, false),
        baseUrl: str(d.baseUrl, 'https://api.deepseek.com'),
        model: str(d.model, 'deepseek-chat'),
      });
      setAiHasKey(bool(d.hasApiKey, false));
    }).catch((e) => { if (!cancelled) notify(`读取 AI 设置失败：${formatError(e)}`, 'error'); });

    api.get<unknown>(`${pBase}/excerpts${api.qs({ limit: 50 })}`).then((r) => {
      if (cancelled) return;
      const items = asList(r) as unknown as ExcerptCard[];
      setExcerpts(items);
      const accepted = items.filter((e) => e.reviewState === 'accepted').slice(0, 3).map((e) => e.id);
      setSelectedExIds(accepted.length ? accepted : items.slice(0, 2).map((e) => e.id));
    }).catch(() => undefined);

    api.get<unknown>('/api/settings/mcp').then((r) => {
      if (cancelled) return;
      const d = asDict(r);
      setMcp({ endpoint: str(d.endpoint, d.url, '/mcp'), token: str(d.token) });
    }).catch(() => undefined);

    return () => { cancelled = true; };
  }, [pBase, notify]);

  const syncZotero = async () => {
    setZoteroBusy(true); setZoteroError(''); setZoteroResult(null);
    try {
      const res = asDict(await api.post<unknown>('/api/integrations/zotero/sync', {
        projectId,
        baseUrl: zotero.baseUrl.trim() || undefined,
        userId: zotero.userId || '0',
        apiKey: zotero.apiKey || undefined,
        collectionKey: zotero.collectionKey.trim() || undefined,
        limit: Number(zotero.limit) || 100,
      }));
      setZoteroResult(res);
      notify('Zotero 同步请求已完成', 'success');
    } catch (e) {
      setZoteroError(formatError(e));
    } finally { setZoteroBusy(false); }
  };

  const exportObsidian = async () => {
    setObsBusy(true);
    try {
      const itemIds = obsItemIds.split(',').map((s) => s.trim()).filter(Boolean);
      const claimIds = obsClaimIds.split(',').map((s) => s.trim()).filter(Boolean);
      const res = asDict(await api.post<unknown>('/api/integrations/obsidian/export', {
        projectId,
        directory: obsExportDir.trim() || undefined,
        itemIds: itemIds.length ? itemIds : undefined,
        claimIds: claimIds.length ? claimIds : undefined,
      }));
      setObsExportResult(res);
      notify('已导出到 Obsidian 目录', 'success');
    } catch (e) { notify(formatError(e), 'error'); } finally { setObsBusy(false); }
  };

  const importObsidian = async () => {
    if (!obsImportDir.trim()) { notify('请填写 Obsidian 导入目录', 'error'); return; }
    setObsBusy(true);
    try {
      const res = asDict(await api.post<unknown>('/api/integrations/obsidian/import', { projectId, directory: obsImportDir.trim() }));
      setObsImportResult(res);
      notify('已从 Obsidian 导入 Markdown', 'success');
    } catch (e) { notify(formatError(e), 'error'); } finally { setObsBusy(false); }
  };

  const saveAiSettings = async () => {
    setAiSaving(true);
    try {
      await api.put('/api/settings/ai', {
        enabled: ai.enabled,
        baseUrl: ai.baseUrl,
        model: ai.model,
        ...(aiKeyInput ? { apiKey: aiKeyInput } : {}),
      });
      setAiKeyInput('');
      notify('AI 设置已保存（密钥保存在服务端 secrets.json）', 'success');
      if (aiKeyInput) setAiHasKey(true);
    } catch (e) { notify(formatError(e), 'error'); } finally { setAiSaving(false); }
  };

  const runProposeTestimonies = async () => {
    if (!selectedExIds.length) { notify('请至少勾选一条摘录', 'error'); return; }
    setAiPropBusy(true);
    setProposalRes(null);
    try {
      const res = asDict(await api.post<unknown>('/api/ai/propose-testimonies', { projectId, excerptIds: selectedExIds }));
      setProposalRes(res);
    } catch (e) { notify(formatError(e), 'error'); } finally { setAiPropBusy(false); }
  };

  const applyProposalChangeSet = async () => {
    const cs = asList(proposalRes?.changeSet) as ChangeOperation[];
    if (!cs.length) return;
    setProposalApplyBusy(true);
    try {
      const res = asDict(await api.post(`${pBase}/batches/apply`, {
        label: 'AI 候选证词（未核验）',
        origin: 'ai:propose-testimonies',
        operations: cs,
      }));
      notify(`已提交为未核验证词批次（ID：${str(res.batchId) || '见批次列表'}），可在“插件与批次”撤销`, 'success');
    } catch (e) { notify(formatError(e), 'error'); } finally { setProposalApplyBusy(false); }
  };

  const mcpFullUrl = mcp.endpoint.startsWith('http')
    ? mcp.endpoint
    : `${window.location.origin}${mcp.endpoint.startsWith('/') ? '' : '/'}${mcp.endpoint}`;

  const testMcp = async () => {
    setMcpTesting(true);
    setMcpTestOut(null);
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    try {
      let res = await fetch(mcpFullUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body,
      });
      if (res.status === 401 && mcp.token) {
        res = await fetch(mcpFullUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${mcp.token}` },
          body,
        });
      }
      const text = await res.text();
      let parsed: unknown = null;
      try { parsed = JSON.parse(text); } catch {
        const dataLines = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
        for (const line of dataLines) { try { parsed = JSON.parse(line); } catch { /* continue */ } }
      }
      const pd = asDict(parsed);
      const result = asDict(pd.result);
      const tools = Array.isArray(result.tools) ? result.tools.map(asDict) : null;
      setMcpTestOut({ status: res.status, tools, raw: text.slice(0, 2000), error: res.ok ? undefined : text.slice(0, 400) });
    } catch (e) {
      setMcpTestOut({ status: 0, tools: null, raw: '', error: formatError(e) });
    } finally { setMcpTesting(false); }
  };

  const proposals = asList(proposalRes?.proposals);
  const proposalChangeSet = asList(proposalRes?.changeSet) as ChangeOperation[];
  const rejected = asList(proposalRes?.rejected);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="ws-grid-2">
        {/* Zotero */}
        <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 className="section-title" style={{ margin: 0 }}>Zotero 元数据同步</h3>
          <div className="ws-hint">本机 Zotero 需在“设置 → 高级”开启本地 API（默认 http://127.0.0.1:23119/api，userId=0）；云端可填 https://api.zotero.org 并填 API Key 与数字 userID。同步前受项目网络策略约束。</div>
          <div className="ws-row-tight">
            <label className="field" style={{ margin: 0, flex: 2 }}><span className="ws-muted-xs">baseUrl</span>
              <input className="input" value={zotero.baseUrl} onChange={(e) => setZotero({ ...zotero, baseUrl: e.target.value })} />
            </label>
            <label className="field" style={{ margin: 0, flex: 1 }}><span className="ws-muted-xs">userId</span>
              <input className="input" value={zotero.userId} onChange={(e) => setZotero({ ...zotero, userId: e.target.value })} />
            </label>
          </div>
          <div className="ws-row-tight">
            <label className="field" style={{ margin: 0, flex: 1 }}><span className="ws-muted-xs">apiKey（云端必填，本机可空）</span>
              <input type="password" className="input" value={zotero.apiKey} onChange={(e) => setZotero({ ...zotero, apiKey: e.target.value })} />
            </label>
            <label className="field" style={{ margin: 0, flex: 1 }}><span className="ws-muted-xs">collectionKey（可选）</span>
              <input className="input" value={zotero.collectionKey} onChange={(e) => setZotero({ ...zotero, collectionKey: e.target.value })} />
            </label>
            <label className="field" style={{ margin: 0, width: 90 }}><span className="ws-muted-xs">limit</span>
              <input className="input" value={zotero.limit} onChange={(e) => setZotero({ ...zotero, limit: e.target.value })} />
            </label>
          </div>
          <div><button type="button" className="btn btn-primary" disabled={zoteroBusy} onClick={() => void syncZotero()}>{zoteroBusy ? '同步中（最长约 15s）…' : '测试并同步元数据'}</button></div>
          {zoteroError && <div className="ws-error-banner">同步失败：{zoteroError}</div>}
          {zoteroResult && (
            <div className="ws-card-soft">
              <div className="small">
                导入/新建：<strong>{str(zoteroResult.imported, zoteroResult.created, zoteroResult.added, '0')}</strong> ·
                更新：<strong>{str(zoteroResult.updated, '0')}</strong>
              </div>
              {asList(zoteroResult.conflicts).length > 0 && (
                <div className="ws-warn-banner" style={{ marginTop: 6 }}>
                  <strong>冲突（未静默覆盖本地考证字段，共 {asList(zoteroResult.conflicts).length} 条）：</strong>
                  {asList(zoteroResult.conflicts).map((c, i) => <div key={i} className="ws-muted-xs" style={{ color: '#875f22' }}>{typeof c === 'string' ? c : JSON.stringify(c)}</div>)}
                </div>
              )}
              {asList(zoteroResult.errors).length > 0 && <div className="ws-error-banner" style={{ marginTop: 6 }}>{asList(zoteroResult.errors).map((e, i) => <div key={i}>{str(e)}</div>)}</div>}
              <details style={{ marginTop: 6 }}><summary className="ws-hint">查看原始返回</summary><pre className="ws-pre-light">{JSON.stringify(zoteroResult, null, 2)}</pre></details>
            </div>
          )}
        </div>

        {/* Obsidian */}
        <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 className="section-title" style={{ margin: 0 }}>Obsidian 双向连接</h3>
          <div className="ws-card-soft" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <strong className="small">导出材料与论点 Markdown</strong>
            <input className="input" placeholder="导出目录（留空 = 项目 exports/obsidian-vault）" value={obsExportDir} onChange={(e) => setObsExportDir(e.target.value)} />
            <div className="ws-row-tight">
              <input className="input ws-input-sm" style={{ flex: 1 }} placeholder="限定 itemIds（逗号分隔，可空）" value={obsItemIds} onChange={(e) => setObsItemIds(e.target.value)} />
              <input className="input ws-input-sm" style={{ flex: 1 }} placeholder="限定 claimIds（逗号分隔，可空）" value={obsClaimIds} onChange={(e) => setObsClaimIds(e.target.value)} />
            </div>
            <div className="ws-row-tight">
              <button type="button" className="btn btn-primary btn-sm" disabled={obsBusy} onClick={() => void exportObsidian()}>导出材料与论点 Markdown</button>
              {obsExportResult && str(obsExportResult.obsidianUri) && (
                <button type="button" className="btn btn-sm" onClick={() => window.open(str(obsExportResult.obsidianUri), '_blank')}>在 Obsidian 中打开</button>
              )}
            </div>
            {obsExportResult && (
              <div className="ws-hint">
                生成文件数：<strong>{Array.isArray(obsExportResult.files) ? obsExportResult.files.length : str(obsExportResult.count, obsExportResult.files, '—')}</strong>
                {str(obsExportResult.vaultPath) && <> · 目录：{str(obsExportResult.vaultPath)}</>}
                {str(obsExportResult.obsidianUri) && <div className="ws-muted-xs">obsidianUri：{str(obsExportResult.obsidianUri)}</div>}
              </div>
            )}
          </div>
          <div className="ws-card-soft" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <strong className="small">从 Obsidian 导入 Markdown</strong>
            <div className="ws-row-tight" style={{ flexWrap: 'nowrap' }}>
              <input className="input" style={{ flex: 1 }} placeholder="包含 .md 文件的目录路径" value={obsImportDir} onChange={(e) => setObsImportDir(e.target.value)} />
              <button type="button" className="btn btn-sm" disabled={obsBusy} onClick={() => void importObsidian()}>从 Obsidian 导入 Markdown</button>
            </div>
            {obsImportResult && (
              <div className="ws-hint">
                导入结果：{str(obsImportResult.imported, obsImportResult.count, obsImportResult.created, '完成')}
                {Array.isArray(obsImportResult.files) ? ` · 文件数 ${obsImportResult.files.length}` : ''}
                <details><summary>原始返回</summary><pre className="ws-pre-light">{JSON.stringify(obsImportResult, null, 2)}</pre></details>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="ws-grid-2">
        {/* AI settings */}
        <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="ws-row" style={{ justifyContent: 'space-between' }}>
            <h3 className="section-title" style={{ margin: 0 }}>AI 模型设置</h3>
            <span className="badge badge-muted">AI 是可选项，默认关闭</span>
          </div>
          <label className="ws-row-tight" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={ai.enabled} onChange={(e) => setAi({ ...ai, enabled: e.target.checked })} />
            <span className="small">启用 AI 辅助功能（关闭时后端不调用任何模型）</span>
          </label>
          <label className="field" style={{ margin: 0 }}><span className="ws-muted-xs">baseUrl（OpenAI 兼容接口）</span>
            <input className="input" value={ai.baseUrl} onChange={(e) => setAi({ ...ai, baseUrl: e.target.value })} placeholder="https://api.deepseek.com 或本地 http://127.0.0.1:11434/v1" />
          </label>
          <label className="field" style={{ margin: 0 }}><span className="ws-muted-xs">model</span>
            <input className="input" value={ai.model} onChange={(e) => setAi({ ...ai, model: e.target.value })} placeholder="deepseek-chat" />
          </label>
          <label className="field" style={{ margin: 0 }}><span className="ws-muted-xs">API Key</span>
            <input type="password" className="input" value={aiKeyInput} onChange={(e) => setAiKeyInput(e.target.value)} placeholder={aiHasKey ? '已保存（输入以更换）' : '未保存（可留空）'} />
          </label>
          <div className="ws-row-tight">
            <button type="button" className="btn btn-primary btn-sm" disabled={aiSaving} onClick={() => void saveAiSettings()}>保存 AI 设置</button>
            <span className="ws-muted-xs">留空提交表示不更换已保存的密钥。全文外发前需网络政策允许。</span>
          </div>
        </div>

        {/* MCP */}
        <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="ws-row" style={{ justifyContent: 'space-between' }}>
            <h3 className="section-title" style={{ margin: 0 }}>MCP 本机连接</h3>
            <span className="badge badge-blue">Streamable HTTP JSON-RPC</span>
          </div>
          <div className="ws-hint">供外部 AI 客户端（Claude Desktop、Cursor 等）读取证据链。配置 Bearer token 鉴权。</div>
          <label className="field" style={{ margin: 0 }}><span className="ws-muted-xs">MCP 地址 endpoint</span>
            <div className="ws-row-tight" style={{ flexWrap: 'nowrap' }}>
              <input className="input" style={{ flex: 1 }} readOnly value={mcpFullUrl} />
              <button type="button" className="btn btn-sm" onClick={async () => notify(await copyText(mcpFullUrl) ? 'MCP 地址已复制' : '复制失败，请手动复制', 'success')}>复制</button>
            </div>
          </label>
          <label className="field" style={{ margin: 0 }}><span className="ws-muted-xs">Bearer token</span>
            <div className="ws-row-tight" style={{ flexWrap: 'nowrap' }}>
              <input className="input" style={{ flex: 1 }} type={showToken ? 'text' : 'password'} readOnly value={mcp.token || '（未返回 token）'} />
              <button type="button" className="btn btn-sm" onClick={() => setShowToken((v) => !v)}>{showToken ? '隐藏' : '显示'}</button>
              <button type="button" className="btn btn-sm" disabled={!mcp.token} onClick={async () => notify(await copyText(mcp.token) ? 'Token 已复制' : '复制失败', 'success')}>复制</button>
            </div>
          </label>
          <div>
            <button type="button" className="btn btn-primary btn-sm" disabled={mcpTesting} onClick={() => void testMcp()}>{mcpTesting ? '握手中…' : '在浏览器中测试握手（tools/list）'}</button>
          </div>
          {mcpTestOut && (
            <div className="ws-card-soft">
              <div className="small" style={{ fontWeight: 600, color: mcpTestOut.status === 200 ? '#35684d' : '#983b30' }}>
                HTTP {mcpTestOut.status} {mcpTestOut.status === 200 ? '· 握手成功' : '· 未通过'}
              </div>
              {mcpTestOut.tools && (
                <ul className="small" style={{ margin: '6px 0', paddingLeft: 18 }}>
                  {mcpTestOut.tools.map((t, i) => <li key={i}><code>{str(t.name)}</code> — {str(t.description).slice(0, 60)}</li>)}
                </ul>
              )}
              {mcpTestOut.error && <div className="ws-muted-xs" style={{ color: '#983b30' }}>{mcpTestOut.error}</div>}
              {!mcpTestOut.tools && <pre className="ws-pre-light">{mcpTestOut.raw}</pre>}
            </div>
          )}
          <div>
            <div className="ws-h4">四个 MCP 工具</div>
            {MCP_TOOLS.map((t) => <div key={t.name} className="ws-muted-xs" style={{ marginTop: 3 }}><code className="ws-code-inline">{t.name}</code>：{t.desc}</div>)}
          </div>
        </div>
      </div>

      {/* Propose testimonies */}
      <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="ws-row" style={{ justifyContent: 'space-between' }}>
          <h3 className="section-title" style={{ margin: 0 }}>从摘录生成候选证词（防幻觉强校验）</h3>
          <span className="ws-hint">模型给出的原句必须能在所选摘录原文中找到；找不到的进入 rejected，绝不自动写库。</span>
        </div>
        <div className="ws-list-scroll" style={{ maxHeight: 220 }}>
          {excerpts.map((ex) => {
            const checked = selectedExIds.includes(ex.id);
            return (
              <label key={ex.id} className="ws-pick-item" style={{ alignItems: 'center' }}>
                <input type="checkbox" checked={checked} onChange={() => setSelectedExIds((prev) => checked ? prev.filter((id) => id !== ex.id) : [...prev, ex.id])} />
                <div style={{ flex: 1 }}>
                  <div className="small ws-clamp-2">{ex.quoteText}</div>
                  <div className="ws-row-tight" style={{ marginTop: 2 }}>
                    <span className="ws-muted-xs">{ex.source?.title || ex.itemId.slice(0, 8)}</span>
                    <ReviewBadge state={ex.reviewState} />
                  </div>
                </div>
              </label>
            );
          })}
        </div>
        <div className="ws-row-tight">
          <button type="button" className="btn btn-primary" disabled={aiPropBusy || !ai.enabled} title={!ai.enabled ? '请先在上方启用 AI 并保存设置' : ''} onClick={() => void runProposeTestimonies()}>
            {aiPropBusy ? '模型生成与校验中…' : `为所选 ${selectedExIds.length} 条摘录生成候选证词`}
          </button>
          {!ai.enabled && <span className="ws-muted-xs">需先在上方启用并保存 AI 设置</span>}
        </div>

        {proposalRes && (
          <div className="ws-card-soft" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="ws-h4">模型信息：{str(proposalRes.model, asDict(proposalRes.meta).model, proposalRes.baseUrl ? `baseUrl: ${proposalRes.baseUrl}` : '—')}</div>
            {str(proposalRes.markdown) ? <div className="ws-card" style={{ padding: 10 }}><PlainMarkdown markdown={str(proposalRes.markdown)} /></div> : null}
            <div>
              <strong className="small">候选命题 proposals（{proposals.length || proposalChangeSet.filter((c) => c.type === 'create_testimony').length}）</strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                {(proposals.length > 0 ? proposals.map(asDict) : proposalChangeSet.filter((c) => c.type === 'create_testimony').map((c) => ({ proposition: c.proposition, excerptIds: c.excerptIds }))).map(asDict).map((p: Dict, i: number) => {
                  const exIds = asList(p.excerptIds).map(String);
                  const matchedEx = exIds.map((id) => excerpts.find((e) => e.id === id)).find(Boolean);
                  const quote = str(p.quote, p.quoteText) || (matchedEx ? matchedEx.quoteText : '');
                  return (
                    <div key={i} className="ws-card">
                      <div className="ws-row" style={{ justifyContent: 'space-between' }}>
                        <span style={{ fontWeight: 600, fontSize: 13 }}>{str(p.proposition)}</span>
                        <ReviewBadge state="unreviewed" />
                      </div>
                      {quote && <blockquote className="ws-quote" style={{ marginTop: 6, fontSize: 13 }}>{quote}</blockquote>}
                    </div>
                  );
                })}
              </div>
            </div>
            <div>
              <strong className="small">被拒绝 rejected（{rejected.length}）</strong>
              {rejected.length === 0 ? <div className="ws-hint">没有被拒绝的模型输出。</div> : rejected.map((r, i) => (
                <div key={i} className="ws-warn-banner" style={{ marginTop: 4 }}>
                  {typeof r === 'string' ? r : `${str(asDict(r).quote, asDict(r).proposition).slice(0, 50)} — ${str(asDict(r).reason, asDict(r).error, JSON.stringify(r))}`}
                </div>
              ))}
            </div>
            <div className="ws-row-tight">
              <button type="button" className="btn btn-primary" disabled={proposalApplyBusy || proposalChangeSet.length === 0} onClick={() => void applyProposalChangeSet()}>
                提交为未核验证词（{proposalChangeSet.length} 个操作，走可撤销批次）
              </button>
              <span className="ws-hint">reviewState 固定为 unreviewed，写入后仍需人工逐条核验。</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
