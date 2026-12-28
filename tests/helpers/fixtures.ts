import PDFDocument from 'pdfkit';
import fs from 'node:fs';
import path from 'node:path';

function renderPdf(draw: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 56 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    draw(doc);
    doc.end();
  });
}

export async function makeChineseTextPdf(): Promise<Buffer> {
  const fontPath = process.platform === 'win32' ? 'C:\\Windows\\Fonts\\Deng.ttf' : '';
  return renderPdf((doc) => {
    if (fontPath && fs.existsSync(fontPath)) doc.font(fontPath);
    doc.fontSize(16).text('第一页 青溪县赋役奏议（PDF 测试文本）');
    doc.moveDown().fontSize(12).text('岁在甲寅春正月，青溪县令谨奏：本县去岁夏税麦粮实征三千四百石，与部颁定额不合。');
    doc.text('据里老回报，西乡沿河一带因水患免征，其米折银两已另造清册呈送户部查核。');
    doc.addPage();
    if (fontPath && fs.existsSync(fontPath)) doc.font(fontPath);
    doc.fontSize(16).text('第二页 邻郡抄报异文（PDF 测试文本）');
    doc.moveDown().fontSize(12).text('又闻青溪县是年实征四千一百石，较定额溢出一成，民间颇有怨言。');
    doc.text('以上数字系辗转抄录，未见原册，姑存一说以备参考。');
  });
}

export async function makeScannedPdf(): Promise<Buffer> {
  return renderPdf((doc) => {
    for (let i = 0; i < 14; i++) {
      const y = 80 + i * 28;
      const w = i % 4 === 0 ? 380 : 430 - (i % 3) * 40;
      doc.roundedRect(64, y, w, 9, 2).fillColor('#4b4b48').fill();
    }
    doc.rect(50, 60, 490, 430).lineWidth(1).strokeColor('#8c7a65').stroke();
  });
}

export async function writeSampleTxt(dir: string): Promise<string> {
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, '青溪纪闻_样本.txt');
  fs.writeFileSync(p, '永乐三年春，海船至泉州。市舶司报称抽分货物一千二百斤。俗传海商多匿不报，然地方志乘亦沿其说。', 'utf8');
  return p;
}
