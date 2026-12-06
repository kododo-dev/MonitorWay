import { describe, expect, it } from 'vitest';
import type { EntryRow } from '../api/api.model';
import { appendNew, Cut, isMergedSource, prependNew } from './rows';

const row = (id: number): EntryRow => ({
  id,
  timestamp: null,
  level: 'Information',
  category: null,
  message: `entry ${id}`,
  hasException: false,
  traceId: null,
});

const ids = (rows: EntryRow[]) => rows.map(r => r.id);

describe('appendNew', () => {
  it('keeps a newer entry of a merged source whose id is lower than the last one', () => {
    // Member 1 at offset 5000 was shown last; member 0 then wrote at offset 100.
    const shown = [row(5000 * 1024 + 1)];
    expect(ids(appendNew(shown, [row(100 * 1024)]))).toEqual([5000 * 1024 + 1, 100 * 1024]);
  });

  it('drops what is already shown, as after the stream reconnects', () => {
    const shown = [row(1), row(2), row(3)];
    expect(ids(appendNew(shown, [row(2), row(3), row(4), row(4)]))).toEqual([1, 2, 3, 4]);
  });

  it('returns the same rows when nothing is new', () => {
    const shown = [row(1)];
    expect(appendNew(shown, [row(1)])).toBe(shown);
    expect(appendNew(shown, [])).toBe(shown);
  });
});

describe('prependNew', () => {
  it('keeps older entries whatever their ids', () => {
    const shown = [row(10), row(3)];
    expect(ids(prependNew([row(20), row(10)], shown))).toEqual([20, 10, 3]);
  });

  it('returns the same rows when nothing is new', () => {
    const shown = [row(1)];
    expect(prependNew([row(1)], shown)).toBe(shown);
  });
});

describe('Cut', () => {
  it('keeps rows dropped from the start out when the stream sends them again after reconnecting', () => {
    // Rows 1 to 5 were shown, 1 and 2 dropped to stay under the limit; the stream then replays from the start.
    const cut = new Cut(false);
    cut.add([row(1), row(2)]);
    const shown = [row(3), row(4), row(5)];
    expect(ids(appendNew(shown, [row(1), row(2), row(3), row(6)], cut))).toEqual([3, 4, 5, 6]);
  });

  it('keeps each member of a merged source apart', () => {
    const cut = new Cut(true);
    // Member 1 dropped up to its offset 5000, member 0 up to offset 10.
    cut.add([row(5000 * 1024 + 1), row(10 * 1024)]);
    expect(cut.covers(4000 * 1024 + 1)).toBe(true);
    expect(cut.covers(5001 * 1024 + 1)).toBe(false);
    // A later entry of member 0 has a lower id than member 1's dropped one, and is still new.
    expect(cut.covers(11 * 1024)).toBe(false);
    expect(cut.covers(10 * 1024)).toBe(true);
    expect(cut.covers(100 * 1024 + 2)).toBe(false);
  });

  it('knows merged sources by their ids', () => {
    expect(isMergedSource('file-a,file-b')).toBe(true);
    expect(isMergedSource('merged-0123456789ab')).toBe(true);
    expect(isMergedSource('memory')).toBe(false);
    expect(isMergedSource('file-a')).toBe(false);
  });
});
