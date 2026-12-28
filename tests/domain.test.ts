import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { ProjectManager } from '../server/db.ts';
import type { KernelApi } from '../server/kernel-api.ts';
import { createDomainRouter } from '../server/routes/domain.ts';

let tmpRoot = '';
let manager: ProjectManager;
let server: http.Server;
let baseUrl = '';
let validateCalls: Array<{ pluginId: string; fieldKey: string; targetType: string; value: unknown }> = [];

before(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-domain-test-'));
  manager = new ProjectManager(path.join(tmpRoot, 'data'));
  const kernelStub = {
    validateExtensionValue(pluginId: string, fieldKey: string, targetType: string, value: unknown) {
      validateCalls.push({ pluginId, fieldKey, targetType, value });
    },
  } as unknown as KernelApi;

  const app = express();
  app.use(express.json({ limit: '20mb' }));
  app.use(createDomainRouter({ manager, kernel: kernelStub }));
  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err?.status || err?.statusCode || 500).json({ error: err?.message || String(err) });
  });

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('server address unavailable');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) {
    try {
      (server as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    } catch {
      // ignore server close errors during teardown
    }
  }
  if (manager) {
    try { manager.close(); } catch { /* ignore */ }
  }
  if (tmpRoot && fs.existsSync(tmpRoot)) {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    } catch (err) {
      console.warn('临时目录清理失败（系统稍后自动清理）：', (err as Error).message);
    }
  }
});

async function api(method: string, urlPath: string, body?: unknown): Promise<{ status: number; data: any; res: Response }> {
  const headers: Record<string, string> = {};
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    if (body instanceof FormData) payload = body;
    else { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  }
  const res = await fetch(baseUrl + urlPath, { method, headers, body: payload });
  const ct = res.headers.get('content-type') || '';
  let data: any;
  if (ct.includes('application/json')) data = await res.json();
  else data = await res.text();
  return { status: res.status, data, res };
}

async function mustOk(method: string, urlPath: string, body?: unknown): Promise<any> {
  const r = await api(method, urlPath, body);
  assert.ok(r.status >= 200 && r.status < 300, `${method} ${urlPath} failed (${r.status}): ${JSON.stringify(r.data)}`);
  return r.data;
}

async function createProject(name: string): Promise<any> {
  return mustOk('POST', '/api/projects', { name, description: '测试项目' });
}

test('项目基础管理、备份与审计日志', async () => {
  const p = await createProject('项目管理测试');
  assert.ok(p.id);
  const list = await mustOk('GET', '/api/projects');
  assert.ok(list.some((x: any) => x.id === p.id));

  const patched = await mustOk('PATCH', `/api/projects/${p.id}`, { description: '新描述' });
  assert.equal(patched.description, '新描述');

  const backup = await mustOk('POST', `/api/projects/${p.id}/backup`);
  assert.ok(fs.existsSync(backup.path));
  assert.ok(backup.size > 0);

  const opened = await mustOk('POST', '/api/projects/open', { path: p.path });
  assert.equal(opened.id, p.id);

  const audit = await mustOk('GET', `/api/projects/${p.id}/audit?limit=50`);
  assert.ok(Array.isArray(audit) && audit.some((a: any) => a.action === 'project.backup'));
});

