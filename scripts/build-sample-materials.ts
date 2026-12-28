import fs from 'node:fs';
import path from 'node:path';
import { makeChineseTextPdf, makeScannedPdf } from '../tests/helpers/fixtures.ts';

const dir = path.resolve('examples/sample-materials');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, '青溪县奏议_文字层PDF样本.pdf'), await makeChineseTextPdf());
fs.writeFileSync(path.join(dir, '拓片扫描页_无文字层PDF样本.pdf'), await makeScannedPdf());
fs.writeFileSync(
  path.join(dir, '青溪县志_后出方志样本.txt'),
  '【教学演示用虚构文本，不作为史实引文】\n卷三 食货志。是岁青溪县夏税麦粮，据旧案抄撮，实征四千一百石。按：此数盖出邻郡抄报，与县奏三千四百石不同。西乡沿河免征米折银事，则并阙不载。\n',
  'utf8',
);
fs.writeFileSync(
  path.join(dir, '说明.txt'),
  '本目录三个文件均为教学测试用虚构材料：\n1. 青溪县奏议_文字层PDF样本.pdf：有文字层、共2页，可测试中文 PDF 文字选择、页码锚点与自动全文抽取。\n2. 拓片扫描页_无文字层PDF样本.pdf：无文字层、只有模拟行款线条，可切换“原图与框选”测试区域锚点与快照。\n3. 青溪县志_后出方志样本.txt：与奏议存在数字冲突和取材关系的后出文本，可在“关系”中设置“本材料取材/引用 → 奏议”。\n',
  'utf8',
);
console.log('Sample materials written to', dir);
