import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { RwModal } from './ui';

export interface ExcerptFormPayload {
  quoteText: string;
  transcription: string;
  pageLabel: string;
  note: string;
  tags: string[];
}

export function ExcerptModal({
  kind,
  initialQuote,
  initialPageLabel = '',
  snapshotBase64,
  saving,
  onClose,
  onSubmit,
}: {
  kind: 'text' | 'region';
  initialQuote: string;
  initialPageLabel?: string;
  snapshotBase64?: string;
  saving: boolean;
  onClose: () => void;
  onSubmit: (payload: ExcerptFormPayload) => void;
}) {
  const [quoteText, setQuoteText] = useState(initialQuote);
  const [transcription, setTranscription] = useState('');
  const [pageLabel, setPageLabel] = useState(initialPageLabel);
  const [note, setNote] = useState('');
  const [tagsText, setTagsText] = useState('');

  const effectiveRegionQuote = quoteText.trim() || transcription.trim() || '[图版选区]';

  return (
    <RwModal
      title={kind === 'region' ? '收存图版框选为摘录' : '详细摘录'}
      onClose={() => { if (!saving) onClose(); }}
      width={640}
      footer={
        <>
          <button type="button" className="rw-btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button
            type="button"
            className="rw-btn rw-btn-primary"
            disabled={saving || (kind === 'text' && !quoteText.trim())}
            onClick={() =>
              onSubmit({
                quoteText: kind === 'region' ? effectiveRegionQuote : quoteText.trim(),
                transcription: transcription.trim(),
                pageLabel: pageLabel.trim(),
                note: note.trim(),
                tags: tagsText.split(/[,，、\n]/).map((t) => t.trim()).filter(Boolean),
              })
            }
          >
            {saving && <Loader2 size={14} className="rw-spin" />}
            保存摘录
          </button>
        </>
      }
    >
      {kind === 'region' && snapshotBase64 && (
        <div className="rw-field">
          <div className="rw-field-label">选区快照</div>
          <img src={snapshotBase64} alt="图版选区预览" className="rw-region-preview" />
        </div>
      )}
      {kind === 'text' ? (
        <label className="rw-field">
          <span className="rw-field-label">引文（原文）</span>
          <textarea
            className="rw-textarea rw-quote-input"
            rows={4}
            value={quoteText}
            onChange={(e) => setQuoteText(e.target.value)}
            placeholder="选中文字会自动带入，也可手动填写引文"
          />
        </label>
      ) : (
        <>
          <label className="rw-field">
            <span className="rw-field-label">引文（默认取转录文字，留空记为「[图版选区]」）</span>
            <input
              className="rw-input"
              value={quoteText}
              onChange={(e) => setQuoteText(e.target.value)}
              placeholder={transcription.trim() || '[图版选区]'}
            />
          </label>
        </>
      )}
      <label className="rw-field">
        <span className="rw-field-label">转录 / 校释文字{kind === 'region' ? '（图版文字释读）' : '（可选）'}</span>
        <textarea
          className="rw-textarea"
          rows={3}
          value={transcription}
          onChange={(e) => setTranscription(e.target.value)}
          placeholder="异体字校改、释文、断句或标点说明"
        />
      </label>
      <div className="rw-form-grid">
        <label className="rw-field">
          <span className="rw-field-label">印刷页 / 叶标签</span>
          <input
            className="rw-input"
            value={pageLabel}
            onChange={(e) => setPageLabel(e.target.value)}
            placeholder="如：卷三·叶十二b"
          />
        </label>
        <label className="rw-field">
          <span className="rw-field-label">标签（逗号分隔）</span>
          <input
            className="rw-input"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="如：兵制，物价"
          />
        </label>
      </div>
      <label className="rw-field">
        <span className="rw-field-label">备注</span>
        <textarea
          className="rw-textarea"
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="史料语境、校勘意见或证据关联笔记"
        />
      </label>
    </RwModal>
  );
}
