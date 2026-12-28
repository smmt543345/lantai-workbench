import type { AnchorRecord } from '../../shared/types';
import { formatPageLabel } from '../../shared/format';

export interface NormRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CapturedTextSelection {
  quote: string;
  prefix: string;
  suffix: string;
  startOffset: number;
  endOffset: number;
  rects: NormRect[];
  pageText: string;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

export function toRelativeRects(range: Range, container: HTMLElement): NormRect[] {
  const box = container.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return [];
  const raw = Array.from(range.getClientRects())
    .map((r) => ({
      x: clamp01((r.left - box.left) / box.width),
      y: clamp01((r.top - box.top) / box.height),
      width: clamp01(r.width / box.width),
      height: clamp01(r.height / box.height),
    }))
    .filter((r) => r.width > 0.001 && r.height > 0.001);
  const merged: NormRect[] = [];
  for (const r of raw) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(prev.y - r.y) < 0.004 &&
      Math.abs(prev.height - r.height) < 0.012 &&
      r.x <= prev.x + prev.width + 0.015
    ) {
      const right = Math.max(prev.x + prev.width, r.x + r.width);
      prev.x = Math.min(prev.x, r.x);
      prev.width = right - prev.x;
      prev.height = Math.max(prev.height, r.height);
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

export function rangeFromOffsets(container: HTMLElement, startOffset: number, endOffset: number): Range | null {
  const doc = container.ownerDocument;
  const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let pos = 0;
  let startNode: Text | null = null;
  let startOff = 0;
  let endNode: Text | null = null;
  let endOff = 0;
  let node = walker.nextNode() as Text | null;
  while (node) {
    const len = node.data.length;
    if (!startNode && pos + len >= startOffset) {
      startNode = node;
      startOff = Math.max(0, startOffset - pos);
    }
    if (pos + len >= endOffset) {
      endNode = node;
      endOff = Math.max(0, endOffset - pos);
      break;
    }
    pos += len;
    node = walker.nextNode() as Text | null;
  }
  if (!startNode || !endNode) return null;
  try {
    const range = doc.createRange();
    range.setStart(startNode, Math.min(startOff, startNode.data.length));
    range.setEnd(endNode, Math.min(endOff, endNode.data.length));
    return range;
  } catch {
    return null;
  }
}

export function captureTextSelection(container: HTMLElement): CapturedTextSelection | null {
  const sel = container.ownerDocument.defaultView?.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  if (!container.contains(sel.anchorNode) || !container.contains(sel.focusNode)) return null;
  const range = sel.getRangeAt(0);
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return null;
  const quote = range.toString() || sel.toString();
  if (!quote.trim()) return null;

  const preRange = range.cloneRange();
  preRange.selectNodeContents(container);
  preRange.setEnd(range.startContainer, range.startOffset);
  const before = preRange.toString();
  const prefix = before.slice(-80);

  const postRange = range.cloneRange();
  postRange.selectNodeContents(container);
  postRange.setStart(range.endContainer, range.endOffset);
  const after = postRange.toString();
  const suffix = after.slice(0, 80);

  return {
    quote,
    prefix,
    suffix,
    startOffset: before.length,
    endOffset: before.length + quote.length,
    rects: toRelativeRects(range, container),
    pageText: container.textContent || '',
  };
}

export function findQuoteInContainer(
  container: HTMLElement,
  quote: string,
): { startOffset: number; endOffset: number; rects: NormRect[]; prefix: string; suffix: string; pageText: string } | null {
  const full = container.textContent || '';
  const cleanQuote = quote.trim();
  if (!cleanQuote || !full) return null;

  let idx = full.indexOf(cleanQuote);
  let matchLen = cleanQuote.length;
  if (idx < 0) {
    const normChars: string[] = [];
    const indexMap: number[] = [];
    for (let i = 0; i < full.length; i += 1) {
      const ch = full[i];
      if (/\s/.test(ch)) {
        if (normChars[normChars.length - 1] !== ' ') {
          normChars.push(' ');
          indexMap.push(i);
        }
      } else {
        normChars.push(ch);
        indexMap.push(i);
      }
    }
    const normTarget = cleanQuote.replace(/\s+/g, ' ');
    const nIdx = normChars.join('').indexOf(normTarget);
    if (nIdx >= 0) {
      idx = indexMap[nIdx];
      const lastIdx = indexMap[Math.min(indexMap.length - 1, nIdx + normTarget.length - 1)];
      matchLen = lastIdx + 1 - idx;
    }
  }
  if (idx < 0) return null;

  const endOffset = idx + matchLen;
  const range = rangeFromOffsets(container, idx, endOffset);
  if (!range) return null;
  const prefix = full.slice(Math.max(0, idx - 80), idx);
  const suffix = full.slice(endOffset, endOffset + 80);
  return {
    startOffset: idx,
    endOffset,
    rects: toRelativeRects(range, container),
    prefix,
    suffix,
    pageText: full,
  };
}

export function computeOffsetsFromText(pageText: string, quote: string) {
  const idx = pageText.indexOf(quote);
  if (idx < 0 || !pageText) {
    return { startOffset: null, endOffset: null, prefix: '', suffix: '' };
  }
  return {
    startOffset: idx,
    endOffset: idx + quote.length,
    prefix: pageText.slice(Math.max(0, idx - 80), idx),
    suffix: pageText.slice(idx + quote.length, idx + quote.length + 80),
  };
}

export function anchorLocator(anchor?: AnchorRecord | null): string {
  if (!anchor) return '无锚点';
  if (anchor.pageLabel) return formatPageLabel(anchor.pageLabel);
  if (anchor.pdfPage !== null && anchor.pdfPage !== undefined) return `PDF 第 ${anchor.pdfPage} 页`;
  if (anchor.kind === 'region') return '图版选区';
  return '全文锚点';
}

export const REVIEW_STATE_LABELS: Record<string, string> = {
  accepted: '已核',
  unreviewed: '待核',
  modified: '已修订',
  rejected: '存疑/弃用',
};

export const RELATION_TYPE_LABELS: Record<string, string> = {
  cites: '引用',
  derives_from: '取材',
  common_source: '共同来源',
};

export function parseTagsInput(text: string): string[] {
  return Array.from(new Set(text.split(/[,，、\s]+/).map((t) => t.trim()).filter(Boolean)));
}

export function formatBytes(size: number): string {
  if (!size) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
