import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import type { ProjectManager } from '../db.ts';

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'HttpError';
  }
}

export function errorStatus(err: unknown, fallback = 400): number {
  const anyErr = err as { status?: unknown; statusCode?: unknown } | null;
  const s = Number(anyErr?.status ?? anyErr?.statusCode);
  return Number.isInteger(s) && s >= 400 && s < 600 ? s : fallback;
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err || '未知错误');
}

export function errorMiddleware(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(err);
    return;
  }
  const status = errorStatus(err, 500);
  res.status(status).json({ error: errorMessage(err) || '服务器内部错误' });
}

export function asStringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === 'string') return value.split(',').map((v) => v.trim()).filter(Boolean);
  return [];
}

export interface SecretsFile {
  aiApiKey?: string;
  mcpToken?: string;
  [key: string]: unknown;
}

export function secretsPath(manager: ProjectManager): string {
  return path.join(manager.dataDir, 'secrets.json');
}

export function readSecrets(manager: ProjectManager): SecretsFile {
  try {
    const raw = fs.readFileSync(secretsPath(manager), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as SecretsFile) : {};
  } catch {
    return {};
  }
}

export function writeSecrets(manager: ProjectManager, patch: Partial<SecretsFile>): SecretsFile {
  const next = { ...readSecrets(manager), ...patch };
  const file = secretsPath(manager);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Windows 文件系统可能不支持 POSIX 权限位
  }
  return next;
}
