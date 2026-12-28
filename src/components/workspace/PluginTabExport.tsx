import { useEffect, useState } from 'react';
import Mustache from 'mustache';
import { api, formatError } from '../../api';
import { formatPageLabel } from '../../shared/format';
import type { ExportRecipeContribution } from '../../shared/types';
import { downloadText, ExportLinks } from './common';
import { asDict, asList, str } from './types';

type Notify = (msg: string, kind?: 'info' | 'success' | 'error') => void;

export default function PluginTabExport({ projectId, notify }: { projectId: string; notify: Notify }) {
  const pBase = `/api/projects/${projectId}`;
  const [recipes, setRecipes] = useState<ExportRecipeContribution[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [previewRows, setPreviewRows] = useState<string[] | null>(null);
  const [rowCount, setRowCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api.get<unknown>(`/api/plugins/contributions${api.qs({ projectId })}`)
      .then((r) => {
        if (cancelled) return;
        const list = asList(asDict(r).exportRecipes) as unknown as ExportRecipeContribution[];
        setRecipes(list);
        setSelectedId((prev) => prev && list.some((x) => x.id === prev) ? prev : (list[0]?.id || ''));
      })
      .catch((e) => { if (!cancelled) notify(formatError(e), 'error'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [projectId, notify]);

  const selected = recipes.find((r) => r.id === selectedId);

  const buildExport = async (): Promise<{ text: string; views: Record<string, unknown>[] }> => {
    if (!selected) throw new Error('请先选择一个导出配方');
    let records: Record<string, unknown>[] = [];
    if (selected.target === 'sources') {
      records = asList(await api.get<unknown>(`${pBase}/sources`)).map(asDict);
    } else if (selected.target === 'excerpts') {
      records = asList(await api.get<unknown>(`${pBase}/excerpts${api.qs({ limit: 1000 })}`)).map(asDict);
    } else {
      records = asList(await api.get<unknown>(`${pBase}/claims`)).map(asDict);
    }

    const sourcesList = asList(await api.get<unknown>(`${pBase}/sources`).catch(() => [])).map(asDict);
    const sourcesById: Record<string, DictView> = {};
    for (const s of sourcesList) sourcesById[str(s.id)] = s as DictView;

    const rootExtra = { projectId, sourcesById, sourceList: sourcesList };
    const views = records.map((rec) => {
      const exSource = asDict(rec.source);
      const anchor = asDict(rec.anchor);
      const locator = str(exSource.locatorLabel) || (str(anchor.pageLabel) ? formatPageLabel(str(anchor.pageLabel)) : anchor.pdfPage ? `PDF 第 ${anchor.pdfPage} 页` : '');
      return {
        ...rootExtra,
        ...rec,
        item: rec.item || (rec.itemId ? sourcesById[str(rec.itemId)] : undefined) || rec,
        locator,
      } as Record<string, unknown>;
    });

    const escapePlain = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
    const rendered = views.map((v) => Mustache.render(selected.template, v, undefined, { escape: escapePlain }).replace(/\s+$/, ''));
    const text = rendered.join(selected.format === 'csv' ? '\n' : '\n\n---\n\n');
    return { text, views };
  };

  const runExport = async (download: boolean) => {
    if (!selected) return;
    setBusy(true);
    try {
      const { text, views } = await buildExport();
      setRowCount(views.length);
      if (download) {
        const mime = selected.format === 'csv' ? 'text/csv;charset=utf-8' : selected.format === 'markdown' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8';
        const ext = selected.format === 'csv' ? 'csv' : selected.format === 'markdown' ? 'md' : 'txt';
        const filename = `${selected.title.replace(/[\\/:*?"<>|]/g, '_')}.${ext}`;
        downloadText(filename, text, mime, selected.format === 'csv');
        notify(`已导出 ${views.length} 条记录到 ${filename}`, 'success');
      } else {
        const escapePlain = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
        setPreviewRows(views.slice(0, 5).map((v) => Mustache.render(selected.template, v, undefined, { escape: escapePlain })));
      }
    } catch (e) { notify(formatError(e), 'error'); } finally { setBusy(false); }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h3 className="section-title" style={{ margin: 0 }}>标准导出</h3>
        <div className="ws-hint">由后端直接生成，兼容引用管理软件、Excel 证据核对与网页批注工具。</div>
        <ExportLinks projectId={projectId} />
      </div>

      <div className="ws-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="ws-row" style={{ justifyContent: 'space-between' }}>
          <h3 className="section-title" style={{ margin: 0 }}>声明式导出配方（来自插件贡献）</h3>
          <button type="button" className="btn btn-sm" onClick={() => {
            setLoading(true);
            api.get<unknown>(`/api/plugins/contributions${api.qs({ projectId })}`)
              .then((r) => setRecipes(asList(asDict(r).exportRecipes) as unknown as ExportRecipeContribution[]))
              .catch((e) => notify(formatError(e), 'error'))
              .finally(() => setLoading(false));
          }}>刷新配方</button>
        </div>

        {loading ? <div className="ws-hint">加载中…</div> : recipes.length === 0 ? (
          <div className="ws-info-banner">
            当前没有启用插件贡献导出配方（exportRecipes）。项目 <code className="ws-code-inline">plugins/</code> 目录下的内置示例插件提供了 1–2 个导出配方示例，安装或启用该插件后即可在这里选择使用。
          </div>
        ) : (
          <>
            <select className="select" style={{ maxWidth: 480 }} value={selectedId} onChange={(e) => { setSelectedId(e.target.value); setPreviewRows(null); }}>
              {recipes.map((r) => <option key={r.id} value={r.id}>{r.title}（{r.target} · {r.format}）</option>)}
            </select>
            {selected && (
              <>
                <div className="ws-row-tight">
                  <span className="badge badge-blue">目标：{selected.target}</span>
                  <span className="badge badge-amber">格式：{selected.format}</span>
                  <span className="badge badge-muted">插件：{selected.pluginId}</span>
                </div>
                <div>
                  <div className="ws-h4">模板（支持 Mustache 语法与点路径，如 {'{{source.title}}'}、{'{{quoteText}}'}）</div>
                  <pre className="ws-pre-light">{selected.template}</pre>
                </div>
                <div className="ws-row-tight">
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void runExport(false)}>预览前 5 条</button>
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void runExport(true)}>渲染并下载（{selected.format}）</button>
                  {rowCount > 0 && <span className="ws-hint">共 {rowCount} 条记录{selected.format === 'csv' ? ' · CSV 自动加 UTF-8 BOM' : ''}</span>}
                </div>
                {previewRows && (
                  <div className="ws-card-soft" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {previewRows.map((p, i) => <pre key={i} className="ws-pre-light" style={{ margin: 0 }}>{p}</pre>)}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

type DictView = Record<string, unknown>;
