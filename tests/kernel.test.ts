import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import AdmZip from 'adm-zip';
import { ProjectManager } from '../server/db.ts';
import { PluginKernel } from '../server/kernel.ts';
import { createPluginRouter } from '../server/routes/plugins.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = process.env.PYTHON || 'python';

async function removeTempDir(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

async function teardown(pm: ProjectManager, kernel: PluginKernel, dir: string): Promise<void> {
  await kernel.shutdown();
  try { pm.close(); } catch { /* ignore */ }
  await removeTempDir(dir);
}

function setupKernel(tempRoot: string): { pm: ProjectManager; kernel: PluginKernel } {
  const dataDir = path.join(tempRoot, 'data');
  const pm = new ProjectManager(dataDir);
  const kernel = new PluginKernel(pm, { builtinPluginsDir: path.join(ROOT, 'plugins'), pythonExecutable: PYTHON });
  return { pm, kernel };
}

test('init 注册内置插件、6+ 文类清单，保留用户停用状态，内置不可卸载', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-kernel-init-'));
  const { pm, kernel } = setupKernel(dir);
  try {
    await kernel.init();
    const plugins = await kernel.listPlugins();
    const sc = plugins.find((p) => p.id === 'com.hw.source-checklists');
    const ch = plugins.find((p) => p.id === 'com.hw.sample-chronology');
    assert.ok(sc && ch, '两个内置插件均已注册');
    assert.equal(sc!.builtin, true);
    assert.equal(sc!.enabled, true);
    assert.ok(path.isAbsolute(sc!.installDir));

    const contrib = await kernel.getContributions();
    const genres = new Set(contrib.checklists.flatMap((c) => c.appliesToGenre ?? []));
    for (const g of ['正史', '诏令', '奏议', '方志', '碑刻', '现代研究']) assert.ok(genres.has(g), `缺少文类 ${g}`);
    assert.ok(contrib.checklists.length >= 6);
    for (const c of contrib.checklists) assert.ok(c.items.length >= 3);
    assert.ok(contrib.customFields.some((f) => f.key === 'information_proximity' && f.pluginId === 'com.hw.source-checklists'));
    assert.ok(contrib.customFields.some((f) => f.key === 'excerpt_certainty_note'));
    assert.ok(contrib.exportRecipes.length >= 1);
    assert.ok(contrib.commands.some((c) => c.id === 'com.hw.sample-chronology:propose-from-selection' && c.runtime === 'python-sidecar'));

    await assert.rejects(kernel.uninstallPlugin('com.hw.source-checklists'), (err: Error & { status?: number }) => {
      assert.equal(err.status, 400);
      return true;
    });

    await kernel.setPluginEnabled('com.hw.source-checklists', false);
    await kernel.init();
    const again = await kernel.listPlugins();
    assert.equal(again.find((p) => p.id === 'com.hw.source-checklists')!.enabled, false);
    const c2 = await kernel.getContributions();
    assert.ok(!c2.customFields.some((f) => f.pluginId === 'com.hw.source-checklists'));
  } finally {
    await teardown(pm, kernel, dir);
  }
});

