import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import AdmZip from 'adm-zip';
import type { AddressInfo } from 'node:net';
import { createWorkbenchApp } from '../server/app.ts';
import { sha256 } from '../server/db.ts';
import { findLibreOffice } from '../server/domain/import-extractors.ts';

function gbkBuffer(text: string): Buffer {
  const res = spawnSync('python', ['-c', 'import sys; sys.stdout.buffer.write(sys.argv[1].encode("gb18030"))', text], { maxBuffer: 10 * 1024 * 1024 });
  if (res.status !== 0 || !res.stdout?.length) throw new Error('Python GBK 编码失败');
  return Buffer.from(res.stdout);
}

function buildDocx(paragraphs: string[]): Buffer {
  const zip = new AdmZip();
  zip.addFile('[Content_Types].xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`));
  zip.addFile('_rels/.rels', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`));
  const body = paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('');
  zip.addFile('word/document.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`));
  return zip.toBuffer();
}

function buildEpub(): Buffer {
  const zip = new AdmZip();
  zip.addFile('mimetype', Buffer.from('application/epub+zip'));
  zip.addFile('META-INF/container.xml', Buffer.from(`<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`));
  zip.addFile('OEBPS/content.opf', Buffer.from(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c2"/><itemref idref="c1"/></spine></package>`));
  zip.addFile('OEBPS/c1.xhtml', Buffer.from('<html><head><title>卷一 后章</title></head><body><p>卷一后章独有句：远山如黛。</p></body></html>'));
  zip.addFile('OEBPS/c2.xhtml', Buffer.from('<html><head><title>卷二 先章</title></head><body><p>卷二先章独有句：秋水长天。</p></body></html>'));
  return zip.toBuffer();
}

test('宽口径导入管线：GBK/Office/EPUB/ZIP/表格列映射/RIS/仅书目补传', { timeout: 180_000 }, async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-import-e2e-'));
  const localAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-local-files-'));
  const ctx = await createWorkbenchApp({ dataDir });
  const server = ctx.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function req<T = any>(method: string, url: string, body?: unknown, fd?: FormData): Promise<{ status: number; data: T }> {
    const res = await fetch(base + url, {
      method,
      headers: fd ? undefined : body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: fd ? fd : body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: any = text;
    try { parsed = JSON.parse(text); } catch { /* ignore */ }
    return { status: res.status, data: parsed };
  }

  try {
    const pid = (await req<any>('POST', '/api/projects', { name: '导入管线验证' })).data.id;

    // 1. GBK 编码 TXT 自动解码与阅读文本
    const gbFile = gbkBuffer('康熙十九年冬青溪县赈米三千四百石。');
    const gbFd = new FormData();
    gbFd.append('file', new Blob([new Uint8Array(gbFile)], { type: 'text/plain' }), '老档案GBK导出.txt');
    const gb = (await req<any>('POST', `/api/projects/${pid}/sources/upload`, undefined, gbFd)).data;
    assert.equal(gb.meta.encoding, 'gb18030');
    assert.ok(gb.hasText);
    const gbDetail = (await req<any>('GET', `/api/projects/${pid}/sources/${gb.id}`)).data;
    assert.ok(gbDetail.textContent.includes('康熙十九年冬'));
    const gbEx = await req<any>('POST', `/api/projects/${pid}/excerpts`, {
      itemId: gb.id, quoteText: '康熙十九年冬', anchor: { kind: 'text', quote: '康熙十九年冬' },
    });
    assert.equal(gbEx.status, 201);

    // 2. DOCX 经 LibreOffice 生成派生 PDF 阅读版，原文件字节不变
    if (findLibreOffice()) {
      const docxBuf = buildDocx(['青溪县夏税麦粮三千四百石。', '本奏议测试段落第二句，页码对应派生阅读版。']);
      const dFd = new FormData();
      dFd.append('file', new Blob([new Uint8Array(docxBuf)], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), '青溪奏议办公稿.docx');
      const docSrc = (await req<any>('POST', `/api/projects/${pid}/sources/upload`, undefined, dFd)).data;
      assert.ok(docSrc.readingPdfUrl, `DOCX 应生成阅读版 URL：${JSON.stringify(docSrc.meta)}`);
      const readRes = await fetch(base + docSrc.readingPdfUrl);
      assert.equal(readRes.status, 200);
      assert.equal(Buffer.from(await readRes.arrayBuffer()).subarray(0, 4).toString('ascii'), '%PDF');
      const origRes = await fetch(base + docSrc.fileUrl);
      assert.equal(sha256(Buffer.from(await origRes.arrayBuffer())), sha256(docxBuf));
      assert.ok(docSrc.pageCount >= 1);
    }

    // 3. 仅书目建卡（正文非必填）→ 原地补原件 → 再补文件新增载体不覆盖
    const bibOnly = (await req<any>('POST', `/api/projects/${pid}/sources`, { title: '只有档案目录的一张卡片', archiveNo: 'A-001' })).data;
    assert.equal(bibOnly.relativePath, '');
    const atFd = new FormData();
    atFd.append('file', new Blob([Buffer.from('补入的正文内容：奉天承运测试。', 'utf8')], { type: 'text/plain' }), '补传原件.txt');
    const attached = (await req<any>('POST', `/api/projects/${pid}/sources/${bibOnly.id}/attach`, undefined, atFd)).data;
    assert.equal(attached.createdNewCarrier, false);
    assert.equal(attached.item.id, bibOnly.id);
    assert.ok(attached.item.relativePath);
    assert.equal(attached.item.archiveNo, 'A-001');

    const atFd2 = new FormData();
    atFd2.append('file', new Blob([Buffer.from('第二个同版扫描文本。', 'utf8')], { type: 'text/plain' }), '同版另一载体.txt');
    const attached2 = (await req<any>('POST', `/api/projects/${pid}/sources/${bibOnly.id}/attach`, undefined, atFd2)).data;
    assert.equal(attached2.createdNewCarrier, true);
    assert.notEqual(attached2.item.id, bibOnly.id);
    assert.equal(attached2.item.editionId, bibOnly.editionId);

    // 4. CSV 列映射 + 未映射列保留 + 本地绝对路径挂附件 + 预设
    const localTxt = path.join(localAttachDir, 'local-source.txt');
    fs.writeFileSync(localTxt, '本机路径挂载的正文。', 'utf8');
    const csvText = '文献题名,责任者,体裁,出版年份,档号,馆藏特殊备注,文件路径\r\n"青溪县志（乾隆本）","李修志",方志,乾隆十二年,A-09,"需核对卷首牌记","' + localTxt.replace(/\\/g, '/') + '"\r\n无名氏杂录,佚名,笔记,民国三年,B-02,无附件行,\r\n';
    const csvFd = new FormData();
    csvFd.append('file', new Blob([gbkBuffer(csvText)], { type: 'text/csv' }), '馆藏目录GBK.csv');
    const preview = (await req<any>('POST', `/api/projects/${pid}/import/preview`, undefined, csvFd)).data;
    assert.equal(preview.kind, 'table');
    assert.equal(preview.totalRows, 2);
    assert.equal(preview.encoding, 'gb18030');
    assert.equal(preview.headers[preview.autoMapping.title], '文献题名');
    assert.equal(preview.headers[preview.autoMapping.filePath], '文件路径');

    const commitFd = new FormData();
    commitFd.append('file', new Blob([gbkBuffer(csvText)], { type: 'text/csv' }), '馆藏目录GBK.csv');
    commitFd.append('kind', 'table');
    commitFd.append('mapping', JSON.stringify(preview.autoMapping));
    commitFd.append('keepUnmappedColumns', 'true');
    commitFd.append('attachLocalFiles', 'true');
    const committed = (await req<any>('POST', `/api/projects/${pid}/import/commit`, undefined, commitFd)).data;
    assert.equal(committed.kind, 'table');
    assert.equal(committed.created, 2, JSON.stringify(committed));
    assert.equal(committed.attachedFiles, 1);
    const sourcesNow = (await req<any[]>('GET', `/api/projects/${pid}/sources`)).data;
    const firstRowItem = sourcesNow.find((s) => s.title === '青溪县志（乾隆本）');
    assert.ok(firstRowItem);
    assert.ok(firstRowItem.relativePath, '第一行应挂上本地路径原件');
    assert.ok(firstRowItem.sourceNote.includes('需核对卷首牌记'), '未映射列内容应合并进备注不丢列');
    const secondRowItem = sourcesNow.find((s) => s.title === '无名氏杂录');
    assert.ok(secondRowItem && !secondRowItem.relativePath);
    assert.equal(secondRowItem.archiveNo, 'B-02');

    const presets = [{ id: 'pr1', name: '地方志目录预设', mapping: preview.autoMapping, headerMap: { title: '文献题名' } }];
    const savedPresets = (await req<any[]>('PUT', `/api/projects/${pid}/import-presets`, { presets })).data;
    assert.equal(savedPresets.length, 1);
    const gotPresets = (await req<any[]>('GET', `/api/projects/${pid}/import-presets`)).data;
    assert.equal(gotPresets[0].headerMap.title, '文献题名');

    // 5. RIS 粘贴预览与提交
    const risText = 'TY  - JOUR\nTI  - 清代赋役制度考\nAU  - 张三\nAU  - 李四\nPY  - 2015\nJF  - 清史研究\nKW  - 赋役\nKW  - 清代\nER  - \n\nTY  - BOOK\nTI  - 明代财政史\nAU  - 王五\nPY  - 1998\nER  - \n';
    const risPrev = (await req<any>('POST', `/api/projects/${pid}/import/preview`, { text: risText, format: 'auto' })).data;
    assert.equal(risPrev.kind, 'biblio');
    assert.equal(risPrev.totalCount, 2);
    const risCommit = (await req<any>('POST', `/api/projects/${pid}/import/commit`, { kind: 'biblio', text: risText, format: risPrev.format })).data;
    assert.equal(risCommit.imported, 2);

    // 6. EPUB 按 spine 顺序与章节 pageLabel
    const epFd = new FormData();
    epFd.append('file', new Blob([new Uint8Array(buildEpub())], { type: 'application/epub+zip' }), '测试古籍.epub');
    const ep = (await req<any>('POST', `/api/projects/${pid}/sources/upload`, undefined, epFd)).data;
    assert.ok(ep.hasText);
    const epDetail = (await req<any>('GET', `/api/projects/${pid}/sources/${ep.id}`)).data;
    const idx1 = epDetail.textContent.indexOf('秋水长天');
    const idx2 = epDetail.textContent.indexOf('远山如黛');
    assert.ok(idx1 >= 0 && idx2 > idx1, `EPUB spine 顺序应先是 c2 再是 c1：${epDetail.textContent}`);
    const epEx = (await req<any>('POST', `/api/projects/${pid}/excerpts`, {
      itemId: ep.id, quoteText: '远山如黛', anchor: { kind: 'text', quote: '远山如黛' },
    })).data;
    assert.ok(epEx.anchor.pageLabel.includes('卷一'), `章节标题应作为定位标签：${epEx.anchor.pageLabel}`);

    // 7. ZIP 拆包忽略 __MACOSX，恶意路径拒绝
    const zip = new AdmZip();
    zip.addFile('甲书/正文.txt', Buffer.from('甲书内容句子。', 'utf8'));
    zip.addFile('乙书.txt', gbkBuffer('乙书GBK正文句子。'));
    zip.addFile('__MACOSX/._正文.txt', Buffer.from('junk'));
    const zFd = new FormData();
    zFd.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), '多卷材料包.zip');
    const zRes = await req<any>('POST', `/api/projects/${pid}/sources/import-zip`, undefined, zFd);
    assert.equal(zRes.status, 201);
    assert.equal(zRes.data.totalFiles, 2);

    const evilZip = new AdmZip();
    evilZip.addFile('ok.txt', Buffer.from('ok'));
    const raw = evilZip.toBuffer();
    // 构造真实路径穿越 zip 交给 safeUnzip
    const evilPath = path.join(localAttachDir, 'evil.zip');
    spawnSync('python', ['-c', 'import sys, zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("../evil.txt", b"bad"); z.close()', evilPath]);
    const badFd = new FormData();
    badFd.append('file', new Blob([new Uint8Array(fs.readFileSync(evilPath))], { type: 'application/zip' }), 'bad.zip');
    const badRes = await req('POST', `/api/projects/${pid}/sources/import-zip`, undefined, badFd);
    assert.equal(badRes.status, 400);

    // 8. 完全未知后缀不拦截，作为原件入库
    const unkFd = new FormData();
    unkFd.append('file', new Blob([Buffer.from([1, 2, 3, 4, 5])], { type: 'application/octet-stream' }), '特殊谱牒格式.xyz');
    const unk = (await req<any>('POST', `/api/projects/${pid}/sources/upload`, undefined, unkFd)).data;
    assert.equal(unk.fileName, '特殊谱牒格式.xyz');
    assert.ok(unk.relativePath);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await ctx.close();
    for (const dir of [dataDir, localAttachDir]) {
      for (let i = 0; i < 3; i++) {
        try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 150)); }
      }
    }
  }
});
