import type { EntryRow } from '../api/api.model';

/**
 * Entries not among `rows` yet, by id. Ids of a merged source are positions within its files, so a later entry can
 * have a lower id than the last one shown: comparing with the last id would drop it.
 */
function unseen(rows: readonly EntryRow[], entries: readonly EntryRow[]): EntryRow[] {
  if (!entries.length) return [];
  const seen = new Set(rows.map(r => r.id));
  const fresh: EntryRow[] = [];
  for (const entry of entries) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    fresh.push(entry);
  }
  return fresh;
}

/**
 * `rows` followed by the entries not shown yet; `rows` itself when there are none. Entries at or below `cut`, rows
 * dropped from the start of the list, are not shown again.
 */
export function appendNew(rows: EntryRow[], entries: readonly EntryRow[], cut?: Cut): EntryRow[] {
  const fresh = unseen(rows, cut ? entries.filter(e => !cut.covers(e.id)) : entries);
  return fresh.length ? rows.concat(fresh) : rows;
}

/** The entries not shown yet followed by `rows`; `rows` itself when there are none. */
export function prependNew(entries: readonly EntryRow[], rows: EntryRow[]): EntryRow[] {
  const fresh = unseen(rows, entries);
  return fresh.length ? fresh.concat(rows) : rows;
}

/** Members a merged source can have; its ids are a member's own id times this plus the member's index. */
const MAX_MEMBERS = 1024;

/** Whether the ids of a source are those of a merged source: several sources chosen together, or one merged on the server. */
export function isMergedSource(sourceId: string): boolean {
  return sourceId.includes(',') || sourceId.startsWith('merged-');
}

/**
 * Where rows were dropped from the start of the list: for each member of a merged source (or the source itself), the
 * highest id dropped. A member's own ids grow as it is written, so a later entry is always above it.
 */
export class Cut {
  private readonly highest = new Map<number, number>();
  private readonly merged: boolean;

  constructor(merged: boolean) {
    this.merged = merged;
  }

  private split(id: number): [number, number] {
    return this.merged ? [id % MAX_MEMBERS, Math.floor(id / MAX_MEMBERS)] : [0, id];
  }

  /** Records rows dropped from the start of the list. */
  add(rows: readonly EntryRow[]): void {
    for (const row of rows) {
      const [member, id] = this.split(row.id);
      if (id > (this.highest.get(member) ?? -1)) this.highest.set(member, id);
    }
  }

  /** Whether an entry is at or before the place rows were dropped from, so it was dropped or came before them. */
  covers(id: number): boolean {
    const [member, own] = this.split(id);
    const highest = this.highest.get(member);
    return highest !== undefined && own <= highest;
  }
}