test('生效配置分层与来源 provenance（档案 < 个人偏好 < 项目政策 < 会话）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-kernel-config-'));
  const { pm, kernel } = setupKernel(dir);
  try {
    await kernel.init();
    const project = pm.createProject('配置测试');
    const active = kernel.getActiveProfile();

    let cfg = await kernel.getEffectiveConfig(project.id);
    assert.equal(cfg.values.networkPolicy, 'allowlisted');
    assert.equal(cfg.sources['networkPolicy'], '当前档案配置');
    assert.equal(cfg.sources['plugins.commandTimeoutMs'], '内置默认');

    await kernel.updateProfile(active.id, { patchYaml: 'networkPolicy: metadata-only\nnetworkAllowlist:\n  - example.com\n' });
    cfg = await kernel.getEffectiveConfig(project.id);
    assert.equal(cfg.values.networkPolicy, 'metadata-only');
    assert.equal(cfg.sources['networkPolicy'], '当前档案配置');

    await kernel.savePreferences('networkPolicy: unrestricted\n');
    cfg = await kernel.getEffectiveConfig(project.id);
    assert.equal(cfg.values.networkPolicy, 'unrestricted');
    assert.equal(cfg.sources['networkPolicy'], '个人全局偏好');

    await kernel.saveProjectPolicy(project.id, 'networkPolicy: offline\n');
    cfg = await kernel.getEffectiveConfig(project.id);
    assert.equal(cfg.values.networkPolicy, 'offline');
    assert.equal(cfg.sources['networkPolicy'], '项目政策');

    await kernel.saveSessionPatch({ networkPolicy: 'metadata-only' });
    cfg = await kernel.getEffectiveConfig(project.id);
    assert.equal(cfg.values.networkPolicy, 'metadata-only');
    assert.equal(cfg.sources['networkPolicy'], '会话临时补丁');

    await kernel.saveSessionPatch(null);
    cfg = await kernel.getEffectiveConfig(project.id);
    assert.equal(cfg.values.networkPolicy, 'offline');

    const p = path.join(project.path, 'project.profile.yml');
    assert.ok(fs.existsSync(p));
    assert.ok(!fs.readdirSync(project.path).some((n) => n.startsWith('project.profile.yml.tmp-')));
  } finally {
    await teardown(pm, kernel, dir);
  }
});

test('网络硬开关策略：offline / allowlisted / metadata-only / 协议限制', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-kernel-net-'));
  const { pm, kernel } = setupKernel(dir);
  try {
    await kernel.init();
    const project = pm.createProject('网络测试');

    kernel.assertNetworkAllowed(project.id, 'http://127.0.0.1:8765/api', 'metadata');
    assert.throws(() => kernel.assertNetworkAllowed(project.id, 'https://not-in-list.example/x', 'metadata'), /白名单/);

    await kernel.saveSessionPatch({ networkPolicy: 'offline' });
    assert.throws(() => kernel.assertNetworkAllowed(project.id, 'http://127.0.0.1:8765/api', 'metadata'), /纯离线模式/);

    await kernel.saveSessionPatch({ networkPolicy: 'allowlisted', networkAllowlist: ['example.com', '.suffix.test'] });
    kernel.assertNetworkAllowed(project.id, 'https://example.com/a');
    kernel.assertNetworkAllowed(project.id, 'https://sub.suffix.test/b');
    kernel.assertNetworkAllowed(project.id, 'http://127.0.0.1:8080/');
    assert.throws(() => kernel.assertNetworkAllowed(project.id, 'https://other.test/', 'metadata'), /白名单/);

    await kernel.saveSessionPatch({ networkPolicy: 'metadata-only', networkAllowlist: ['example.com'] });
    kernel.assertNetworkAllowed(project.id, 'https://example.com/meta', 'metadata');
    assert.throws(() => kernel.assertNetworkAllowed(project.id, 'https://example.com/full', 'fulltext'), /仅元数据/);
    assert.throws(() => kernel.assertNetworkAllowed(project.id, 'https://other.test/meta', 'metadata'), /networkAllowlist/);
    assert.throws(() => kernel.assertNetworkAllowed(project.id, 'file:///C:/Windows/win.ini'), /http\/https/);
  } finally {
    await teardown(pm, kernel, dir);
  }
});

