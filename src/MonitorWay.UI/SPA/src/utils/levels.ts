import type { Level } from '../api/api.model';

export const LEVEL_SHORT: Record<Level | 'None', string> = {
  Trace: 'TRC',
  Debug: 'DBG',
  Information: 'INF',
  Warning: 'WRN',
  Error: 'ERR',
  Critical: 'CRT',
  None: '???',
};

// The colors of the shell's theme; only what needs attention stands out.
const PLAIN = { dark: '#a7aeb9', light: '#565d68' };
const LEVEL_COLOR: Record<Level | 'None', { dark: string; light: string }> = {
  Trace: PLAIN,
  Debug: PLAIN,
  Information: PLAIN,
  Warning: { dark: '#f3c878', light: '#7a4b00' },
  Error: { dark: '#ffaaa3', light: '#a61b1b' },
  Critical: { dark: '#ffaaa3', light: '#a61b1b' },
  None: PLAIN,
};

export const levelColor = (level: Level | 'None', isDark: boolean) =>
  isDark ? LEVEL_COLOR[level].dark : LEVEL_COLOR[level].light;

/** Rows of errors and critical entries get a tinted background, so they stand out while scrolling. */
export const levelRowTint = (level: Level | 'None', isDark: boolean): string | undefined => {
  if (level === 'Critical') return isDark ? 'rgba(255, 170, 163, 0.2)' : 'rgba(166, 27, 27, 0.14)';
  if (level === 'Error') return isDark ? 'rgba(255, 170, 163, 0.1)' : 'rgba(166, 27, 27, 0.07)';
  if (level === 'Warning') return isDark ? 'rgba(243, 200, 120, 0.07)' : 'rgba(122, 75, 0, 0.06)';
  return undefined;
};
