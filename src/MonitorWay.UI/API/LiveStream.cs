using System.Globalization;
using System.Text;
using System.Text.Json;
using Kododo.MonitorWay.Core.Model;
using Kododo.MonitorWay.Querying;
using Kododo.MonitorWay.Sources;
using Kododo.MonitorWay.UI.DTO;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace Kododo.MonitorWay.UI.API;

/// <summary>
/// Server-sent events with entries appended to a source.
/// </summary>
/// <remarks>
/// Query string: <c>source</c>, <c>after</c> (last id the client has), <c>version</c> (the source's version the client
/// read <c>after</c> from; another one leads to a reset), and the filter
/// <c>levels</c> (comma separated), <c>text</c>, <c>regex</c>, <c>caseSensitive</c>, <c>from</c>, <c>to</c>,
/// and <c>category</c> / <c>excludedCategory</c> repeated once per category.
/// Events: <c>entry</c> with an <see cref="EntryRow"/>; <c>gap</c> with the number of entries skipped
/// because the client did not keep up; <c>reset</c> when the source's earlier ids became invalid
/// (a file was truncated or replaced, the application restarted with an empty buffer) and the client should load the
/// source again.
/// Events carry an <c>id</c>, the position reached; a stream the browser opens again after a lost connection sends it as
/// <c>Last-Event-ID</c> and continues from there instead of from <c>after</c>. The stream sends its position as soon as
/// it opens, so a reconnect before the first entry does not fall back to <c>after</c>. The position names the source's version,
/// so one of an earlier buffer or file leads to a reset instead of a silent wait: <c>p</c> for the memory buffer and
/// <c>f</c> for a file (see <see cref="FormatCursor"/>), <c>m</c> with the place reached in each member for a merged
/// source (see <see cref="FormatPositions"/>).
/// </remarks>
internal static class LiveStream
{
    private const int BatchSize = 500;
    private static readonly TimeSpan HeartbeatInterval = TimeSpan.FromSeconds(15);
    private static readonly TimeSpan FilePollInterval = TimeSpan.FromMilliseconds(500);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static async Task HandleAsync(HttpContext context)
    {
        var request = context.Request.Query;
        var sourceId = request["source"].ToString() is { Length: > 0 } id ? id : MemorySource.SourceId;
        var sources = context.RequestServices.GetRequiredService<LogSources>();
        if (sources.Find(sourceId) is not { } source)
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }

        LogQueryMatcher matcher;
        try
        {
            matcher = LogQueryMatcher.Create(ParseQuery(request).ToLogQuery());
        }
        catch (ArgumentException e)
        {
            context.Response.StatusCode = StatusCodes.Status400BadRequest;
            await context.Response.WriteAsync(e.Message, context.RequestAborted);
            return;
        }

        context.Response.Headers.ContentType = "text/event-stream";
        context.Response.Headers.CacheControl = "no-cache";
        context.Response.Headers["X-Accel-Buffering"] = "no";

        var after = long.TryParse(request["after"], CultureInfo.InvariantCulture, out var value) ? value : (long?)null;
        // Read as a JavaScript number: a version past 2^53 comes back rounded, and is compared as one.
        var expected = double.TryParse(request["version"], NumberStyles.Float, CultureInfo.InvariantCulture, out var known)
            ? known
            : (double?)null;
        var lastEventId = context.Request.Headers["Last-Event-ID"].ToString();
        // The stream ends when the client disconnects or the application stops: the host waits for open requests
        // before it stops, and a stream left open would hold it until its shutdown timeout.
        using var ended = CancellationTokenSource.CreateLinkedTokenSource(
            context.RequestAborted,
            context.RequestServices.GetService<IHostApplicationLifetime>()?.ApplicationStopping ?? CancellationToken.None);
        var cancellationToken = ended.Token;
        try
        {
            if (source is MemorySource memory)
                await StreamMemoryAsync(context, memory, matcher, after, expected, lastEventId, cancellationToken);
            else if (source is MergedSource merged)
                await StreamMergedAsync(context, merged, () => sources.Find(sourceId), matcher, after, expected, lastEventId, cancellationToken);
            else
                await StreamPolledAsync(context, source, matcher, after, expected, lastEventId, cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            // The client disconnected or the application is stopping.
        }
    }

