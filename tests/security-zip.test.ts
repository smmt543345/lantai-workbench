import test from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { safeUnzipToDirectory } from '../server/utils/safe-zip.ts';

test('插件 zip 安全解压：正常嵌套与路径/软链接攻击拦截', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-zip-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const good = new AdmZip();
  good.addFile('plugin.yaml', Buffer.from('id: com.test.ok\n'));
  good.addFile('src/main.py', Buffer.from('print(1)\n'));
  const goodDest = path.join(base, 'good');
  const info = safeUnzipToDirectory(good.toBuffer(), goodDest);
  assert.equal(info.fileCount, 2);
  assert.ok(fs.existsSync(path.join(goodDest, 'src/main.py')));

  const evilPath = path.join(base, 'evil-traversal.zip');
  spawnSync('python', ['-c', 'import sys, zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("../escape.txt",b"bad"); z.close()', evilPath]);
  assert.throws(() => safeUnzipToDirectory(fs.readFileSync(evilPath), path.join(base, 'evil1')), /路径穿越/);
  assert.equal(fs.existsSync(path.join(base, 'escape.txt')), false);

  const linkPath = path.join(base, 'evil-link.zip');
  spawnSync('python', ['-c', 'import sys, zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); i=zipfile.ZipInfo("link.py"); i.create_system=3; i.external_attr=(0o120777 << 16) | 0x8000; z.writestr(i,b"target"); z.close()', linkPath]);
  assert.throws(() => safeUnzipToDirectory(fs.readFileSync(linkPath), path.join(base, 'evil2')), /符号链接/);

  const big = new AdmZip();
  big.addFile('big.bin', Buffer.alloc(2048));
  assert.throws(() => safeUnzipToDirectory(big.toBuffer(), path.join(base, 'evil3'), { maxFileBytes: 100 }), /过大/);
});
