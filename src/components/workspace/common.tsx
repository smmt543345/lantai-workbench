import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

export function useMounted(): { current: boolean } {
  const ref = useRef(true);
  useEffect(() => {
    ref.current = true;
    return () => { ref.current = false; };
  }, []);
  return ref;
}

export interface ToastItem {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
}

export function useToast() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const idRef = useRef(1);
  const push = useCallback((text: string, kind: ToastItem['kind'] = 'info') => {
    const id = idRef.current++;
    setToasts((prev) => [...prev.slice(-4), { id, kind, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5200);
  }, []);
  const remove = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);
  const node = (
    <div className="ws-toast-stack" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`ws-toast ws-toast-${t.kind}`}>
          {t.kind === 'error' ? <AlertTriangle size={15} /> : t.kind === 'success' ? <CheckCircle2 size={15} /> : <Info size={15} />}
          <span>{t.text}</span>
          <button type="button" className="ws-icon-btn" onClick={() => remove(t.id)} aria-label="关闭提示">
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
  return { push, node };
}

export function Modal({ title, onClose, children, wide }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="ws-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`ws-modal${wide ? ' ws-modal-wide' : ''}`} role="dialog" aria-modal="true">
        <div className="ws-modal-head">
          <strong>{title}</strong>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="ws-modal-body">{children}</div>
      </div>
    </div>
  );
}

export function ConfirmButton({ label, confirmLabel, onConfirm, className = 'btn btn-sm btn-danger', disabled }: {
  label: string;
  confirmLabel?: string;
  onConfirm: () => void | Promise<void>;
  className?: string;
  disabled?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 15000);
    return () => window.clearTimeout(timer);
  }, [armed]);

  return (
    <button
      type="button"
      className={armed ? 'btn btn-sm btn-danger' : className}
      disabled={disabled || busy}
      onClick={async (e) => {
        e.stopPropagation();
        if (!armed) { setArmed(true); return; }
        setArmed(false);
        setBusy(true);
        try { await onConfirm(); } finally { setBusy(false); }
      }}
    >
      {armed ? (confirmLabel || `确认${label}？`) : label}
    </button>
  );
}

export function ReviewBadge({ state }: { state?: string }) {
  if (state === 'accepted') return <span className="badge badge-green">已核验</span>;
  if (state === 'unreviewed') return <span className="badge badge-amber ws-unreviewed-badge">未核验</span>;
  if (state === 'rejected') return <span className="badge badge-red">已排除</span>;
  if (state === 'modified') return <span className="badge badge-blue">已修订</span>;
  return <span className="badge badge-muted">{state || '未知状态'}</span>;
}

export function OriginBadge({ origin, plugin }: { origin?: string; plugin?: string }) {
  const label = origin === 'human' ? '人工' : plugin ? `插件:${plugin}` : origin === 'ai' ? 'AI' : origin === 'mcp' ? 'MCP' : origin || '人工';
  return <span className="badge badge-muted">{label}</span>;
}

export function ExportLinks({ projectId }: { projectId: string }) {
  const base = `/api/projects/${encodeURIComponent(projectId)}/export`;
  return (
    <div className="chip-row ws-export-links">
      <a className="btn btn-sm" href={`${base}/csl.json`} download>CSL JSON</a>
      <a className="btn btn-sm" href={`${base}/bibtex`} download>BibTeX</a>
      <a className="btn btn-sm" href={`${base}/evidence.csv`} download>证据矩阵 CSV</a>
      <a className="btn btn-sm" href={`${base}/appendix.md`} download>证据附录 Markdown</a>
      <a className="btn btn-sm" href={`${base}/web-annotations.json`} download>W3C 网页批注 JSON</a>
    </div>
  );
}

export function downloadText(filename: string, content: string, mime = 'text/plain;charset=utf-8', bom = false) {
  const blob = new Blob([bom ? '\uFEFF' : '', content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function formatTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false });
}
