/**
 * Where a chart starts: at the first period with data, one empty period before it, so an application started a few
 * minutes ago is not squeezed into the right edge of an hour. 0 when the data fills the range.
 */
export function firstDataIndex(length: number, has: (index: number) => boolean): number {
  for (let i = 0; i < length; i++) if (has(i)) return i > 1 ? i - 1 : 0;
  return 0;
}

/** When the data starts, with the day too when the range is longer than a day or the start is not today. */
export function formatDataStart(seconds: number, rangeSeconds: number, lang: string): string {
  const d = new Date(seconds * 1000);
  const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  if (rangeSeconds <= 86_400 && d.toDateString() === new Date().toDateString()) return time;
  return `${new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(d)} ${time}`;
}
