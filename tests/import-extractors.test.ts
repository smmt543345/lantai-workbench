import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import {
  convertOfficeBuffer,
  convertOfficeToPdf,
  decodeTextBuffer,
  extractDocxPages,
  extractEpubPages,
  findLibreOffice,
  htmlToPlainText,
} from '../server/domain/import-extractors.ts';

function makeMinimalDocx(paragraphText = '测试段落：青溪县三千四百石'): Buffer {
  const zip = new AdmZip();
  zip.addFile('[Content_Types].xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`));
  zip.addFile('_rels/.rels', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`));
  zip.addFile('word/document.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:t>${paragraphText}</w:t></w:r></w:p></w:body>
</w:document>`));
  return zip.toBuffer();
}

test('decodeTextBuffer 识别 GB18030、UTF-8、UTF-16 BOM 与无 BOM NUL', () => {
  const gbkBuf = Buffer.from('c7e0cfaacfd8b5b5b0b8a3acc7acc2a1c8fdcaaeb0cbc4eac8fdc7a7cbc4b0d9caafa1a3', 'hex');
  const gbk = decodeTextBuffer(gbkBuf);
  assert.equal(gbk.encoding, 'gb18030');
  assert.equal(gbk.text, '青溪县档案，乾隆三十八年三千四百石。');
  assert.equal(gbk.warning, '原文件不是 UTF-8 编码，已按 GB18030/GBK 自动识别读取（原件未改动）');

  const utf8 = decodeTextBuffer(Buffer.from('青溪县档案 UTF-8 测试', 'utf-8'));
  assert.equal(utf8.encoding, 'utf-8');
  assert.equal(utf8.text, '青溪县档案 UTF-8 测试');
  assert.equal(utf8.warning, undefined);

  const utf8Bom = decodeTextBuffer(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('中文', 'utf-8')]));
  assert.deepEqual(utf8Bom, { text: '中文', encoding: 'utf-8' });

  const le = decodeTextBuffer(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('青溪志', 'utf-16le')]));
  assert.deepEqual(le, { text: '青溪志', encoding: 'utf-16le' });

  const beBody = Buffer.from('乾隆实录', 'utf-16le');
  for (let i = 0; i < beBody.length; i += 2) {
    const byte = beBody[i];
    beBody[i] = beBody[i + 1];
    beBody[i + 1] = byte;
  }
  const be = decodeTextBuffer(Buffer.concat([Buffer.from([0xfe, 0xff]), beBody]));
  assert.deepEqual(be, { text: '乾隆实录', encoding: 'utf-16be' });

  const noBomSample = '无BOM中文测试 abcdefghijklmnopqrstuvwxyz 0123456789';
  const noBomLe = decodeTextBuffer(Buffer.from(noBomSample, 'utf-16le'));
  assert.equal(noBomLe.encoding, 'utf-16le');
  assert.equal(noBomLe.text, noBomSample);

  assert.deepEqual(decodeTextBuffer(Buffer.alloc(0)), { text: '', encoding: 'utf-8' });
});

test('htmlToPlainText 清理脚本样式并保留段落、表格与实体', () => {
  const html = `<html><head><style>p{color:red}</style><title>青溪县志</title></head>
  <body><!-- 注释 --><script>alert("坏")</script>
  <h1>青溪县志</h1><p>乾隆三十八年&nbsp;&amp;&lt;赋役&gt;</p>
  <p>第二段：&#19977;&#x5343;石</p><ul><li>甲项</li><li>乙项</li></ul>
  <table><tr><td>户名</td><td>米数</td></tr></table></body></html>`;
  const text = htmlToPlainText(html);
  assert.ok(text.includes('青溪县志'));
  assert.ok(text.includes('乾隆三十八年 &<赋役>'));
  assert.ok(text.includes('第二段：三千石'));
  assert.ok(text.includes('户名\t米数'));
  assert.ok(!text.includes('color:red'));
  assert.ok(!text.includes('alert'));
  assert.ok(!text.includes('<p>'));
  assert.ok(!/\n{3,}/.test(text));
  assert.equal(text, text.trim());
});

test('extractDocxPages 解析中文段落、实体与表格且按正文顺序', () => {
  const zip = new AdmZip();
  zip.addFile('word/document.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
  <w:p><w:r><w:t xml:space="preserve">第一段：青溪县 </w:t><w:tab/><w:t>三千石</w:t></w:r></w:p>
  <w:tbl>
    <w:tr><w:tc><w:p><w:r><w:t>里甲</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>粮额 &amp; 备注</w:t></w:r></w:p></w:tc></w:tr>
    <w:tr><w:tc><w:p><w:r><w:t>东乡</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>一千&lt;石&gt;</w:t></w:r></w:p></w:tc></w:tr>
  </w:tbl>
  <w:p><w:r><w:t>末段</w:t><w:br/><w:t>换行</w:t></w:r></w:p>
</w:body></w:document>`));
  const result = extractDocxPages(zip.toBuffer());
  assert.equal(result.pageCount, 1);
  assert.equal(result.pages[0].page, 1);
  assert.equal(result.pages[0].pageLabel, '');
  assert.ok(result.pages[0].text.includes('第一段：青溪县 \t三千石'));
  assert.ok(result.pages[0].text.includes('里甲 | 粮额 & 备注'));
  assert.ok(result.pages[0].text.includes('东乡 | 一千<石>'));
  assert.ok(result.pages[0].text.includes('末段\n换行'));
  assert.ok(!/<\/?w:/.test(result.pages[0].text));
  assert.ok(result.pages[0].text.indexOf('第一段') < result.pages[0].text.indexOf('里甲'));
  assert.ok(result.pages[0].text.indexOf('里甲') < result.pages[0].text.indexOf('末段'));

  assert.deepEqual(extractDocxPages(Buffer.from('not a zip')), { pages: [], pageCount: 0 });
});

test('extractDocxPages 在目标长度处按段落分页', () => {
  const zip = new AdmZip();
  const longP = '赋'.repeat(2000);
  zip.addFile('word/document.xml', Buffer.from(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:p><w:r><w:t>${longP}</w:t></w:r></w:p>
    <w:p><w:r><w:t>${longP}</w:t></w:r></w:p>
  </w:body></w:document>`));
  const result = extractDocxPages(zip.toBuffer());
  assert.equal(result.pageCount, 2);
  assert.deepEqual(result.pages.map((p) => p.page), [1, 2]);
  assert.equal(result.pages[0].pageLabel, '正文分段 1');
});

