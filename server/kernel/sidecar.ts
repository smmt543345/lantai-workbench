import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { PluginManifest } from '../../src/shared/types.ts';
import { isPathInside } from './manifest.ts';

export interface SidecarLogEntry {
  time: string;
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface SidecarOptions {
  pluginId: string;
  manifest: PluginManifest;
  installDir: string;
  pythonExecutable: string;
  sdkDir: string;
  onHostCall: (method: string, params: Record<string, unknown>, sidecar: PythonSidecar) => Promise<unknown>;
  onFatal: (pluginId: string, sidecar: PythonSidecar, err: Error) => void;
  initialLogs?: SidecarLogEntry[];
}

export function killProcessTree(proc: ChildProcess | null): void {
  if (!proc || !proc.pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 10000,
      });
    } catch {
      // Fall back to child.kill below.
    }
  } else {
    try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* process group may not exist */ }
  }
  try { proc.kill('SIGKILL'); } catch { /* ignore */ }
}

export class PythonSidecar {
  readonly pluginId: string;
  private readonly opts: SidecarOptions;
  private proc: ChildProcess | null = null;
  private stdoutBuf = '';
  private stderrBuf = '';
  private nextId = 0;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly logs: SidecarLogEntry[] = [];
  private fatalNotified = false;
  private disposed = false;
  lastProjectId = '';
  pid = 0;

  constructor(opts: SidecarOptions) {
    this.opts = opts;
    this.pluginId = opts.pluginId;
    this.logs = opts.initialLogs ? [...opts.initialLogs].slice(-200) : [];
  }

  private pushLog(stream: SidecarLogEntry['stream'], text: string): void {
    this.logs.push({ time: new Date().toISOString(), stream, text: text.slice(0, 4000) });
    if (this.logs.length > 200) this.logs.splice(0, this.logs.length - 200);
  }

  getLogs(): SidecarLogEntry[] {
    return [...this.logs];
  }

  get running(): boolean {
    return Boolean(this.proc && !this.disposed && this.proc.exitCode === null && this.proc.signalCode === null && this.pid);
  }

  async start(): Promise<void> {
    if (this.running) return;
    const entryAbs = path.resolve(this.opts.installDir, this.opts.manifest.entry!);
    if (!isPathInside(entryAbs, this.opts.installDir)) {
      throw Object.assign(new Error(`插件入口路径越界：${this.opts.manifest.entry}`), { status: 400 });
    }
    this.disposed = false;
    this.fatalNotified = false;
    const existingPath = process.env.PYTHONPATH ? path.delimiter + process.env.PYTHONPATH : '';
    const env: Record<string, string> = {
      PATH: process.env.PATH || '',
      SystemRoot: process.env.SystemRoot || 'C:\\Windows',
      TEMP: process.env.TEMP || '',
      TMP: process.env.TMP || '',
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
      PYTHONUNBUFFERED: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONPATH: this.opts.sdkDir + existingPath,
      HW_PLUGIN_ID: this.pluginId,
    };
    if (process.env.ComSpec) env.ComSpec = process.env.ComSpec;

    const proc = spawn(this.opts.pythonExecutable, ['-u', entryAbs], {
      cwd: this.opts.installDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
      env,
    });
    this.proc = proc;
    this.pid = proc.pid ?? 0;
    this.stdoutBuf = '';
    this.stderrBuf = '';

    proc.stdout?.setEncoding('utf8');
    proc.stdout?.on('data', (chunk: string) => {
      if (this.proc !== proc) return;
      this.stdoutBuf += chunk;
      if (this.stdoutBuf.length > 2 * 1024 * 1024) {
        this.pushLog('stdout', `[超长非协议输出已截断] ${this.stdoutBuf.slice(0, 4000)}`);
        this.stdoutBuf = '';
        return;
      }
      let idx: number;
      while ((idx = this.stdoutBuf.indexOf('\n')) >= 0) {
        const line = this.stdoutBuf.slice(0, idx).replace(/\r$/, '');
        this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
        this.handleStdoutLine(line);
      }
    });
    proc.stderr?.setEncoding('utf8');
    proc.stderr?.on('data', (chunk: string) => {
      if (this.proc !== proc) return;
      this.stderrBuf += chunk;
      if (this.stderrBuf.length > 256 * 1024) {
        this.pushLog('stderr', this.stderrBuf.slice(0, 4000));
        this.stderrBuf = '';
        return;
      }
      let idx: number;
      while ((idx = this.stderrBuf.indexOf('\n')) >= 0) {
        const line = this.stderrBuf.slice(0, idx).replace(/\r$/, '');
        this.stderrBuf = this.stderrBuf.slice(idx + 1);
        if (line.trim()) this.pushLog('stderr', line);
      }
    });
    proc.on('error', (err) => {
      if (this.proc !== proc) return;
      this.handleFatal(Object.assign(new Error(`插件进程启动或运行错误：${err.message}`), { status: 502 }));
    });
    proc.on('exit', (code, signal) => {
      if (this.proc !== proc) return;
      if (this.stdoutBuf.trim()) {
        const rest = this.stdoutBuf.trim();
        this.stdoutBuf = '';
        this.handleStdoutLine(rest);
      }
      if (this.stderrBuf.trim()) this.pushLog('stderr', this.stderrBuf.trim());
      this.pushLog('system', `进程退出 code=${code} signal=${signal}`);
      const wasDisposed = this.disposed;
      this.proc = null;
      this.pid = 0;
      this.rejectAllPending(Object.assign(new Error(`插件进程意外退出（code=${code}）`), { status: 502 }));
      if (!wasDisposed && !this.fatalNotified) {
        this.fatalNotified = true;
        this.opts.onFatal(this.pluginId, this, Object.assign(new Error(`插件进程意外退出（code=${code}）`), { status: 502 }));
      }
    });

    try {
      await this.sendRequest('initialize', {
        pluginId: this.pluginId,
        manifest: this.opts.manifest,
        hostVersion: '0.1.0',
      }, 10000);
    } catch (err) {
      this.dispose();
      throw err;
    }
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
      msg = parsed as Record<string, unknown>;
    } catch {
      this.pushLog('stdout', line);
      return;
    }

