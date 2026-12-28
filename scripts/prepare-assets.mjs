import fs from 'node:fs';
import path from 'node:path';

const src = path.resolve('node_modules/pdfjs-dist');
const dest = path.resolve('public/pdfjs');
fs.mkdirSync(dest, { recursive: true });
fs.copyFileSync(path.join(src, 'build/pdf.worker.min.mjs'), path.join(dest, 'pdf.worker.min.mjs'));
for (const sub of ['cmaps', 'standard_fonts']) {
  fs.cpSync(path.join(src, sub), path.join(dest, sub), { recursive: true });
}
console.log('Prepared PDF.js assets in public/pdfjs');
