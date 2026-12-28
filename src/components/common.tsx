import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Info, Loader2, X, XCircle } from 'lucide-react';
import { api, formatError } from '../api';
import type { ClaimRecord, EvidenceLink } from '../shared/types';

export function Spinner({ size = 18, className = '' }: { size?: number; className?: string }) {
  return <Loader2 size={size} className={`spin ${className}`} aria-label="加载中" />;
}

export function Modal({
  open = true,
  title,
  children,
  onClose,
  footer,
  width,
  className = '',
}: {
  open?: boolean;
  title?: ReactNode;
  children: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  width?: number | string;
  className?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`modal ${className}`}
        style={width ? { maxWidth: typeof width === 'number' ? `${width}px` : width } : undefined}
        role="dialog"
        aria-modal="true"
      >
        {title !== undefined && (
          <div className="modal-header">
            <div className="modal-title">{title}</div>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
              <X size={18} />
            </button>
          </div>
        )}
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmDialog({
  open = true,
  title,
  message,
  children,
  confirmText = '确认删除',
  cancelText = '取消',
  danger = true,
  loading = false,
  onConfirm,
  onCancel,
  onClose,
}: {
  open?: boolean;
  title: string;
  message?: ReactNode;
  children?: ReactNode;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  onCancel?: () => void;
  onClose?: () => void;
}) {
  const close = onCancel ?? onClose ?? (() => undefined);
  return (
    <Modal
      open={open}
      title={title}
      onClose={close}
      width={440}
      footer={
        <>
          <button type="button" className="btn" onClick={close} disabled={loading}>
            {cancelText}
          </button>
          <button
            type="button"
            className={danger ? 'btn btn-danger' : 'btn btn-primary'}
            onClick={onConfirm}
            disabled={loading}
          >
            {loading && <Spinner size={15} />}
            {confirmText}
          </button>
        </>
      }
    >
      <div className="confirm-content">
        {danger && <AlertTriangle size={22} className="confirm-warn-icon" />}
        <div>{children ?? message}</div>
      </div>
    </Modal>
  );
}

export function Tag({
  children,
  tone = 'default',
  onRemove,
  title,
}: {
  children: ReactNode;
  tone?: 'default' | 'accent' | 'blue' | 'green' | 'amber' | 'red';
  onRemove?: () => void;
  title?: string;
}) {
  const cls = tone === 'default' ? '' : tone === 'accent' ? 'tag-accent' : `tag-${tone}`;
  return (
    <span className={`tag ${cls}`} title={title}>
      {children}
      {onRemove && (
        <button type="button" className="tag-remove" onClick={onRemove} aria-label="移除标签">
          <X size={11} />
        </button>
      )}
    </span>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  children,
}: {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="empty-state">
      {icon && <div className="empty-state-icon">{icon}</div>}
      <div className="empty-state-title">{title}</div>
      {description && <div className="empty-state-desc">{description}</div>}
      {children}
      {action && <div className="empty-state-action">{action}</div>}
    </div>
  );
}

const REVIEW_LABELS: Record<string, { text: string; cls: string }> = {
  unreviewed: { text: '未核验', cls: 'badge-amber' },
  accepted: { text: '已采用', cls: 'badge-green' },
  rejected: { text: '已否决', cls: 'badge-red' },
  modified: { text: '已修订', cls: 'badge-blue' },
  open: { text: '考证中', cls: 'badge-amber' },
  supported: { text: '已支持', cls: 'badge-green' },
  supported_qualified: { text: '限定支持', cls: 'badge-blue' },
  disputed: { text: '存争议', cls: 'badge-red' },
};

export function StatusBadge({ state, label }: { state?: string | null; label?: string }) {
  const meta = (state && REVIEW_LABELS[state]) || { text: state || '未知', cls: 'badge-muted' };
  return <span className={`badge ${meta.cls}`}>{label ?? meta.text}</span>;
}

export function Field({
  label,
  hint,
  required,
  error,
  children,
  className = '',
}: {
  label: ReactNode;
  hint?: ReactNode;
  required?: boolean;
  error?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`field ${className}`}>
      <div className="field-label">
        {label}
        {required && <span className="field-required">*</span>}
      </div>
      {children}
      {error ? <div className="field-error">{error}</div> : hint ? <div className="field-hint">{hint}</div> : null}
    </div>
  );
}

