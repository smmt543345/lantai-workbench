import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import AdmZip from 'adm-zip';

const dir = path.resolve('examples/sample-materials');
fs.mkdirSync(dir, { recursive: true });

const zip = new AdmZip();
zip.addFile('[Content_Types].xml', Buffer.from('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'));
zip.addFile('_rels/.rels', Buffer.from('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'));
zip.addFile('word/document.xml', Buffer.from('<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
  + '<w:p><w:r><w:t>青溪县赋役补充奏议（DOCX 导入测试文本）</w:t></w:r></w:p>'
  + '<w:p><w:r><w:t>乾隆二年春，青溪县令谨奏：本县新垦荒地三百一十亩，请自明年起升科纳粮。</w:t></w:r></w:p>'
  + '<w:p><w:r><w:t>至六月复查，实丈得成熟田二百八十六亩，余田尚在水浸之中，暂行缓征。</w:t></w:r></w:p>'
  + '<w:p><w:r><w:t>以上为虚构教学文本，不作史实引用。</w:t></w:r></w:p>'
  + '</w:body></w:document>'));
fs.writeFileSync(path.join(dir, '青溪县奏议_办公DOCX样本.docx'), zip.toBuffer());

const csv = '文献题名,责任者,体裁,年代,档号,库房位置\r\n'
  + '《青溪河工档》第一册,工部清吏司,档案,康熙五十四年,工字0042,甲库东架\r\n'
  + '乾隆年间漕粮奏销抄件,佚名,抄本,乾隆年间,财字0117,乙库二架\r\n'
  + '江南水利条议,王懋（虚构）,文集,道光三年,集字0093,丙库西架\r\n';
const py = spawnSync('python', ['-c', 'import sys; sys.stdout.buffer.write(sys.argv[1].encode("gb18030"))', csv]);
if (py.status !== 0) throw new Error('GBK encoding failed');
fs.writeFileSync(path.join(dir, '馆藏目录_自定义列GBK样本.csv'), Buffer.from(py.stdout));
console.log('Additional sample imports created.');