    if (typeof msg.method === 'string') {
      if (msg.id !== undefined && msg.id !== null) {
        void this.handleChildRequest(msg.id, msg.method, msg.params);
      } else {
        this.pushLog('system', `插件通知 ${msg.method}`);
      }
      return;
    }
    if (msg.id !== undefined && msg.id !== null && ('result' in msg || 'error' in msg)) {
      const id = Number(msg.id);
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      if (msg.error && typeof msg.error === 'object') {
        const e = msg.error as { code?: number; message?: string };
        const err = Object.assign(new Error(e.message || '插件返回错误'), { code: e.code, status: e.code === -32003 ? 403 : undefined });
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
    }
  }

  private async handleChildRequest(id: unknown, method: string, params: unknown): Promise<void> {
    if (method !== 'host.call') {
      this.writeMessage({ jsonrpc: '2.0', id, error: { code: -32601, message: `宿主不支持该方法：${method}` } });
      return;
    }
    try {
      const p = params && typeof params === 'object' && !Array.isArray(params) ? params as Record<string, unknown> : {};
      const innerMethod = typeof p.method === 'string' ? p.method : '';
      const innerParams = p.params && typeof p.params === 'object' && !Array.isArray(p.params)
        ? { ...(p.params as Record<string, unknown>) }
        : {};
      if (typeof p.projectId === 'string' && p.projectId && !innerParams.projectId) innerParams.projectId = p.projectId;
      const result = await this.opts.onHostCall(innerMethod, innerParams, this);
      this.writeMessage({ jsonrpc: '2.0', id, result: result ?? null });
    } catch (err) {
      const e = err as Error & { rpcCode?: number; status?: number };
      const code = e.rpcCode ?? (e.status === 403 ? -32003 : -32000);
      this.writeMessage({ jsonrpc: '2.0', id, error: { code, message: e.message || '宿主调用失败' } });
    }
  }

  private writeMessage(msg: unknown): void {
    const proc = this.proc;
    if (!proc || !proc.stdin || !proc.stdin.writable) return;
    try {
      proc.stdin.write(JSON.stringify(msg) + '\n', 'utf8');
    } catch (err) {
      this.pushLog('system', `写入插件 stdin 失败：${(err as Error).message}`);
    }
  }

  sendRequest(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const proc = this.proc;
    if (!proc || !this.running) {
      return Promise.reject(Object.assign(new Error('插件 sidecar 进程未运行'), { status: 502 }));
    }
    const id = ++this.nextId;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        const err = Object.assign(new Error(`插件请求超时（${timeoutMs}ms）：${method}`), { status: 504 });
        this.pushLog('system', err.message);
        this.handleFatal(err);
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.writeMessage({ jsonrpc: '2.0', id, method, params });
    });
  }

  private rejectAllPending(err: Error): void {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  private handleFatal(err: Error): void {
    if (this.disposed) return;
    const proc = this.proc;
    killProcessTree(proc);
    this.rejectAllPending(err);
    if (!this.fatalNotified) {
      this.fatalNotified = true;
      this.opts.onFatal(this.pluginId, this, err);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    killProcessTree(this.proc);
    this.rejectAllPending(Object.assign(new Error('插件 sidecar 已停止'), { status: 502 }));
    const proc = this.proc;
    this.proc = null;
    this.pid = 0;
    if (proc) {
      try { proc.stdin?.end(); } catch { /* ignore */ }
    }
  }
}
