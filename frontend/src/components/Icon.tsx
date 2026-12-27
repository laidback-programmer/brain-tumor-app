const paths = {
  upload: 'M12 16V3m-5 5 5-5 5 5M4 16v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4',
  check: 'm5 12 4 4L19 6',
  close: 'm6 6 12 12M6 18 18 6',
  reset: 'M3 10a9 9 0 1 1 2 8M3 4v6h6',
  chevron: 'm6 9 6 6 6-6',
  info: 'M12 11v6m0-10v.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  download: 'M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4',
  scan: 'M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5M3 12h18',
  alert: 'm12 3 10 18H2L12 3m0 6v5m0 3v.01',
  disconnected: 'm3 3 18 18M2 8a16 16 0 0 1 2.4-1.7m4-1.5A16 16 0 0 1 22 8M5 12a11 11 0 0 1 3-1.8m5.4-1A11 11 0 0 1 19 12m-11 4a6 6 0 0 1 5-1.5M12 20h.01',
} as const;
export function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}