type ToastKind = 'success' | 'error' | 'info';
interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}
interface ToastApi {
  toast: (message: string, kind?: ToastKind) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const push = useCallback(
    (message: string, kind: ToastKind = 'info') => {
      const id = ++seq.current;
      setItems((prev) => [...prev.slice(-4), { id, kind, message }]);
      window.setTimeout(() => dismiss(id), kind === 'error' ? 6000 : 3600);
    },
    [dismiss],
  );

  const value = useMemo<ToastApi>(
    () => ({
      toast: push,
      success: (m) => push(m, 'success'),
      error: (m) => push(m, 'error'),
      info: (m) => push(m, 'info'),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {createPortal(
        <div className="toast-stack" aria-live="polite">
          {items.map((t) => (
            <div key={t.id} className={`toast toast-${t.kind}`}>
              {t.kind === 'success' ? (
                <CheckCircle2 size={17} />
              ) : t.kind === 'error' ? (
                <XCircle size={17} />
              ) : (
                <Info size={17} />
              )}
              <span className="toast-message">{t.message}</span>
              <button type="button" className="toast-close" onClick={() => dismiss(t.id)} aria-label="关闭提示">
                <X size={14} />
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast 必须在 ToastProvider 内使用');
  return ctx;
}

export const STANCE_OPTIONS: Array<{ value: EvidenceLink['stance']; label: string; desc: string }> = [
  { value: 'support', label: '支持', desc: '直接支持论点' },
  { value: 'contradict', label: '反对', desc: '反驳或冲突记载' },
  { value: 'qualify', label: '限定', desc: '限定适用范围或条件' },
  { value: 'context', label: '背景', desc: '提供背景语境' },
];

export function parseTags(input: string): string[] {
  return [...new Set(input.split(/[,，、;；\s]+/).map((s) => s.trim()).filter(Boolean))];
}

export function LinkEvidenceModal({
  open,
  onClose,
  projectId,
  targetType,
  targets,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  targetType: 'excerpt' | 'testimony';
  targets: Array<{ id: string; label: string }>;
  onDone?: () => void;
}) {
  const toast = useToast();
  const [claims, setClaims] = useState<ClaimRecord[]>([]);
  const [loadingClaims, setLoadingClaims] = useState(false);
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [claimId, setClaimId] = useState('');
  const [statement, setStatement] = useState('');
  const [scopeNote, setScopeNote] = useState('');
  const [stance, setStance] = useState<EvidenceLink['stance']>('support');
  const [warrant, setWarrant] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMode('existing');
    setStatement('');
    setScopeNote('');
    setWarrant('');
    setStance('support');
    setLoadingClaims(true);
    api
      .get<ClaimRecord[]>(`/api/projects/${projectId}/claims`)
      .then((list) => {
        const arr = Array.isArray(list) ? list : [];
        setClaims(arr);
        setClaimId(arr[0]?.id ?? '');
        if (!arr.length) setMode('new');
      })
      .catch((err) => toast.error(`加载论点失败：${formatError(err)}`))
      .finally(() => setLoadingClaims(false));
  }, [open, projectId]);

  const submit = async () => {
    if (!targets.length) return;
    if (mode === 'new' && !statement.trim()) {
      toast.error('请填写新建论点的陈述文字');
      return;
    }
    if (mode === 'existing' && !claimId) {
      toast.error('请选择要挂接的论点');
      return;
    }
    setSubmitting(true);
    try {
      let targetClaimId = claimId;
      if (mode === 'new') {
        const created = await api.post<ClaimRecord>(`/api/projects/${projectId}/claims`, {
          statement: statement.trim(),
          scopeNote: scopeNote.trim(),
        });
        targetClaimId = created.id;
      }
      let ok = 0;
      const failures: string[] = [];
      for (const target of targets) {
        try {
          await api.post(`/api/projects/${projectId}/claims/${targetClaimId}/evidence`, {
            targetType,
            targetId: target.id,
            stance,
            warrant: warrant.trim(),
          });
          ok += 1;
        } catch (err) {
          failures.push(`${target.label.slice(0, 24)}：${formatError(err)}`);
        }
      }
      if (failures.length) {
        const msg = `${ok ? '部分挂接完成' : '挂接失败'}：成功 ${ok} 条，失败 ${failures.length} 条。${failures[0]}`;
        if (ok) toast.info(msg);
        else toast.error(msg);
      } else {
        toast.success(`已将 ${ok} 条${targetType === 'excerpt' ? '摘录' : '证词'}挂到论点`);
      }
      if (ok > 0) {
        onDone?.();
        onClose();
      }
    } catch (err) {
      toast.error(`操作失败：${formatError(err)}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      title={`挂到论点 · 已选 ${targets.length} 条`}
      width={600}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button type="button" className="btn btn-primary" onClick={submit} disabled={submitting || loadingClaims}>
            {submitting && <Spinner size={15} />}
            确认挂接
          </button>
        </>
      }
    >
      <div className="stack-lg">
        <div className="field">
          <div className="field-label">目标论点</div>
          {loadingClaims ? (
            <div className="muted small row-gap">
              <Spinner size={15} /> 正在加载论点…
            </div>
          ) : (
            <>
              <div className="tabs">
                <button
                  type="button"
                  className={`tab ${mode === 'existing' ? 'active' : ''}`}
                  onClick={() => setMode('existing')}
                  disabled={!claims.length}
                >
                  选择已有论点
                </button>
                <button type="button" className={`tab ${mode === 'new' ? 'active' : ''}`} onClick={() => setMode('new')}>
                  现场新建论点
                </button>
              </div>
              {mode === 'existing' ? (
                claims.length ? (
                  <select className="select" value={claimId} onChange={(e) => setClaimId(e.target.value)}>
                    {claims.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.statement.slice(0, 80)}
                        {c.counts ? `（支持 ${c.counts.support}）` : ''}
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="muted small">当前还没有论点，请切换为现场新建。</div>
                )
              ) : (
                <div className="stack">
                  <input
                    className="input"
                    placeholder="论点陈述，如：晚明江南赋役征银加重了基层农户的折银负担"
                    value={statement}
                    onChange={(e) => setStatement(e.target.value)}
                    autoFocus
                  />
                  <input
                    className="input"
                    placeholder="适用范围说明（时空范围、概念边界，选填）"
                    value={scopeNote}
                    onChange={(e) => setScopeNote(e.target.value)}
                  />
                </div>
              )}
            </>
          )}
        </div>
        <Field label="证据立场" required>
          <div className="stance-grid">
            {STANCE_OPTIONS.map((s) => (
              <button
                type="button"
                key={s.value}
                className={`stance-option stance-${s.value} ${stance === s.value ? 'active' : ''}`}
                onClick={() => setStance(s.value)}
              >
                <strong>{s.label}</strong>
                <span>{s.desc}</span>
              </button>
            ))}
          </div>
        </Field>
        <Field label="推理担保（warrant）" hint="说明为何这条材料能支持、反驳或限定该论点，避免只挂证据不讲推理。">
          <textarea
            className="textarea"
            rows={3}
            placeholder="例：该奏议直接陈述了折银后另征耗羡的数额变化，可作为当时赋役负担变化的同时代记载……"
            value={warrant}
            onChange={(e) => setWarrant(e.target.value)}
          />
        </Field>
        <div className="link-target-preview">
          <div className="small muted">本次挂接对象</div>
          {targets.slice(0, 4).map((t) => (
            <div key={t.id} className="small ellipsis">
              · {t.label}
            </div>
          ))}
          {targets.length > 4 && <div className="small muted">…以及另外 {targets.length - 4} 条</div>}
        </div>
      </div>
    </Modal>
  );
}
