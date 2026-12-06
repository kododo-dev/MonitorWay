import { describe, expect, it } from 'vitest';
import type { SpanInfo } from '../api/api.model';
import { axisTicks, formatMs, mergeNewest, readNewest, visibleRows, waterfall } from './traces';

const span = (spanId: string, parentSpanId: string | null, offsetMs: number): SpanInfo => ({
  spanId, parentSpanId, offsetMs, name: spanId, kind: 'Internal', start: '', durationMs: 1, status: 'Unset',
  statusDescription: null, service: null, scope: null, attributes: [], events: [], links: [],
});

describe('waterfall', () => {
  it('orders spans as a tree, children by start', () => {
    const rows = waterfall([span('b', 'root', 5), span('root', null, 0), span('a', 'root', 1), span('a1', 'a', 2)]);
    expect(rows.map(r => `${r.span.spanId}:${r.depth}`)).toEqual(['root:0', 'a:1', 'a1:2', 'b:1']);
    expect(rows[0].descendants).toBe(3);
    expect(rows[1].descendants).toBe(1);
  });

  it('starts a tree for a span whose parent is missing', () => {
    const rows = waterfall([span('root', null, 0), span('orphan', 'elsewhere', 3)]);
    expect(rows.map(r => `${r.span.spanId}:${r.depth}`)).toEqual(['root:0', 'orphan:0']);
  });

  it('hides the descendants of collapsed spans', () => {
    const rows = waterfall([span('root', null, 0), span('a', 'root', 1), span('a1', 'a', 2), span('b', 'root', 3)]);
    expect(visibleRows(rows, new Set(['a'])).map(r => r.span.spanId)).toEqual(['root', 'a', 'b']);
    expect(visibleRows(rows, new Set(['root'])).map(r => r.span.spanId)).toEqual(['root']);
  });
});

describe('formatMs', () => {
  it('picks a readable unit', () => {
    expect(formatMs(0.25)).toBe('250 µs');
    expect(formatMs(4.5)).toBe('4.50 ms');
    expect(formatMs(42.25)).toBe('42.3 ms');
    expect(formatMs(420)).toBe('420 ms');
    expect(formatMs(1240)).toBe('1.24 s');
    expect(formatMs(125_000)).toBe('2 min 5 s');
  });
});

describe('axisTicks', () => {
  it('uses a round step', () => {
    expect(axisTicks(1000)).toEqual([0, 200, 400, 600, 800, 1000]);
    expect(axisTicks(37)).toEqual([0, 10, 20, 30]);
  });
});

describe('readNewest', () => {
  const row = (id: number, traceId = `t${id}`) => ({ id, traceId });
  // Stored ids 1..250, newest first, in pages of 100.
  const pages = (before?: number) => {
    const top = (before ?? 251) - 1;
    const traces = Array.from({ length: Math.min(100, top) }, (_, i) => row(top - i));
    return Promise.resolve({ traces, hasMore: traces.length > 0 && traces[traces.length - 1].id > 1 });
  };

  it('reads back to the newest row shown', async () => {
    const { fresh, gap } = await readNewest(pages, 120, 5);
    expect(fresh.map(r => r.id)).toEqual(Array.from({ length: 130 }, (_, i) => 250 - i));
    expect(gap).toBe(false);
  });

  it('tells when more were stored than it reads', async () => {
    const { fresh, gap } = await readNewest(pages, 10, 2);
    expect(fresh).toHaveLength(200);
    expect(gap).toBe(true);
  });

  it('reads one page when everything is new', async () => {
    const { fresh, gap } = await readNewest(pages, -1, 1);
    expect(fresh).toHaveLength(100);
    expect(gap).toBe(true);
  });

  it('merges a trace stored again under a new id', () => {
    expect(mergeNewest([row(5, 'a'), row(4, 'b')], [row(6, 'b')]).map(r => r.traceId)).toEqual(['b', 'a']);
  });
});
