import { useId, type ReactElement } from 'react';

export interface IconProps {
  size?: number;
  active?: boolean;
  className?: string;
}

export function LantaiMark({ size = 40, className }: { size?: number; className?: string }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} role="img" aria-label="兰台图标" style={{ display: 'block', flexShrink: 0 }}>
      <defs>
        <linearGradient id={`glaze${uid}`} x1="10" y1="6" x2="54" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--mark-stop1, #c86b43)" />
          <stop offset="52%" stopColor="var(--mark-stop2, #a64728)" />
          <stop offset="100%" stopColor="var(--mark-stop3, #7a2b18)" />
        </linearGradient>
        <radialGradient id={`glow${uid}`} cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(24 14) rotate(52) scale(46 38)">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.3" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
        <filter id={`lift${uid}`} x="-20%" y="-20%" width="140%" height="145%">
          <feDropShadow dx="0" dy="1.4" stdDeviation="1.3" floodColor="#071636" floodOpacity="0.34" />
        </filter>
      </defs>
      <rect x="3" y="3" width="58" height="58" rx="15.5" fill={`url(#glaze${uid})`} />
      <rect x="3" y="3" width="58" height="58" rx="15.5" fill={`url(#glow${uid})`} />
      <rect x="4.1" y="4.1" width="55.8" height="55.8" rx="14.5" stroke="#ffffff" strokeOpacity="0.3" strokeWidth="1.2" />
      <rect x="11" y="11" width="42" height="42" rx="10.5" fill="#ffffff" fillOpacity="0.045" stroke="#f6f9ff" strokeOpacity="0.36" strokeWidth="1.3" />
      <g fill="var(--mark-glyph, #fff5e8)" filter={`url(#lift${uid})`}>
        <path d="M22.3 17.5C24.6 19.2 27.6 22.2 28.8 24.5C28.2 25 27.6 24.8 26.7 24.1C24.9 22.6 23.4 20.2 22.3 17.5Z" />
        <path d="M41.7 17.5C39.4 19.2 36.4 22.2 35.2 24.5C35.8 25 36.4 24.8 37.3 24.1C39.1 22.6 40.6 20.2 41.7 17.5Z" />
      </g>
      <g stroke="var(--mark-glyph, #fff5e8)" strokeLinecap="round" filter={`url(#lift${uid})`}>
        <path d="M22.4 30.8H41.6" strokeWidth="4.0" />
        <path d="M20.8 37.5H43.2" strokeWidth="4.2" />
        <path d="M18.8 44.2H45.2" strokeWidth="4.3" />
      </g>
    </svg>
  );
}

function IconFrame({ size = 20, className, children }: IconProps & { children: ReactElement | ReactElement[] }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" style={{ display: 'block', flexShrink: 0 }}>
      {children}
    </svg>
  );
}

