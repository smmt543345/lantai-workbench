import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

function runNode(relScript, args = []) {
  execFileSync(process.execPath, [path.join(root, relScript), ...args], {
    stdio: 'inherit',
    cwd: root,
  });
}

console.log('[1/4] 构建前端与类型检查…');
runNode('scripts/prepare-assets.mjs');
runNode('node_modules/typescript/bin/tsc', ['-p', 'tsconfig.server.json', '--noEmit']);
runNode('node_modules/typescript/bin/tsc', ['-p', 'tsconfig.client.json', '--noEmit']);
runNode('node_modules/vite/bin/vite.js', ['build']);

console.log('[2/4] 打包后端服务为 Electron 内嵌模块…');
runNode('scripts/bundle-server.mjs');

console.log('[3/4] electron-builder 生成 Windows 安装包与便携版…');
const env = {
  ...process.env,
  CSC_IDENTITY_AUTO_DISCOVERY: 'false',
  ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
  ELECTRON_BUILDER_BINARIES_MIRROR:
    process.env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/',
};
execFileSync(process.execPath, [path.join(root, 'node_modules/electron-builder/cli.js'), '--win', '--x64', '--publish', 'never', '-c', 'electron-builder.yml'], {
  stdio: 'inherit',
  cwd: root,
  env,
});

console.log('[4/4] 完成，产物位于 release/ 目录。');
