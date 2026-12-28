import test from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import {
  IMPORT_TARGET_FIELDS,
  autoMapImportColumns,
  parseDelimited,
  parseXlsxTable,
  jsonObjectsToTable,
  detectBibliographyFormat,
  parseBibliographyText,
} from '../server/integrations/tabular-import.ts';

test('IMPORT_TARGET_FIELDS 重导出可用', () => {
  assert.ok(Array.isArray(IMPORT_TARGET_FIELDS));
  assert.ok(IMPORT_TARGET_FIELDS.length > 0);
});

test('parseDelimited：分号 CSV 引号逗号、引号内换行、双引号转义、BOM、空行与重名表头', () => {
  const csv = '\uFEFF 题名 ;作者;作者;空表头列,测试\n'
    + '"书;名";"张""三";李四;"第一行\n第二行"\n'
    + '\r\n   ;  \t \r\n'
    + '短行;只有两列\n'
    + '多出的;单元格;值;额外;尾巴\n';

  const res = parseDelimited(csv, ';');
  assert.equal(res.delimiter, ';');
  assert.deepEqual(res.headers, ['题名', '作者', '作者_2', '空表头列,测试']);
  assert.equal(res.totalRows, 3);
  assert.deepEqual(res.rows[0], ['书;名', '张"三', '李四', '第一行\n第二行']);
  assert.deepEqual(res.rows[1], ['短行', '只有两列', '', '']);
  assert.deepEqual(res.rows[2], ['多出的', '单元格', '值', '额外', '尾巴']);
});

test('parseDelimited：空表头命名与分隔符自动检测（CSV 与 TSV）', () => {
  const autoSemi = parseDelimited('题名;作者\n甲;乙\n丙;丁\n');
  assert.equal(autoSemi.delimiter, ';');
  assert.deepEqual(autoSemi.headers, ['题名', '作者']);
  assert.deepEqual(autoSemi.rows, [['甲', '乙'], ['丙', '丁']]);

  const tsv = parseDelimited('题名\t作者\t出版年\r\n红楼梦\t曹雪芹\t1754\r\n');
  assert.equal(tsv.delimiter, '\t');
  assert.deepEqual(tsv.headers, ['题名', '作者', '出版年']);
  assert.deepEqual(tsv.rows[0], ['红楼梦', '曹雪芹', '1754']);

  const unnamed = parseDelimited('a,,a\n1,2,3');
  assert.deepEqual(unnamed.headers, ['a', '未命名列2', 'a_2']);

  const singleCol = parseDelimited('只有一列\n第二行\n');
  assert.equal(singleCol.headers.length, 1);
  assert.equal(singleCol.totalRows, 1);
});

