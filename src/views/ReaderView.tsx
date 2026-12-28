import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  AlertTriangle,
  ArrowLeft,
  BookmarkPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Crop,
  Download,
  FileText,
  Highlighter,
  Image as ImageIcon,
  Layers,
  Link2,
  Loader2,
  Minus,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Quote,
  X,
} from 'lucide-react';
import { api, formatError } from '../api';
import type {
  AnchorInput,
  AnchorRecord,
  EffectiveContributions,
  ExcerptCard,
  SourceRecord,
} from '../shared/types';
import { PdfPageView, type PageHighlightItem } from '../components/reader/PdfPageView';
import { ExcerptModal, type ExcerptFormPayload } from '../components/reader/ExcerptModal';
import { ExcerptsPanel } from '../components/reader/ExcerptsPanel';
import { CriticismPanel } from '../components/reader/CriticismPanel';
import { RelationsPanel } from '../components/reader/RelationsPanel';
import { PluginsPanel } from '../components/reader/PluginsPanel';
import { StageErrorBoundary } from '../components/reader/ui';
import {
  anchorLocator,
  captureTextSelection,
  computeOffsetsFromText,
  findQuoteInContainer,
  type CapturedTextSelection,
  type NormRect,
} from '../components/reader/readerUtils';
import '../reader.css';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';

export interface ReaderViewProps {
  projectId: string;
  itemId: string;
  focusAnchorId?: string | null;
  onBack: () => void;
  onOpenItem: (itemId: string, anchorId?: string) => void;
  onExcerptCreated?: (excerpt: ExcerptCard) => void;
  refreshToken?: number;
}

type ViewMode = 'text' | 'region';
type InspectorTab = 'excerpts' | 'criticism' | 'relations' | 'plugins';

interface RegionDraft {
  pdfPage: number | null;
  bbox: NormRect;
  snapshotBase64: string;
}

interface ExcerptModalState {
  kind: 'text' | 'region';
  captured: CapturedTextSelection | null;
  regionDraft?: RegionDraft | null;
}

interface ActiveHighlightState {
  anchorId: string;
  quote: string;
  pageKey: string;
  rects: NormRect[];
}

interface FocusContextState {
  contextBefore: string;
  quote: string;
  contextAfter: string;
  locator: string;
}

