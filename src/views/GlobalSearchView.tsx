import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ArrowRight,
  BookOpen,
  FileSearch,
  FileText,
  Info,
  MessageSquareText,
  Quote,
  Search,
  Target,
} from 'lucide-react';
import { api, formatError } from '../api';
import { formatPageLabel } from '../shared/format';
import type { ClaimRecord, ExcerptCard, SourceRecord, TestimonyRecord } from '../shared/types';
import { EmptyState, Spinner, StatusBadge, Tag } from '../components/common';

export interface GlobalSearchViewProps {
  projectId: string;
  initialQuery?: string;
  onOpenItem: (itemId: string, anchorId?: string) => void;
  onOpenClaim?: (claimId: string) => void;
}

interface PageMatch {
  key: string;
  itemId: string;
  anchorId?: string;
  title: string;
  author?: string;
  snippet: string;
  pageLabel?: string;
  pdfPage?: number | null;
  page?: number | string | null;
}

interface SearchBundle {
  sources: SourceRecord[];
  excerpts: ExcerptCard[];
  testimonies: TestimonyRecord[];
  claims: ClaimRecord[];
  pageMatches: PageMatch[];
}

type SearchTab = 'pages' | 'excerpts' | 'testimonies' | 'claims' | 'sources';

const EMPTY_BUNDLE: SearchBundle = {
  sources: [],
  excerpts: [],
  testimonies: [],
  claims: [],
  pageMatches: [],
};

function listFrom(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object');
  if (value && typeof value === 'object') {
    const nested = (value as { items?: unknown }).items;
    if (Array.isArray(nested)) return listFrom(nested);
  }
  return [];
}

function str(v: unknown): string {
  return v === undefined || v === null ? '' : String(v);
}