test('文本建源、2 字中文全文检索、原文件不可变、meta 直存、页文本与 FTS、快照路径安全', async () => {
  const p = await createProject('材料测试');
  const base = `/api/projects/${p.id}`;
  const text = '青溪杂记：康熙年间议漕运，后论赈米一事。赈米足额发放，民咸称便。';
  const src = await mustOk('POST', `${base}/sources`, {
    title: '青溪杂记', author: '张三', genre: '杂记', text, tags: ['杂记', '青溪'],
  });
  assert.ok(src.id && src.sha256);
  const h = manager.getProject(p.id);
  const expectedAbs = path.resolve(h.folder, src.relativePath);
  assert.ok(fs.existsSync(expectedAbs), 'originals 原文件已写入');
  assert.equal(fs.readFileSync(expectedAbs, 'utf8'), text);

  // 全文检索 2 字中文与 1 字中文（SQL LIKE）
  const found2 = await mustOk('GET', `${base}/sources?query=${encodeURIComponent('赈米')}`);
  assert.equal(found2.length, 1);
  assert.equal(found2[0].id, src.id);
  const found1 = await mustOk('GET', `${base}/sources?query=${encodeURIComponent('漕')}`);
  assert.equal(found1.length, 1);

  // 相同 text 去重复用
  const dup = await mustOk('POST', `${base}/sources`, { title: '另一个标题但内容相同', text });
  assert.equal(dup.id, src.id);
  assert.equal(dup.meta.deduplicated, true);
  const allSources = await mustOk('GET', `${base}/sources`);
  assert.equal(allSources.filter((s: any) => s.id === src.id).length, 1);

  // PATCH meta 直接存传入对象
  await mustOk('PATCH', `${base}/sources/${src.id}`, { meta: { a: 1, b: 2 } });
  const meta2 = await mustOk('PATCH', `${base}/sources/${src.id}`, { meta: { c: 3 } });
  assert.deepEqual(meta2.meta, { c: 3 });
  assert.equal(meta2.title, '青溪杂记');

  // PUT pages 更新 item_pages 与 text_content 及 FTS
  await mustOk('PUT', `${base}/sources/${src.id}/pages`, {
    pages: [
      { page: 1, text: '第一页讲漕运河道。' },
      { page: 2, text: '第二页详载青溪赈米账目。', pageLabel: '二' },
    ],
    pageCount: 2,
  });
  const page2 = await mustOk('GET', `${base}/sources/${src.id}/pages/2`);
  assert.deepEqual(page2, { page: 2, text: '第二页详载青溪赈米账目。' });
  const detailSrc = await mustOk('GET', `${base}/sources/${src.id}`);
  assert.ok(detailSrc.textContent.includes('第一页讲漕运河道。\n\n第二页详载青溪赈米账目。'));
  assert.equal(detailSrc.pageCount, 2);
  const ftsCount = h.get<{ n: number }>('SELECT COUNT(*) n FROM item_pages_fts WHERE item_id=?', [src.id])?.n;
  assert.equal(ftsCount, 2);

  // multipart 上传 TXT（中文文件名与去重）
  const fd = new FormData();
  const uploadText = '上传公文中提到青溪厘金与杂税。';
  fd.append('file', new Blob([uploadText], { type: 'text/plain' }), '上传公文.txt');
  fd.append('title', '上传公文汇编');
  fd.append('tags', '公文,厘金');
  const up = await mustOk('POST', `${base}/sources/upload`, fd);
  assert.equal(up.title, '上传公文汇编');
  assert.ok(up.fileName.includes('上传公文'));
  assert.deepEqual(up.tags, ['公文', '厘金']);
  assert.ok(fs.existsSync(path.resolve(h.folder, up.relativePath)));

  const fdDup = new FormData();
  fdDup.append('file', new Blob([uploadText], { type: 'text/plain' }), '换个名字.txt');
  const upDup = await mustOk('POST', `${base}/sources/upload`, fdDup);
  assert.equal(upDup.id, up.id);
  assert.equal(upDup.meta.deduplicated, true);

  const fRes = await fetch(`${baseUrl}${base}/sources/${up.id}/file`);
  assert.equal(fRes.status, 200);
  assert.ok((fRes.headers.get('content-type') || '').startsWith('text/plain'));
  assert.equal(await fRes.text(), uploadText);

  // PDF 上传（pdfkit 生成简单英文 PDF）应抽页成功
  const PDFDocument = (await import('pdfkit')).default as any;
  const pdfBuf = await new Promise<Buffer>((resolve) => {
    const doc = new PDFDocument();
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.text('Qingxi granary record page one');
    doc.end();
  });
  const pdfFd = new FormData();
  pdfFd.append('file', new Blob([new Uint8Array(pdfBuf)], { type: 'application/pdf' }), 'granary.pdf');
  pdfFd.append('title', 'Granary PDF');
  const pdfSrc = await mustOk('POST', `${base}/sources/upload`, pdfFd);
  assert.equal(pdfSrc.pageCount, 1);
  assert.equal(pdfSrc.hasText, true);
  const pdfPage1 = await mustOk('GET', `${base}/sources/${pdfSrc.id}/pages/1`);
  assert.ok(pdfPage1.text.includes('Qingxi'));

  // 目录穿越防护
  const outsideFile = path.join(tmpRoot, 'outside-secret.txt');
  fs.writeFileSync(outsideFile, 'secret');
  const traversal = await api('GET', '/api/files/snapshot?path=' + encodeURIComponent(outsideFile));
  assert.equal(traversal.status, 403, '不能读取 dataDir 外已存在的真实文件');
  const traversalRel = await api('GET', '/api/files/snapshot?path=' + encodeURIComponent('../../../outside-secret.txt'));
  assert.equal(traversalRel.status, 403);
});