export default function ReaderView({
  projectId,
  itemId,
  focusAnchorId,
  onBack,
  onOpenItem,
  onExcerptCreated,
  refreshToken,
}: ReaderViewProps) {
  const [source, setSource] = useState<SourceRecord | null>(null);
  const [sourceError, setSourceError] = useState('');
  const [loadingSource, setLoadingSource] = useState(true);

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pdfPageCount, setPdfPageCount] = useState(1);
  const [pdfError, setPdfError] = useState('');
  const [pdfRetryNonce, setPdfRetryNonce] = useState(0);

  const [plainText, setPlainText] = useState('');
  const [plainLoading, setPlainLoading] = useState(false);
  const [plainError, setPlainError] = useState('');

  const [pageNumber, setPageNumber] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [zoom, setZoom] = useState(1);
  const [mode, setMode] = useState<ViewMode>('text');
  const [regionToolActive, setRegionToolActive] = useState(false);
  const [regionRect, setRegionRect] = useState<NormRect | null>(null);
  const [imgNaturalWidth, setImgNaturalWidth] = useState(0);

  const [excerpts, setExcerpts] = useState<ExcerptCard[]>([]);
  const [excerptsLoading, setExcerptsLoading] = useState(false);
  const [excerptsLoadedOnce, setExcerptsLoadedOnce] = useState(false);

  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('excerpts');
  const [contributions, setContributions] = useState<EffectiveContributions | null>(null);

  const [activeExcerptId, setActiveExcerptId] = useState<string | null>(null);
  const [activeHighlight, setActiveHighlight] = useState<ActiveHighlightState | null>(null);
  const [focusContext, setFocusContext] = useState<FocusContextState | null>(null);
  const [contextExpanded, setContextExpanded] = useState(false);
  const [renderedVersion, setRenderedVersion] = useState(0);
  const [liveSelectionText, setLiveSelectionText] = useState('');

  const [excerptModal, setExcerptModal] = useState<ExcerptModalState | null>(null);
  const [savingExcerpt, setSavingExcerpt] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const pageBoxRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const plainPreRef = useRef<HTMLPreElement | null>(null);
  const stageScrollRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; dragging: boolean } | null>(null);

  const pageTextsRef = useRef<Map<number, string>>(new Map());
  const dirtyPagesRef = useRef<Map<number, string>>(new Map());
  const pageSyncTimerRef = useRef<number | null>(null);
  const totalPagesRef = useRef(1);
  const lastCaptureRef = useRef<{ capture: CapturedTextSelection; page: number; at: number; mode: ViewMode } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const shouldScrollRef = useRef(false);
  const handledFocusKeyRef = useRef('');
  const savingQuickRef = useRef(false);
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (pageSyncTimerRef.current) window.clearTimeout(pageSyncTimerRef.current);
    };
  }, []);

  const isPdf = useMemo(() => {
    if (!source) return false;
    return Boolean(source.readingPdfUrl) || source.mimeType === 'application/pdf' || /\.pdf($|\?)/i.test(source.fileName || source.relativePath || source.fileUrl);
  }, [source]);

  const isImage = useMemo(() => {
    if (!source) return false;
    return (source.mimeType || '').startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|tiff?)($|\?)/i.test(source.fileName || source.relativePath || '');
  }, [source]);

  const totalPages = isPdf ? Math.max(1, pdfPageCount || source?.pageCount || 1) : 1;
  totalPagesRef.current = totalPages;

  const currentPageKey = isPdf ? `pdf-${pageNumber}` : 'plain-1';
  const currentPageKeyRef = useRef(currentPageKey);
  currentPageKeyRef.current = currentPageKey;

  useEffect(() => {
    setPageInput(String(pageNumber));
  }, [pageNumber]);

  const pageCountReady = isPdf ? Boolean(pdfDoc) : Boolean(source);
  useEffect(() => {
    if (pageCountReady && pageNumber > totalPages) setPageNumber(totalPages);
  }, [pageNumber, totalPages, pageCountReady]);

  // Load material metadata and excerpts on item switch / external refresh.
  useEffect(() => {
    let cancelled = false;
    setLoadingSource(true);
    setSourceError('');
    setSource(null);
    setPdfDoc(null);
    setPdfError('');
    setPlainText('');
    setPlainError('');
    setExcerpts([]);
    setExcerptsLoadedOnce(false);
    setActiveExcerptId(null);
    setActiveHighlight(null);
    setFocusContext(null);
    setRegionRect(null);
    setRegionToolActive(false);
    setPageNumber(1);
    setLiveSelectionText('');
    handledFocusKeyRef.current = '';
    pageTextsRef.current.clear();
    dirtyPagesRef.current.clear();
    lastCaptureRef.current = null;

    api.get<SourceRecord>(`/api/projects/${projectId}/sources/${itemId}`)
      .then((res) => {
        if (cancelled) return;
        setSource(res);
        const nextMode: ViewMode = res.mimeType === 'application/pdf' || /\.pdf$/i.test(res.fileName || '')
          ? 'text'
          : (res.mimeType || '').startsWith('image/') ? 'region' : 'text';
        setMode(nextMode);
        setZoom(1);
      })
      .catch((err) => {
        if (!cancelled) setSourceError(formatError(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingSource(false);
      });

    api.get<EffectiveContributions>(`/api/plugins/contributions?projectId=${encodeURIComponent(projectId)}`)
      .then((res) => { if (!cancelled) setContributions(res); })
      .catch(() => { if (!cancelled) setContributions(null); });

    return () => { cancelled = true; };
    // refreshToken must not tear down the open PDF or reset reading position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, itemId, reloadNonce]);

  const firstTokenEffectRef = useRef(true);
  useEffect(() => {
    if (firstTokenEffectRef.current) {
      firstTokenEffectRef.current = false;
      return;
    }
    let cancelled = false;
    api.get<SourceRecord>(`/api/projects/${projectId}/sources/${itemId}`)
      .then((res) => {
        if (!cancelled) setSource((prev) => (prev && prev.id === res.id ? res : prev));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [projectId, itemId, refreshToken]);

  const loadExcerpts = useCallback(async () => {
    setExcerptsLoading(true);
    try {
      const res = await api.get<{ items: ExcerptCard[]; total: number }>(
        `/api/projects/${projectId}/excerpts?itemId=${encodeURIComponent(itemId)}&limit=500`,
      );
      setExcerpts(res.items || []);
      setExcerptsLoadedOnce(true);
    } catch (err) {
      showToast(`加载摘录失败：${formatError(err)}`);
    } finally {
      setExcerptsLoading(false);
    }
  }, [projectId, itemId, showToast]);

  useEffect(() => {
    void loadExcerpts();
  }, [loadExcerpts, refreshToken]);

  // PDF document lifecycle.
  useEffect(() => {
    if (!isPdf || !(source?.readingPdfUrl || source?.fileUrl)) {
      setPdfDoc(null);
      return;
    }
    let cancelled = false;
    const task = pdfjsLib.getDocument({
      url: source.readingPdfUrl || source.fileUrl,
      cMapUrl: '/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/',
    });
    task.promise
      .then((doc) => {
        if (cancelled) {
          void task.destroy().catch(() => {});
          return;
        }
        setPdfDoc(doc);
        setPdfPageCount(doc.numPages || 1);
        setPdfError('');
      })
      .catch((err) => {
        if (cancelled) return;
        setPdfError(err instanceof Error ? err.message : String(err));
        setPdfDoc(null);
      });
    return () => {
      cancelled = true;
      task.destroy().catch(() => {});
    };
  }, [isPdf, source?.id, source?.fileUrl, source?.readingPdfUrl, pdfRetryNonce]);

  // Plain text reading uses server-decoded/normalized text so GBK and HTML sources render cleanly.
  useEffect(() => {
    if (!source || isPdf || isImage) {
      setPlainText('');
      return;
    }
    const text = source.textContent ?? '';
    setPlainText(text);
    setPlainError(text ? '' : (source.relativePath ? '这份原件暂未抽取正文（可切换原图框选或下载查看）。' : '该材料目前只有书目信息，还没有正文或原件文件。可返回材料卡点击“补传原件”。'));
    setPlainLoading(false);
    pageTextsRef.current.set(1, text);
  }, [source?.id, source?.textContent, source?.relativePath, isPdf, isImage]);

  const flushPageSync = useCallback(() => {
    const dirty = dirtyPagesRef.current;
    if (!dirty.size) return;
    const entries = [...dirty.entries()].map(([page, text]) => ({ page, text }));
    dirty.clear();
    api.put(`/api/projects/${projectId}/sources/${itemId}/pages`, {
      pages: entries,
      pageCount: totalPagesRef.current,
    }).catch(() => {
      entries.forEach((e) => {
        if (!dirty.has(e.page)) dirty.set(e.page, e.text);
      });
    });
  }, [projectId, itemId]);

  function schedulePageSync() {
    if (pageSyncTimerRef.current) window.clearTimeout(pageSyncTimerRef.current);
    pageSyncTimerRef.current = window.setTimeout(flushPageSync, 1600);
  }

  useEffect(() => {
    return () => {
      if (pageSyncTimerRef.current) window.clearTimeout(pageSyncTimerRef.current);
      if (dirtyPagesRef.current.size) flushPageSync();
    };
  }, [flushPageSync]);

  const handleTextExtracted = useCallback((page: number, text: string, _container: HTMLElement | null) => {
    if (!text) return;
    pageTextsRef.current.set(page, text);
    dirtyPagesRef.current.set(page, text);
    schedulePageSync();
  }, []);

  const handlePageRendered = useCallback((_renderedPage: number) => {
    setRenderedVersion((v) => v + 1);
    if (dirtyPagesRef.current.size && !pageSyncTimerRef.current) schedulePageSync();
  }, []);

  const getActiveTextContainer = useCallback((): HTMLElement | null => {
    if (isPdf) {
      return pageBoxRef.current?.querySelector('.textLayer') || null;
    }
    return plainPreRef.current;
  }, [isPdf]);

  const captureCurrentSelection = useCallback((allowRecentFallback = false): { capture: CapturedTextSelection; page: number } | null => {
    const container = getActiveTextContainer();
    if (container) {
      const cap = captureTextSelection(container);
      if (cap) return { capture: cap, page: isPdf ? pageNumber : 1 };
    }
    if (allowRecentFallback) {
      const last = lastCaptureRef.current;
      if (last && Date.now() - last.at < 30000 && last.page === (isPdf ? pageNumber : 1) && last.mode === 'text') {
        return { capture: last.capture, page: last.page };
      }
    }
    return null;
  }, [getActiveTextContainer, isPdf, pageNumber]);

  const refreshLiveSelection = useCallback(() => {
    const container = getActiveTextContainer();
    if (container) {
      const cap = captureTextSelection(container);
      if (cap) {
        setLiveSelectionText(cap.quote);
        lastCaptureRef.current = { capture: cap, page: isPdf ? pageNumber : 1, at: Date.now(), mode: 'text' };
        return;
      }
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) setLiveSelectionText('');
  }, [getActiveTextContainer, isPdf, pageNumber]);

  useEffect(() => {
    let raf = 0;
    const onSelectionChange = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => refreshLiveSelection());
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [refreshLiveSelection]);

  // Build a PNG snapshot of normalized bbox from PDF canvas or source image.
  const buildRegionSnapshot = useCallback((bbox: NormRect): string => {
    const sourceCanvas = pageBoxRef.current?.querySelector('canvas') as HTMLCanvasElement | null;
    const img = imgRef.current;
    const srcEl: HTMLCanvasElement | HTMLImageElement | null = isPdf ? sourceCanvas : img;
    if (!srcEl) throw new Error('未找到可裁剪的原图');
    const srcW = srcEl instanceof HTMLImageElement ? (srcEl.naturalWidth || srcEl.width) : srcEl.width;
    const srcH = srcEl instanceof HTMLImageElement ? (srcEl.naturalHeight || srcEl.height) : srcEl.height;
    const sx = bbox.x * srcW;
    const sy = bbox.y * srcH;
    const sw = bbox.width * srcW;
    const sh = bbox.height * srcH;
    const scale = Math.min(1, 1200 / Math.max(sw, sh, 1));
    const tw = Math.max(1, Math.round(sw * scale));
    const th = Math.max(1, Math.round(sh * scale));
    const off = document.createElement('canvas');
    off.width = tw;
    off.height = th;
    const ctx = off.getContext('2d');
    if (!ctx) throw new Error('无法生成选区快照');
    ctx.drawImage(srcEl, sx, sy, sw, sh, 0, 0, tw, th);
    return off.toDataURL('image/png');
  }, [isPdf]);

  const relPoint = (e: React.PointerEvent<HTMLDivElement>): { x: number; y: number } => {
    const box = overlayRef.current?.getBoundingClientRect();
    if (!box || !box.width || !box.height) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)),
      y: Math.max(0, Math.min(1, (e.clientY - box.top) / box.height)),
    };
  };

  const onOverlayPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!regionToolActive || e.button !== 0) return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    const p = relPoint(e);
    dragRef.current = { startX: p.x, startY: p.y, dragging: true };
    setRegionRect({ x: p.x, y: p.y, width: 0, height: 0 });
  };

  const onOverlayPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag?.dragging) return;
    const p = relPoint(e);
    setRegionRect({
      x: Math.min(drag.startX, p.x),
      y: Math.min(drag.startY, p.y),
      width: Math.abs(p.x - drag.startX),
      height: Math.abs(p.y - drag.startY),
    });
  };

  const onOverlayPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag?.dragging) return;
    dragRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* noop */ }
    const p = relPoint(e);
    const bbox: NormRect = {
      x: Math.min(drag.startX, p.x),
      y: Math.min(drag.startY, p.y),
      width: Math.abs(p.x - drag.startX),
      height: Math.abs(p.y - drag.startY),
    };
    if (bbox.width < 0.004 || bbox.height < 0.004) {
      setRegionRect(null);
      return;
    }
    setRegionRect(bbox);
    try {
      const snapshotBase64 = buildRegionSnapshot(bbox);
      setExcerptModal({
        kind: 'region',
        captured: null,
        regionDraft: { pdfPage: isPdf ? pageNumber : null, bbox, snapshotBase64 },
      });
    } catch (err) {
      showToast(formatError(err));
    }
  };

  const switchToRegionMode = () => {
    setMode('region');
    if (!isPdf && isImage) setRegionToolActive(true);
  };

  // Activate an anchor / excerpt and arrange page jump, highlight & scroll.
  const activateAnchorTarget = useCallback((
    anchor: AnchorRecord | null,
    quote: string,
    excerptId: string | null,
    contextBefore: string,
    contextAfter: string,
    deepLink = false,
  ) => {
    setActiveExcerptId(excerptId);
    shouldScrollRef.current = true;
    if (anchor) {
      if (anchor.kind === 'text' && modeRef.current === 'region') setMode('text');
      if (isPdf && anchor.pdfPage && anchor.pdfPage >= 1 && anchor.pdfPage <= totalPagesRef.current) {
        setPageNumber(anchor.pdfPage);
      }
      setActiveHighlight({
        anchorId: anchor.id,
        quote: anchor.quote || quote,
        pageKey: isPdf && anchor.pdfPage ? `pdf-${anchor.pdfPage}` : currentPageKeyRef.current,
        rects: anchor.rects?.length ? anchor.rects : anchor.bbox ? [anchor.bbox] : [],
      });
      setFocusContext({
        contextBefore: anchor.contextBefore || anchor.prefix,
        quote: anchor.quote || quote,
        contextAfter: anchor.contextAfter || anchor.suffix,
        locator: anchorLocator(anchor),
      });
      if (isPdf && !anchor.pdfPage && (anchor.quote || quote)) {
        api.post<{ found: boolean; page?: number }>(`/api/projects/${projectId}/anchors/resolve`, {
          itemId,
          quote: anchor.quote || quote,
        }).then((res) => {
          if (res?.found && res.page && res.page >= 1 && res.page <= totalPagesRef.current) {
            setPageNumber(res.page);
            setActiveHighlight((prev) => prev && prev.anchorId === anchor.id
              ? { ...prev, pageKey: `pdf-${res.page}` }
              : prev);
            shouldScrollRef.current = true;
          }
        }).catch(() => {});
      }
    } else {
      setActiveHighlight(null);
      setFocusContext({ contextBefore, quote, contextAfter, locator: '' });
    }
    setContextExpanded(deepLink);
  }, [isPdf, projectId, itemId]);

  const handleSelectExcerpt = useCallback((ex: ExcerptCard) => {
    const a = ex.anchor || null;
    activateAnchorTarget(a, ex.quoteText, ex.id, '', '', false);
  }, [activateAnchorTarget]);

  // Resolve focusAnchorId once per material/focus value after initial excerpts load.
  useEffect(() => {
    if (!focusAnchorId || !excerptsLoadedOnce || loadingSource) return;
    const key = `${itemId}:${focusAnchorId}`;
    if (handledFocusKeyRef.current === key) return;
    handledFocusKeyRef.current = key;

    if (focusAnchorId.startsWith('page:')) {
      const targetPage = Number(focusAnchorId.slice(5));
      if (Number.isFinite(targetPage) && targetPage >= 1) {
        setMode('text');
        setPageNumber(Math.max(1, Math.floor(targetPage)));
      }
      return;
    }

    const found = excerpts.find(
      (ex) => ex.id === focusAnchorId || ex.anchorId === focusAnchorId || ex.anchor?.id === focusAnchorId,
    );
    if (found) {
      activateAnchorTarget(found.anchor || null, found.quoteText, found.id, '', '', true);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const single = await api.get<ExcerptCard>(`/api/projects/${projectId}/excerpts/${focusAnchorId}`);
        if (cancelled || !single?.id) throw new Error('not excerpt');
        if (single.itemId === itemId) {
          setExcerpts((prev) => (prev.some((e) => e.id === single.id) ? prev : [...prev, single]));
          activateAnchorTarget(single.anchor || null, single.quoteText, single.id, '', '', true);
        }
      } catch {
        if (cancelled) return;
        try {
          const res = await api.get<{ items: ExcerptCard[] }>(
            `/api/projects/${projectId}/excerpts?itemId=${encodeURIComponent(itemId)}&limit=2000`,
          );
          const deep = (res.items || []).find(
            (ex) => ex.id === focusAnchorId || ex.anchorId === focusAnchorId || ex.anchor?.id === focusAnchorId,
          );
          if (deep && !cancelled) {
            setExcerpts(res.items || []);
            activateAnchorTarget(deep.anchor || null, deep.quoteText, deep.id, '', '', true);
            return;
          }
        } catch { /* noop */ }
        if (!cancelled) showToast('未在当前材料中定位到指定的锚点或摘录');
      }
    })();

    return () => { cancelled = true; };
  }, [focusAnchorId, itemId, excerptsLoadedOnce, loadingSource, excerpts, projectId, activateAnchorTarget, showToast]);

  // Compute fallback highlight rects & scroll focused highlight into view after render.
  useEffect(() => {
    if (!activeHighlight) return;
    if (activeHighlight.pageKey !== currentPageKey) {
      if (isPdf) return;
    }
    if (activeHighlight.rects.length === 0 && activeHighlight.quote) {
      const container = getActiveTextContainer();
      if (container) {
        const found = findQuoteInContainer(container, activeHighlight.quote);
        if (found?.rects.length) {
          setActiveHighlight((prev) => prev && prev.anchorId === activeHighlight.anchorId ? { ...prev, rects: found.rects } : prev);
          return;
        }
      }
    }
    if (!shouldScrollRef.current || activeHighlight.rects.length === 0) return;
    const timer = window.setTimeout(() => {
      const root = stageScrollRef.current;
      const target = root?.querySelector('[data-highlight-id="active"]');
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        shouldScrollRef.current = false;
      }
    }, 140);
    return () => window.clearTimeout(timer);
  }, [activeHighlight, currentPageKey, renderedVersion, isPdf, plainText, mode, getActiveTextContainer]);

  const submitExcerpt = async (body: Record<string, unknown>, afterAnchor?: { pdfPage?: number | null; pageLabel?: string; rects?: NormRect[] }) => {
    const created = await api.post<ExcerptCard>(`/api/projects/${projectId}/excerpts`, {
      itemId,
      origin: 'human',
      ...body,
    });
    await loadExcerpts();
    setActiveExcerptId(created.id);
    if (created.anchor) {
      activateAnchorTarget(created.anchor, created.quoteText, created.id, '', '', false);
    } else if (afterAnchor?.pdfPage) {
      setPageNumber(afterAnchor.pdfPage);
    }
    try { onExcerptCreated?.(created); } catch { /* parent callback safety */ }
    return created;
  };

  // Quick excerpt (Alt+E / toolbar button).
  const handleQuickExcerpt = useCallback(async () => {
    if (savingQuickRef.current) return;
    if (modeRef.current === 'region') {
      showToast('请在原图上开启「框选区域」并拖出矩形，松开后填写转录即可收存');
      return;
    }
    const picked = captureCurrentSelection(true);
    if (!picked || !picked.capture.quote.trim()) {
      showToast('未检测到选中文字：请先选中原文，或切换「原图与框选」框选区域');
      return;
    }
    savingQuickRef.current = true;
    const { capture } = picked;
    const anchor: AnchorInput = {
      kind: 'text',
      pdfPage: isPdf ? picked.page : null,
      quote: capture.quote,
      prefix: capture.prefix,
      suffix: capture.suffix,
      startOffset: capture.startOffset,
      endOffset: capture.endOffset,
      rects: capture.rects,
      contextBefore: capture.prefix.slice(-40),
      contextAfter: capture.suffix.slice(0, 40),
    };
    try {
      await submitExcerpt({ quoteText: capture.quote, anchor });
      try { window.getSelection()?.removeAllRanges(); } catch { /* noop */ }
      setLiveSelectionText('');
      showToast(`已快捷收为摘录（${capture.quote.slice(0, 18)}${capture.quote.length > 18 ? '…' : ''}）`);
    } catch (err) {
      showToast(`收录失败：${formatError(err)}`);
    } finally {
      savingQuickRef.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captureCurrentSelection, isPdf, itemId, projectId, loadExcerpts, showToast, onExcerptCreated]);

  const quickRef = useRef(handleQuickExcerpt);
  quickRef.current = handleQuickExcerpt;
  const modalOpenRef = useRef(Boolean(excerptModal));
  modalOpenRef.current = Boolean(excerptModal);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key.toLowerCase() === 'e' || e.code === 'KeyE')) {
        if (modalOpenRef.current) return;
        if (!e.repeat) {
          e.preventDefault();
          void quickRef.current();
        }
        return;
      }
      if (e.key === 'Escape' && !modalOpenRef.current) {
        if (regionToolActive) setRegionToolActive(false);
        if (regionRect) setRegionRect(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [regionToolActive, regionRect]);

  const openDetailModal = () => {
    const picked = mode === 'text' ? captureCurrentSelection(true) : null;
    if (picked) {
      setExcerptModal({ kind: 'text', captured: picked.capture });
    } else {
      setExcerptModal({ kind: 'text', captured: null });
    }
  };

  const handleModalSubmit = async (payload: ExcerptFormPayload) => {
    if (!excerptModal || savingExcerpt) return;
    setSavingExcerpt(true);
    try {
      const pageLabelPart = payload.pageLabel ? { pageLabel: payload.pageLabel } : {};
      if (excerptModal.kind === 'region' && excerptModal.regionDraft) {
        const rd = excerptModal.regionDraft;
        const anchor: AnchorInput = {
          kind: 'region',
          pdfPage: rd.pdfPage,
          ...pageLabelPart,
          quote: payload.quoteText,
          bbox: rd.bbox,
          rects: [rd.bbox],
          contextBefore: '',
          contextAfter: '',
          snapshotBase64: rd.snapshotBase64,
        };
        await submitExcerpt({
          quoteText: payload.quoteText,
          transcription: payload.transcription || undefined,
          note: payload.note || undefined,
          tags: payload.tags,
          anchor,
        });
      } else {
        const quote = payload.quoteText;
        const cap = excerptModal.captured;
        let pdfPage: number | null = isPdf ? pageNumber : null;
        let prefix = '';
        let suffix = '';
        let startOffset: number | null = null;
        let endOffset: number | null = null;
        let rects: NormRect[] = [];

        if (cap && cap.quote === quote) {
          prefix = cap.prefix;
          suffix = cap.suffix;
          startOffset = cap.startOffset;
          endOffset = cap.endOffset;
          rects = cap.rects;
        } else {
          const container = getActiveTextContainer();
          const localFound = container ? findQuoteInContainer(container, quote) : null;
          if (localFound) {
            prefix = localFound.prefix;
            suffix = localFound.suffix;
            startOffset = localFound.startOffset;
            endOffset = localFound.endOffset;
            rects = localFound.rects;
          } else if (pageTextsRef.current.has(isPdf ? pageNumber : 1)) {
            const offsets = computeOffsetsFromText(pageTextsRef.current.get(isPdf ? pageNumber : 1)!, quote);
            prefix = offsets.prefix;
            suffix = offsets.suffix;
            startOffset = offsets.startOffset;
            endOffset = offsets.endOffset;
          }
          if (!localFound && isPdf) {
            try {
              const resolved = await api.post<{ found: boolean; page?: number }>(`/api/projects/${projectId}/anchors/resolve`, {
                itemId,
                page: pageNumber,
                quote,
              });
              if (resolved?.found && resolved.page) {
                pdfPage = resolved.page;
                const pageText = pageTextsRef.current.get(resolved.page);
                if (pageText) {
                  const off = computeOffsetsFromText(pageText, quote);
                  prefix = off.prefix;
                  suffix = off.suffix;
                  startOffset = off.startOffset;
                  endOffset = off.endOffset;
                }
              }
            } catch { /* keep manual anchor */ }
          }
        }

        const anchor: AnchorInput = {
          kind: 'text',
          pdfPage,
          ...pageLabelPart,
          quote,
          prefix,
          suffix,
          startOffset,
          endOffset,
          rects,
          contextBefore: prefix.slice(-40) || undefined,
          contextAfter: suffix.slice(0, 40) || undefined,
        };
        await submitExcerpt({
          quoteText: quote,
          transcription: payload.transcription || undefined,
          note: payload.note || undefined,
          tags: payload.tags,
          anchor,
        }, { pdfPage });
        if (pdfPage && pdfPage !== pageNumber) setPageNumber(pdfPage);
      }
      try { window.getSelection()?.removeAllRanges(); } catch { /* noop */ }
      setLiveSelectionText('');
      setRegionRect(null);
      setExcerptModal(null);
      showToast('摘录已保存');
    } catch (err) {
      showToast(`保存摘录失败：${formatError(err)}`);
    } finally {
      setSavingExcerpt(false);
    }
  };

  const pageHighlights: PageHighlightItem[] = useMemo(() => {
    const list: PageHighlightItem[] = [];
    const activeId = activeHighlight?.anchorId || '';
    const seenAnchorIds = new Set<string>();
    for (const ex of excerpts) {
      const a = ex.anchor;
      if (!a) continue;
      const onPage = isPdf ? a.pdfPage === pageNumber : (a.pdfPage === null || a.pdfPage === 1);
      const isActive = ex.id === activeExcerptId || a.id === activeHighlight?.anchorId;
      if (!onPage && !isActive) continue;
      let rects = a.rects?.length ? a.rects : a.bbox ? [a.bbox] : [];
      if (!rects.length && isActive && activeHighlight && activeHighlight.pageKey === currentPageKey) {
        rects = activeHighlight.rects;
      }
      if (!rects.length) continue;
      seenAnchorIds.add(a.id);
      list.push({ id: ex.id, rects, active: Boolean(isActive), region: a.kind === 'region' });
    }
    if (activeHighlight && activeHighlight.pageKey === currentPageKey && activeHighlight.rects.length && !seenAnchorIds.has(activeHighlight.anchorId)) {
      list.push({ id: `active-${activeId}`, rects: activeHighlight.rects, active: true });
    }
    return list;
  }, [excerpts, isPdf, pageNumber, activeExcerptId, activeHighlight, currentPageKey]);

  const commitPageInput = () => {
    const n = Number.parseInt(pageInput, 10);
    if (Number.isFinite(n)) setPageNumber(Math.max(1, Math.min(totalPages, n)));
    else setPageInput(String(pageNumber));
  };

  const jumpToPage = (n: number) => {
    const target = Math.max(1, Math.min(totalPages, n));
    setPageNumber(target);
    setActiveHighlight(null);
  };

  const regionBoxStyle = (r: NormRect): React.CSSProperties => ({
    left: `${r.x * 100}%`,
    top: `${r.y * 100}%`,
    width: `${r.width * 100}%`,
    height: `${r.height * 100}%`,
  });

  const renderRegionOverlay = () => {
    if (mode !== 'region' || (!isPdf && !isImage)) return null;
    return (
      <div
        ref={overlayRef}
        className={`rw-region-overlay${regionToolActive ? ' rw-region-tool-on' : ''}`}
        onPointerDown={onOverlayPointerDown}
        onPointerMove={onOverlayPointerMove}
        onPointerUp={onOverlayPointerUp}
        onPointerCancel={() => { dragRef.current = null; setRegionRect(null); }}
      >
        {regionRect && <div className="rw-region-draft-box" style={regionBoxStyle(regionRect)} />}
      </div>
    );
  };

  const plainHighlights = useMemo<PageHighlightItem[]>(() => {
    if (isPdf || isImage) return [];
    const out: PageHighlightItem[] = [];
    for (const ex of excerpts) {
      const a = ex.anchor;
      if (!a) continue;
      const isActive = ex.id === activeExcerptId || a.id === activeHighlight?.anchorId;
      let rects = a.rects?.length ? a.rects : a.bbox ? [a.bbox] : [];
      if (!rects.length && isActive && activeHighlight && activeHighlight.pageKey === currentPageKey) {
        rects = activeHighlight.rects;
      }
      if (!rects.length) continue;
      out.push({ id: ex.id, rects, active: Boolean(isActive) });
    }
    if (activeHighlight && activeHighlight.pageKey === currentPageKey && activeHighlight.rects.length) {
      out.push({ id: 'active-plain', rects: activeHighlight.rects, active: true });
    }
    return out;
  }, [excerpts, isPdf, isImage, activeExcerptId, activeHighlight, currentPageKey]);

  const contextAnchorQuote = focusContext?.quote || '';

  return (
    <div className="rw-root">
      <header className="rw-toolbar">
        <div className="rw-toolbar-left">
          <button type="button" className="rw-btn rw-btn-ghost rw-btn-sm" onClick={onBack} title="返回材料库">
            <ArrowLeft size={15} /> 材料库
          </button>
          <div className="rw-doc-title-wrap">
            {loadingSource ? (
              <div className="rw-doc-title">正在载入材料…</div>
            ) : (
              <>
                <div className="rw-doc-title" title={source?.title}>{source?.title || itemId}</div>
                <div className="rw-doc-sub">
                  {[source?.author, source?.editionTitle || source?.fileName].filter(Boolean).join(' · ')}
                </div>
              </>
            )}
          </div>
        </div>

        <div className="rw-toolbar-center">
          {isPdf && (
            <div className="rw-tool-group" title="PDF 页码">
              <button type="button" className="rw-icon-btn" disabled={pageNumber <= 1} onClick={() => jumpToPage(pageNumber - 1)} title="上一页">
                <ChevronLeft size={16} />
              </button>
              <span className="rw-page-input-label">
                第
                <input
                  className="rw-page-input"
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value.replace(/[^\d]/g, ''))}
                  onBlur={commitPageInput}
                  onKeyDown={(e) => { if (e.key === 'Enter') commitPageInput(); }}
                />
                / {totalPages} 页
              </span>
              <button type="button" className="rw-icon-btn" disabled={pageNumber >= totalPages} onClick={() => jumpToPage(pageNumber + 1)} title="下一页">
                <ChevronRight size={16} />
              </button>
            </div>
          )}

          <div className="rw-tool-group" title="缩放">
            <button type="button" className="rw-icon-btn" onClick={() => setZoom((z) => Math.max(0.4, Math.round((z - 0.15) * 100) / 100))} title="缩小">
              <Minus size={14} />
            </button>
            <button type="button" className="rw-zoom-label" onClick={() => setZoom(1)} title="重置为 100%">
              {Math.round(zoom * 100)}%
            </button>
            <button type="button" className="rw-icon-btn" onClick={() => setZoom((z) => Math.min(3.5, Math.round((z + 0.15) * 100) / 100))} title="放大">
              <Plus size={14} />
            </button>
          </div>

          <div className="rw-tool-group rw-mode-group" role="group" aria-label="阅读模式">
            <button
              type="button"
              className={`rw-mode-btn${mode === 'text' ? ' rw-active' : ''}`}
              disabled={isImage}
              onClick={() => { setMode('text'); setRegionToolActive(false); }}
              title={isImage ? '图片材料请使用原图与框选' : '文字层模式'}
            >
              <FileText size={14} /> 文字层
            </button>
            {(isPdf || isImage) && (
              <button
                type="button"
                className={`rw-mode-btn${mode === 'region' ? ' rw-active' : ''}`}
                onClick={switchToRegionMode}
                title="原图与框选模式"
              >
                <ImageIcon size={14} /> 原图与框选
              </button>
            )}
          </div>

          {mode === 'region' && (isPdf || isImage) && (
            <button
              type="button"
              className={`rw-btn rw-btn-sm${regionToolActive ? ' rw-btn-primary' : ''}`}
              onClick={() => { setRegionToolActive((v) => !v); setRegionRect(null); }}
              title="开启后在原图上拖拽框选区域（Esc 退出框选）"
            >
              <Crop size={14} /> {regionToolActive ? '框选中（点击退出）' : '框选区域'}
            </button>
          )}
        </div>

        <div className="rw-toolbar-right">
          {source?.readingPdfUrl && (
            <span
              className="rw-selection-pill"
              title={String(source.meta?.readingCopyNote || '当前显示由原件本地转换的分页 PDF 阅读版；原始文件未改动，下载按钮仍下载原件。')}
            >
              派生阅读版 · 页码以阅读版为准
            </span>
          )}
          {mode === 'text' && liveSelectionText.trim() && (
            <span className="rw-selection-pill" title={liveSelectionText}>
              已选 {liveSelectionText.trim().length} 字：{liveSelectionText.trim().slice(0, 12)}{liveSelectionText.trim().length > 12 ? '…' : ''}
            </span>
          )}
          <button
            type="button"
            className="rw-btn rw-btn-primary rw-btn-sm"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void handleQuickExcerpt()}
            title="快捷键 Alt+E：将当前选中文字直接收为摘录"
          >
            <BookmarkPlus size={14} /> 收为摘录 <span className="rw-kbd">Alt+E</span>
          </button>
          <button
            type="button"
            className="rw-btn rw-btn-sm"
            onMouseDown={(e) => e.preventDefault()}
            onClick={openDetailModal}
            title="填写引文、转录、页叶标签、备注与标签"
          >
            <Quote size={14} /> 详细摘录
          </button>
          {source?.fileUrl && (
            <a className="rw-icon-btn" href={source.fileUrl} download title="下载原文件">
              <Download size={16} />
            </a>
          )}
          <button
            type="button"
            className="rw-icon-btn"
            onClick={() => setInspectorOpen((v) => !v)}
            title={inspectorOpen ? '收起检查器' : '展开检查器'}
          >
            {inspectorOpen ? <PanelRightClose size={18} /> : <PanelRightOpen size={18} />}
          </button>
        </div>
      </header>

      {focusContext && (
        <div className="rw-context-bar">
          <div className="rw-context-bar-main">
            <Highlighter size={14} className="rw-accent-icon" />
            <span className="rw-context-locator">{focusContext.locator || '当前定位'}</span>
            <span className="rw-context-preview">{contextAnchorQuote}</span>
            <button type="button" className="rw-link-btn" onClick={() => setContextExpanded((v) => !v)}>
              查看前后文
            </button>
            <button
              type="button"
              className="rw-icon-btn rw-icon-xs"
              onClick={() => { setFocusContext(null); setActiveHighlight(null); setActiveExcerptId(null); }}
              title="清除高亮定位"
            >
              <X size={14} />
            </button>
          </div>
          {contextExpanded && (
            <div className="rw-context-full">
              <span className="rw-context-before">{focusContext.contextBefore}</span>
              <mark className="rw-context-quote">{focusContext.quote}</mark>
              <span className="rw-context-after">{focusContext.contextAfter}</span>
            </div>
          )}
        </div>
      )}

      <div className="rw-body">
        <div className="rw-stage" ref={stageScrollRef}>
          {sourceError && (
            <div className="rw-stage-error">
              <AlertTriangle size={28} />
              <h3>材料加载失败</h3>
              <p>{sourceError}</p>
              <button type="button" className="rw-btn" onClick={() => setReloadNonce((n) => n + 1)}>重新加载材料</button>
            </div>
          )}

          {!sourceError && loadingSource && (
            <div className="rw-stage-loading"><Loader2 size={22} className="rw-spin" /> 正在打开材料…</div>
          )}

          {source && !sourceError && (
            <StageErrorBoundary
              resetKey={`${itemId}-${pageNumber}-${zoom}-${mode}-${pdfRetryNonce}`}
              fileUrl={source.fileUrl}
              onSwitchRegion={switchToRegionMode}
            >
              {isPdf && pdfError && (
                <div className="rw-stage-error">
                  <AlertTriangle size={28} />
                  <h3>PDF 解析失败</h3>
                  <p>{pdfError}</p>
                  <div className="rw-inline-actions">
                    <a className="rw-btn rw-btn-link" href={source.fileUrl} download>下载原文件查看</a>
                    <button type="button" className="rw-btn" onClick={() => { setPdfError(''); setPdfRetryNonce((n) => n + 1); }}>重试加载 PDF</button>
                    <button
                      type="button"
                      className="rw-btn"
                      onClick={() => {
                        window.open(source.fileUrl, '_blank', 'noopener,noreferrer');
                      }}
                    >
                      换用原图模式（新窗口查看原文件）
                    </button>
                  </div>
                </div>
              )}

              {isPdf && !pdfError && !pdfDoc && (
                <div className="rw-stage-loading"><Loader2 size={22} className="rw-spin" /> 正在解析 PDF 文档…</div>
              )}

              {isPdf && pdfDoc && mode === 'text' && (
                <div className="rw-page-center" onMouseUp={refreshLiveSelection} onKeyUp={refreshLiveSelection}>
                  <PdfPageView
                    pdfDoc={pdfDoc}
                    pageNumber={pageNumber}
                    zoom={zoom}
                    showTextLayer
                    highlights={pageHighlights}
                    containerRef={pageBoxRef}
                    onTextExtracted={handleTextExtracted}
                    onPageRendered={handlePageRendered}
                  />
                </div>
              )}

              {isPdf && pdfDoc && mode === 'region' && (
                <div className="rw-page-center">
                  <PdfPageView
                    pdfDoc={pdfDoc}
                    pageNumber={pageNumber}
                    zoom={zoom}
                    showTextLayer={false}
                    highlights={pageHighlights}
                    containerRef={pageBoxRef}
                    onTextExtracted={handleTextExtracted}
                    onPageRendered={handlePageRendered}
                  >
                    {renderRegionOverlay()}
                  </PdfPageView>
                </div>
              )}

              {isImage && mode === 'region' && (
                <div className="rw-page-center">
                  <div
                    className="rw-img-stage-box"
                    style={imgNaturalWidth ? { width: `${Math.min(imgNaturalWidth, 920) * zoom}px` } : { width: `${860 * zoom}px` }}
                  >
                    <img
                      ref={imgRef}
                      src={source.fileUrl}
                      alt={source.title}
                      className="rw-source-image"
                      draggable={false}
                      onLoad={(e) => {
                        setImgNaturalWidth(e.currentTarget.naturalWidth || 0);
                        setRenderedVersion((v) => v + 1);
                      }}
                    />
                    <div className="rw-hl-layer">
                      {plainHighlights.map((h) =>
                        h.rects.map((r, i) => (
                          <div
                            key={`${h.id}-${i}`}
                            className={`rw-hl${h.active ? ' rw-hl-active' : ''} rw-hl-region`}
                            data-highlight-id={h.active ? 'active' : undefined}
                            style={regionBoxStyle(r)}
                          />
                        )),
                      )}
                    </div>
                    {renderRegionOverlay()}
                  </div>
                </div>
              )}

              {!isPdf && !isImage && (
                <div className="rw-plain-center" onMouseUp={refreshLiveSelection} onKeyUp={refreshLiveSelection}>
                  {plainLoading && <div className="rw-stage-loading"><Loader2 size={18} className="rw-spin" /> 正在读取原文…</div>}
                  {plainError && (
                    <div className="rw-stage-error">
                      <AlertTriangle size={24} />
                      <p>{plainError}</p>
                      <a className="rw-btn rw-btn-link" href={source.fileUrl} download>下载原文件查看</a>
                    </div>
                  )}
                  {!plainLoading && !plainError && (
                    <div className="rw-plain-paper" style={{ fontSize: `${zoom}rem` }}>
                      <div className="rw-plain-body">
                        <pre ref={plainPreRef} className="plain-source-text rw-plain-text">{plainText}</pre>
                        <div className="rw-hl-layer">
                          {plainHighlights.map((h) =>
                            h.rects.map((r, i) => (
                              <div
                                key={`${h.id}-${i}`}
                                className={`rw-hl${h.active ? ' rw-hl-active' : ''}`}
                                data-highlight-id={h.active ? 'active' : undefined}
                                style={regionBoxStyle(r)}
                              />
                            )),
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {mode === 'region' && regionToolActive && (isPdf || isImage) && (
                <div className="rw-region-hint">在页面上按住左键拖出矩形选区，松开后生成图版快照并收存摘录；按 Esc 退出框选。</div>
              )}
            </StageErrorBoundary>
          )}
        </div>

        {inspectorOpen && (
          <aside className="rw-inspector">
            <div className="rw-inspector-tabs" role="tablist">
              {([
                ['excerpts', '摘录', Quote],
                ['criticism', '考证', FileText],
                ['relations', '关系', Link2],
                ['plugins', '插件', Layers],
              ] as const).map(([key, label, Icon]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={inspectorTab === key}
                  className={`rw-tab-btn${inspectorTab === key ? ' rw-active' : ''}`}
                  onClick={() => setInspectorTab(key)}
                >
                  <Icon size={14} /> {label}
                  {key === 'excerpts' && excerpts.length > 0 && <span className="rw-tab-count">{excerpts.length}</span>}
                </button>
              ))}
            </div>
            <div className="rw-inspector-body">
              {inspectorTab === 'excerpts' && (
                <ExcerptsPanel
                  projectId={projectId}
                  excerpts={excerpts}
                  activeExcerptId={activeExcerptId}
                  loading={excerptsLoading}
                  onSelectExcerpt={handleSelectExcerpt}
                  onRefresh={async () => { await loadExcerpts(); }}
                  onToast={showToast}
                />
              )}
              {inspectorTab === 'criticism' && source && (
                <CriticismPanel
                  projectId={projectId}
                  source={source}
                  checklists={contributions?.checklists || []}
                  onSourceUpdated={(next) => setSource(next)}
                  onToast={showToast}
                />
              )}
              {inspectorTab === 'relations' && source && (
                <RelationsPanel
                  projectId={projectId}
                  itemId={itemId}
                  itemTitle={source.title}
                  onOpenItem={onOpenItem}
                  onToast={showToast}
                />
              )}
              {inspectorTab === 'plugins' && (
                <PluginsPanel
                  projectId={projectId}
                  itemId={itemId}
                  contributions={contributions}
                  selectedText={liveSelectionText}
                  onToast={showToast}
                  onBatchApplied={async () => { await loadExcerpts(); }}
                />
              )}
            </div>
          </aside>
        )}
      </div>

      {toast && <div className="rw-toast" role="status"><Check size={14} /> {toast}</div>}

      {excerptModal && (
        <ExcerptModal
          kind={excerptModal.kind}
          initialQuote={
            excerptModal.kind === 'region'
              ? ''
              : excerptModal.captured?.quote || ''
          }
          initialPageLabel=""
          snapshotBase64={excerptModal.regionDraft?.snapshotBase64}
          saving={savingExcerpt}
          onClose={() => {
            if (savingExcerpt) return;
            setExcerptModal(null);
            setRegionRect(null);
          }}
          onSubmit={(payload) => void handleModalSubmit(payload)}
        />
      )}
    </div>
  );
}