test('extractEpubPages 按 spine 顺序而非 zip 顺序抽取章节', () => {
  const zip = new AdmZip();
  zip.addFile('META-INF/container.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`));
  zip.addFile('OPS/content.opf', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <manifest>
    <item id="ch1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="Text/ch2.xhtml#sec2" media-type="application/xhtml+xml"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch2"/><itemref idref="ch1"/></spine>
</package>`));
  zip.addFile('OPS/Text/ch1.xhtml', Buffer.from(`<html><head><title>第一章 青溪县建置沿革</title><style>body{}</style></head><body><p>这是第一章正文。</p></body></html>`));
  zip.addFile('OPS/Text/ch2.xhtml', Buffer.from(`<html><head><title>第二章 赋役与钱粮征收制度长标题超过四十个字的截断测试案例一二三四五六七八九十</title></head><body><p>这是第二章正文，应先出现。</p></body></html>`));
  zip.addFile('OPS/nav.xhtml', Buffer.from('<html><body>目录导航不应出现</body></html>'));

  const result = extractEpubPages(zip.toBuffer());
  assert.equal(result.pageCount, 2);
  assert.deepEqual(result.pages.map((p) => p.page), [1, 2]);
  assert.ok(result.pages[0].text.includes('第二章正文'));
  assert.ok(!result.pages[0].text.includes('第一章正文'));
  assert.ok(result.pages[1].text.includes('第一章正文'));
  assert.ok(result.pages[0].pageLabel!.length <= 40);
  assert.ok(result.pages[0].pageLabel!.startsWith('第二章'));
  assert.equal(result.pages[1].pageLabel, '第一章 青溪县建置沿革');
  assert.ok(!result.pages.some((p) => p.text.includes('目录导航')));

  const emptyZip = new AdmZip();
  emptyZip.addFile('image.png', Buffer.from([1, 2, 3]));
  const empty = extractEpubPages(emptyZip.toBuffer());
  assert.equal(empty.pageCount, 0);
  assert.ok(empty.warnings.length > 0);
});

test('ZIP 安全检查拒绝符号链接', () => {
  const linkZip = new AdmZip();
  linkZip.addFile('word/document.xml', Buffer.from('<w:body><w:p><w:t>链接</w:t></w:p></w:body>'));
  linkZip.getEntries()[0].attr = (0o120777 << 16) >>> 0;
  const symlinkZipBuf = linkZip.toBuffer();
  assert.equal(new AdmZip(symlinkZipBuf).getEntries()[0].attr, (0o120777 << 16) >>> 0);
  assert.deepEqual(extractDocxPages(symlinkZipBuf), { pages: [], pageCount: 0 });
});

test('LibreOffice 真实将 DOCX 转为 PDF 并可被 pdfjs 抽取中文', async (t) => {
  const soffice = findLibreOffice();
  if (!soffice) {
    t.skip('本机未安装 LibreOffice，跳过真实转换交叉验证');
    return;
  }

  const beforeTmpDirs = new Set(fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('hw-lo-')));
  const docx = makeMinimalDocx('测试段落：青溪县三千四百石');
  const result = await convertOfficeBuffer(docx, '青溪县赋役清册原始中文文件名.docx', 'pdf');
  assert.equal(result.ok, true, result.error);
  assert.ok(result.buffer && result.buffer.subarray(0, 4).toString('latin1') === '%PDF');

  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(result.buffer.buffer, result.buffer.byteOffset, result.buffer.byteLength),
    isEvalSupported: false,
  });
  try {
    const pdf = await loadingTask.promise;
    assert.ok(pdf.numPages >= 1);
    const firstPage = await pdf.getPage(1);
    const content = await firstPage.getTextContent();
    const extracted = content.items.map((item) => ('str' in item ? item.str : '')).join('');
    assert.ok(extracted.includes('青溪县'), `PDF 抽取文本未包含青溪县：${extracted}`);
  } finally {
    await loadingTask.destroy();
  }

  const viaWrapper = await convertOfficeToPdf(docx, 'alias.doc', { libreOfficePath: soffice, timeoutMs: 120000 });
  assert.equal(viaWrapper.ok, true, viaWrapper.error);

  const afterTmpDirs = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('hw-lo-') && !beforeTmpDirs.has(name));
  assert.deepEqual(afterTmpDirs, [], '转换后不应残留临时目录');
});
