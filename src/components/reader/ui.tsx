import { Component, useEffect, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, X } from 'lucide-react';

export function RwModal({
  title,
  children,
  onClose,
  footer,
  width = 600,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  width?: number;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return (
    <div
      className="rw-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="rw-modal" style={{ maxWidth: width }} role="dialog" aria-modal="true" aria-label={title}>
        <div className="rw-modal-header">
          <div className="rw-modal-title">{title}</div>
          <button type="button" className="rw-icon-btn" onClick={onClose} title="关闭（Esc）">
            <X size={16} />
          </button>
        </div>
        <div className="rw-modal-body">{children}</div>
        {footer && <div className="rw-modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey: string;
  fileUrl?: string;
  onSwitchRegion?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class StageErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Swallow render error into boundary UI; never white-screen the workbench.
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="rw-stage-error">
          <AlertTriangle size={28} />
          <h3>页面渲染遇到问题</h3>
          <p>{this.state.error.message}</p>
          <div className="rw-inline-actions">
            <button type="button" className="rw-btn" onClick={() => this.setState({ error: null })}>
              重试渲染
            </button>
            {this.props.onSwitchRegion && (
              <button type="button" className="rw-btn" onClick={this.props.onSwitchRegion}>
                换用原图模式
              </button>
            )}
            {this.props.fileUrl && (
              <a className="rw-btn rw-btn-link" href={this.props.fileUrl} download>
                下载原文件查看
              </a>
            )}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