function cleanSnippet(s: string): string {
  return s
    .replace(/<\/?(?:mark|span|b|strong|em)[^>]*>/gi, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function aroundMatch(text: string, query: string): string {
  const clean = text.replace(/\s+/g, ' ');
  const idx = clean.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return clean.slice(0, 160);
  const start = Math.max(0, idx - 55);
  const end = Math.min(clean.length, idx + query.length + 85);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

function normalizeBundle(raw: unknown, projectSources: SourceRecord[] = []): SearchBundle {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const sources = listFrom(obj.sources)
    .map((x) => ((x.source && typeof x.source === 'object' ? x.source : x) as unknown as SourceRecord))
    .filter((s) => Boolean(s?.id));

  const sourceMap = new Map<string, SourceRecord>();
  for (const s of [...sources, ...projectSources]) sourceMap.set(s.id, s);

  const excerpts = listFrom(obj.excerpts)
    .map((x) => ((x.excerpt && typeof x.excerpt === 'object' ? x.excerpt : x) as unknown as ExcerptCard))
    .filter((e) => Boolean(e?.id));

  const testimonies = listFrom(obj.testimonies)
    .map((x) => ((x.testimony && typeof x.testimony === 'object' ? x.testimony : x) as unknown as TestimonyRecord))
    .filter((t) => Boolean(t?.id));

  const claims = listFrom(obj.claims)
    .map((x) => ((x.claim && typeof x.claim === 'object' ? x.claim : x) as unknown as ClaimRecord))
    .filter((c) => Boolean(c?.id));

  const pageRows = Array.isArray(obj.pageMatches)
    ? obj.pageMatches
    : Array.isArray(obj.pages)
      ? obj.pages
      : listFrom(obj.pageMatches);

  const pageMatches: PageMatch[] = pageRows
    .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
    .map((row, idx) => {
      const itemId = str(
        row.itemId || row.sourceId || row.materialId || (row.item as { id?: string } | undefined)?.id || (row.source as { itemId?: string; id?: string } | undefined)?.itemId || (row.source as { id?: string } | undefined)?.id,
      );
      const known = sourceMap.get(itemId);
      const title = str(
        row.title || row.sourceTitle || row.bookTitle || (row.source as { title?: string } | undefined)?.title || (row.item as { title?: string } | undefined)?.title || known?.title || '未命名材料',
      );
      const snippet = cleanSnippet(
        str(row.snippet || row.text || row.quote || row.excerpt || row.content || row.highlight || row.matchedText || ''),
      );
      return {
        key: str(row.id || row.anchorId || `${itemId}-${str(row.page ?? row.pdfPage ?? row.pageLabel)}-${idx}`),
        itemId,
        anchorId: str(row.anchorId) || undefined,
        title,
        author: str(row.author || known?.author || '') || undefined,
        snippet,
        pageLabel: str(row.pageLabel) || undefined,
        pdfPage: row.pdfPage !== undefined && row.pdfPage !== null ? Number(row.pdfPage) : null,
        page: (row.page as string | number | null | undefined) ?? null,
      };
    })
    .filter((m) => Boolean(m.snippet) || Boolean(m.itemId));

  return { sources, excerpts, testimonies, claims, pageMatches };
}

function countFor(bundle: SearchBundle, tab: SearchTab): number {
  if (tab === 'pages') return bundle.pageMatches.length;
  if (tab === 'excerpts') return bundle.excerpts.length;
  if (tab === 'testimonies') return bundle.testimonies.length;
  if (tab === 'claims') return bundle.claims.length;
  return bundle.sources.length;
}

function Highlight({ text, query }: { text: string; query: string }): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let regex: RegExp;
  try {
    regex = new RegExp(`(${escaped})`, 'gi');
  } catch {
    return text;
  }
  const parts = text.split(regex);
  return parts.map((part, i) =>
    part.toLowerCase() === q.toLowerCase() ? <mark key={i}>{part}</mark> : <span key={i}>{part}</span>,
  );
}

function pageLocator(m: PageMatch): string {
  if (m.pageLabel) return formatPageLabel(m.pageLabel);
  if (m.pdfPage !== null && m.pdfPage !== undefined) return `PDF 第 ${m.pdfPage} 页`;
  if (m.page !== null && m.page !== undefined && m.page !== '') return `页码 ${m.page}`;
  return '定位页';
}

export default function GlobalSearchView({
  projectId,
  initialQuery = '',
  onOpenItem,
  onOpenClaim,
}: GlobalSearchViewProps) {
  const [input, setInput] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery.trim());
  const [nonce, setNonce] = useState(0);
  const [bundle, setBundle] = useState<SearchBundle>(EMPTY_BUNDLE);
  const [activeTab, setActiveTab] = useState<SearchTab>('pages');
  const [loading, setLoading] = useState(false);
  const [degraded, setDegraded] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    const q = initialQuery.trim();
    setInput(initialQuery);
    setQuery(q);
    if (!q) {
      setBundle(EMPTY_BUNDLE);
      setDegraded(false);
      setErrorMsg('');
    }
  }, [initialQuery, projectId]);

  useEffect(() => {
    if (!query) {
      setBundle(EMPTY_BUNDLE);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setDegraded(false);
    setErrorMsg('');

    const apply = (next: SearchBundle) => {
      if (cancelled) return;
      setBundle(next);
      setActiveTab((prev) => {
        if (countFor(next, prev) > 0) return prev;
        const order: SearchTab[] = ['pages', 'excerpts', 'testimonies', 'claims', 'sources'];
        return order.find((t) => countFor(next, t) > 0) || prev;
      });
    };

    const run = async () => {
      try {
        const res = await api.get<Record<string, unknown>>(
          `/api/projects/${projectId}/search${api.qs({ q: query, limit: 50 })}`,
        );
        if (cancelled) return;
        if (!res || typeof res !== 'object' || Array.isArray(res)) throw new Error('检索接口返回格式异常');
        apply(normalizeBundle(res));
      } catch (primaryErr) {
        if (cancelled) return;
        setDegraded(true);
        const qLower = query.toLowerCase();
        const settled = await Promise.allSettled([
          api.get<SourceRecord[]>(`/api/projects/${projectId}/sources${api.qs({ query })}`),
          api.get<{ items?: ExcerptCard[] }>(`/api/projects/${projectId}/excerpts${api.qs({ query, limit: 50 })}`),
          api.get<TestimonyRecord[]>(`/api/projects/${projectId}/testimonies${api.qs({ query })}`),
          api.get<ClaimRecord[]>(`/api/projects/${projectId}/claims`),
        ]);
        if (cancelled) return;
        const [srcRes, excRes, tesRes, clmRes] = settled;
        const sources = srcRes.status === 'fulfilled' && Array.isArray(srcRes.value) ? srcRes.value : [];
        const excerpts =
          excRes.status === 'fulfilled' && Array.isArray(excRes.value?.items) ? excRes.value.items : [];
        const testimonies = tesRes.status === 'fulfilled' && Array.isArray(tesRes.value) ? tesRes.value : [];
        const claims =
          clmRes.status === 'fulfilled' && Array.isArray(clmRes.value)
            ? clmRes.value.filter(
                (c) =>
                  c.statement?.toLowerCase().includes(qLower) || c.scopeNote?.toLowerCase().includes(qLower),
              )
            : [];
        const pageMatches: PageMatch[] = sources
          .filter((s) => s.textContent && s.textContent.toLowerCase().includes(qLower))
          .map((s) => ({
            key: `fallback-${s.id}`,
            itemId: s.id,
            title: s.title,
            author: s.author,
            snippet: aroundMatch(s.textContent || '', query),
          }));

        const allFailed = settled.every((r) => r.status === 'rejected');
        if (allFailed) {
          setErrorMsg(formatError(primaryErr));
        }
        apply({ sources, excerpts, testimonies, claims, pageMatches });
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [projectId, query, nonce]);

  const totalHits = useMemo(
    () =>
      bundle.pageMatches.length +
      bundle.excerpts.length +
      bundle.testimonies.length +
      bundle.claims.length +
      bundle.sources.length,
    [bundle],
  );

  const submit = () => {
    const q = input.trim();
    if (!q) return;
    if (q === query) setNonce((n) => n + 1);
    else setQuery(q);
  };

  const tabs: Array<{ key: SearchTab; label: string }> = [
    { key: 'pages', label: '原文页命中' },
    { key: 'excerpts', label: '摘录' },
    { key: 'testimonies', label: '证词' },
    { key: 'claims', label: '论点' },
    { key: 'sources', label: '材料' },
  ];

  const showEmpty = !loading && query && totalHits === 0;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>
            <FileSearch size={24} color="#a33f30" /> 全局检索
          </h1>
          <div className="page-header-sub">
            跨原文页、摘录、证词、论点与材料目录查找线索；点击命中即可回到对应材料或原文锚点。
          </div>
        </div>
      </div>

      <div className="search-hero-box">
        <form
          className="search-big-row"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <input
            className="input search-big-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="输入人名、地名、制度名、年号或一句原文……"
            autoFocus={!initialQuery}
          />
          <button type="submit" className="btn btn-primary" style={{ minHeight: 44, padding: '8px 22px' }} disabled={loading}>
            {loading ? <Spinner size={16} /> : <Search size={16} />} 检索
          </button>
        </form>
        <div className="small muted" style={{ marginTop: 10 }}>
          {query ? (
            <>
              当前检索：<strong style={{ color: 'var(--ink)' }}>{query}</strong>
              {!loading && <> · 共 {totalHits} 处命中</>}
            </>
          ) : (
            '输入关键词后回车检索。提示：古汉语检索可尝试单字词、异体通假写法或地名简称。'
          )}
        </div>
      </div>

      {degraded && !errorMsg && (
        <div className="notice-banner">
          <Info size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>统一全文检索接口暂不可用，已自动降级为材料、摘录、证词与论点的分库并行检索。</span>
        </div>
      )}

      {errorMsg && (
        <EmptyState
          icon={<FileSearch size={34} />}
          title="检索暂时失败"
          description={errorMsg}
          action={
            <button type="button" className="btn" onClick={() => setNonce((n) => n + 1)}>
              重试检索
            </button>
          }
        />
      )}

      {!errorMsg && query && (
        <div className="tabs">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              className={`tab ${activeTab === t.key ? 'active' : ''}`}
              onClick={() => setActiveTab(t.key)}
            >
              {t.label}
              <span className="search-tab-count">{countFor(bundle, t.key)}</span>
            </button>
          ))}
        </div>
      )}

      {!query && !loading && (
        <EmptyState
          icon={<Search size={38} />}
          title="从一个词开始搜寻证据"
          description="搜索不仅查找摘录，还会穿透未摘录的原文页面，并同时匹配论点与证词命题。"
        />
      )}

      {loading && (
        <div className="empty-state">
          <Spinner size={24} />
          <div className="empty-state-desc">正在翻检各库记载……</div>
        </div>
      )}

      {showEmpty && (
        <EmptyState
          icon={<Search size={36} />}
          title={`没有找到与“${query}”相关的结果`}
          description="尝试缩短检索词、去掉虚词，或改用繁简异体字与古代地名别称。"
        />
      )}

      {!loading && !errorMsg && query && totalHits > 0 && (
        <>
          {activeTab === 'pages' && (
            bundle.pageMatches.length ? (
              <div className="search-results-list">
                {bundle.pageMatches.map((m) => (
                  <div
                    key={m.key}
                    className="card search-result-card"
                    onClick={() => m.itemId && onOpenItem(m.itemId, m.anchorId || (m.pdfPage || m.page ? `page:${Number(m.pdfPage || m.page)}` : undefined))}
                    role={m.itemId ? 'button' : undefined}
                    tabIndex={m.itemId ? 0 : undefined}
                    onKeyDown={(e) => {
                      if (m.itemId && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        onOpenItem(m.itemId, m.anchorId || (m.pdfPage || m.page ? `page:${Number(m.pdfPage || m.page)}` : undefined));
                      }
                    }}
                  >
                    <div className="row-gap" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <div>
                        <div className="search-result-title">
                          <BookOpen size={15} color="var(--accent)" style={{ verticalAlign: '-2px', marginRight: 6 }} />
                          <Highlight text={m.title} query={query} />
                        </div>
                        {m.author && <div className="small muted">{m.author}</div>}
                      </div>
                      <div className="row-gap" style={{ alignItems: 'center' }}>
                        <span className="badge badge-red">{pageLocator(m)}</span>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (m.itemId) onOpenItem(m.itemId, m.anchorId || (m.pdfPage || m.page ? `page:${Number(m.pdfPage || m.page)}` : undefined));
                          }}
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          打开原页
                        </button>
                      </div>
                    </div>
                    {m.snippet && (
                      <div className="search-snippet">
                        …<Highlight text={m.snippet} query={query} />…
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState title="当前标签下没有原文页命中" description="可以切换到上方“摘录”或“材料”标签查看其他类型的命中。" />
            )
          )}

          {activeTab === 'excerpts' &&
            (bundle.excerpts.length ? (
              <div className="search-results-list">
                {bundle.excerpts.map((ex) => (
                  <div
                    key={ex.id}
                    className="card search-result-card"
                    onClick={() => onOpenItem(ex.itemId, ex.anchorId)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') onOpenItem(ex.itemId, ex.anchorId);
                    }}
                  >
                    <div className="row-gap" style={{ justifyContent: 'space-between' }}>
                      <div className="row-gap">
                        <span className="badge badge-blue">{ex.source?.title || '摘录'}</span>
                        {ex.source?.locatorLabel && <span className="small muted">{ex.source.locatorLabel}</span>}
                      </div>
                      <StatusBadge state={ex.reviewState} />
                    </div>
                    <div className="quote-text" style={{ marginTop: 8 }}>
                      “<Highlight text={ex.quoteText} query={query} />”
                    </div>
                    {ex.note && (
                      <div className="small muted" style={{ marginTop: 6 }}>
                        笔记：<Highlight text={ex.note} query={query} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState title="当前标签下没有摘录命中" />
            ))}

          {activeTab === 'testimonies' &&
            (bundle.testimonies.length ? (
              <div className="search-results-list">
                {bundle.testimonies.map((t) => (
                  <div key={t.id} className="card">
                    <div className="row-gap" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                      <div className="chip-row">
                        {t.speechAct && <Tag>{t.speechAct}</Tag>}
                        {t.modality && <Tag tone="blue">{t.modality}</Tag>}
                        {t.timeRaw && <Tag tone="amber">{t.timeRaw}</Tag>}
                        {t.placeRaw && <Tag tone="green">{t.placeRaw}</Tag>}
                      </div>
                      <StatusBadge state={t.reviewState} />
                    </div>
                    <div className="testimony-proposition" style={{ fontSize: 16, marginBottom: 8 }}>
                      <Highlight text={t.proposition} query={query} />
                    </div>
                    {t.excerpts?.slice(0, 2).map((ex) => (
                      <button
                        key={ex.id}
                        type="button"
                        className="testimony-excerpt-link"
                        style={{ marginTop: 6, width: '100%' }}
                        onClick={() => onOpenItem(ex.itemId, ex.anchorId)}
                      >
                        <span className="quote-text" style={{ fontSize: 14 }}>
                          <Highlight text={ex.quoteText} query={query} />
                        </span>
                        <ArrowRight size={14} className="muted" style={{ flexShrink: 0, marginTop: 6 }} />
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState title="当前标签下没有证词命中" />
            ))}

          {activeTab === 'claims' &&
            (bundle.claims.length ? (
              <div className="search-results-list">
                {bundle.claims.map((c) => (
                  <div
                    key={c.id}
                    className={`card ${onOpenClaim ? 'search-result-card' : ''}`}
                    onClick={() => onOpenClaim?.(c.id)}
                    role={onOpenClaim ? 'button' : undefined}
                    tabIndex={onOpenClaim ? 0 : undefined}
                    onKeyDown={(e) => {
                      if (onOpenClaim && e.key === 'Enter') onOpenClaim(c.id);
                    }}
                  >
                    <div className="row-gap" style={{ justifyContent: 'space-between' }}>
                      <span className="badge badge-muted">
                        <Target size={12} /> 论点
                      </span>
                      {c.counts && (
                        <span className="small muted">
                          支持 {c.counts.support} · 反对 {c.counts.contradict} · 限定 {c.counts.qualify}
                        </span>
                      )}
                    </div>
                    <div className="quote-text" style={{ fontSize: 16, fontWeight: 600, marginTop: 8 }}>
                      <Highlight text={c.statement} query={query} />
                    </div>
                    {c.scopeNote && (
                      <div className="small muted" style={{ marginTop: 5 }}>
                        范围：<Highlight text={c.scopeNote} query={query} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState title="当前标签下没有论点命中" />
            ))}

          {activeTab === 'sources' &&
            (bundle.sources.length ? (
              <div className="search-results-list">
                {bundle.sources.map((s) => (
                  <div
                    key={s.id}
                    className="card search-result-card"
                    onClick={() => onOpenItem(s.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') onOpenItem(s.id);
                    }}
                  >
                    <div className="row-gap" style={{ justifyContent: 'space-between' }}>
                      <div className="search-result-title" style={{ marginBottom: 0 }}>
                        <FileText size={15} color="var(--indigo)" style={{ verticalAlign: '-2px', marginRight: 6 }} />
                        <Highlight text={s.title} query={query} />
                      </div>
                      <span className="badge badge-blue">{s.genre || '材料'}</span>
                    </div>
                    <div className="small muted" style={{ marginTop: 5 }}>
                      {s.author || '作者未详'} · {[s.editionTitle, s.publisher, s.publishYear].filter(Boolean).join(' · ') || '版本待补'}
                    </div>
                    <div className="small" style={{ marginTop: 7, color: 'var(--indigo)', display: 'flex', alignItems: 'center', gap: 5 }}>
                      <MessageSquareText size={12} /> 摘录 {s.excerptCount ?? 0} 条 · 点击打开精读 <Quote size={11} />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState title="当前标签下没有材料命中" />
            ))}
        </>
      )}
    </div>
  );
}
