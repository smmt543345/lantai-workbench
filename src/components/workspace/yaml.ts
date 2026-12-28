import type { Dict } from './types';

function scalar(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(String(v));
}

export function toYaml(val: unknown, indent = 0): string {
  const pad = ' '.repeat(indent);
  if (Array.isArray(val)) {
    if (val.length === 0) return `${pad}[]`;
    return val.map((item) => {
      if (item !== null && typeof item === 'object') {
        const sub = toYaml(item, indent + 2).split('\n');
        return `${pad}- ${sub[0].trimStart()}${sub.length > 1 ? `\n${sub.slice(1).join('\n')}` : ''}`;
      }
      return `${pad}- ${scalar(item)}`;
    }).join('\n');
  }
  if (val !== null && typeof val === 'object') {
    const entries = Object.entries(val as Dict);
    if (entries.length === 0) return `${pad}{}`;
    return entries.map(([k, v]) => {
      if (v !== null && typeof v === 'object' && (Array.isArray(v) ? v.length > 0 : Object.keys(v as Dict).length > 0)) {
        return `${pad}${k}:\n${toYaml(v, indent + 2)}`;
      }
      if (Array.isArray(v)) return `${pad}${k}: []`;
      if (v !== null && typeof v === 'object') return `${pad}${k}: {}`;
      return `${pad}${k}: ${scalar(v)}`;
    }).join('\n');
  }
  return `${pad}${scalar(val)}`;
}

export function mergeTopLevelYaml(yamlText: string, key: string, value: unknown): string {
  const lines = (yamlText || '').replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let skipping = false;
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${escaped}\\s*:`);
  for (const line of lines) {
    if (re.test(line)) {
      skipping = true;
      continue;
    }
    if (skipping) {
      if (line.trim() === '' || /^[ \t]/.test(line)) continue;
      skipping = false;
    }
    out.push(line);
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  const block = toYaml({ [key]: value });
  return [...out, ...(out.length ? [''] : []), block].join('\n') + '\n';
}

export interface FlatEntry {
  path: string;
  value: unknown;
}

export function flattenConfig(values: unknown, prefix = ''): FlatEntry[] {
  const out: FlatEntry[] = [];
  if (values && typeof values === 'object' && !Array.isArray(values)) {
    for (const [k, v] of Object.entries(values as Dict)) {
      const path = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v as Dict).length > 0) {
        out.push(...flattenConfig(v, path));
      } else {
        out.push({ path, value: v });
      }
    }
  }
  return out;
}

export function displayValue(v: unknown): string {
  if (v === undefined) return '—';
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}

export const DEFAULT_NETWORK_POLICY_YAML = [
  'networkPolicy: allowlisted',
  'networkAllowlist:',
  '  - 127.0.0.1',
  '  - localhost',
  '',
].join('\n');