test('摘录创建默认值、region 锚点兜底、context 切片、快照落盘与锚点修复', async () => {
  const p = await createProject('锚点测试');
  const base = `/api/projects/${p.id}`;
  const src1 = await mustOk('POST', `${base}/sources`, {
    title: '原书甲', text: '起首句。前朝奏议曾载赈米一千二百石，户部议覆。后段文字。',
  });
  const src2 = await mustOk('POST', `${base}/sources`, {
    title: '转引书乙', text: '乙书开头有很长的一段不同背景叙述，用来拉开位置偏移：他事。前朝奏议曾载赈米一千二百石，户部议覆。乙书结尾。',
  });

  // 人工默认 accepted
  const ex = await mustOk('POST', `${base}/excerpts`, {
    itemId: src1.id, quoteText: '赈米一千二百石', tags: ['数目'],
    anchor: { kind: 'text', quote: '赈米一千二百石' },
  });
  assert.equal(ex.reviewState, 'accepted');
  assert.ok(ex.anchor.contextBefore.includes('前朝奏议曾载'));
  assert.ok(ex.anchor.contextAfter.includes('户部议覆'));

  // AI 默认 unreviewed，region 空 quote 用 transcription 或兜底文案
  const aiEx = await mustOk('POST', `${base}/excerpts`, {
    itemId: src1.id, quoteText: '图版字迹', transcription: '图版字迹', origin: 'ai',
    anchor: { kind: 'region', rects: [{ x: 1, y: 2, width: 30, height: 10 }], snapshotBase64: 'data:image/png;base64,' + Buffer.from('fakepng').toString('base64') },
  });
  assert.equal(aiEx.reviewState, 'unreviewed');
  assert.equal(aiEx.anchor.quote, '图版字迹');
  assert.equal(aiEx.anchor.snapshotPath, `snapshots/${aiEx.anchorId}.png`);
  const snapRes = await fetch(baseUrl + aiEx.anchor.snapshotUrl);
  assert.equal(snapRes.status, 200, '通过 mapAnchor 的 snapshotUrl 能读取快照');
  assert.equal(await snapRes.text(), 'fakepng');

  const regionFallback = await mustOk('POST', `${base}/excerpts`, {
    itemId: src1.id, quoteText: '[图版选区]',
    anchor: { kind: 'region' },
  });
  assert.equal(regionFallback.anchor.quote, '[图版选区]');

  // 摘录 FTS 同步与 query 搜索
  const exResp = await api('GET', `${base}/excerpts?query=${encodeURIComponent('一千二百')}`);
  assert.equal(exResp.data.items.some((e: any) => e.id === ex.id), true);
  assert.equal(exResp.res.headers.get('x-total-count'), String(exResp.data.total));

  // resolve
  const resolved = await mustOk('POST', `${base}/anchors/resolve`, { itemId: src2.id, quote: '赈米一千二百石' });
  assert.equal(resolved.found, true);
  assert.equal(resolved.candidateCount, 1);

  // repair confirm=false 不改库
  const preview = await mustOk('POST', `${base}/anchors/${ex.anchorId}/repair`, { targetItemId: src2.id, confirm: false });
  assert.equal(preview.confirmed, false);
  assert.ok(preview.candidates.length >= 1);
  const beforeEx = await mustOk('GET', `${base}/excerpts/${ex.id}`);
  assert.equal(beforeEx.anchorId, ex.anchorId);

  // repair confirm=true 新建锚点并改指
  const confirmed = await mustOk('POST', `${base}/anchors/${ex.anchorId}/repair`, { targetItemId: src2.id, confirm: true });
  assert.equal(confirmed.confirmed, true);
  assert.notEqual(confirmed.anchor.id, ex.anchorId);
  assert.equal(confirmed.anchor.itemId, src2.id);
  assert.equal(confirmed.anchor.repairedFromAnchorId, ex.anchorId);
  assert.ok(confirmed.excerpts.some((e: any) => e.id === ex.id && e.anchorId === confirmed.anchor.id));
  const afterEx = await mustOk('GET', `${base}/excerpts/${ex.id}`);
  assert.equal(afterEx.anchorId, confirmed.anchor.id);

  // PATCH 与 DELETE 摘录
  const patched = await mustOk('PATCH', `${base}/excerpts/${ex.id}`, { note: '补注', tags: ['新标签'], reviewState: 'modified' });
  assert.equal(patched.note, '补注');
  assert.deepEqual(patched.tags, ['新标签']);
  const byTag = await mustOk('GET', `${base}/excerpts?tag=${encodeURIComponent('新标签')}`);
  assert.equal(byTag.total, 1);
  await mustOk('DELETE', `${base}/excerpts/${ex.id}`);
  const afterDel = await api('GET', `${base}/excerpts/${ex.id}`);
  assert.equal(afterDel.status, 404);
});

