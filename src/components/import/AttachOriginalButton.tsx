import { useRef, useState } from 'react';
import { Paperclip } from 'lucide-react';
import { api, formatError } from '../../api';
import type { SourceRecord } from '../../shared/types';
import { Spinner, useToast } from '../common';

interface AttachOriginalButtonProps {
  projectId: string;
  source: SourceRecord;
  onDone: () => void;
}

type AttachResponse = {
  item: SourceRecord;
  createdNewCarrier: boolean;
};

export function AttachOriginalButton({ projectId, source, onDone }: AttachOriginalButtonProps) {
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);

  const handleFile = async (file?: File) => {
    if (!file || loading) return;
    setLoading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await api.upload<AttachResponse>(`/api/projects/${projectId}/sources/${source.id}/attach`, fd);
      if (res.createdNewCarrier) {
        toast.info('已在同一版本下新增一个载体文件，不覆盖原文件');
      } else {
        toast.success(`原件已挂接到《${res.item?.title || source.title}》`);
      }
      const warnings = Array.isArray(res.item?.meta?.warnings)
        ? (res.item.meta.warnings as unknown[]).map(String).filter(Boolean)
        : [];
      if (warnings.length) toast.info(warnings.slice(0, 2).join('；'));
      onDone();
    } catch (err) {
      toast.error(`补传原件失败：${formatError(err)}`);
    } finally {
      setLoading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <>
      <button
        type="button"
        className="btn btn-sm"
        onClick={(e) => {
          e.stopPropagation();
          inputRef.current?.click();
        }}
        disabled={loading}
        title="为此材料卡补传 PDF、图片或任意格式原件文件"
      >
        {loading ? <Spinner size={13} /> : <Paperclip size={13} />}
        {loading ? '挂接中…' : '补传原件'}
      </button>
      <input
        ref={inputRef}
        type="file"
        style={{ display: 'none' }}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          void handleFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
    </>
  );
}
