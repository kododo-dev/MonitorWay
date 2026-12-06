using Kododo.MonitorWay.Core.Model;
using Microsoft.Extensions.Logging;

namespace Kododo.MonitorWay.Memory;

/// <summary>
/// Entries of one retention pool, ordered by id. Appends go to the tail and evictions remove from the
/// head, in segments of <see cref="SegmentSize"/> entries so the storage shrinks after a burst.
/// Not thread-safe: <see cref="MemoryLogBuffer"/> serializes all access under its lock.
/// </summary>
internal sealed class RetentionPool
{
    private const int SegmentShift = 10;
    private const int SegmentSize = 1 << SegmentShift;
    private const int SegmentMask = SegmentSize - 1;

    private readonly List<Slot[]> _segments = [];
    private int _head;

    public RetentionPool(IReadOnlyList<LogLevel> levels, int? maxEntries, long? maxBytes, TimeSpan? maxAge)
    {
        Levels = levels;
        LowestLevel = levels.Min();
        MaxEntries = maxEntries;
        MaxBytes = maxBytes;
        MaxAge = maxAge;
    }

    public IReadOnlyList<LogLevel> Levels { get; }
    public LogLevel LowestLevel { get; }
    public int? MaxEntries { get; }
    public long? MaxBytes { get; }
    public TimeSpan? MaxAge { get; }

    public int Count { get; private set; }
    public long Bytes { get; private set; }
    public long Evicted { get; private set; }
    public int[] LevelCounts { get; } = new int[(int)LogLevel.None];

    public LogEntry Oldest => At(0).Entry;

    /// <param name="received">When the entry was received; retention by age counts from it, not from the entry's own time.</param>
    public void Append(LogEntry entry, int size, DateTimeOffset received)
    {
        // Entries arrive in the order of their ids; a clock that steps back must not make the pool unordered by time.
        var ticks = Math.Max(received.UtcTicks, _lastReceived);
        _lastReceived = ticks;

        var position = _head + Count;
        if (position >> SegmentShift == _segments.Count)
            _segments.Add(new Slot[SegmentSize]);
        _segments[position >> SegmentShift][position & SegmentMask] = new Slot(entry, size, ticks);

        Count++;
        Bytes += size;
        LevelCounts[(int)entry.Level]++;
    }

    private long _lastReceived;

    /// <summary>Removes the oldest entry and returns its size.</summary>
    public int RemoveOldest()
    {
        ref var slot = ref _segments[0][_head];
        var size = slot.Size;
        LevelCounts[(int)slot.Entry.Level]--;
        slot = default;

        Count--;
        Bytes -= size;
        Evicted++;

        if (++_head == SegmentSize)
        {
            _segments.RemoveAt(0);
            _head = 0;
        }
        else if (Count == 0)
        {
            _head = 0;
        }

        return size;
    }

    /// <summary>Whether the pool is over its entry or byte limit.</summary>
    public bool IsOverLimit =>
        Count > 0 && (Count > MaxEntries || Bytes > MaxBytes);

    /// <summary>Whether the oldest entry was received longer than <see cref="MaxAge"/> before <paramref name="now"/>.</summary>
    public bool IsOldestExpired(DateTimeOffset now) => Count > 0 && FirstKept(now) > 0;

    /// <summary>
    /// Index of the first entry received within <see cref="MaxAge"/> before <paramref name="now"/>. Entries are received
    /// in the order of their ids, so the expired ones are always the oldest, waiting for the timer to remove them; their
    /// own times, which can be anything a sender put there, play no part.
    /// </summary>
    private int FirstKept(DateTimeOffset now)
    {
        if (MaxAge is not { } maxAge || Count == 0)
            return 0;
        var limit = now.UtcTicks - Math.Min(maxAge.Ticks, now.UtcTicks);
        if (At(0).Received >= limit)
            return 0;
        int low = 0, high = Count;
        while (low < high)
        {
            var mid = (low + high) >>> 1;
            if (At(mid).Received < limit)
                low = mid + 1;
            else
                high = mid;
        }
        return low;
    }

    /// <summary>Copies up to <paramref name="max"/> entries with an id lower than <paramref name="beforeId"/>, newest first.</summary>
    /// <param name="next">Where the next copy continues.</param>
    /// <returns>Whether there may be more entries beyond <paramref name="next"/>.</returns>
    public bool CopyBefore(long beforeId, int max, DateTimeOffset now, List<LogEntry> destination, out long next)
    {
        next = beforeId;
        var first = FirstKept(now);
        for (var i = LowerBound(beforeId) - 1; i >= first; i--)
        {
            if (max-- == 0)
                return true;
            var entry = At(i).Entry;
            next = entry.Id;
            destination.Add(entry);
        }
        return false;
    }

    /// <summary>Copies up to <paramref name="max"/> entries with an id higher than <paramref name="afterId"/>, oldest first.</summary>
    /// <param name="next">Where the next copy continues.</param>
    /// <returns>Whether there may be more entries beyond <paramref name="next"/>.</returns>
    public bool CopyAfter(long afterId, int max, DateTimeOffset now, List<LogEntry> destination, out long next)
    {
        next = afterId;
        for (var i = Math.Max(LowerBound(afterId + 1), FirstKept(now)); i < Count; i++)
        {
            if (max-- == 0)
                return true;
            var entry = At(i).Entry;
            next = entry.Id;
            destination.Add(entry);
        }
        return false;
    }

    /// <summary>Calls <paramref name="action"/> for each entry not expired at <paramref name="now"/>, oldest first.</summary>
    public void ForEach(DateTimeOffset now, Action<LogEntry> action)
    {
        for (var i = FirstKept(now); i < Count; i++)
            action(At(i).Entry);
    }

    /// <summary>The entry with the id, unless it expired at <paramref name="now"/>.</summary>
    public LogEntry? Find(long id, DateTimeOffset now)
    {
        var index = LowerBound(id);
        return index < Count && index >= FirstKept(now) && At(index).Entry.Id == id ? At(index).Entry : null;
    }
    /// <summary>Index of the first entry with an id greater than or equal to <paramref name="id"/>.</summary>
    private int LowerBound(long id)
    {
        int low = 0, high = Count;
        while (low < high)
        {
            var mid = (low + high) >>> 1;
            if (At(mid).Entry.Id < id)
                low = mid + 1;
            else
                high = mid;
        }
        return low;
    }

    private ref Slot At(int index)
    {
        var position = _head + index;
        return ref _segments[position >> SegmentShift][position & SegmentMask];
    }

    private record struct Slot(LogEntry Entry, int Size, long Received);
}
