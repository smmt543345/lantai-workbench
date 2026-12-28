import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import 'pdfjs-dist/web/pdf_viewer.css';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { NormRect } from './readerUtils';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';

export interface PageHighlightItem {
  id: string;
  rects: NormRect[];
  active?: boolean;
  region?: boolean;
  onClick?: () => void;
}

interface PdfPageViewProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  zoom: number;
  showTextLayer: boolean;
  highlights: PageHighlightItem[];
  containerRef: Ref<HTMLDivElement>;
  onTextExtracted: (pageNumber: number, text: string, container: HTMLElement | null) => void;
  onPageRendered: (pageNumber: number) => void;
  children?: ReactNode;
}

export function PdfPageView({
  pdfDoc,
  pageNumber,
  zoom,
  showTextLayer,
  highlights,
  containerRef,
  onTextExtracted,
  onPageRendered,
  children,
}: PdfPageViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textHostRef = useRef<HTMLDivElement | null>(null);
  const callbacksRef = useRef({ onTextExtracted, onPageRendered });
  callbacksRef.current = { onTextExtracted, onPageRendered };

  const [viewportSize, setViewportSize] = useState<{ width: number; height: number } | null>(null);
  const [rendering, setRendering] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: ReturnType<PDFPageProxy['render']> | null = null;
    let textLayer: InstanceType<typeof pdfjsLib.TextLayer> | null = null;
    let page: PDFPageProxy | null = null;
    const host = textHostRef.current;
    if (host) host.replaceChildren();
    setError(null);
    setRendering(true);

    (async () => {
      try {
        page = await pdfDoc.getPage(pageNumber);
        if (cancelled) {
          page.cleanup();
          return;
        }
        const viewport = page.getViewport({ scale: zoom });
        const userUnit = viewport.userUnit || 1;
        setViewportSize({ width: viewport.width, height: viewport.height });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const pageBox = canvas.parentElement;
        if (pageBox) {
          pageBox.style.setProperty('--scale-factor', String(zoom));
          pageBox.style.setProperty('--user-unit', '1');
          pageBox.style.setProperty('--total-scale-factor', String(zoom * userUnit));
          pageBox.style.setProperty('--scale-round-x', '1px');
          pageBox.style.setProperty('--scale-round-y', '1px');
        }
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('无法创建 Canvas 2D 上下文');
        renderTask = page.render({
          canvas,
          canvasContext: ctx,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        await renderTask.promise;
        if (cancelled) return;

        if (showTextLayer) {
          if (typeof pdfjsLib.TextLayer !== 'function') {
            throw new Error('当前 PDF.js 构建未导出 TextLayer');
          }
          const tlDiv = document.createElement('div');
          tlDiv.className = 'textLayer';
          tlDiv.style.setProperty('--scale-factor', String(zoom));
          tlDiv.style.setProperty('--user-unit', '1');
          tlDiv.style.setProperty('--total-scale-factor', String(zoom * userUnit));
          tlDiv.style.setProperty('--scale-round-x', '1px');
          tlDiv.style.setProperty('--scale-round-y', '1px');
          if (host) {
            host.style.setProperty('--scale-factor', String(zoom));
            host.style.setProperty('--user-unit', '1');
            host.style.setProperty('--total-scale-factor', String(zoom * userUnit));
            host.replaceChildren(tlDiv);
            textLayer = new pdfjsLib.TextLayer({
              textContentSource: page.streamTextContent(),
              container: tlDiv,
              viewport,
            });
            await textLayer.render();
            if (!cancelled) {
              callbacksRef.current.onTextExtracted(pageNumber, tlDiv.textContent || '', tlDiv);
            }
          }
        }
        if (!cancelled) {
          setRendering(false);
          callbacksRef.current.onPageRendered(pageNumber);
        }
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (/cancel|cancelled/i.test(msg)) return;
        setError(msg);
        setRendering(false);
      }
    })();

    return () => {
      cancelled = true;
      try { renderTask?.cancel(); } catch { /* noop */ }
      try { textLayer?.cancel(); } catch { /* noop */ }
      if (host) host.replaceChildren();
      try { page?.cleanup(); } catch { /* noop */ }
    };
  }, [pdfDoc, pageNumber, zoom, showTextLayer]);

  return (
    <div
      ref={containerRef}
      className={`rw-pdf-page${showTextLayer ? '' : ' rw-no-textlayer'}`}
      style={
        {
          width: viewportSize ? `${viewportSize.width}px` : undefined,
          height: viewportSize ? `${viewportSize.height}px` : undefined,
          '--scale-factor': zoom,
          '--user-unit': 1,
          '--total-scale-factor': zoom,
        } as CSSProperties
      }
      data-page={pageNumber}
    >
      <canvas ref={canvasRef} className="rw-pdf-canvas" />
      <div className="rw-hl-layer">
        {highlights.map((h, hi) =>
          h.rects.map((r, ri) => (
            <div
              key={`${h.id}-${hi}-${ri}`}
              className={`rw-hl${h.active ? ' rw-hl-active' : ''}${h.region ? ' rw-hl-region' : ''}`}
              style={{
                left: `${r.x * 100}%`,
                top: `${r.y * 100}%`,
                width: `${r.width * 100}%`,
                height: `${r.height * 100}%`,
              }}
              data-highlight-id={h.active ? 'active' : undefined}
              onMouseDown={h.onClick ? (e) => e.stopPropagation() : undefined}
              onClick={h.onClick ? (e) => { e.stopPropagation(); h.onClick?.(); } : undefined}
            />
          )),
        )}
      </div>
      {showTextLayer && <div ref={textHostRef} className="rw-textlayer-host" style={{ '--scale-factor': zoom, '--user-unit': 1, '--total-scale-factor': zoom } as CSSProperties} />}
      {rendering && !error && <div className="rw-page-loading">正在渲染第 {pageNumber} 页…</div>}
      {error && <div className="rw-page-error-inline">本页渲染失败：{error}</div>}
      {children}
    </div>
  );
}