test('Python sidecar 命令、ctx.call 只读权限桥、启停与重启', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-kernel-sidecar-'));
  const { pm, kernel } = setupKernel(dir);
  try {
    await kernel.init();
    const project = pm.createProject('sidecar 测试');
    const h = pm.getProject(project.id);
    const now = new Date().toISOString();
    const ids = { w: crypto.randomUUID(), e: crypto.randomUUID(), i: crypto.randomUUID(), a: crypto.randomUUID(), ex: crypto.randomUUID() };
    h.run('INSERT INTO works(id,title,created_at,updated_at) VALUES(?,?,?,?)', [ids.w, '测试书', now, now]);
    h.run('INSERT INTO editions(id,work_id,title,created_at,updated_at) VALUES(?,?,?,?,?)', [ids.e, ids.w, '测试版', now, now]);
    h.run('INSERT INTO items(id,edition_id,label,created_at,updated_at) VALUES(?,?,?,?,?)', [ids.i, ids.e, '卷一', now, now]);
    h.run('INSERT INTO anchors(id,item_id,kind,quote,created_at) VALUES(?,?,?,?,?)', [ids.a, ids.i, 'text', '引文', now]);
    h.run('INSERT INTO excerpts(id,item_id,anchor_id,quote_text,review_state,origin,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
      [ids.ex, ids.i, ids.a, '贞观三年大旱，诏令赈灾。', 'unreviewed', 'human', now, now]);

    const beforeTestimonies = h.get<{ n: number }>('SELECT COUNT(*) n FROM testimonies')!.n;
    const propose = await kernel.runCommand('com.hw.sample-chronology:propose-from-selection', {
      projectId: project.id,
      context: { selectedText: '贞观元年春，太宗幸九成宫。公元645年三月，大军东征。这句没有时间。', excerptId: ids.ex },
    });
    assert.ok(Array.isArray(propose.changeSet) && propose.changeSet.length >= 2);
    for (const op of propose.changeSet) {
      assert.equal(op.type, 'create_testimony');
      if (op.type === 'create_testimony') {
        assert.equal(op.reviewState, 'unreviewed');
        assert.ok(op.timeRaw && op.timeRaw.length > 0);
      }
    }
    assert.ok(propose.markdown && propose.markdown.includes('时间词'));
    assert.equal(h.get<{ n: number }>('SELECT COUNT(*) n FROM testimonies')!.n, beforeTestimonies, '插件不得直接写核心库');

    const audit = await kernel.runCommand('com.hw.sample-chronology:audit-unreviewed', {
      projectId: project.id,
      context: {},
    });
    assert.deepEqual(audit.changeSet, []);
    assert.ok(audit.markdown && audit.markdown.includes('贞观三年'));

    let contrib = await kernel.getContributions();
    assert.ok(contrib.commands.some((c) => c.id === 'com.hw.sample-chronology:propose-from-selection'));
    await kernel.setPluginEnabled('com.hw.sample-chronology', false);
    contrib = await kernel.getContributions();
    assert.ok(!contrib.commands.some((c) => c.pluginId === 'com.hw.sample-chronology'));
    await assert.rejects(
      kernel.runCommand('com.hw.sample-chronology:propose-from-selection', { projectId: project.id, context: { selectedText: '元年' } }),
      /禁用|未启用/,
    );

    await kernel.setPluginEnabled('com.hw.sample-chronology', true);
    const restarted = await kernel.runCommand('com.hw.sample-chronology:propose-from-selection', {
      projectId: project.id,
      context: { selectedText: '甲子年大丰收' },
    });
    assert.ok(restarted.changeSet && restarted.changeSet.length >= 1);
  } finally {
    await teardown(pm, kernel, dir);
  }
});

