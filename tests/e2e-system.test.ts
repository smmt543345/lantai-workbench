import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import { createWorkbenchApp } from '../server/app.ts';
import { makeChineseTextPdf, makeScannedPdf } from './helpers/fixtures.ts';
import type { ExcerptCard, ProjectSummary, SourceRecord } from '../src/shared/types.ts';

const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('端到端系统链路：证据锚点、插件提案与撤销、配置离线保护、MCP', { timeout: 180_000 }, async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-e2e-'));
  const ctx = await createWorkbenchApp({ dataDir });
  const server = ctx.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  async function req<T = any>(method: string, url: string, body?: unknown, rawForm?: FormData): Promise<T> {
    const res = await fetch(base + url, {
      method,
      headers: rawForm ? undefined : body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: rawForm ? rawForm : body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data: any = text;
    try { data = JSON.parse(text); } catch { /* text */ }
    if (!res.ok) throw new Error(`${method} ${url} -> ${res.status}: ${typeof data === 'object' ? JSON.stringify(data) : data}`);
    return data as T;
  }

  try {
    const health = await req('GET', '/api/health');
    assert.equal(health.ok, true);

    const project = await req<ProjectSummary>('POST', '/api/projects', { name: 'E2E 系统验证项目', description: '自动测试' });
    const pid = project.id;

    // 1. 中文文字层 PDF 与无文字层扫描 PDF 上传与原文只读
    const pdfBuf = await makeChineseTextPdf();
    const fd = new FormData();
    fd.append('file', new Blob([new Uint8Array(pdfBuf)], { type: 'application/pdf' }), '青溪县奏议测试.pdf');
    fd.append('title', '青溪县奏议（PDF 测试）');
    fd.append('author', '测试作者');
    fd.append('genre', '奏议');
    fd.append('editionTitle', '中华书局测试本');
    const src1 = await req<SourceRecord>('POST', `/api/projects/${pid}/sources/upload`, undefined, fd);
    assert.equal(src1.pageCount, 2);

    const scanFd = new FormData();
    scanFd.append('file', new Blob([new Uint8Array(await makeScannedPdf())], { type: 'application/pdf' }), '扫描页测试.pdf');
    scanFd.append('title', '无名拓片扫描页');
    scanFd.append('genre', '碑刻');
    const srcScan = await req<SourceRecord>('POST', `/api/projects/${pid}/sources/upload`, undefined, scanFd);
    assert.equal(srcScan.pageCount, 1);

    const fileRes = await fetch(base + src1.fileUrl);
    assert.equal(fileRes.status, 200);
    assert.ok((await fileRes.arrayBuffer()).byteLength > 1000);

    // 2. 服务端自动抽取页文本或阅读器回传后支持 2 字中文检索
    const page1 = await req<{ text: string }>('GET', `/api/projects/${pid}/sources/${src1.id}/pages/1`);
    assert.ok(page1.text.includes('青溪县令谨奏'), `page1 text=${page1.text.slice(0, 120)}`);

    const exRes = await req<ExcerptCard | { items: ExcerptCard[] }>('GET', `/api/projects/${pid}/excerpts?query=${encodeURIComponent('青溪县令')}`);
    const foundArr = Array.isArray(exRes) ? exRes : exRes.items;
    assert.equal(foundArr.length, 0); // 尚未做摘录时全局检索另有页命中接口；摘录表无此项。

    const excerpt = await req<ExcerptCard>('POST', `/api/projects/${pid}/excerpts`, {
      itemId: src1.id,
      quoteText: '本县去岁夏税麦粮实征三千四百石',
      note: '核对税额数字',
      tags: ['赋役', '税额'],
      anchor: { kind: 'text', pdfPage: 1, pageLabel: '卷一·叶三b', quote: '本县去岁夏税麦粮实征三千四百石', prefix: '谨奏：', suffix: '，与部颁' },
    });
    assert.equal(excerpt.reviewState, 'accepted');
    assert.equal(excerpt.anchor?.pdfPage, 1);

    const searchEx = await req<{ items: ExcerptCard[] }>('GET', `/api/projects/${pid}/excerpts?query=${encodeURIComponent('实征')}`);
    assert.equal(searchEx.items.length, 1);

    // 3. 图版区域锚点与快照
    const regionEx = await req<ExcerptCard>('POST', `/api/projects/${pid}/excerpts`, {
      itemId: srcScan.id,
      quoteText: '[图版选区]',
      transcription: '石花残泐处数字待校',
      anchor: { kind: 'region', pdfPage: 1, bbox: { x: 0.1, y: 0.15, width: 0.4, height: 0.08 }, snapshotBase64: TINY_PNG },
    });
    assert.ok(regionEx.anchor?.snapshotUrl);
    const snapRes = await fetch(base + regionEx.anchor!.snapshotUrl);
    assert.equal(snapRes.status, 200);

    // 4. 声明式贡献、自定义字段权限校验
    const contrib = await req<any>('GET', `/api/plugins/contributions?projectId=${pid}`);
    const enumField = contrib.customFields.find((f: any) => f.type === 'enum');
    assert.ok(enumField, '内置声明式插件应提供 enum 自定义字段');
    const putOk = await fetch(base + `/api/projects/${pid}/extensions/${enumField.pluginId}/${enumField.key}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetType: 'item', targetId: src1.id, value: enumField.options[0] }),
    });
    assert.equal(putOk.status, 200, await putOk.clone().text().catch(() => ''));
    const putBad = await fetch(base + `/api/projects/${pid}/extensions/${enumField.pluginId}/${enumField.key}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetType: 'item', targetId: src1.id, value: '__不存在的非法选项__' }),
    });
    assert.ok(putBad.status >= 400);

    // 5. Python 插件提案 → 人工确认批次 → 撤销批次
    const pyCmd = contrib.commands.find((c: any) => c.pluginId === 'com.hw.sample-chronology' && c.id.includes('propose-from-selection'));
    assert.ok(pyCmd, 'Python 示例插件命令已注册');
    const runRes = await req<any>('POST', `/api/plugins/commands/${encodeURIComponent(pyCmd.id)}/run`, {
      projectId: pid,
      context: { selectedText: '永昌元年春三月，青溪县奏称本县实征三千石。次月又下诏蠲免。', itemId: src1.id },
    });
    assert.ok(Array.isArray(runRes.changeSet) && runRes.changeSet.length > 0, JSON.stringify(runRes).slice(0, 500));

    const beforeTestimonies = await req<any[]>( 'GET', `/api/projects/${pid}/testimonies`);
    const applied = await req<any>('POST', `/api/projects/${pid}/batches/apply`, {
      label: 'E2E 插件提案写入', origin: 'test', operations: runRes.changeSet,
    });
    assert.ok(applied.batchId);
    const afterTestimonies = await req<any[]>('GET', `/api/projects/${pid}/testimonies`);
    assert.ok(afterTestimonies.length > beforeTestimonies.length);
    assert.ok(afterTestimonies.every((x) => x.reviewState === 'unreviewed'));

    const rollback = await req<any>('POST', `/api/projects/${pid}/batches/${applied.batchId}/rollback`);
    assert.equal(rollback.conflicts?.length ?? 0, 0);
    const afterRollback = await req<any[]>('GET', `/api/projects/${pid}/testimonies`);
    assert.equal(afterRollback.length, beforeTestimonies.length);

    // 6. 来源依赖与独立互证簇
    const fd3 = new FormData();
    fd3.append('file', new Blob([new TextEncoder().encode('某地方志抄录前事，文字略异。')], { type: 'text/plain' }), '方志.txt');
    fd3.append('title', '某地志');
    const src3 = await req<SourceRecord>('POST', `/api/projects/${pid}/sources/upload`, undefined, fd3);
    await req('POST', `/api/projects/${pid}/relations`, {
      fromItemId: src3.id, toItemId: src1.id, relationType: 'derives_from', status: 'confirmed', confidence: 'high', note: '内容承袭',
    });
    const indep = await req<any>('GET', `/api/projects/${pid}/independence?itemIds=${src1.id},${src3.id},${srcScan.id}`);
    assert.equal(indep.itemCount, 3);
    assert.equal(indep.clusterCount, 2);

    // 7. 论点、草稿原句引注与导出
    const claim = await req<any>('POST', `/api/projects/${pid}/claims`, { statement: '青溪县当年实征存在异说', scopeNote: '青溪县，该年度' });
    await req('POST', `/api/projects/${pid}/claims/${claim.id}/evidence`, { targetType: 'excerpt', targetId: excerpt.id, stance: 'support', warrant: '原奏直接报告税额' });
    await req('POST', `/api/projects/${pid}/claims/${claim.id}/evidence`, { targetType: 'excerpt', targetId: regionEx.id, stance: 'qualify', warrant: '另一材料细节待核' });
    const detail = await req<any>('GET', `/api/projects/${pid}/claims/${claim.id}/detail`);
    assert.equal(detail.groups.support.length, 1);
    assert.equal(detail.groups.qualify.length, 1);

    const preview = await req<any>('POST', `/api/projects/${pid}/drafts/preview`, {
      contentMd: `据奏议记载：\n\n[[quote:${excerpt.id}]]\n\n由此可知税额存在异说[[excerpt:${excerpt.id}]]。`,
      styleId: 'china-national-standard-gb-t-7714-2015-note',
    });
    assert.ok(preview.footnotes.length >= 2);
    assert.ok(preview.markdown.includes('本县去岁夏税麦粮实征三千四百石'));

    for (const ep of ['csl.json', 'bibtex', 'evidence.csv', 'appendix.md', 'web-annotations.json']) {
      const r = await fetch(base + `/api/projects/${pid}/export/${ep}`);
      assert.equal(r.status, 200, ep);
      assert.ok((await r.text()).length > 20, ep);
    }
    const preflight = await req<any>('GET', `/api/projects/${pid}/preflight`);
    assert.ok(Array.isArray(preflight.checks));

    // 8. 纯离线 Profile 拦截本地与远程外发
    await req('POST', '/api/profiles/minimal-offline/activate');
    const aiCfgRes = await fetch(base + '/api/settings/ai', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, baseUrl: 'http://127.0.0.1:59999/v1', model: 'test-local' }),
    });
    assert.equal(aiCfgRes.status, 200);
    const aiBlocked = await fetch(base + '/api/ai/propose-testimonies', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: pid, excerptIds: [excerpt.id] }),
    });
    assert.equal(aiBlocked.status, 403, `expected 403 offline block, got ${aiBlocked.status}: ${await aiBlocked.text()}`);
    await req('POST', '/api/profiles/standard/activate');

    // 9. MCP 握手、工具列表、只读检索
    const mcpInfo = await req<any>('GET', '/api/settings/mcp');
    const mcpHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
    if (mcpInfo.token) mcpHeaders.Authorization = `Bearer ${mcpInfo.token}`;
    const toolsRes = await fetch(base + '/mcp', { method: 'POST', headers: mcpHeaders, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) });
    assert.equal(toolsRes.status, 200);
    const toolsJson = await toolsRes.json();
    assert.ok(toolsJson.result.tools.length >= 4);

    // 10. 备份与目录文件存在
    const backup = await req<any>('POST', `/api/projects/${pid}/backup`);
    assert.ok(backup && Object.keys(backup).length > 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await ctx.close();
    for (let i = 0; i < 3; i++) {
      try { fs.rmSync(dataDir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 200)); }
    }
  }
});
