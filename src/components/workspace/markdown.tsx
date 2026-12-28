import { Fragment, useMemo, type ReactNode } from 'react';
import type { PreviewFootnote } from './types';

const INLINE_RE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[\^([^\]]+)\])/g;

export function scrollToAnchorId(id: string) {
  const el = document.getElementById(id);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('ws-flash');
    window.setTimeout(() => el.classList.remove('ws-flash'), 1600);
  }
}

function renderInline(text: string, prefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  INLINE_RE.lastIndex = 0;
  let k = 0;
  while ((m = INLINE_RE.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const token = m[0];
    if (token.startsWith('`')) {
      out.push(<code key={`${prefix}-${k++}`}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**')) {
      out.push(<strong key={`${prefix}-${k++}`}>{token.slice(2, -2)}</strong>);
    } else {
      const label = m[4] ?? token.slice(2, -1);
      out.push(
        <sup key={`${prefix}-${k++}`} className="ws-fn-ref">
          <a
            href={`#ws-fn-${label}`}
            onClick={(e) => {
              e.preventDefault();
              scrollToAnchorId(`ws-fn-${label}`);
            }}
          >
            [{label}]
          </a>
        </sup>,
      );
    }
    last = m.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function renderBlocks(markdown: string, bodyKey: string): ReactNode[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const nodes: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1].length;
      const content = renderInline(h[2], `${bodyKey}-h${k}`);
      if (level === 1) nodes.push(<h2 key={`${bodyKey}-h${k++}`} className="ws-md-h1">{content}</h2>);
      else if (level === 2) nodes.push(<h3 key={`${bodyKey}-h${k++}`} className="ws-md-h2">{content}</h3>);
      else nodes.push(<h4 key={`${bodyKey}-h${k++}`} className="ws-md-h3">{content}</h4>);
      i++;
      continue;
    }
    if (/^>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      nodes.push(<blockquote key={`${bodyKey}-q${k++}`} className="ws-md-quote">{buf.map((b, idx) => <Fragment key={idx}><p>{renderInline(b, `${bodyKey}-q${k}-${idx}`)}</p></Fragment>)}</blockquote>);
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^[-*]\s+/, ''));
        i++;
      }
      nodes.push(<ul key={`${bodyKey}-ul${k++}`} className="ws-md-ul">{items.map((it, idx) => <li key={idx}>{renderInline(it, `${bodyKey}-li${k}-${idx}`)}</li>)}</ul>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s+|>\s?|[-*]\s+)/.test(lines[i])) {
      para.push(lines[i].trim());
      i++;
    }
    nodes.push(<p key={`${bodyKey}-p${k++}`}>{renderInline(para.join(' '), `${bodyKey}-p${k}`)}</p>);
  }
  return nodes;
}

export function extractFootnoteDefs(markdown: string): { body: string; defs: Array<{ label: string; text: string }> } {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const bodyLines: string[] = [];
  const defs: Array<{ label: string; text: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\[\^([^\]]+)\]:\s?(.*)$/.exec(lines[i]);
    if (m) {
      let text = m[2];
      while (i + 1 < lines.length && /^( {4}|\t)/.test(lines[i + 1])) {
        i++;
        text += ` ${lines[i].trim()}`;
      }
      defs.push({ label: m[1], text });
    } else {
      bodyLines.push(lines[i]);
    }
  }
  return { body: bodyLines.join('\n'), defs };
}

export function ensureFootnoteDefinitions(markdown: string, footnotes: PreviewFootnote[]): string {
  const { defs } = extractFootnoteDefs(markdown);
  const have = new Set(defs.map((d) => d.label));
  const extra = footnotes
    .filter((f) => !have.has(String(f.number)))
    .map((f) => `[^${f.number}]: ${f.text}`)
    .join('\n');
  return extra ? `${markdown.trim()}\n\n${extra}\n` : markdown;
}

export function MarkdownPreview({ markdown, footnotes = [] }: { markdown: string; footnotes?: PreviewFootnote[] }) {
  const { body, defs } = useMemo(() => extractFootnoteDefs(markdown), [markdown]);
  const merged = useMemo(() => {
    const map = new Map<string, { label: string; text: string; sortKey: number }>();
    for (const d of defs) map.set(d.label, { label: d.label, text: d.text, sortKey: Number(d.label) || 0 });
    for (const f of footnotes) {
      const label = String(f.number || f.id);
      if (!map.has(label)) map.set(label, { label, text: f.text, sortKey: f.number });
    }
    return [...map.values()].sort((a, b) => a.sortKey - b.sortKey);
  }, [defs, footnotes]);

  return (
    <div className="ws-md-preview">
      <div className="ws-md-body">{renderBlocks(body, 'body')}</div>
      {merged.length > 0 && (
        <section className="ws-md-footnotes">
          <h4>脚注与参考文献</h4>
          {merged.map((fn) => (
            <div key={fn.label} id={`ws-fn-${fn.label}`} className="ws-md-footnote-item">
              <span className="ws-md-footnote-num">[{fn.label}]</span>
              <div className="ws-md-footnote-text">{renderInline(fn.text, `fn-${fn.label}`)}</div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

export function PlainMarkdown({ markdown }: { markdown: string }) {
  return <div className="ws-md-preview">{renderBlocks(markdown, 'plain')}</div>;
}
