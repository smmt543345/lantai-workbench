import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Loader2, Save } from 'lucide-react';
import { api, formatError } from '../../api';
import type { ChecklistContribution, SourceRecord } from '../../shared/types';

const GENRES = ['正史', '编年', '诏令', '奏议', '方志', '碑刻', '笔记', '档案', '报刊', '现代研究'];

type CheckItemState = { checked: boolean; note: string };
type CriticismChecks = Record<string, Record<string, CheckItemState>>;

function readChecks(meta: Record<string, unknown> | undefined): CriticismChecks {
  const raw = meta?.criticismChecks;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: CriticismChecks = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    out[k] = {};
    for (const [idx, st] of Object.entries(v as Record<string, unknown>)) {
      if (st && typeof st === 'object') {
        out[k][idx] = {
          checked: Boolean((st as { checked?: unknown }).checked),
          note: typeof (st as { note?: unknown }).note === 'string' ? (st as { note: string }).note : '',
        };
      }
    }
  }
  return out;
}

const checklistKey = (cl: ChecklistContribution) => `${cl.pluginId}:${cl.id}`;

export function CriticismPanel({
  projectId,
  source,
  checklists,
  onSourceUpdated,
  onToast,
}: {
  projectId: string;
  source: SourceRecord;
  checklists: ChecklistContribution[];
  onSourceUpdated: (s: SourceRecord) => void;
  onToast: (msg: string) => void;
}) {
  const [author, setAuthor] = useState('');
  const [genre, setGenre] = useState('');
  const [editionTitle, setEditionTitle] = useState('');
  const [editor, setEditor] = useState('');
  const [publisher, setPublisher] = useState('');
  const [publishPlace, setPublishPlace] = useState('');
  const [publishYear, setPublishYear] = useState('');
  const [editionNote, setEditionNote] = useState('');
  const [compositionDateRaw, setCompositionDateRaw] = useState('');
  const [eventDateRaw, setEventDateRaw] = useState('');
  const [archiveNo, setArchiveNo] = useState('');
  const [sourceNote, setSourceNote] = useState('');
  const [sourceRole, setSourceRole] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);
  const [savedAt, setSavedAt] = useState<number>(0);
  const [error, setError] = useState('');

  const [checks, setChecks] = useState<CriticismChecks>({});
  const [openLists, setOpenLists] = useState<Record<string, boolean>>({});
  const [savingChecks, setSavingChecks] = useState(false);
  const checksTimerRef = useRef<number | null>(null);
  const sourceRef = useRef(source);
  sourceRef.current = source;

  useEffect(() => {
    setAuthor(source.author || '');
    setGenre(source.genre || '');
    setEditionTitle(source.editionTitle || '');
    setEditor(source.editor || '');
    setPublisher(source.publisher || '');
    setPublishPlace(source.publishPlace || '');
    setPublishYear(source.publishYear || '');
    setEditionNote(source.editionNote || '');
    setCompositionDateRaw(source.compositionDateRaw || '');
    setEventDateRaw(source.eventDateRaw || '');
    setArchiveNo(source.archiveNo || '');
    setSourceNote(source.sourceNote || '');
    setSourceRole(source.sourceRole || '');
    setTagsText((source.tags || []).join(', '));
    setChecks(readChecks(source.meta));
    setError('');
    setSavedAt(0);
    // Only reset drafts when switching material; background updates must not wipe edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.id]);

  useEffect(() => {
    return () => {
      if (checksTimerRef.current) window.clearTimeout(checksTimerRef.current);
    };
  }, []);

  const matched = useMemo(() => {
    const genres = genre ? genre.split(/[\/、,，\s]+/).filter(Boolean).concat(genre) : [];
    const tags = tagsText ? tagsText.split(/[,，、\s]+/).filter(Boolean) : [];
    return checklists.filter((cl) => {
      const byGenre = cl.appliesToGenre?.some((g) => genres.some((sg) => sg === g || (sg.length >= 2 && (sg.includes(g) || g.includes(sg)))));
      const byTag = cl.appliesToTag?.some((t) => tags.includes(t) || (source.tags || []).includes(t));
      return Boolean(byGenre || byTag);
    });
  }, [checklists, genre, tagsText, source.tags]);

  const matchedKeys = useMemo(() => new Set(matched.map(checklistKey)), [matched]);
  const unmatched = useMemo(() => checklists.filter((cl) => !matchedKeys.has(checklistKey(cl))), [checklists, matchedKeys]);

  const isListOpen = (key: string, defaultOpen: boolean) => (key in openLists ? openLists[key] : defaultOpen);

  const persistChecks = async (next: CriticismChecks, showToast = false) => {
    setSavingChecks(true);
    setError('');
    try {
      const cur = sourceRef.current;
      const meta = { ...(cur.meta || {}), criticismChecks: next };
      const updated = await api.patch<SourceRecord>(`/api/projects/${projectId}/sources/${cur.id}`, { meta });
      if (updated && updated.id) {
        onSourceUpdated({ ...updated, meta });
      } else {
        onSourceUpdated({ ...cur, meta });
      }
      if (showToast) onToast('考证清单已保存');
    } catch (err) {
      setError(formatError(err));
    } finally {
      setSavingChecks(false);
    }
  };

  const updateCheckItem = (cl: ChecklistContribution, idx: number, patch: Partial<CheckItemState>, immediate: boolean) => {
    const key = checklistKey(cl);
    const prevItem = checks[key]?.[String(idx)] || { checked: false, note: '' };
    const next: CriticismChecks = {
      ...checks,
      [key]: {
        ...(checks[key] || {}),
        [String(idx)]: { ...prevItem, ...patch },
      },
    };
    setChecks(next);
    if (checksTimerRef.current) window.clearTimeout(checksTimerRef.current);
    if (immediate) {
      void persistChecks(next);
    } else {
      checksTimerRef.current = window.setTimeout(() => void persistChecks(next), 900);
    }
  };

  const saveMeta = async () => {
    setSavingMeta(true);
    setError('');
    try {
      const tags = Array.from(new Set(tagsText.split(/[,，、]/).map((t) => t.trim()).filter(Boolean)));
      const body = {
        author: author.trim(),
        genre: genre.trim(),
        editionTitle: editionTitle.trim(),
        editor: editor.trim(),
        publisher: publisher.trim(),
        publishPlace: publishPlace.trim(),
        publishYear: publishYear.trim(),
        editionNote: editionNote.trim(),
        compositionDateRaw: compositionDateRaw.trim(),
        eventDateRaw: eventDateRaw.trim(),
        archiveNo: archiveNo.trim(),
        sourceNote: sourceNote.trim(),
        tags,
        sourceRole: sourceRole.trim(),
        meta: { ...(sourceRef.current.meta || {}), criticismChecks: checks },
      };
      const updated = await api.patch<SourceRecord>(`/api/projects/${projectId}/sources/${source.id}`, body);
      if (updated && updated.id) onSourceUpdated(updated);
      else onSourceUpdated({ ...sourceRef.current, ...body, tags });
      setSavedAt(Date.now());
      onToast('材料考证信息已保存');
    } catch (err) {
      setError(formatError(err));
    } finally {
      setSavingMeta(false);
    }
  };

  const renderChecklist = (cl: ChecklistContribution, defaultOpen: boolean) => {
    const key = checklistKey(cl);
    const open = isListOpen(key, defaultOpen);
    return (
      <div key={key} className="rw-checklist">
        <button
          type="button"
          className="rw-checklist-head"
          onClick={() => setOpenLists((prev) => ({ ...prev, [key]: !open }))}
        >
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span>{cl.title}</span>
          <span className="rw-muted-text">{cl.items.length} 项</span>
        </button>
        {open && (
          <div className="rw-checklist-body">
            {cl.items.map((item, idx) => {
              const st = checks[key]?.[String(idx)] || { checked: false, note: '' };
              return (
                <div key={idx} className={`rw-check-item${st.checked ? ' rw-check-done' : ''}`}>
                  <label className="rw-check-label">
                    <input
                      type="checkbox"
                      checked={st.checked}
                      onChange={(e) => updateCheckItem(cl, idx, { checked: e.target.checked }, true)}
                    />
                    <span>{item}</span>
                  </label>
                  <input
                    className="rw-input rw-input-xs rw-check-note"
                    placeholder="核查备注（自动保存）"
                    value={st.note}
                    onChange={(e) => updateCheckItem(cl, idx, { note: e.target.value }, false)}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="rw-panel rw-panel-scroll">
      {error && <div className="rw-inline-error">{error}</div>}
      <div className="rw-section-head">
        <h4>版本与史料信息</h4>
        <div className="rw-inline-actions">
          {savedAt > 0 && <span className="rw-saved-hint"><Check size={12} /> 已保存</span>}
          <button type="button" className="rw-btn rw-btn-primary rw-btn-sm" onClick={saveMeta} disabled={savingMeta}>
            {savingMeta ? <Loader2 size={13} className="rw-spin" /> : <Save size={13} />} 保存
          </button>
        </div>
      </div>

      <label className="rw-field">
        <span className="rw-field-label">作者 / 撰人</span>
        <input className="rw-input" value={author} onChange={(e) => setAuthor(e.target.value)} />
      </label>
      <label className="rw-field">
        <span className="rw-field-label">文类（可输入或从常用文类选择）</span>
        <input className="rw-input" list="rw-genre-options" value={genre} onChange={(e) => setGenre(e.target.value)} placeholder="如：奏议、方志、正史" />
        <datalist id="rw-genre-options">
          {GENRES.map((g) => <option key={g} value={g} />)}
        </datalist>
      </label>
      <label className="rw-field">
        <span className="rw-field-label">版本题名</span>
        <input className="rw-input" value={editionTitle} onChange={(e) => setEditionTitle(e.target.value)} />
      </label>
      <div className="rw-form-grid">
        <label className="rw-field">
          <span className="rw-field-label">编者 / 校者</span>
          <input className="rw-input" value={editor} onChange={(e) => setEditor(e.target.value)} />
        </label>
        <label className="rw-field">
          <span className="rw-field-label">材料角色</span>
          <input className="rw-input" value={sourceRole} onChange={(e) => setSourceRole(e.target.value)} placeholder="如：原始史料" />
        </label>
      </div>
      <div className="rw-form-grid">
        <label className="rw-field">
          <span className="rw-field-label">出版地 / 刊刻地</span>
          <input className="rw-input" value={publishPlace} onChange={(e) => setPublishPlace(e.target.value)} />
        </label>
        <label className="rw-field">
          <span className="rw-field-label">出版年</span>
          <input className="rw-input" value={publishYear} onChange={(e) => setPublishYear(e.target.value)} />
        </label>
      </div>
      <label className="rw-field">
        <span className="rw-field-label">出版者 / 刊刻者</span>
        <input className="rw-input" value={publisher} onChange={(e) => setPublisher(e.target.value)} />
      </label>
      <label className="rw-field">
        <span className="rw-field-label">版本说明</span>
        <textarea className="rw-textarea" rows={2} value={editionNote} onChange={(e) => setEditionNote(e.target.value)} />
      </label>
      <div className="rw-form-grid">
        <label className="rw-field">
          <span className="rw-field-label">撰述 / 成书时间</span>
          <input className="rw-input" value={compositionDateRaw} onChange={(e) => setCompositionDateRaw(e.target.value)} />
        </label>
        <label className="rw-field">
          <span className="rw-field-label">所述事件时间</span>
          <input className="rw-input" value={eventDateRaw} onChange={(e) => setEventDateRaw(e.target.value)} />
        </label>
      </div>
      <label className="rw-field">
        <span className="rw-field-label">档案号 / 索书号</span>
        <input className="rw-input" value={archiveNo} onChange={(e) => setArchiveNo(e.target.value)} />
      </label>
      <label className="rw-field">
        <span className="rw-field-label">材料标签（逗号分隔）</span>
        <input className="rw-input" value={tagsText} onChange={(e) => setTagsText(e.target.value)} />
      </label>
      <label className="rw-field">
        <span className="rw-field-label">来源说明</span>
        <textarea className="rw-textarea" rows={2} value={sourceNote} onChange={(e) => setSourceNote(e.target.value)} />
      </label>
      <div className="rw-bottom-save">
        <button type="button" className="rw-btn rw-btn-primary rw-btn-sm" onClick={saveMeta} disabled={savingMeta}>
          保存考证信息
        </button>
      </div>

      <div className="rw-section-head rw-mt-lg">
        <h4>文类史料批判清单</h4>
        {savingChecks && <span className="rw-muted-text">自动保存中…</span>}
      </div>
      {checklists.length === 0 && <div className="rw-empty">当前没有插件提供史料批判清单。</div>}
      {checklists.length > 0 && matched.length > 0 && (
        <>
          <div className="rw-muted-text rw-mb-sm">按当前文类「{genre || '未填'}」与标签匹配到 {matched.length} 份清单：</div>
          {matched.map((cl, i) => renderChecklist(cl, i === 0))}
          {unmatched.length > 0 && (
            <div className="rw-mt-md">
              <div className="rw-muted-text rw-mb-sm">其他可手动启用的清单：</div>
              {unmatched.map((cl) => renderChecklist(cl, false))}
            </div>
          )}
        </>
      )}
      {checklists.length > 0 && matched.length === 0 && (
        <>
          <div className="rw-muted-text rw-mb-sm">未匹配到当前文类的专属清单，请从以下清单中手动展开使用：</div>
          {checklists.map((cl) => renderChecklist(cl, false))}
        </>
      )}
    </div>
  );
}
