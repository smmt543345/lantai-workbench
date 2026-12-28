import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Check } from 'lucide-react';

type PaletteId = 'warm-clay' | 'blue-porcelain' | 'ink-mono' | 'jade-celadon';

const PALETTES: Array<{
  id: PaletteId;
  name: string;
  sub: string;
  dots: string[];
  side: string;
  body: string;
}> = [
  {
    id: 'warm-clay',
    name: '赭陶',
    sub: '单色暖陶色块 · 织纹与回纹装饰（默认）',
    dots: ['#2f221a', '#b35335', '#f7f0e3'],
    side: 'linear-gradient(180deg,#2f221a,#241912)',
    body: '#e3d8c6',
  },
  {
    id: 'blue-porcelain',
    name: '青花',
    sub: '钴蓝釉面 · 冷瓷白卡片',
    dots: ['#173263', '#2457c5', '#ffffff'],
    side: 'linear-gradient(180deg,#183568,#102449)',
    body: '#ebf0f7',
  },
  {
    id: 'ink-mono',
    name: '玄墨',
    sub: '纯黑白灰 · 极简克制',
    dots: ['#202129', '#2c2f3a', '#ffffff'],
    side: 'linear-gradient(180deg,#202129,#14151b)',
    body: '#f0f0f3',
  },
  {
    id: 'jade-celadon',
    name: '青瓷',
    sub: '龙泉青绿 · 清润冷釉色',
    dots: ['#1a4338', '#1f7260', '#ffffff'],
    side: 'linear-gradient(180deg,#1a4338,#0f2c25)',
    body: '#eaf1ed',
  },
];

export function getInitialPalette(): PaletteId {
  try {
    const saved = localStorage.getItem('hw.palette') as PaletteId | null;
    if (saved && PALETTES.some((p) => p.id === saved)) return saved;
  } catch { /* ignore */ }
  return 'warm-clay';
}

export function applyPalette(id: PaletteId): void {
  document.documentElement.dataset.palette = id;
  try { localStorage.setItem('hw.palette', id); } catch { /* ignore */ }
}

export function PaletteSwitcher() {
  const [palette, setPalette] = useState<PaletteId>(() => {
    const current = document.documentElement.dataset.palette as PaletteId | undefined;
    return PALETTES.some((p) => p.id === current) ? (current as PaletteId) : getInitialPalette();
  });
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    document.documentElement.dataset.palette = palette;
    try { localStorage.setItem('hw.palette', palette); } catch { /* ignore */ }
  }, [palette]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const current = PALETTES.find((p) => p.id === palette) || PALETTES[0];

  return (
    <div className="palette-select-wrap" ref={rootRef}>
      <button
        type="button"
        className="palette-trigger"
        onClick={() => setOpen((v) => !v)}
        title="切换界面配色主题"
        aria-expanded={open}
      >
        <span className="palette-dots">
          {current.dots.map((c, i) => <i key={i} style={{ background: c }} />)}
        </span>
        <span>{current.name}</span>
        <ChevronDown size={12} />
      </button>

      {open && (
        <div className="palette-popover" role="menu" aria-label="选择配色主题">
          {PALETTES.map((p) => {
            const active = p.id === palette;
            return (
              <button
                key={p.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`palette-option${active ? ' active' : ''}`}
                onClick={() => { setPalette(p.id); setOpen(false); }}
              >
                <span className="palette-thumb" style={{ background: p.body }}>
                  <span className="palette-thumb-side" style={{ background: p.side }} />
                  <span className="palette-thumb-body">
                    <span className="palette-thumb-line" />
                    <span className="palette-thumb-line short" />
                  </span>
                  <span className="palette-thumb-dot" style={{ background: p.dots[1] }} />
                </span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <div className="palette-opt-name">{p.name}</div>
                  <div className="palette-opt-sub">{p.sub}</div>
                </span>
                {active && <Check size={14} color="var(--p-accent)" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
