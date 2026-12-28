import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { ProjectManager } from '../server/db.ts';
import { nowIso, uuid } from '../server/db.ts';
import type { KernelApi } from '../server/kernel-api.ts';
import { getSource } from '../server/read-model.ts';
import { createIntegrationRouter, createMcpRouter } from '../server/integrations/routes.ts';

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

test('外部集成、AI 防幻觉抽取与 MCP Server 集成测试', async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-integrations-'));
  const manager = new ProjectManager(path.join(tmpRoot, 'data'));
  const oldEnvKey = process.env.HW_AI_API_KEY;
  delete process.env.HW_AI_API_KEY;

  let networkOffline = false;
  const networkCalls: Array<{ url: string; dataClass?: string }> = [];
  const kernel = {
    assertNetworkAllowed(_projectId: string | undefined, url: string, dataClass?: string) {
      networkCalls.push({ url, dataClass });
      if (networkOffline) {
        throw new Error('当前项目网络政策为 offline（纯离线），禁止任何网络请求');
      }
      const u = new URL(url);
      if (!['127.0.0.1', 'localhost'].includes(u.hostname) && dataClass === 'fulltext') {
        throw new Error('网络白名单仅允许本机地址');
      }
    },
  } as unknown as KernelApi;

  // ---- 模拟外部 Zotero 与 OpenAI 服务 ----
  let zoteroTitle = '史记（三家注本）';
  let zoteroEmptyFallback = false;
  let zoteroRequestCount = 0;
  let aiRequestCount = 0;
  let aiRejectResponseFormat = false;
  let lastAiAuthHeader = '';
  const validQuotePiece = '项籍者，下相人也，字羽';
  let modelQuoteOverride = '';

  const mockServer = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname.startsWith('/api/users/0/items') || u.pathname.startsWith('/api/items')) {
      zoteroRequestCount++;
      if (zoteroEmptyFallback) {
        if (u.pathname === '/api/users/0/items/top') {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'not found' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('[]');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([
        {
          key: 'ZKEY0001',
          version: 1,
          data: {
            key: 'ZKEY0001',
            itemType: 'book',
            title: zoteroTitle,
            creators: [
              { creatorType: 'author', lastName: '司马', firstName: '迁' },
              { creatorType: 'author', name: '班固' },
            ],
            date: '1959年',
            publisher: '中华书局',
            place: '北京',
            url: 'https://example.com/shiji',
          },
        },
      ]));
      return;
    }
    if (u.pathname === '/v1/chat/completions' && req.method === 'POST') {
      aiRequestCount++;
      let bodyText = '';
      req.on('data', (chunk) => { bodyText += chunk.toString('utf8'); });
      req.on('end', () => {
        lastAiAuthHeader = String(req.headers.authorization || '');
        const payload = JSON.parse(bodyText || '{}');
        if (aiRejectResponseFormat && payload.response_format) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'response_format is not supported by this endpoint' } }));
          return;
        }
        const content = JSON.stringify({
          propositions: [
            {
              quote: modelQuoteOverride || validQuotePiece,
              proposition: '项羽是下相人，字羽',
              excerptIndex: 1,
              speechAct: '叙述',
              modality: '实然陈述',
              voice: '太史公',
              timeRaw: '秦末',
              placeRaw: '下相',
            },
            {
              quote: '此乃模型凭空捏造的引文句子绝无出处',
              proposition: '项羽出生于关中咸阳',
              excerptIndex: 1,
            },
          ],
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api', createIntegrationRouter({ manager, kernel }));
  app.use('/mcp', createMcpRouter({ manager, kernel }));
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  });

  const workbenchServer = http.createServer(app);
  const mockPort = await listen(mockServer);
  const appPort = await listen(workbenchServer);
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const mockBase = `http://127.0.0.1:${mockPort}`;

  const post = (urlPath: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(baseUrl + urlPath, {
      method: 'POST',
      headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  t.after(async () => {
    await closeServer(workbenchServer);
    await closeServer(mockServer);
    manager.close();
    if (oldEnvKey !== undefined) process.env.HW_AI_API_KEY = oldEnvKey;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const proj = manager.createProject('汉代史事考证');
  const h = manager.getProject(proj.id);

  // 预置一份带文本的材料、锚点、摘录、论点与证据关联，供 Obsidian / AI / MCP 使用
  const seedText = '高祖沛丰邑中阳里人，姓刘氏，字季。项籍者，下相人也，字羽。秦二世元年七月，陈涉等起大泽中。';
  const materialRes = await post('/api/integrations/import/csl-json', {
    projectId: proj.id,
    items: [
      { id: 'csl-shiji', type: 'book', title: '史记（预置）', author: [{ literal: '司马迁' }, { family: 'Sima', given: 'Qian' }], issued: { 'date-parts': [[1959]] }, publisher: '中华书局' },
    ],
  });
  assert.equal(materialRes.status, 200);
  const cslResult = await materialRes.json() as any;
  assert.equal(cslResult.imported, 1);
  const seededItemId: string = cslResult.sourceIds[0];
  h.run('UPDATE items SET text_content=?, page_count=1, text_status=? WHERE id=?', [seedText, 'ready', seededItemId]);
  h.run('INSERT OR REPLACE INTO item_pages(item_id, page, page_label, text) VALUES(?,1,?,?)', [seededItemId, '12', seedText]);
  h.run('INSERT INTO item_pages_fts(item_id, page, content) VALUES(?,1,?)', [seededItemId, seedText]);

  const cslSrc = getSource(h, seededItemId)!;
  assert.equal(cslSrc.author, '司马迁；Sima Qian');
  assert.equal(cslSrc.publishYear, '1959');
  assert.equal(cslSrc.externalIds.csl_id, 'csl-shiji');

  // 重复导入同 external key 更新而非重复建 item
  const cslDup = await post('/api/integrations/import/csl-json', {
    projectId: proj.id,
    items: [{ id: 'csl-shiji', type: 'book', title: '史记（预置改）', author: [{ literal: '司马迁' }], issued: { raw: '1959' } }],
  }).then((r) => r.json()) as any;
  assert.equal(cslDup.imported, 0);
  assert.equal(cslDup.updated, 1);
  assert.equal(h.get<{ n: number }>('SELECT COUNT(*) n FROM items WHERE deleted_at IS NULL')!.n, 1);

  const anchorId = uuid();
  const excerptId = uuid();
  h.run(
    `INSERT INTO anchors(id, item_id, kind, pdf_page, page_label, quote, prefix, suffix, context_before, context_after, created_at)
     VALUES(?,?, 'text', 1, '12', ?, '字季。', '秦二世', '姓刘氏，字季。', '陈涉等起大泽中。', ?)`,
    [anchorId, seededItemId, '项籍者，下相人也，字羽。', nowIso()],
  );
  h.run(
    `INSERT INTO excerpts(id, item_id, anchor_id, quote_text, note, review_state, origin, created_at, updated_at)
     VALUES(?,?,?,?, '项羽籍贯考证', 'accepted', 'human', ?, ?)`,
    [excerptId, seededItemId, anchorId, '项籍者，下相人也，字羽。', nowIso(), nowIso()],
  );

  const claimId = uuid();
  h.run('INSERT INTO claims(id, statement, status, confidence, created_at, updated_at) VALUES(?,?,?,?,?,?)',
    [claimId, '项羽籍属下相', 'open', 'medium', nowIso(), nowIso()]);
  h.run(
    `INSERT INTO evidence_links(id, claim_id, target_type, target_id, stance, warrant, created_at, updated_at)
     VALUES(?,?, 'excerpt', ?, 'support', '本纪直接记载籍贯', ?, ?)`,
    [uuid(), claimId, excerptId, nowIso(), nowIso()],
  );

  // ---- 1. CSL JSON 数组 + multipart 文件导入 ----
  await t.test('CSL JSON multipart 文件导入与多作者/期刊字段映射', async () => {
    const fd = new FormData();
    fd.append('projectId', proj.id);
    fd.append('file', new Blob([JSON.stringify([
      { id: 'csl-j1', type: 'article-journal', title: '秦汉郡国考', 'container-title': '历史地理', volume: '2', page: '10-20', author: [{ family: '周', given: '振鹤' }], issued: { raw: '民国二十六年（1937）' } },
    ])], { type: 'application/json' }), 'refs.json');
    const res = await fetch(`${baseUrl}/api/integrations/import/csl-json`, { method: 'POST', body: fd });
    assert.equal(res.status, 200);
    const data = await res.json() as any;
    assert.equal(data.imported, 1);
    const src = getSource(h, data.sourceIds[0])!;
    assert.equal(src.author, '周 振鹤');
    assert.equal(src.publishYear, '1937');
    assert.equal(src.workType, 'journal-article');
    assert.ok(src.publisher.includes('历史地理') || src.editionNote.includes('历史地理'));
  });

  // ---- 2. BibTeX 解析与导入 ----
  await t.test('BibTeX 平衡花括号、注释、author and、year 数字与页码解析', async () => {
    const bib = `
% 这是一行注释 @book{shouldIgnore,}
@comment{这是注释 {带嵌套} 内容}
@book{qingGao, title = {{清}史稿}, author = {赵尔巽 and 柯劭忞}, year = 1928,
  publisher = {中华书局}, address = {北京}, pages = {1---25}, note = {点校本}, url = {https://example.com/qg}}
@article{artJ, title = "{西}域史研究", author = {Doe, John and 李俨}, journal = {历史研究}, year = {2020}, volume = {3}}
`;
    const res = await post('/api/integrations/import/bibtex', { projectId: proj.id, text: bib });
    assert.equal(res.status, 200);
    const data = await res.json() as any;
    assert.equal(data.imported, 2);
    const sources = data.sourceIds.map((id: string) => getSource(h, id)!);
    const book = sources.find((s: any) => s.externalIds.bibtex_key === 'qingGao')!;
    assert.equal(book.title, '清史稿');
    assert.equal(book.author, '赵尔巽；柯劭忞');
    assert.equal(book.publishYear, '1928');
    assert.equal(book.publishPlace, '北京');
    assert.ok(book.editionNote.includes('1--25'));
    assert.equal(book.sourceUrl, 'https://example.com/qg');
    const art = sources.find((s: any) => s.externalIds.bibtex_key === 'artJ')!;
    assert.equal(art.title, '西域史研究');
    assert.equal(art.workType, 'journal-article');
    assert.equal(art.author, 'Doe, John；李俨');
    assert.ok(art.publisher.includes('历史研究') || art.editionNote.includes('刊名：历史研究'));
  });

  // ---- 3. Zotero 同步、冲突与网络政策 ----
  await t.test('Zotero 同步写入 zotero_key、冲突保留本地值与 offline 拦截', async () => {
    const res1 = await post('/api/integrations/zotero/sync', { projectId: proj.id, baseUrl: `${mockBase}/api`, userId: '0' });
    assert.equal(res1.status, 200);
    const sync1 = await res1.json() as any;
    assert.equal(sync1.imported, 1);
    const zItemId = sync1.sourceIds[0];
    const src = getSource(h, zItemId)!;
    assert.equal(src.externalIds.zotero_key, 'ZKEY0001');
    assert.equal(src.zoteroSelectUrl, 'zotero://select/library/items/ZKEY0001');
    assert.equal(src.author, '司马 迁；班固');
    assert.equal(src.publishYear, '1959');

    const resUnchanged = await post('/api/integrations/zotero/sync', { projectId: proj.id, baseUrl: `${mockBase}/api`, userId: '0' });
    const syncUnchanged = await resUnchanged.json() as any;
    assert.equal(syncUnchanged.unchanged, 1);
    assert.equal(syncUnchanged.imported, 0);

    // 本地修改题名、史料备注与标签，远端同时修改题名
    h.run('UPDATE works SET title=? WHERE id=?', ['本地考订题名（史记校释）', src.workId]);
    h.run('UPDATE items SET source_note=?, tags_json=?, updated_at=? WHERE id=?', [
      '本地史料考证备注不可覆盖', JSON.stringify(['重点考证']), '2099-01-01T00:00:00.000Z', zItemId,
    ]);
    zoteroTitle = '远端修改后的史记题名';

    const resConf = await post('/api/integrations/zotero/sync', { projectId: proj.id, baseUrl: `${mockBase}/api` });
    assert.equal(resConf.status, 200);
    const conf = await resConf.json() as any;
    const titleConflict = conf.conflicts.find((c: any) => c.itemId === zItemId && c.field === 'title');
    assert.ok(titleConflict, `应产生 title 冲突：${JSON.stringify(conf.conflicts)}`);
    assert.equal(titleConflict.localValue, '本地考订题名（史记校释）');
    assert.equal(titleConflict.remoteValue, '远端修改后的史记题名');
    const afterSrc = getSource(h, zItemId)!;
    assert.equal(afterSrc.title, '本地考订题名（史记校释）');
    assert.equal(afterSrc.sourceNote, '本地史料考证备注不可覆盖');
    assert.deepEqual(afterSrc.tags, ['重点考证']);
    assert.ok(afterSrc.meta.zoteroSyncedAt);

    // offline 策略：assertNetworkAllowed 抛错，返回非 200 且不发出 fetch
    networkOffline = true;
    const beforeZCount = zoteroRequestCount;
    const offRes = await post('/api/integrations/zotero/sync', { projectId: proj.id, baseUrl: `${mockBase}/api`, userId: '0' });
    assert.ok(offRes.status !== 200);
    const offBody = await offRes.json() as any;
    assert.ok(offBody.error);
    assert.equal(zoteroRequestCount, beforeZCount);
    networkOffline = false;

    // 本地候选路径回退 + 空库 200 正常返回
    zoteroEmptyFallback = true;
    const fbRes = await post('/api/integrations/zotero/sync', { projectId: proj.id, baseUrl: `${mockBase}/api` });
    assert.equal(fbRes.status, 200);
    const fbData = await fbRes.json() as any;
    assert.equal(fbData.imported, 0);
    zoteroEmptyFallback = false;
  });

  // ---- 4. Obsidian 导出与导入 ----
  await t.test('Obsidian 导出 frontmatter/论点/摘录锚点，导入去重更新且不动冻结摘录', async () => {
    const customVault = path.join(tmpRoot, 'my-vault');
    fs.mkdirSync(path.join(customVault, '.obsidian'), { recursive: true });
    fs.writeFileSync(path.join(customVault, '.obsidian', 'config-note.md'), '# 不应被导入的配置文件', 'utf8');

    const expRes = await post('/api/integrations/obsidian/export', { projectId: proj.id, directory: customVault });
    assert.equal(expRes.status, 200);
    const exp = await expRes.json() as any;
    assert.equal(exp.vaultPath, customVault);
    assert.ok(exp.count >= 2);
    assert.ok(exp.obsidianUri.startsWith('obsidian://open?path='));
    for (const f of exp.files) assert.ok(fs.existsSync(f));

    const matFile = exp.files.find((f: string) => path.basename(f).startsWith('史记（预置改）'))!;
    const matMd = fs.readFileSync(matFile, 'utf8');
    assert.ok(matMd.includes('type: historia-source'));
    assert.ok(matMd.includes('uuid:'));
    assert.ok(matMd.includes(`title: "史记（预置改）"`));
    assert.ok(matMd.includes('由工作台生成的证据投影，原文锚点以工作台为准'));
    assert.ok(matMd.includes(`> 项籍者，下相人也，字羽。`));
    assert.ok(matMd.includes(anchorId));

    const claimFile = exp.files.find((f: string) => f.includes('论点'))!;
    const claimMd = fs.readFileSync(claimFile, 'utf8');
    assert.ok(claimMd.includes('type: historia-claim'));
    assert.ok(claimMd.includes('支持'));
    assert.ok(claimMd.includes('项籍者，下相人也，字羽。'));

    // 过滤范围测试（逗号分隔字符串）
    const filterVault = path.join(tmpRoot, 'filter-vault');
    const fExp = await post('/api/integrations/obsidian/export', {
      projectId: proj.id, directory: filterVault, itemIds: seededItemId, claimIds: '',
    }).then((r) => r.json()) as any;
    assert.ok(fExp.files.some((f: string) => f.includes(seededItemId.slice(0, 6))));

    // 导入到全新项目
    const proj2 = manager.createProject('Obsidian 导入目标项目');
    const imp1 = await post('/api/integrations/obsidian/import', { projectId: proj2.id, directory: customVault }).then((r) => r.json()) as any;
    assert.equal(imp1.imported, exp.count);
    assert.equal(imp1.skipped, 0);

    const imp2 = await post('/api/integrations/obsidian/import', { projectId: proj2.id, directory: customVault }).then((r) => r.json()) as any;
    assert.equal(imp2.imported, 0);
    assert.equal(imp2.skipped, imp1.imported);

    // 在已导入材料上建立冻结摘录，随后修改 md 文件触发更新
    const h2 = manager.getProject(proj2.id);
    const targetItem = h2.get<{ id: string; text_content: string }>('SELECT id, text_content FROM items WHERE id=?', [imp1.sourceIds[0]])!;
    const a2 = uuid();
    const e2 = uuid();
    h2.run('INSERT INTO anchors(id, item_id, kind, quote, created_at) VALUES(?,?, \'text\', ?, ?)', [a2, targetItem.id, targetItem.text_content.slice(0, 10), nowIso()]);
    h2.run('INSERT INTO excerpts(id, item_id, anchor_id, quote_text, review_state, created_at, updated_at) VALUES(?,?,?,?, \'accepted\', ?, ?)',
      [e2, targetItem.id, a2, targetItem.text_content.slice(0, 10), nowIso(), nowIso()]);

    const matRow = h2.get<{ relative_path: string }>('SELECT relative_path FROM items WHERE id=?', [targetItem.id])!;
    const obsidianPathRow = h2.get<{ external_ids_json: string }>('SELECT external_ids_json FROM items WHERE id=?', [targetItem.id])!;
    assert.ok(matRow.relative_path.includes('originals'));
    const absMdPath = path.join(h2.folder, matRow.relative_path);
    assert.ok(fs.existsSync(absMdPath));
    const importedFromPath = JSON.parse(obsidianPathRow.external_ids_json).obsidian_path as string;
    fs.appendFileSync(importedFromPath, '\n\n追加的新考证笔记段落。', 'utf8');

    const imp3 = await post('/api/integrations/obsidian/import', { projectId: proj2.id, directory: customVault }).then((r) => r.json()) as any;
    assert.equal(imp3.updated, 1);
    assert.equal(imp3.skipped, imp1.imported - 1);
    const updatedItem = h2.get<{ text_content: string }>('SELECT text_content FROM items WHERE id=?', [targetItem.id])!;
    assert.ok(updatedItem.text_content.includes('追加的新考证笔记段落。'));
    const pageRow = h2.get<{ text: string }>('SELECT text FROM item_pages WHERE item_id=? AND page=1', [targetItem.id]);
    assert.ok(pageRow?.text.includes('追加的新考证笔记段落。'));
    const frozenEx = h2.get<{ quote_text: string }>('SELECT quote_text FROM excerpts WHERE id=?', [e2])!;
    assert.equal(frozenEx.quote_text, targetItem.text_content.slice(0, 10));

    assert.ok(importedFromPath.endsWith('.md'));
    void customVault;
  });

  // ---- 5. AI 设置与防幻觉抽取 ----
  await t.test('AI 设置密钥保护、offline 403 拦截、幻觉引文进 rejected 且不自动写库', async () => {
    const s0 = await fetch(`${baseUrl}/api/settings/ai`).then((r) => r.json()) as any;
    assert.equal(s0.hasApiKey, false);
    assert.equal(s0.model, 'deepseek-chat');

    const badBase = await fetch(`${baseUrl}/api/settings/ai`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ baseUrl: 'ftp://invalid' }),
    });
    assert.equal(badBase.status, 400);

    const putRes = await fetch(`${baseUrl}/api/settings/ai`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, baseUrl: `${mockBase}/v1/`, model: 'mock-model', apiKey: 'sk-secret-test-123' }),
    });
    assert.equal(putRes.status, 200);
    const putText = await putRes.text();
    assert.ok(!putText.includes('sk-secret-test-123'));
    const putJson = JSON.parse(putText) as any;
    assert.equal(putJson.hasApiKey, true);
    assert.equal(putJson.enabled, true);
    const secretsFile = JSON.parse(fs.readFileSync(path.join(manager.dataDir, 'secrets.json'), 'utf8'));
    assert.equal(secretsFile.aiApiKey, 'sk-secret-test-123');

    // offline 下 fulltext 拒绝 -> 403 且不发请求
    networkOffline = true;
    const offAi = await post('/api/ai/propose-testimonies', { projectId: proj.id, excerptIds: [excerptId] });
    assert.equal(offAi.status, 403);
    assert.ok((await offAi.json() as any).error);
    assert.equal(aiRequestCount, 0);
    networkOffline = false;

    // 正常抽取：一条真实引文（带额外换行空白，测规范化匹配），一条幻觉引文
    modelQuoteOverride = '项籍者，  \n下相人也，字羽'; // 中间含空白，标点与原文一致
    const r = await post('/api/ai/propose-testimonies', { projectId: proj.id, excerptIds: [excerptId] });
    assert.equal(r.status, 200);
    const data = await r.json() as any;
    assert.equal(lastAiAuthHeader, 'Bearer sk-secret-test-123');
    assert.equal(data.changeSet.length, 1);
    assert.equal(data.changeSet[0].type, 'create_testimony');
    assert.equal(data.changeSet[0].reviewState, 'unreviewed');
    assert.deepEqual(data.changeSet[0].excerptIds, [excerptId]);
    assert.equal(data.proposals[0].excerptId, excerptId);
    assert.ok('项籍者，下相人也，字羽。'.includes(data.proposals[0].originalQuote));
    assert.equal(data.rejected.length, 1);
    assert.equal(data.rejected[0].reason, '引文片段不在输入原文中，已按无锚点防幻觉规则拦截');
    assert.ok(data.markdown.includes('项羽是下相人'));

    // 绝不自动写 testimonies 表
    assert.equal(h.get<{ n: number }>('SELECT COUNT(*) n FROM testimonies')!.n, 0);

    // audit 记录不含密钥
    const audit = h.get<{ after_json: string }>("SELECT after_json FROM audit_log WHERE action='ai/propose-testimonies' ORDER BY created_at DESC LIMIT 1");
    assert.ok(audit);
    assert.ok(!audit.after_json.includes('sk-secret-test-123'));
    const auditObj = JSON.parse(audit.after_json);
    assert.equal(auditObj.promptVersion, 'testimony-v1');
    assert.equal(auditObj.acceptedCount, 1);
    assert.equal(auditObj.rejectedCount, 1);

    // response_format 不被端点支持时自动重试
    aiRejectResponseFormat = true;
    modelQuoteOverride = '';
    const rRetry = await post('/api/ai/propose-testimonies', { projectId: proj.id, excerptIds: [excerptId] });
    assert.equal(rRetry.status, 200);
    const retryData = await rRetry.json() as any;
    assert.equal(retryData.changeSet.length, 1);
    aiRejectResponseFormat = false;

    // 超量与截断 warning
    const manyIds = Array.from({ length: 35 }, () => excerptId);
    const rMany = await post('/api/ai/propose-testimonies', { projectId: proj.id, excerptIds: manyIds });
    assert.equal(rMany.status, 200);
    assert.ok(((await rMany.json()) as any).warnings.length > 0);
  });

  // ---- 6. MCP Server ----
  await t.test('MCP 认证、initialize/tools/list/search/get_context/propose_testimony 全流程', async () => {
    const s1 = await fetch(`${baseUrl}/api/settings/mcp`).then((r) => r.json()) as any;
    assert.equal(s1.endpoint, '/mcp');
    assert.match(s1.token, /^[0-9a-f]{48}$/);
    assert.equal(s1.tools.length, 4);
    const s2 = await fetch(`${baseUrl}/api/settings/mcp`).then((r) => r.json()) as any;
    assert.equal(s2.token, s1.token);

    const authHeader = { Authorization: `Bearer ${s1.token}` };
    const rpc = async (body: unknown, headers: Record<string, string> = authHeader) =>
      fetch(`${baseUrl}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

    // 错误 token 拒绝
    const badAuth = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Authorization: 'Bearer wrong-token' });
    assert.equal(badAuth.status, 401);

    const init = await (await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })).json() as any;
    assert.equal(init.result.serverInfo.name, 'historia-workbench');
    assert.equal(init.result.capabilities.tools.listChanged, false);

    const notifyRes = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal(notifyRes.status, 202);
    assert.equal(await notifyRes.text(), '');

    const ping = await (await rpc({ jsonrpc: '2.0', id: 2, method: 'ping' })).json() as any;
    assert.deepEqual(ping.result, {});

    const list = await (await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' })).json() as any;
    assert.equal(list.result.tools.length, 4);
    assert.ok(list.result.tools.every((t: any) => t.inputSchema && t.description));

    const getProbe = await fetch(`${baseUrl}/mcp`);
    assert.equal(getProbe.status, 405);
    assert.equal(getProbe.headers.get('allow'), 'POST');

    const unknownMethod = await (await rpc({ jsonrpc: '2.0', id: 4, method: 'no/such' })).json() as any;
    assert.equal(unknownMethod.error.code, -32601);

    // search_evidence 用中文短词（2 字）命中
    const searchRes = await (await rpc({
      jsonrpc: '2.0', id: 5, method: 'tools/call',
      params: { name: 'search_evidence', arguments: { projectId: proj.id, query: '下相', limit: 10 } },
    })).json() as any;
    const searchParsed = JSON.parse(searchRes.result.content[0].text);
    assert.ok(searchParsed.count >= 1);
    assert.ok(searchParsed.results.some((r: any) => r.title || r.snippet));
    const hitRow = searchParsed.results.find((r: any) => r.itemId === seededItemId);
    assert.ok(hitRow);

    // get_excerpt_context 与 get_claim_evidence
    const ctxRes = await (await rpc({
      jsonrpc: '2.0', id: 6, method: 'tools/call',
      params: { name: 'get_excerpt_context', arguments: { projectId: proj.id, excerptId } },
    })).json() as any;
    const ctx = JSON.parse(ctxRes.result.content[0].text);
    assert.equal(ctx.id, excerptId);
    assert.ok(ctx.liveContext);
    assert.ok(ctx.anchor);

    const claimEv = await (await rpc({
      jsonrpc: '2.0', id: 7, method: 'tools/call',
      params: { name: 'get_claim_evidence', arguments: { projectId: proj.id, claimId } },
    })).json() as any;
    const claimObj = JSON.parse(claimEv.result.content[0].text);
    assert.equal(claimObj.groups.support.length, 1);
    assert.ok(claimObj.independence);

    // propose_testimony 只插入 unreviewed 且 origin=mcp 的候选
    const beforeCount = h.get<{ n: number }>('SELECT COUNT(*) n FROM testimonies')!.n;
    const propRes = await (await rpc({
      jsonrpc: '2.0', id: 8, method: 'tools/call',
      params: { name: 'propose_testimony', arguments: { projectId: proj.id, excerptId, proposition: 'MCP 提出的项羽籍贯候选命题' } },
    })).json() as any;
    assert.equal(propRes.result.isError, undefined);
    const propObj = JSON.parse(propRes.result.content[0].text);
    assert.ok(propObj.candidateId);
    assert.equal(propObj.reviewState, 'unreviewed');
    assert.ok(propObj.message.includes('未核验证词候选'));
    const newRow = h.get<{ review_state: string; origin: string }>('SELECT review_state, origin FROM testimonies WHERE id=?', [propObj.candidateId])!;
    assert.equal(newRow.review_state, 'unreviewed');
    assert.equal(newRow.origin, 'mcp');
    assert.equal(h.get<{ n: number }>('SELECT COUNT(*) n FROM testimonies')!.n, beforeCount + 1);
    assert.equal(h.get<{ n: number }>('SELECT COUNT(*) n FROM testimony_excerpts WHERE testimony_id=?', [propObj.candidateId])!.n, 1);

    // 参数错误返回 result.isError=true 而非 HTTP 500
    const badCall = await rpc({
      jsonrpc: '2.0', id: 9, method: 'tools/call',
      params: { name: 'propose_testimony', arguments: { projectId: proj.id, excerptId, proposition: '' } },
    });
    assert.equal(badCall.status, 200);
    assert.equal(((await badCall.json()) as any).result.isError, true);

    // 批量请求返回数组
    const batch = await (await rpc([
      { jsonrpc: '2.0', id: 10, method: 'ping' },
      { jsonrpc: '2.0', id: 11, method: 'ping' },
    ])).json() as any[];
    assert.equal(batch.length, 2);
    assert.deepEqual(batch.map((b) => b.result), [{}, {}]);
  });
});