test('证词→论点→四类证据与 independence（三条材料两条同源只算 2 簇）', async () => {
  const p = await createProject('互证簇测试');
  const base = `/api/projects/${p.id}`;
  const m1 = await mustOk('POST', `${base}/sources`, { title: '奏议甲', text: '甲书记载赈米一千石，确有公文存根。' });
  const m2 = await mustOk('POST', `${base}/sources`, { title: '方志乙抄甲', text: '乙志照录奏议：赈米一千石，民赖之。' });
  const m3 = await mustOk('POST', `${base}/sources`, { title: '邻县丙档案', text: '丙县档案记赈米一千零五十石，与甲略异。' });
  await mustOk('POST', `${base}/relations`, {
    fromItemId: m2.id, toItemId: m1.id, relationType: 'derives_from', status: 'confirmed',
  });

  const ind3 = await mustOk('GET', `${base}/independence?itemIds=${m1.id},${m2.id},${m3.id}&includeTentative=true`);
  assert.equal(ind3.itemCount, 3);
  assert.equal(ind3.clusterCount, 2);

  const mkEx = (itemId: string, quote: string) => mustOk('POST', `${base}/excerpts`, { itemId, quoteText: quote, anchor: { kind: 'text', quote } });
  const e1 = await mkEx(m1.id, '赈米一千石');
  const e2 = await mkEx(m2.id, '赈米一千石');
  const e3 = await mkEx(m3.id, '赈米一千零五十石');
  const e4 = await mkEx(m3.id, '与甲略异');
  const e5 = await mkEx(m2.id, '照录奏议');
  const e6 = await mkEx(m1.id, '确有公文存根');

  // 证词创建及 PATCH 先删后插关联表
  const t = await mustOk('POST', `${base}/testimonies`, {
    proposition: '方志称放赈一千石', excerptIds: [e2.id], modality: '实然陈述',
  });
  assert.deepEqual(t.excerptIds, [e2.id]);
  assert.equal(t.excerpts.length, 1);
  const tPatched = await mustOk('PATCH', `/api/projects/${p.id}/testimonies/${t.id}`, { excerptIds: [e2.id, e5.id] });
  assert.equal(tPatched.excerptIds.length, 2);
  assert.equal(tPatched.excerpts.length, 2);

  // 另一条只挂 e2 的证词用于 support（其 itemId 为 m2）
  const tM2 = await mustOk('POST', `${base}/testimonies`, { proposition: '方志亦载赈米一千石', excerptIds: [e2.id] });

  const claim = await mustOk('POST', `${base}/claims`, { statement: '当年赈米约一千石', scopeNote: '限该县当年冬赈' });
  await mustOk('POST', `${base}/claims/${claim.id}/evidence`, { targetType: 'excerpt', targetId: e1.id, stance: 'support', warrant: '甲为一手奏议' });
  await mustOk('POST', `${base}/claims/${claim.id}/evidence`, { targetType: 'testimony', targetId: tM2.id, stance: 'support', warrant: '方志记载同源（测试簇合并）' });
  await mustOk('POST', `${base}/claims/${claim.id}/evidence`, { targetType: 'excerpt', targetId: e3.id, stance: 'support', warrant: '丙县档案独立记录且数字相近' });
  await mustOk('POST', `${base}/claims/${claim.id}/evidence`, { targetType: 'excerpt', targetId: e4.id, stance: 'contradict', warrant: '丙文末尾有“与甲略异”限定' });
  const lq = await mustOk('POST', `${base}/claims/${claim.id}/evidence`, { targetType: 'excerpt', targetId: e5.id, stance: 'qualify', warrant: '方志明言照录，需限定独立性' });
  await mustOk('POST', `${base}/claims/${claim.id}/evidence`, { targetType: 'excerpt', targetId: e6.id, stance: 'context', warrant: '公文存根提供背景' });

  const detail = await mustOk('GET', `${base}/claims/${claim.id}/detail`);
  assert.equal(detail.groups.support.length, 3);
  assert.equal(detail.groups.contradict.length, 1);
  assert.equal(detail.groups.qualify.length, 1);
  assert.equal(detail.groups.context.length, 1);
  assert.ok(detail.groups.support[0].excerpt || detail.groups.support[0].testimony);
  assert.equal(detail.independence.supportItemCount, 3);
  assert.equal(detail.independence.supportClusterCount, 2);
  assert.equal(detail.independence.clusters.length, 2);

  const alt = await mustOk('POST', `${base}/claims/${claim.id}/alternatives`, { explanation: '一千石系约数', distinguishingEvidence: '需核对仓簿实收数' });
  assert.ok(alt.id);
  const detail2 = await mustOk('GET', `${base}/claims/${claim.id}/detail`);
  assert.equal(detail2.alternatives.length, 1);

  await mustOk('PATCH', `/api/projects/${p.id}/evidence/${lq.id}`, { warrant: '更新后的推理担保' });
  await mustOk('DELETE', `/api/projects/${p.id}/evidence/${lq.id}`);
  const detail3 = await mustOk('GET', `${base}/claims/${claim.id}/detail`);
  assert.equal(detail3.groups.qualify.length, 0);

  const claims = await mustOk('GET', `${base}/claims`);
  assert.ok(claims[0].counts && typeof claims[0].counts.support === 'number');
});