    /// <summary>Pushes entries as they are logged.</summary>
    private static async Task StreamMemoryAsync(
        HttpContext context, MemorySource source, LogQueryMatcher matcher, long? after, double? expected, string lastEventId,
        CancellationToken aborted)
    {
        var output = new StringBuilder();
        var version = source.Version;
        var newest = source.Buffer.GetStats().LastId;
        // An id of another buffer, or one it has not issued, is from before a restart: its entries are gone, and new ones
        // with lower ids would wait for the old numbering. An after the new buffer has already passed is told by the
        // version it was read from.
        var resumed = lastEventId.Length > 0;
        var start = resumed ? ParseCursor(lastEventId, MemoryCursor, version) : after;
        if ((resumed ? start is null : !IsVersion(expected, version)) || start > newest)
        {
            await ResetAsync(context, output, version, aborted);
            return;
        }
        var lastId = start ?? newest;
        using var subscription = source.Buffer.Subscribe();
        output.Append("id: ").Append(FormatCursor(MemoryCursor, version, lastId)).Append("\n\n");

        // Entries appended between the client's last read and the subscription.
        ReadResult backlog;
        do
        {
            backlog = source.ReadAfter(lastId, BatchSize, matcher, aborted);
            foreach (var entry in backlog.Entries)
                AppendEntry(output, entry, id: FormatCursor(MemoryCursor, version, entry.Id));
            if (backlog.Entries.Count > 0)
                lastId = backlog.Entries[^1].Id;
            await FlushAsync(context, output, aborted);
        } while (backlog.HasMore);

        while (!aborted.IsCancellationRequested)
        {
            using var heartbeat = CancellationTokenSource.CreateLinkedTokenSource(aborted);
            heartbeat.CancelAfter(HeartbeatInterval);
            try
            {
                if (!await subscription.Reader.WaitToReadAsync(heartbeat.Token))
                    return;
            }
            catch (OperationCanceledException) when (!aborted.IsCancellationRequested)
            {
                output.Append(": ping\n\n");
                await FlushAsync(context, output, aborted);
                continue;
            }

            var dropped = subscription.TakeDropped();
            if (dropped > 0)
                output.Append("event: gap\ndata: ").Append(dropped).Append("\n\n");

            while (subscription.Reader.TryRead(out var entry))
            {
                if (entry.Id <= lastId)
                    continue;
                lastId = entry.Id;
                if (matcher.Matches(entry))
                    AppendEntry(output, entry, id: FormatCursor(MemoryCursor, version, entry.Id));
            }
            await FlushAsync(context, output, aborted);
        }
    }

