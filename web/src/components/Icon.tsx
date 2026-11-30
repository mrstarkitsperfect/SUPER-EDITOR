// Small line icons (24px grid, drawn with the current text color).
const PATHS: Record<string, string> = {
  select: 'M5 3l13 8-6 1.5L9 19z',
  blade: 'M4 20L15 9M14 4l6 6-5 1-2-2zM4 20h5',
  split: 'M12 3v18M7 8l-3 4 3 4M17 8l3 4-3 4',
  copy: 'M8 8h11v12H8zM5 16V4h11',
  cut: 'M6 6a2.5 2.5 0 1 0 0 .01M6 18a2.5 2.5 0 1 0 0 .01M8 7.5L20 18M8 16.5L20 6',
  paste: 'M9 4h6v3H9zM7 5H5v16h14V5h-2M9 12h6M9 16h4',
  duplicate: 'M4 4h11v11H4zM9 9h11v11H9zM14.5 12v5M12 14.5h5',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  gaps: 'M3 6v12M21 6v12M7 12h4M9 10l2 2-2 2M17 12h-4M15 10l-2 2 2 2',
  magnet: 'M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4zM6 8h4M14 8h4',
  'add-video': 'M3 6h12v12H3zM15 10l5-3v10l-5-3M7 12h4M9 10v4',
  'add-audio': 'M3 12h2M7 8v8M11 5v14M15 9v6M19 16v5M16.5 18.5h5',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  storage: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  sync: 'M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4',
}

export function Icon({ name, size = 16 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg className="icon-svg" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name] ?? ''} />
    </svg>
  )
}
