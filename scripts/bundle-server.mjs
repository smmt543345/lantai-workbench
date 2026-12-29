import { build } from 'esbuild';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
fs.mkdirSync(path.join(root, 'dist-electron'), { recursive: true });

await build({
  entryPoints: [path.join(root, 'server/app.ts')],
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: path.join(root, 'dist-electron/server.mjs'),
  logLevel: 'info',
});