    /// <summary>
    /// Polls each member of a merged source from its own position, so an entry one of them writes a moment after the
    /// others still arrives. Entries found in one poll are sent in time order. The members are looked up again on each
    /// poll: a new rotated file or replica changes the source's version, and the client loads it again.
    /// </summary>
    private static async Task StreamMergedAsync(
        HttpContext context, MergedSource source, Func<ILogSource?> current, LogQueryMatcher matcher, long? after,
        double? expected, string lastEventId, CancellationToken aborted)
    {
        var output = new StringBuilder();
        var version = source.Version;
        long?[] positions;
        if (lastEventId.Length > 0)
        {
            // A cursor of another version would place the members wrongly; the client loads the source again.
            if (ParsePositions(lastEventId) is not { } resumed || resumed.Version != version || resumed.Positions.Length != source.Members.Count)
            {
                await ResetAsync(context, output, version, aborted);
                return;
            }
            positions = resumed.Positions;
        }
        else if (!IsVersion(expected, version))
        {
            await ResetAsync(context, output, version, aborted);
            return;
        }
        else
        {
            positions = source.PositionsAfter(after, aborted);
        }
        var sent = FormatPositions(version, positions);
        output.Append("id: ").Append(sent).Append("\n\n");
        // The members are fixed while the version is, and so are their names.
        var names = source.MemberNames();
        var sinceOutput = TimeSpan.Zero;

        using var timer = new PeriodicTimer(FilePollInterval);
        do
        {
            if (current() is not { } now || now.Version != version)
            {
                await ResetAsync(context, output, current()?.Version ?? 0, aborted);
                return;
            }

            var found = new List<(LogEntry Entry, int Member)>();
            for (var i = 0; i < source.Members.Count; i++)
            {
                if (source.Members[i] is not { } member || positions[i] is not { } position)
                    continue;
                ReadResult result;
                do
                {
                    result = member.ReadAfter(position, BatchSize, matcher, aborted);
                    found.AddRange(result.Entries.Select(e => (e, i)));
                    position = result.Cursor ?? (result.Entries.Count > 0 ? result.Entries[^1].Id : position);
                } while (result.HasMore && !aborted.IsCancellationRequested);
                positions[i] = position;
            }
            foreach (var (entry, member) in found
                .OrderBy(f => f.Entry.Timestamp ?? DateTimeOffset.MinValue).ThenBy(f => f.Member).ThenBy(f => f.Entry.Id))
            {
                var id = MergedSource.Encode(member, entry.Id);
                AppendEntry(output, entry with { Id = id }, names(id));
            }
            // One id per poll: a position for each member is long, and entries sent again after a reconnect in the middle
            // of a poll are ones the client already has.
            if (FormatPositions(version, positions) is var reached && reached != sent)
            {
                output.Append("id: ").Append(reached).Append("\n\n");
                sent = reached;
            }

            sinceOutput = output.Length > 0 ? TimeSpan.Zero : sinceOutput + FilePollInterval;
            if (sinceOutput >= HeartbeatInterval)
            {
                output.Append(": ping\n\n");
                sinceOutput = TimeSpan.Zero;
            }
            await FlushAsync(context, output, aborted);
        } while (await timer.WaitForNextTickAsync(aborted));
    }

    /// <summary>Polls a source that cannot push, such as a file being appended to.</summary>
    private static async Task StreamPolledAsync(
        HttpContext context, ILogSource source, LogQueryMatcher matcher, long? after, double? expected, string lastEventId,
        CancellationToken aborted)
    {
        var output = new StringBuilder();
        var version = source.Version;
        // No end while the file is missing for a moment, as during a rotation: the stream then waits for it.
        var end = source.ReadAfter(long.MaxValue, 1, matcher, aborted).Cursor;
        // A position of another version, or past the end, is from before the file was truncated or replaced; reading
        // from there would skip what the file holds now.
        var resumed = lastEventId.Length > 0;
        var start = resumed ? ParseCursor(lastEventId, FileCursor, version) : after;
        if ((resumed ? start is null : !IsVersion(expected, version)) || start > end)
        {
            await ResetAsync(context, output, version, aborted);
            return;
        }
        var position = start ?? end ?? 0;
        var sent = position;
        output.Append("id: ").Append(FormatCursor(FileCursor, version, position)).Append("\n\n");
        var sinceOutput = TimeSpan.Zero;

        using var timer = new PeriodicTimer(FilePollInterval);
        do
        {
            if (source.Version != version)
            {
                await ResetAsync(context, output, source.Version, aborted);
                return;
            }

            ReadResult result;
            do
            {
                result = source.ReadAfter(position, BatchSize, matcher, aborted);
                foreach (var entry in result.Entries)
                    AppendEntry(output, entry, id: FormatCursor(FileCursor, version, entry.Id));
                position = result.Cursor ?? (result.Entries.Count > 0 ? result.Entries[^1].Id : position);
            } while (result.HasMore && !aborted.IsCancellationRequested);
            // The scan can move past entries the filter left out; a reconnect continues from there.
            if (position != sent && (result.Entries.Count == 0 || result.Entries[^1].Id != position))
                output.Append("id: ").Append(FormatCursor(FileCursor, version, position)).Append("\n\n");
            sent = position;

            sinceOutput = output.Length > 0 ? TimeSpan.Zero : sinceOutput + FilePollInterval;
            if (sinceOutput >= HeartbeatInterval)
            {
                output.Append(": ping\n\n");
                sinceOutput = TimeSpan.Zero;
            }
            await FlushAsync(context, output, aborted);
        } while (await timer.WaitForNextTickAsync(aborted));
    }