test('故障 Python 插件：超时强杀并标 error、自动重启、未授权 net.fetch 被权限拒绝', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-kernel-fault-'));
  const { pm, kernel } = setupKernel(dir);
  const faultDir = path.join(dir, 'fault-src');
  fs.mkdirSync(faultDir, { recursive: true });
  fs.writeFileSync(path.join(faultDir, 'plugin.yaml'), `
id: com.hw.test-fault
name: 故障注入测试
version: 0.1.0
runtime: python-sidecar
entry: main.py
permissions:
  projectRead: []
  network: []
configDefaults:
  plugins:
    commandTimeoutMs: 1200
contributes:
  commands:
    - id: slow
      title: 慢命令
    - id: net
      title: 越权联网测试
`, 'utf8');
  fs.writeFileSync(path.join(faultDir, 'main.py'), `
import time
from hw_sdk import Plugin

plugin = Plugin()

@plugin.command("slow")
def slow(ctx, params):
    time.sleep(60)
    return {"summary": "should not finish", "changeSet": []}

@plugin.command("net")
def net(ctx, params):
    try:
        ctx.call("net.fetch", {"url": "https://example.com/"})
    except Exception as exc:
        return {"summary": "denied", "markdown": str(exc), "changeSet": [], "data": {"denied": True}}
    raise RuntimeError("net.fetch unexpectedly succeeded")

if __name__ == "__main__":
    plugin.run()
`, 'utf8');

  let capturedPids: number[] = [];
  try {
    await kernel.init();
    const project = pm.createProject('故障测试');
    const installed = await kernel.installFromDirectory(faultDir);
    assert.equal(installed.id, 'com.hw.test-fault');
    assert.ok(installed.installDir.startsWith(pm.pluginsRoot));
    assert.equal(installed.enabled, true);

    const start = Date.now();
    await assert.rejects(
      kernel.runCommand('com.hw.test-fault:slow', { projectId: project.id, context: {} }),
      (err: Error & { status?: number }) => {
        assert.ok(err.status === 504 || /超时/.test(err.message), `期望超时错误，实际：${err.message}`);
        return true;
      },
    );
    assert.ok(Date.now() - start < 15000, '超时必须在合理时间内返回，不能卡死宿主');

    const row = pm.globalDb.prepare('SELECT state FROM plugins WHERE id=?').get('com.hw.test-fault') as { state: string };
    assert.equal(row.state, 'error');

    const netRes = await kernel.runCommand('com.hw.test-fault:net', { projectId: project.id, context: {} });
    assert.match(netRes.markdown ?? '', /权限|拒绝|network/i);
    assert.equal(netRes.data?.denied, true);

    const afterRestart = pm.globalDb.prepare('SELECT state FROM plugins WHERE id=?').get('com.hw.test-fault') as { state: string };
    assert.equal(afterRestart.state, 'enabled');

    const map = (kernel as unknown as { sidecars: Map<string, { pid: number }> }).sidecars;
    capturedPids = [...map.values()].map((s) => s.pid).filter(Boolean);
    assert.ok(capturedPids.length >= 1);
  } finally {
    await teardown(pm, kernel, dir);
    for (const pid of capturedPids) {
      let alive = false;
      try { process.kill(pid, 0); alive = true; } catch { alive = false; }
      assert.equal(alive, false, `sidecar 进程 ${pid} 不应残留`);
    }
  }
});

test('Python CLI init/doctor/pack -> installFromBuffer -> 字段校验 -> 停用与卸载保留扩展值', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-kernel-pkg-'));
  const { pm, kernel } = setupKernel(dir);
  try {
    const srcDir = path.join(dir, 'enum-plugin-src');
    const cli = path.join(ROOT, 'tools', 'hw_plugin.py');
    execFileSync(PYTHON, [cli, 'init', srcDir, '--id', 'com.hw.test-enum', '--name', '枚举测试插件', '--runtime', 'declarative'], { cwd: ROOT });
    fs.writeFileSync(path.join(srcDir, 'plugin.yaml'), `
id: com.hw.test-enum
name: 枚举测试插件
version: 0.1.0
runtime: declarative
defaultEnabled: true
permissions:
  projectRead: []
  network: []
contributes:
  customFields:
    - key: reliability
      label: 可信度等级
      appliesTo: item
      type: enum
      options: [高, 中, 低]
    - key: score
      label: 评分
      appliesTo: source
      type: number
  commands:
    - id: tag-era
      title: 提取标签
      action:
        type: extract-regex
        pattern: "元年"
        mode: tags
    - id: note-tpl
      title: 模板札记
      action:
        type: template-note
        template: "【札记】{{title}}：{{selectedText}}"
`, 'utf8');
    execFileSync(PYTHON, [cli, 'doctor', srcDir], { cwd: ROOT });
    const pkgPath = path.join(dir, 'enum.hwpkg');
    const packOut = execFileSync(PYTHON, [cli, 'pack', srcDir, '-o', pkgPath], { cwd: ROOT, encoding: 'utf8' });
    assert.match(packOut, /sha256:\s*[0-9a-f]{64}/);
    execFileSync(PYTHON, [cli, 'doctor', pkgPath], { cwd: ROOT });

    const zip = new AdmZip(pkgPath);
    const names = zip.getEntries().map((e) => e.entryName);
    assert.ok(names.includes('plugin.yaml'), `zip 根目录必须含 plugin.yaml，实际：${names.join(',')}`);

    await kernel.init();
    const project = pm.createProject('扩展字段测试');
    const installed = await kernel.installFromBuffer(fs.readFileSync(pkgPath), 'enum.hwpkg');
    assert.equal(installed.id, 'com.hw.test-enum');
    assert.equal(installed.enabled, true);

    kernel.validateExtensionValue('com.hw.test-enum', 'reliability', 'source', '高');
    assert.throws(() => kernel.validateExtensionValue('com.hw.test-enum', 'reliability', 'item', '极高'), /枚举/);
    assert.throws(() => kernel.validateExtensionValue('com.hw.test-enum', 'score', 'excerpt', 5), /适用于|目标类型/);
    kernel.validateExtensionValue('com.hw.test-enum', 'score', 'item', 8.5);
    assert.throws(() => kernel.validateExtensionValue('com.hw.test-enum', 'score', 'item', Number.NaN));

    const tagsRes = await kernel.runCommand('com.hw.test-enum:tag-era', {
      projectId: project.id, context: { selectedText: '贞观元年诏。开元元年令。', itemId: 'item_x' },
    });
    assert.equal(tagsRes.changeSet?.[0]?.type, 'add_item_tags');

    const noteRes = await kernel.runCommand('com.hw.test-enum:note-tpl', {
      projectId: project.id, context: { title: '旧唐书', selectedText: '开元元年', excerptId: 'ex_x' },
    });
    assert.equal(noteRes.markdown, '【札记】旧唐书：开元元年');
    assert.equal(noteRes.changeSet?.[0]?.type, 'update_excerpt');

    const h = pm.getProject(project.id);
    const now = new Date().toISOString();
    h.run('INSERT INTO plugin_extension_values(plugin_id, target_type, target_id, field_key, value_json, updated_at) VALUES(?,?,?,?,?,?)',
      ['com.hw.test-enum', 'item', 'item_1', 'reliability', JSON.stringify('高'), now]);

    await kernel.setPluginEnabled('com.hw.test-enum', false);
    assert.ok(!(await kernel.getContributions()).customFields.some((f) => f.pluginId === 'com.hw.test-enum'));
    assert.throws(() => kernel.validateExtensionValue('com.hw.test-enum', 'reliability', 'item', '中'), /未启用/);
    assert.equal(Number(h.get<{ n: number }>('SELECT COUNT(*) n FROM plugin_extension_values WHERE plugin_id=?', ['com.hw.test-enum'])!.n), 1);

    const un = await kernel.uninstallPlugin('com.hw.test-enum', false);
    assert.deepEqual(un, { keptExtensionValues: 1 });
    assert.equal(fs.existsSync(installed.installDir), false);
    assert.equal(Number(h.get<{ n: number }>('SELECT COUNT(*) n FROM plugin_extension_values WHERE plugin_id=?', ['com.hw.test-enum'])!.n), 1);
  } finally {
    await teardown(pm, kernel, dir);
  }
});