test('CSL 五种样式 preview、quote 展开、脚注、三种导出标记警告、导出与 preflight', async () => {
  const p = await createProject('草稿导出测试');
  const base = `/api/projects/${p.id}`;
  const src = await mustOk('POST', `${base}/sources`, {
    title: '青溪赋役考', author: '王守拙', publisher: '中华书局', publishYear: '2020',
    workType: 'book', text: '十一月开仓放赈，实发常平仓米一千二百石。',
  });
  const ex = await mustOk('POST', `${base}/excerpts`, {
    itemId: src.id, quoteText: '实发常平仓米一千二百石',
    anchor: { kind: 'text', quote: '实发常平仓米一千二百石', pageLabel: '12' },
  });
  await mustOk('POST', `${base}/claims`, { statement: '测试主张' });

  const contentMd = `首段引用[^已有]之外：[[cite:${src.id}|12]]，再参摘录 [[excerpt:${ex.id}]]。\n\n[[quote:${ex.id}]]\n`;
  for (const styleId of [
    'china-national-standard-gb-t-7714-2015-note',
    'china-national-standard-gb-t-7714-2015-numeric',
    'china-national-standard-gb-t-7714-2015-author-date',
    'chicago-notes-bibliography',
    'chicago-author-date',
  ]) {
    const prev = await mustOk('POST', `${base}/drafts/preview`, { contentMd, styleId });
    assert.equal(prev.footnotes.length, 3, `${styleId} 应有 3 个脚注`);
    assert.ok(prev.markdown.includes('> 实发常平仓米一千二百石[^3]') || prev.markdown.includes('> 实发常平仓米一千二百石'), 'quote 展开为块引用');
    assert.ok(prev.markdown.includes(`[^1]`), 'markdown 含脚注标记');
    for (const f of prev.footnotes) {
      assert.ok(f.text.length > 0 && !f.text.includes('<'), `脚注为去 HTML 文本：${f.text}`);
      assert.ok(f.text.includes('青溪赋役考'), `脚注含书名：${f.text}`);
    }
  }

  const warnPrev = await mustOk('POST', `${base}/drafts/preview`, {
    contentMd: `坏引用 [[cite:nonexistent|5]] 与无定位 [[cite:${src.id}]] 与坏摘录 [[quote:missing-ex]]`,
  });
  assert.ok(warnPrev.warnings.length >= 3);

  const draft = await mustOk('POST', `${base}/drafts`, { title: '草稿一', contentMd });
  assert.equal(draft.contentMd, contentMd);
  const pDraft = await mustOk('PATCH', `${base}/drafts/${draft.id}`, { title: '草稿一改' });
  assert.equal(pDraft.title, '草稿一改');

  const csl = await mustOk('GET', `${base}/export/csl.json`);
  assert.ok(Array.isArray(csl) && csl[0].id === src.id && csl[0].title === '青溪赋役考');

  const bib = await api('GET', `${base}/export/bibtex`);
  assert.equal(bib.status, 200);
  assert.ok(String(bib.data).includes(`{${src.id},`));

  const csvRes = await fetch(`${baseUrl}${base}/export/evidence.csv`);
  assert.equal(csvRes.status, 200);
  const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
  assert.deepEqual(Array.from(csvBytes.slice(0, 3)), [0xef, 0xbb, 0xbf], 'CSV 带 UTF-8 BOM');

  const appMd = await api('GET', `${base}/export/appendix.md`);
  assert.equal(appMd.status, 200);
  assert.ok(String(appMd.data).includes('青溪赋役考'));

  const ann = await mustOk('GET', `${base}/export/web-annotations.json`);
  assert.equal(ann.type, 'AnnotationPage');
  assert.equal(ann.items.length, 1);
  assert.equal(ann.items[0].target.selector.exact, ex.quoteText);

  const preflight = await mustOk('GET', `${base}/preflight`);
  assert.ok(Array.isArray(preflight.checks) && preflight.checks.length >= 8);
  assert.ok(preflight.summary && typeof preflight.summary.ok === 'number');
  assert.ok(preflight.checks.some((c: any) => c.key === 'missing_warrant'));

  // 软删材料后 preflight 检出失效 cite 标记
  await mustOk('DELETE', `${base}/sources/${src.id}`);
  const preflight2 = await mustOk('GET', `${base}/preflight`);
  const brokenCheck = preflight2.checks.find((c: any) => c.key === 'invalid_cite_markers');
  assert.ok(brokenCheck && brokenCheck.count >= 1);
});

