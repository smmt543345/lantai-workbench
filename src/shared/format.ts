export function formatPageLabel(label?: string | null): string {
  const p = (label || '').trim();
  if (!p) return '';
  return /^\d+$/.test(p) ? `第 ${p} 页` : p;
}