const S = {
  stroke: 'currentColor',
  strokeWidth: 1.65,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

export function IconLibrary(p: IconProps) {
  return (
    <IconFrame {...p}>
      <rect x="3.5" y="3.2" width="17" height="17.6" rx="2.7" fill="currentColor" fillOpacity="0.12" {...S} />
      <path d="M6.6 3.6V20.4" {...S} strokeWidth="1.3" />
      <rect x="8.4" y="6.2" width="6.5" height="10.6" rx="1.3" fill="var(--icon-accent, #2457c5)" fillOpacity="0.92" />
      <path d="M10 8.7h3.2M10 11.4h3.2" stroke="#ffffff" strokeWidth="1.15" strokeLinecap="round" />
      <path d="M8.4 18.1h6.5" {...S} strokeWidth="1.25" />
    </IconFrame>
  );
}

export function IconReader(p: IconProps) {
  return (
    <IconFrame {...p}>
      <path d="M12 6.4C9.7 4.8 5.5 4.7 3 5.4v13.1c2.5-.7 6.7-.6 9 1.1 2.3-1.7 6.5-1.8 9-1.1V5.4c-2.5-.7-6.7-.6-9 1Z" fill="currentColor" fillOpacity="0.12" {...S} />
      <path d="M12 6.4v13.2M5.7 8.8c1.3-.2 2.6-.1 3.8.3M5.7 11.8c1.3-.2 2.6-.1 3.8.3" {...S} strokeWidth="1.25" />
      <path d="M14.4 4.5h2.9v6.8l-1.45-1.8-1.45 1.8V4.5Z" fill="var(--icon-accent, #2457c5)" stroke="var(--icon-accent, #2457c5)" strokeWidth="0.9" strokeLinejoin="round" />
    </IconFrame>
  );
}

export function IconExcerpt(p: IconProps) {
  return (
    <IconFrame {...p}>
      <path d="M4 5.4c0-1.2.9-2.2 2.1-2.2h8.4l5.5 5.5v10c0 1.2-.9 2.1-2.1 2.1H6.1c-1.2 0-2.1-.9-2.1-2.1V5.4Z" fill="currentColor" fillOpacity="0.11" {...S} />
      <path d="M14.2 3.4v4.2c0 .6.4 1 1 1h4.4" {...S} strokeWidth="1.2" />
      <path d="M7.2 8.2c-1.3.2-2 1-1.9 2.2.1.7.6 1.1 1.2 1.1.7 0 1.1-.5 1.1-1.1 0-.6-.4-1-1-1 .1-.4.5-.8 1-.9l-.4-.3Zm3.3 0c-1.3.2-2 1-1.9 2.2.1.7.6 1.1 1.2 1.1.7 0 1.1-.5 1.1-1.1 0-.6-.4-1-1-1 .1-.4.5-.8 1-.9l-.4-.3Z" fill="var(--icon-accent, #2457c5)" />
      <path d="M6.5 14h10.6M6.5 16.9h6.8" {...S} strokeWidth="1.35" />
    </IconFrame>
  );
}

export function IconTestimony(p: IconProps) {
  return (
    <IconFrame {...p}>
      <rect x="3.4" y="3.6" width="4.1" height="16.8" rx="1.3" fill="currentColor" fillOpacity="0.1" {...S} />
      <rect x="9.95" y="2.8" width="4.1" height="18.4" rx="1.3" fill="currentColor" fillOpacity="0.18" {...S} />
      <rect x="16.5" y="3.6" width="4.1" height="16.8" rx="1.3" fill="currentColor" fillOpacity="0.1" {...S} />
      <path d="M2.4 7.6c5.8.6 13.4.6 19.2 0M2.4 16.4c5.8.6 13.4.6 19.2 0" {...S} strokeWidth="1.25" />
      <circle cx="12" cy="12" r="1.8" fill="var(--icon-accent, #2457c5)" />
    </IconFrame>
  );
}

export function IconClaim(p: IconProps) {
  return (
    <IconFrame {...p}>
      <rect x="3.2" y="3.2" width="17.6" height="17.6" rx="3" fill="currentColor" fillOpacity="0.1" {...S} />
      <path d="M8.8 3.8v16.4M15.2 3.8v16.4M3.8 8.8h16.4M3.8 15.2h16.4" {...S} strokeWidth="1" opacity="0.42" />
      <rect x="7.6" y="7.6" width="8.8" height="8.8" rx="1.8" fill="var(--icon-accent, #2457c5)" />
      <path d="M9.7 12h4.6M12 9.7v4.6" stroke="#ffffff" strokeWidth="1.55" strokeLinecap="round" />
    </IconFrame>
  );
}

export function IconCompare(p: IconProps) {
  return (
    <IconFrame {...p}>
      <rect x="2.8" y="4.6" width="10.6" height="14.8" rx="2" fill="currentColor" fillOpacity="0.14" {...S} />
      <path d="M5.3 8.4h5.4M5.3 11.5h5.4M5.3 14.6h3.4" {...S} strokeWidth="1.2" />
      <rect x="10.6" y="3.2" width="10.6" height="16.2" rx="2" fill="currentColor" fillOpacity="0.05" {...S} />
      <rect x="12.6" y="10.2" width="6.6" height="3.1" rx="1.1" fill="var(--icon-accent, #2457c5)" fillOpacity="0.28" />
      <path d="M12.8 11.8l1.3 1.3 2.4-2.4" stroke="var(--icon-accent, #2457c5)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M12.6 6.8h6.4M12.6 16.4h5.2" {...S} strokeWidth="1.2" />
    </IconFrame>
  );
}

export function IconDraft(p: IconProps) {
  return (
    <IconFrame {...p}>
      <path d="M18.8 3.2l2 2-8.6 8.6-2-2 8.6-8.6Z" fill="currentColor" fillOpacity="0.16" {...S} />
      <path d="M11.3 12.7l-1.4 1.4-1.6-1.6 1.4-1.4" stroke="var(--icon-accent, #2457c5)" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M9.9 14c-2.1.2-3.9 1.8-4.6 4 2.3-.3 4.1-1.3 4.6-2.9" fill="currentColor" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
      <path d="M4.4 20c3.8-1.1 7.6.9 14.8-1.5" stroke="var(--icon-accent, #2457c5)" strokeWidth="1.75" strokeLinecap="round" fill="none" />
    </IconFrame>
  );
}

export function IconSearch(p: IconProps) {
  return (
    <IconFrame {...p}>
      <circle cx="10.2" cy="10.2" r="6.7" fill="currentColor" fillOpacity="0.13" {...S} strokeWidth="1.75" />
      <path d="M15.2 15.2L20.8 20.8" {...S} strokeWidth="2.4" />
      <path d="M6.7 8.6a4 4 0 0 1 3-2.9" {...S} strokeWidth="1.3" />
      <circle cx="10.9" cy="10.9" r="1.7" fill="var(--icon-accent, #2457c5)" />
    </IconFrame>
  );
}

export function IconPlugins(p: IconProps) {
  return (
    <IconFrame {...p}>
      <path d="M9.2 3.4h5.6v17.2H9.2z" fill="currentColor" fillOpacity="0.1" {...S} />
      <path d="M3.2 9.2h7.2m3.2 0h7.2M3.2 14.8h7.2m3.2 0h7.2" {...S} strokeWidth="2.2" />
      <path d="M3.4 9.2h6.4v5.6H3.4a1 1 0 0 1-1-1v-3.6c0-.5.4-1 1-1ZM20.6 9.2h-6.4v5.6h6.4c.6 0 1-.5 1-1v-3.6c0-.5-.4-1-1-1Z" fill="currentColor" fillOpacity="0.12" {...S} strokeWidth="1.35" />
      <rect x="9.2" y="9.2" width="5.6" height="5.6" rx="1.2" fill="var(--icon-accent, #2457c5)" />
    </IconFrame>
  );
}

export const NAV_CUSTOM_ICONS: Record<string, (p: IconProps) => ReactElement> = {
  library: IconLibrary,
  reader: IconReader,
  excerpts: IconExcerpt,
  testimonies: IconTestimony,
  claims: IconClaim,
  compare: IconCompare,
  draft: IconDraft,
  search: IconSearch,
  plugins: IconPlugins,
};