test('插件与配置路由 HTTP 端点（含 :commandId 冒号与 multipart package）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-kernel-http-'));
  const { pm, kernel } = setupKernel(dir);
  let server: import('node:http').Server | undefined;
  try {
    await kernel.init();
    const project = pm.createProject('路由测试');
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use(createPluginRouter({ manager: pm, kernel }));
    server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    const listResp = await fetch(`${base}/api/plugins`);
    assert.equal(listResp.status, 200);
    assert.ok(Array.isArray(await listResp.json()));

    const runResp = await fetch(`${base}/api/plugins/commands/${encodeURIComponent('com.hw.sample-chronology:propose-from-selection')}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: project.id, context: { selectedText: '天宝三年，有司奏报' } }),
    });
    assert.equal(runResp.status, 200);
    const runData = await runResp.json() as { changeSet: unknown[] };
    assert.ok(runData.changeSet.length >= 1);

    const delResp = await fetch(`${base}/api/plugins/com.hw.source-checklists`, { method: 'DELETE' });
    assert.equal(delResp.status, 400);
    assert.ok((await delResp.json() as { error: string }).error.includes('内置插件'));

    const badCmd = await fetch(`${base}/api/plugins/commands/no-such-cmd/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: project.id, context: {} }),
    });
    assert.equal(badCmd.status, 404);

    const policyResp = await fetch(`${base}/api/config/project-policy/${project.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ patchYaml: 'networkPolicy: offline' }),
    });
    assert.equal(policyResp.status, 200);
    const effResp = await fetch(`${base}/api/config/effective?projectId=${project.id}`);
    assert.equal((await effResp.json() as { values: { networkPolicy: string } }).values.networkPolicy, 'offline');
  } finally {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    await teardown(pm, kernel, dir);
  }
});