test('批次六种操作白名单、自动锚点、rollback 撤销与冲突跳过、workflows dryRun 与回滚', async () => {
  const p = await createProject('批次测试');
  const base = `/api/projects/${p.id}`;
  const src = await mustOk('POST', `${base}/sources`, {
    title: '批次材料', text: '第一段引言。仓米一千二百石足额发放，百姓受惠。末句收尾。',
  });

  // 非法类型拒绝
  const bad = await api('POST', `${base}/batches/apply`, {
    label: '坏操作', operations: [{ type: 'execute_sql', sql: 'DELETE FROM items' }],
  });
  assert.equal(bad.status, 400);

  const batch = await mustOk('POST', `${base}/batches/apply`, {
    label: 'AI 提案批次', origin: 'ai',
    operations: [
      { type: 'create_testimony', proposition: '某批次创建的证词：放米一千二百石', excerptIds: [] },
      { type: 'create_excerpt', itemId: src.id, quoteText: '仓米一千二百石足额发放' },
      { type: 'create_claim', statement: '批次创建的论点' },
    ],
  });
  assert.equal(batch.count, 3);
  assert.ok(batch.batchId);
  const createdTid = batch.results[0].recordId;
  const createdExid = batch.results[1].recordId;

  const exCard = await mustOk('GET', `${base}/excerpts/${createdExid}`);
  assert.ok(exCard.anchorId && exCard.anchor?.quote, '批次 create_excerpt 自动生成有效锚点');
  assert.ok(exCard.anchor.quote === '仓米一千二百石足额发放');

  // update 批次：用于冲突测试与回滚测试
  const exForUpdate = await mustOk('POST', `${base}/excerpts`, {
    itemId: src.id, quoteText: '百姓受惠', note: '初始备注',
  });
  const updBatch = await mustOk('POST', `${base}/batches/apply`, {
    label: '更新备注批次',
    operations: [{ type: 'update_excerpt', excerptId: exForUpdate.id, note: '批次改的备注' }],
  });
  // 人工后续修改 -> rollback 应记冲突跳过，不覆盖
  await mustOk('PATCH', `${base}/excerpts/${exForUpdate.id}`, { note: '人工后续修改后的备注' });
  const rbConflict = await mustOk('POST', `${base}/batches/${updBatch.batchId}/rollback`);
  assert.equal(rbConflict.status, 'partially_reverted');
  assert.equal(rbConflict.conflicts.length, 1);
  const exAfterConflict = await mustOk('GET', `${base}/excerpts/${exForUpdate.id}`);
  assert.equal(exAfterConflict.note, '人工后续修改后的备注');

  // 回滚正常批次
  const rb = await mustOk('POST', `${base}/batches/${batch.batchId}/rollback`);
  assert.equal(rb.status, 'reverted');
  assert.equal(rb.conflictCount, 0);
  const tList = await mustOk('GET', `${base}/testimonies`);
  assert.ok(!tList.some((t: any) => t.id === createdTid), '批次证词已软删隐藏');
  const exAfterRb = await api('GET', `${base}/excerpts/${createdExid}`);
  assert.equal(exAfterRb.status, 404);
  const claimsAfter = await mustOk('GET', `${base}/claims`);
  assert.equal(claimsAfter.length, 0);
  const batches = await mustOk('GET', `${base}/batches`);
  assert.ok(batches.some((b: any) => b.id === batch.batchId && b.status === 'reverted'));

  // 工作流 dryRun 与执行/回滚
  const wf = await mustOk('POST', `${base}/workflows`, {
    name: '青溪自动打标', targetType: 'excerpt',
    condition: { query: '百姓' },
    actions: [{ type: 'add_excerpt_tag', tag: '自动标签' }, { type: 'create_testimony_candidate', modality: '或然陈述' }],
  });
  const dry = await mustOk('POST', `${base}/workflows/${wf.id}/run`, { dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.count, 1);
  assert.ok(dry.samples.length === 1 && dry.operations.length === 2);
  const exNoTagYet = await mustOk('GET', `${base}/excerpts/${exForUpdate.id}`);
  assert.ok(!exNoTagYet.tags.includes('自动标签'), 'dryRun 不写库');

  const ran = await mustOk('POST', `${base}/workflows/${wf.id}/run`, { dryRun: false });
  assert.equal(ran.dryRun, false);
  assert.ok(ran.batchId);
  const exTagged = await mustOk('GET', `${base}/excerpts/${exForUpdate.id}`);
  assert.ok(exTagged.tags.includes('自动标签'));
  const wfRb = await mustOk('POST', `${base}/batches/${ran.batchId}/rollback`);
  assert.equal(wfRb.status, 'reverted');
  const exUntagged = await mustOk('GET', `${base}/excerpts/${exForUpdate.id}`);
  assert.ok(!exUntagged.tags.includes('自动标签'), '工作流批次可整体回滚标签');
});

test('自定义扩展值读写、stub validate 调用与目标存在性检查', async () => {
  const p = await createProject('扩展测试');
  const base = `/api/projects/${p.id}`;
  const src = await mustOk('POST', `${base}/sources`, { title: '扩展目标材料', text: '正文' });
  validateCalls = [];

  const val = { text: '重点批注', tags: ['a'] };
  const put = await mustOk('PUT', `${base}/extensions/com.example/reading-note`, {
    targetType: 'item', targetId: src.id, value: val,
  });
  assert.equal(put.ok, true);
  assert.equal(validateCalls.length, 1);
  assert.deepEqual(validateCalls[0], { pluginId: 'com.example', fieldKey: 'reading-note', targetType: 'item', value: val });

  await mustOk('PUT', `${base}/extensions/com.other2/other-key`, {
    targetType: 'item', targetId: src.id, value: '第二插件的值',
  });
  const get1 = await mustOk('GET', `${base}/extensions/item/${src.id}`);
  assert.equal(get1.values.length, 2);
  assert.ok(get1.values.some((v: any) => v.pluginId === 'com.example' && v.fieldKey === 'reading-note' && v.value.text === '重点批注'));

  // upsert 覆盖同一键
  await mustOk('PUT', `${base}/extensions/com.example/reading-note`, {
    targetType: 'item', targetId: src.id, value: '覆盖值',
  });
  const get2 = await mustOk('GET', `${base}/extensions/item/${src.id}`);
  assert.equal(get2.values.length, 2);
  assert.equal(get2.values.find((v: any) => v.pluginId === 'com.example').value, '覆盖值');

  // 目标不存在时报错且不写库
  const missing = await api('PUT', `${base}/extensions/com.example/reading-note`, {
    targetType: 'item', targetId: 'no_such_item', value: 123,
  });
  assert.equal(missing.status, 404);
});

test('问题、概念、关系过滤、对读台 detail/rows、语料集冻结快照', async () => {
  const p = await createProject('其他实体测试');
  const base = `/api/projects/${p.id}`;
  const s1 = await mustOk('POST', `${base}/sources`, { title: '甲书', genre: '奏议', text: '甲书原文内容一二三四' });
  const s2 = await mustOk('POST', `${base}/sources`, { title: '乙志', genre: '方志', text: '乙志原文内容五六七八' });
  const s3 = await mustOk('POST', `${base}/sources`, { title: '丙档', genre: '档案', text: '丙档原文内容九十' });

  const q = await mustOk('POST', `${base}/questions`, { title: '赈务问题', scopeNote: '清代' });
  assert.equal(q.title, '赈务问题');
  await mustOk('PATCH', `${base}/questions/${q.id}`, { scopeNote: '康熙朝' });
  const questions = await mustOk('GET', `${base}/questions`);
  assert.equal(questions[0].scopeNote, '康熙朝');

  const c = await mustOk('POST', `${base}/concepts`, { name: '赈米', definition: '赈济用米' });
  await mustOk('PATCH', `${base}/concepts/${c.id}`, { scopeNote: '常平仓' });
  assert.equal((await mustOk('GET', `${base}/concepts`)).length, 1);

  const rel = await mustOk('POST', `${base}/relations`, { fromItemId: s2.id, toItemId: s1.id, relationType: 'derives_from', status: 'confirmed' });
  await mustOk('POST', `${base}/relations`, { fromItemId: s3.id, toItemId: s1.id, relationType: 'cites' });
  const filteredRel = await mustOk('GET', `${base}/relations?itemId=${s2.id}`);
  assert.equal(filteredRel.length, 1);
  assert.equal(filteredRel[0].id, rel.id);
  await mustOk('PATCH', `${base}/relations/${rel.id}`, { note: '已核实' });
  await mustOk('DELETE', `${base}/relations/${rel.id}`);
  assert.equal((await mustOk('GET', `${base}/relations?itemId=${s2.id}`)).length, 0);

  const ex = await mustOk('POST', `${base}/excerpts`, { itemId: s1.id, quoteText: '原文内容', anchor: { kind: 'text', quote: '原文内容' } });
  const board = await mustOk('POST', `${base}/boards`, {
    title: '两列对读', columns: [{ id: 'c1', kind: 'excerpt', refId: ex.id }, { id: 'c2', kind: 'item', refId: s2.id }],
  });
  await mustOk('POST', `${base}/boards/${board.id}/rows`, { label: '第一行', position: 1, cells: { c1: '左文', c2: '右文' } });
  await mustOk('POST', `${base}/boards/${board.id}/rows`, { label: '第二行', position: 2, cells: { c1: '注甲' } });
  const bd = await mustOk('GET', `${base}/boards/${board.id}/detail`);
  assert.equal(bd.columns.length, 2);
  assert.equal(bd.columns[0].excerpt.id, ex.id);
  assert.equal(bd.columns[1].source.id, s2.id);
  assert.equal(bd.rows.length, 2);
  assert.equal(bd.rows[0].cells.c1, '左文');
  await mustOk('PATCH', `${base}/boards/${board.id}/rows/${bd.rows[0].id}`, { label: '第一行改' });
  await mustOk('DELETE', `${base}/boards/${board.id}/rows/${bd.rows[0].id}`);
  assert.equal((await mustOk('GET', `${base}/boards/${board.id}/detail`)).rows.length, 1);

  // 语料集按 query 冻结
  const cs = await mustOk('POST', `${base}/corpus-sets`, { name: '方志快照', query: { genre: '方志' }, criteriaNote: '仅方志' });
  assert.deepEqual(cs.itemIds, [s2.id]);
  await mustOk('POST', `${base}/sources`, { title: '新增方志', genre: '方志', text: '后加' });
  const csList = await mustOk('GET', `${base}/corpus-sets`);
  assert.deepEqual(csList[0].itemIds, [s2.id], '冻结后新加入材料不改变快照');
  await mustOk('DELETE', `${base}/corpus-sets/${cs.id}`);
  assert.equal((await mustOk('GET', `${base}/corpus-sets`)).length, 0);
});

test('Demo 模板：template=demo 与 POST /demo 均完整且 quote 精确匹配', async () => {
  for (const mode of ['template', 'endpoint'] as const) {
    const p = mode === 'template'
      ? await mustOk('POST', '/api/projects', { name: '演示项目A', template: 'demo' })
      : await mustOk('POST', '/api/projects/demo');
    const base = `/api/projects/${p.id}`;
    assert.ok(p.counts.sources >= 3 && p.counts.excerpts >= 3 && p.counts.claims >= 1 && p.counts.drafts >= 1);
    const h = manager.getProject(p.id);

    const sources = await mustOk('GET', `${base}/sources`);
    assert.equal(sources.length, 3);
    for (const s of sources) {
      assert.ok(s.title.includes('演示文本'));
      const full = await mustOk('GET', `${base}/sources/${s.id}`);
      assert.ok(full.textContent.includes('教学演示用虚构文献（非史实引文）'));
      assert.ok(full.textContent.includes('不作为史实引文'));
      assert.ok(fs.existsSync(path.resolve(h.folder, s.relativePath)), `demo 原文文件存在：${s.relativePath}`);
    }
    const titleA = sources.find((s: any) => s.title === '青溪县的赋役奏议（演示文本）');
    const titleB = sources.find((s: any) => s.title === '某朝青溪县志·食货志（演示文本，明载抄撮前朝奏议）');
    assert.ok(titleA && titleB);

    const exList = await mustOk('GET', `${base}/excerpts?limit=200`);
    assert.ok(exList.items.length >= 5);
    for (const ex of exList.items) {
      assert.ok(ex.anchor && ex.anchor.quote);
      const text = h.get<{ text_content: string }>('SELECT text_content FROM items WHERE id=?', [ex.itemId])!.text_content;
      assert.ok(text.includes(ex.quoteText), `摘录原文子串精确匹配：${ex.quoteText}`);
      if (ex.anchor.kind === 'text') {
        assert.ok(text.includes(ex.anchor.quote), 'anchor.quote 也在原文中');
      }
    }

    const relations = await mustOk('GET', `${base}/relations`);
    assert.ok(relations.some((r: any) => r.fromItemId === titleB.id && r.toItemId === titleA.id && r.relationType === 'derives_from' && r.status === 'confirmed'));

    const claims = await mustOk('GET', `${base}/claims`);
    assert.equal(claims.length, 1);
    const detail = await mustOk('GET', `${base}/claims/${claims[0].id}/detail`);
    assert.ok(detail.groups.support.length >= 1 && detail.groups.contradict.length >= 1);
    assert.ok(detail.groups.support.every((l: any) => l.warrant.length > 0));
    assert.equal(typeof detail.independence.supportClusterCount, 'number');

    const boards = await mustOk('GET', `${base}/boards`);
    const bd = await mustOk('GET', `${base}/boards/${boards[0].id}/detail`);
    assert.equal(bd.columns.length, 2);
    assert.equal(bd.rows.length, 2);

    const drafts = await mustOk('GET', `${base}/drafts`);
    assert.ok(drafts[0].contentMd.includes('[[quote:') && drafts[0].contentMd.includes('[[cite:'));
    const prev = await mustOk('POST', `${base}/drafts/preview`, { contentMd: drafts[0].contentMd });
    assert.ok(prev.markdown.includes('> 本县于十一月开仓放赈'));
    assert.ok(prev.footnotes.length >= 3);

    const testimonies = await mustOk('GET', `${base}/testimonies`);
    assert.ok(testimonies.length >= 1);
    const preflight = await mustOk('GET', `${base}/preflight`);
    assert.ok(Array.isArray(preflight.checks));
  }
});

test('阅读器局部回传第 1 页文本不会抹掉已抽取的第 2 页与总页数', async () => {
  const project = await (await fetch(`${baseUrl}/api/projects`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '局部页回传回归' }),
  })).json();
  const pid = project.id;
  const created = await (await fetch(`${baseUrl}/api/projects/${pid}/sources`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: '两页文本测试',
      pages: [{ page: 1, text: '第一页三千四百石' }, { page: 2, text: '第二页四千一百石' }],
      pageCount: 2,
    }),
  })).json();
  const itemId = created.id;
  await fetch(`${baseUrl}/api/projects/${pid}/sources/${itemId}/pages`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pages: [{ page: 1, text: '第一页校订后三千四百石' }], pageCount: 2 }),
  });
  const p2 = await (await fetch(`${baseUrl}/api/projects/${pid}/sources/${itemId}/pages/2`)).json();
  assert.ok(p2.text.includes('四千一百'));
  const detail = await (await fetch(`${baseUrl}/api/projects/${pid}/sources/${itemId}`)).json();
  assert.equal(detail.pageCount, 2);
  const search = await (await fetch(`${baseUrl}/api/projects/${pid}/search?q=${encodeURIComponent('四千一百')}`)).json();
  assert.ok(search.pageMatches.some((m: { itemId: string }) => m.itemId === itemId));
});