function buildSampleXlsx(): Buffer {
  const zip = new AdmZip();
  zip.addFile('xl/workbook.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="书目表" sheetId="1" r:id="rId1"/>
    <sheet name="档案目录" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`, 'utf8'));

  zip.addFile('xl/_rels/workbook.xml.rels', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/>
</Relationships>`, 'utf8'));

  zip.addFile('xl/sharedStrings.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="5" uniqueCount="5">
  <si><t>题名</t></si>
  <si><t>作者</t></si>
  <si><r><t>红楼梦</t></r><r><t xml:space="preserve"> &amp; 石头记</t></r></si>
  <si><t>孤本</t></si>
  <si><t>中文表头</t></si>
</sst>`, 'utf8'));

  zip.addFile('xl/worksheets/sheet1.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
      <c r="C1" t="inlineStr"><is><t>编号</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>红楼梦 &amp; 石头记</t></is></c>
      <c r="C2" t="str"><v>00123</v></c>
    </row>
    <row r="3">
      <c r="B3" t="s"><v>3</v></c>
    </row>
    <row r="4"></row>
  </sheetData>
</worksheet>`, 'utf8'));

  zip.addFile('xl/worksheets/sheet2.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>4</v></c>
      <c r="B1" t="inlineStr"><is><r><t>档号</t></r><r><t>后缀</t></r></is></c>
    </row>
    <row r="2">
      <c t="b"><v>1</v></c>
      <c t="n"><v>42</v></c>
    </row>
  </sheetData>
</worksheet>`, 'utf8'));

  return zip.toBuffer();
}

test('parseXlsxTable：工作表名、指定 sheet、中文表头、稀疏单元格对齐、00123 保前导零', () => {
  const buf = buildSampleXlsx();
  const first = parseXlsxTable(buf);
  assert.deepEqual(first.sheets, ['书目表', '档案目录']);
  assert.equal(first.activeSheet, '书目表');
  assert.deepEqual(first.headers, ['题名', '作者', '编号']);
  assert.equal(first.totalRows, 2);
  assert.deepEqual(first.rows[0], ['红楼梦 & 石头记', '', '00123']);
  assert.deepEqual(first.rows[1], ['', '孤本', '']);

  const second = parseXlsxTable(buf, '档案目录');
  assert.equal(second.activeSheet, '档案目录');
  assert.deepEqual(second.headers, ['中文表头', '档号后缀']);
  assert.deepEqual(second.rows, [['1', '42']]);

  assert.throws(() => parseXlsxTable(buf, '不存在的工作表'), /可用工作表.*书目表.*档案目录/);
});

test('parseXlsxTable：00123 字符串独立保留、缺失 rels 回退路径', () => {
  const zip = new AdmZip();
  zip.addFile('xl/workbook.xml', Buffer.from(`<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`, 'utf8'));
  zip.addFile('xl/worksheets/sheet1.xml', Buffer.from(`<worksheet><sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>编号</t></is></c><c r="B1" t="inlineStr"><is><t>数</t></is></c></row>
    <row r="2"><c r="A2" t="str"><v>00123</v></c><c r="B2"><v>00123</v></c></row>
  </sheetData></worksheet>`, 'utf8'));
  const res = parseXlsxTable(zip.toBuffer());
  assert.deepEqual(res.headers, ['编号', '数']);
  assert.deepEqual(res.rows, [['00123', '00123']]);
});

test('autoMapImportColumns：中文表头映射正确且不重复占列', () => {
  const headers = ['题名', '责任者', '体裁', '出版年份', '档号', 'PDF路径'];
  const map = autoMapImportColumns(headers);
  assert.equal(map.title, 0);
  assert.equal(map.author, 1);
  assert.equal(map.genre, 2);
  assert.equal(map.publishYear, 3);
  assert.equal(map.archiveNo, 4);
  assert.equal(map.filePath, 5);
  const used = Object.values(map).filter((i) => i >= 0);
  assert.equal(new Set(used).size, used.length);
});

test('jsonObjectsToTable：数组与 items/data/records 包装及非数组对象', () => {
  const t = jsonObjectsToTable({ items: [{ 题名: '甲', 数: 12, 空: null, 标: ['a'], 子: { k: 1 } }, { 题名: '乙', 布尔: true }] });
  assert.deepEqual(t.headers, ['题名', '数', '空', '标', '子', '布尔']);
  assert.deepEqual(t.rows[0], ['甲', '12', '', '["a"]', '{"k":1}', '']);
  assert.deepEqual(t.rows[1], ['乙', '', '', '', '', 'true']);
  assert.equal(t.totalRows, 2);

  assert.deepEqual(jsonObjectsToTable('not an object'), { headers: [], rows: [], totalRows: 0 });
  assert.deepEqual(jsonObjectsToTable({ foo: 1 }), { headers: [], rows: [], totalRows: 0 });
});

test('书目格式自动识别与 BibTeX / CSL JSON 解析', () => {
  const bib = `@article{zq2019,
  title = {清代江南社会经济史研究},
  author = {张三 and 李四},
  journal = {历史研究},
  year = {2019},
  volume = {12},
  number = {2},
  pages = {10--20},
  doi = {10.1234/abc}
}`;
  assert.equal(detectBibliographyFormat(bib), 'bibtex');
  const b = parseBibliographyText(bib);
  assert.equal(b.format, 'bibtex');
  assert.equal(b.entries.length, 1);
  assert.equal(b.entries[0].title, '清代江南社会经济史研究');
  assert.equal(b.entries[0].author, '张三；李四');
  assert.equal(b.entries[0].publishYear, '2019');
  assert.equal(b.entries[0].workType, 'journal-article');
  assert.equal(b.entries[0].externalIds?.doi, '10.1234/abc');

  const cslText = JSON.stringify([
    { id: 'c1', type: 'book', title: '明清档案概说', author: [{ literal: '王五' }], issued: { 'date-parts': [[2001]] }, publisher: '人民出版社' },
    { id: 'c2', type: 'chapter', title: '某一章', 'container-title': '某论文集' },
  ]);
  assert.equal(detectBibliographyFormat(cslText), 'csl-json');
  const c = parseBibliographyText(cslText, 'auto');
  assert.equal(c.format, 'csl-json');
  assert.equal(c.entries.length, 2);
  assert.equal(c.entries[0].title, '明清档案概说');
  assert.equal(c.entries[0].author, '王五');
  assert.equal(c.entries[0].publishYear, '2001');
  assert.equal(c.entries[0].workType, 'monograph');

  assert.throws(() => parseBibliographyText('这不是书目格式文本'), /无法识别书目文本格式/);
});

test('RIS：两条记录、CNKI 单空格标签、多 AU/KW、AB 续行、T2 期刊名、无 ER 收尾与无题名跳过', () => {
  const ris = [
    'TY  - JOUR',
    'TI  - 清代江南市镇研究',
    'AU  - 张三',
    'AU  - 李四',
    'T2  - 历史研究',
    'PY  - 2019',
    'VL  - 45',
    'IS  - 3',
    'SP  - 10',
    'EP  - 25',
    'KW  - 江南',
    'KW  - 市镇',
    'AB  - 本文讨论清代江南市镇的',
    '      空间分布与商业网络，',
    '    兼及区域社会变迁。',
    'N1  - 精读过的参考文献',
    'UR  - https://example.com/item/1',
    'DO  - 10.1000/ris.test',
    'ID  - ref-001',
    'AN  - K91-001',
    'SN  - 0459-1909',
    'ER  - ',
    '',
    'TY - BOOK',
    'T1 - 乾隆朝实录摘录',
    'A1 - 清高宗实录馆',
    'PB - 中华书局',
    'CY - 北京',
    'PY - 乾隆四年',
    '',
    'TY  - JOUR',
    'AU  - 无题名者',
    'ER  - ',
  ].join('\r\n');

  assert.equal(detectBibliographyFormat(ris), 'ris');
  const res = parseBibliographyText(ris);
  assert.equal(res.format, 'ris');
  assert.equal(res.entries.length, 2);
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /无题名/);

  const [j, b] = res.entries;
  assert.equal(j.title, '清代江南市镇研究');
  assert.equal(j.author, '张三；李四');
  assert.equal(j.workType, 'journal-article');
  assert.equal(j.genre, '期刊论文');
  assert.equal(j.editionTitle, '历史研究');
  assert.equal(j.publishYear, '2019');
  assert.deepEqual(j.tags, ['江南', '市镇']);
  assert.match(j.sourceNote || '', /本文讨论清代江南市镇的 空间分布与商业网络， 兼及区域社会变迁。/);
  assert.match(j.sourceNote || '', /精读过的参考文献/);
  assert.match(j.editionNote || '', /卷 45/);
  assert.match(j.editionNote || '', /期 3/);
  assert.match(j.editionNote || '', /页码 10-25/);
  assert.equal(j.sourceUrl, 'https://example.com/item/1');
  assert.equal(j.archiveNo, 'K91-001');
  assert.equal(j.externalIds?.doi, '10.1000/ris.test');
  assert.equal(j.externalIds?.ris_id, 'ref-001');
  assert.equal(j.externalIds?.isbn, '0459-1909');

  assert.equal(b.title, '乾隆朝实录摘录');
  assert.equal(b.author, '清高宗实录馆');
  assert.equal(b.workType, 'monograph');
  assert.equal(b.genre, '专著');
  assert.equal(b.publisher, '中华书局');
  assert.equal(b.publishPlace, '北京');
  assert.equal(b.publishYear, '乾隆四年');
});