    private static Query ParseQuery(IQueryCollection query) => new(
        Levels: query["levels"].ToString() is { Length: > 0 } levels ? levels.Split(',') : null,
        Text: query["text"].ToString() is { Length: > 0 } text ? text : null,
        Regex: bool.TryParse(query["regex"], out var regex) && regex,
        CaseSensitive: bool.TryParse(query["caseSensitive"], out var caseSensitive) && caseSensitive,
        From: DateTimeOffset.TryParse(query["from"], CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var from) ? from : null,
        To: DateTimeOffset.TryParse(query["to"], CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var to) ? to : null,
        Categories: query["category"] is { Count: > 0 } categories ? categories.OfType<string>().ToArray() : null,
        ExcludedCategories: query["excludedCategory"] is { Count: > 0 } excluded ? excluded.OfType<string>().ToArray() : null);

    private static void AppendEntry(StringBuilder output, LogEntry entry, string? member = null, string? id = null)
    {
        if (id is not null)
            output.Append("id: ").Append(id).Append('\n');
        output.Append("event: entry\ndata: ").Append(JsonSerializer.Serialize(EntryRow.From(entry, member), Json)).Append("\n\n");
    }

    private const char MemoryCursor = 'p';
    private const char FileCursor = 'f';

    /// <summary>
    /// The position of a stream of a single source: a letter for the kind of source, its version and the id of the last
    /// entry sent or the place the scan reached, e.g. <c>p8123:40</c> for the memory buffer or <c>f0:1024</c> for a file.
    /// </summary>
    internal static string FormatCursor(char kind, long version, long position) =>
        string.Create(CultureInfo.InvariantCulture, $"{kind}{version}:{position}");

    /// <summary>The position in <paramref name="text"/>; <c>null</c> when it is malformed or of another kind or version.</summary>
    internal static long? ParseCursor(string text, char kind, long version)
    {
        var colon = text.IndexOf(':');
        return text.Length > 0 && text[0] == kind && colon > 1
            && long.TryParse(text.AsSpan(1, colon - 1), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var parsed)
            && parsed == version
            && long.TryParse(text.AsSpan(colon + 1), NumberStyles.None, CultureInfo.InvariantCulture, out var position)
                ? position
                : null;
    }

    /// <summary>Whether the version the client named, if any, is <paramref name="version"/>.</summary>
    private static bool IsVersion(double? expected, long version) => expected is not { } known || known == version;

    private static Task ResetAsync(HttpContext context, StringBuilder output, long version, CancellationToken cancellationToken)
    {
        output.Append("event: reset\ndata: ").Append(version).Append("\n\n");
        return FlushAsync(context, output, cancellationToken);
    }

    /// <summary>
    /// The position of a merged stream: <c>m</c>, the source's version, then the position in each member, empty for a
    /// member not followed, e.g. <c>m-123:40,,7</c>.
    /// </summary>
    internal static string FormatPositions(long version, long?[] positions)
    {
        var text = new StringBuilder("m").Append(version.ToString(CultureInfo.InvariantCulture)).Append(':');
        for (var i = 0; i < positions.Length; i++)
        {
            if (i > 0)
                text.Append(',');
            if (positions[i] is { } position)
                text.Append(position.ToString(CultureInfo.InvariantCulture));
        }
        return text.ToString();
    }

    internal static (long Version, long?[] Positions)? ParsePositions(string text)
    {
        var colon = text.IndexOf(':');
        if (!text.StartsWith('m') || colon < 0
            || !long.TryParse(text.AsSpan(1, colon - 1), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var version))
            return null;
        var parts = text[(colon + 1)..].Split(',');
        var positions = new long?[parts.Length];
        for (var i = 0; i < parts.Length; i++)
        {
            if (parts[i].Length == 0)
                continue;
            if (!long.TryParse(parts[i], NumberStyles.None, CultureInfo.InvariantCulture, out var position))
                return null;
            positions[i] = position;
        }
        return (version, positions);
    }

    private static async Task FlushAsync(HttpContext context, StringBuilder output, CancellationToken cancellationToken)
    {
        if (output.Length > 0)
        {
            await context.Response.WriteAsync(output.ToString(), cancellationToken);
            output.Clear();
        }
        await context.Response.Body.FlushAsync(cancellationToken);
    }
}
