using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text.Encodings.Web;
using System.Text.Json;
using Kododo.MonitorWay.UI;
using Kododo.Way.Shell;
using OpenTelemetry;
using OpenTelemetry.Logs;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Xunit;

namespace Kododo.MonitorWay.Tests.Integration;

public class ApiTests
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    [Fact]
    public async Task GetEntries_ReturnsNewestEntries()
    {
        await using var app = await StartAsync();
        var logger = app.Services.GetRequiredService<ILogger<ApiTests>>();
        logger.LogInformation("first");
        logger.LogError("second");

        var page = await PostAsync<EntriesPageDto>(app, "GetEntries", new { sourceId = "memory" });

        Assert.Equal(["first", "second"], page.Entries.Select(e => e.Message));
        Assert.Equal(["Information", "Error"], page.Entries.Select(e => e.Level));
        Assert.False(page.HasMore);
    }

    [Fact]
    public async Task GetEntries_AppliesQuery()
    {
        await using var app = await StartAsync();
        var logger = app.Services.GetRequiredService<ILogger<ApiTests>>();
        logger.LogInformation("order placed");
        logger.LogError("order failed");
        logger.LogError("payment failed");

        var page = await PostAsync<EntriesPageDto>(app, "GetEntries",
            new { sourceId = "memory", query = new { levels = new[] { "Error" }, text = "order" } });

        Assert.Equal(["order failed"], page.Entries.Select(e => e.Message));
    }

    [Fact]
    public async Task GetEntries_ReportsInvalidRegex()
    {
        await using var app = await StartAsync();

        var page = await PostAsync<EntriesPageDto>(app, "GetEntries",
            new { sourceId = "memory", query = new { text = "(", regex = true } });

        Assert.Empty(page.Entries);
        Assert.NotNull(page.Error);
    }

    [Fact]
    public async Task RegexThatNeedsBacktracking_IsReportedNotFailed()
    {
        await using var app = await StartAsync();

        var page = await PostAsync<EntriesPageDto>(app, "GetEntries",
            new { sourceId = "memory", query = new { text = "(?<=GET )/orders", regex = true } });
        var around = await app.GetTestClient().PostAsJsonAsync("/monitor/api/GetAround",
            new { sourceId = "memory", query = new { text = "(?<=GET )/orders", regex = true } });
        var stream = await app.GetTestClient().GetAsync("/monitor/api/stream?regex=true&text=(%3F%3C%3DGET%20)x");

        Assert.Empty(page.Entries);
        Assert.StartsWith("The regular expression cannot be used", page.Error, StringComparison.Ordinal);
        Assert.Equal(System.Net.HttpStatusCode.OK, around.StatusCode);
        Assert.Equal(System.Net.HttpStatusCode.BadRequest, stream.StatusCode);
    }

    [Fact]
    public async Task GetEntry_ReturnsDetails()
    {
        await using var app = await StartAsync();
        app.Services.GetRequiredService<ILogger<ApiTests>>().LogWarning("Disk {Drive} almost full", "C:");

        var entry = await PostAsync<EntryDetailDto>(app, "GetEntry", new { sourceId = "memory", id = 1 });

        Assert.Equal("Disk {Drive} almost full", entry.MessageTemplate);
        Assert.Contains(entry.Properties, p => p.Key == "Drive" && p.Value == "C:");
    }

    [Fact]
    public async Task GetStats_ReportsLevelsAndPools()
    {
        await using var app = await StartAsync();
        var logger = app.Services.GetRequiredService<ILogger<ApiTests>>();
        logger.LogError("e");
        logger.LogError("e");
        logger.LogInformation("i");

        var stats = await PostAsync<StatsDto>(app, "GetStats", new { sourceId = "memory" });

        Assert.Equal(2, stats.Levels.Single(l => l.Level == "Error").Count);
        Assert.Equal(1, stats.Levels.Single(l => l.Level == "Information").Count);
        Assert.Equal(2, stats.Pools.Length);
    }

    [Fact]
    public async Task GetSources_ListsMemoryBuffer()
    {
        await using var app = await StartAsync();

        var sources = await PostAsync<SourceDto[]>(app, "GetSources", new { });

        Assert.Equal(["memory"], sources.Select(s => s.Id));
    }

    [Fact]
    public async Task OutsideDevelopment_WithoutAuthorization_Returns403()
    {
        await using var app = await StartAsync(environment: Environments.Production);

        var response = await app.GetTestClient().PostAsJsonAsync("/monitor/api/GetSources", new { });

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task OutsideDevelopment_StreamWithoutAuthorization_Returns403()
    {
        await using var app = await StartAsync(environment: Environments.Production);

        var response = await app.GetTestClient().GetAsync("/monitor/api/stream", HttpCompletionOption.ResponseHeadersRead);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task OutsideDevelopment_AllowAnonymousOption_Returns200()
    {
        await using var app = await StartAsync(environment: Environments.Production, allowAnonymous: true);

        var response = await app.GetTestClient().PostAsJsonAsync("/monitor/api/GetSources", new { });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task OutsideDevelopment_WithRequireAuthorization_Returns200()
    {
        await using var app = await StartAsync(environment: Environments.Production, configureEndpoints: g => g.RequireAuthorization());

        var response = await app.GetTestClient().PostAsJsonAsync("/monitor/api/GetSources", new { });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task Stream_EndsWhenTheApplicationStops()
    {
        await using var app = await StartAsync();

        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        using var response = await app.GetTestClient().GetAsync("/monitor/api/stream",
            HttpCompletionOption.ResponseHeadersRead, cancellation.Token);
        using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(cancellation.Token));
        var read = reader.ReadToEndAsync(cancellation.Token);

        app.Services.GetRequiredService<IHostApplicationLifetime>().StopApplication();

        // Ends at once, not after the heartbeat or the client's timeout.
        await read.WaitAsync(TimeSpan.FromSeconds(5), cancellation.Token);
    }

    [Fact]
    public async Task Stream_SendsEntriesLoggedAfterConnecting()
    {
        await using var app = await StartAsync();
        var logger = app.Services.GetRequiredService<ILogger<ApiTests>>();
        logger.LogInformation("before");

        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        using var response = await app.GetTestClient().GetAsync("/monitor/api/stream?after=1&levels=Error",
            HttpCompletionOption.ResponseHeadersRead, cancellation.Token);
        Assert.Equal("text/event-stream", response.Content.Headers.ContentType?.MediaType);
        using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(cancellation.Token));

        logger.LogInformation("filtered out");
        logger.LogError("live error");

        string? data = null;
        while (data is null && await reader.ReadLineAsync(cancellation.Token) is { } line)
        {
            if (line.StartsWith("data: ", StringComparison.Ordinal))
                data = line["data: ".Length..];
        }

        var entry = JsonSerializer.Deserialize<EntryRowDto>(data!, Json)!;
        Assert.Equal("live error", entry.Message);
        Assert.Equal(3, entry.Id);
    }

    [Fact]
    public async Task Stream_SendsIdsAndResumesFromLastEventId()
    {
        await using var app = await StartAsync();
        var logger = app.Services.GetRequiredService<ILogger<ApiTests>>();
        logger.LogInformation("one");
        logger.LogInformation("two");
        logger.LogInformation("three");

        var instance = app.Services.GetRequiredService<Kododo.MonitorWay.Memory.MemoryLogBuffer>().Instance;

        // The browser reconnects with the query of the first request; Last-Event-ID wins over its after.
        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        using var request = new HttpRequestMessage(HttpMethod.Get, "/monitor/api/stream?after=0");
        request.Headers.Add("Last-Event-ID", $"p{instance}:2");
        using var response = await app.GetTestClient().SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellation.Token);
        using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(cancellation.Token));

        string? id = null, data = null;
        while (data is null && await reader.ReadLineAsync(cancellation.Token) is { } line)
        {
            if (line.StartsWith("id: ", StringComparison.Ordinal))
                id = line["id: ".Length..];
            else if (line.StartsWith("data: ", StringComparison.Ordinal))
                data = line["data: ".Length..];
        }

        Assert.Equal("three", JsonSerializer.Deserialize<EntryRowDto>(data!, Json)!.Message);
        Assert.Equal($"p{instance}:3", id);
    }

    [Fact]
    public async Task Stream_ResumedAfterARestart_ResetsAndThenShowsNewEntries()
    {
        // The application before the restart had logged many entries; the browser holds the id of the last one.
        string lastEventId;
        await using (var before = await StartAsync())
        {
            var logger = before.Services.GetRequiredService<ILogger<ApiTests>>();
            for (var i = 0; i < 20; i++)
                logger.LogInformation("old {Index}", i);
            var buffer = before.Services.GetRequiredService<Kododo.MonitorWay.Memory.MemoryLogBuffer>();
            lastEventId = $"p{buffer.Instance}:{buffer.GetStats().LastId}";
        }

        await using var app = await StartAsync();
        app.Services.GetRequiredService<ILogger<ApiTests>>().LogInformation("new");
        var stats = app.Services.GetRequiredService<Kododo.MonitorWay.Memory.MemoryLogBuffer>().GetStats();

        // The buffer after the restart numbers its entries from 1 again: the old id, of the old buffer or past its newest,
        // would wait for the numbering to pass it.
        foreach (var (header, after) in new (string?, long?)[]
        {
            (lastEventId, null),
            ($"p{app.Services.GetRequiredService<Kododo.MonitorWay.Memory.MemoryLogBuffer>().Instance}:{stats.LastId + 100}", null),
            ("20", null),
            (null, stats.LastId + 100),
        })
        {
            using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            using var request = new HttpRequestMessage(HttpMethod.Get, "/monitor/api/stream" + (after is null ? "" : $"?after={after}"));
            if (header is not null)
                request.Headers.Add("Last-Event-ID", header);
            using var response = await app.GetTestClient().SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellation.Token);
            var body = await response.Content.ReadAsStringAsync(cancellation.Token);
            Assert.StartsWith("event: reset", body);
        }

        // The client then loads the source again and follows it from its newest entry.
        var page = await PostAsync<EntriesPageDto>(app, "GetEntries", new { sourceId = "memory" });
        Assert.Contains(page.Entries, e => e.Message == "new");
        using (var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(10)))
        {
            using var response = await app.GetTestClient().GetAsync(
                $"/monitor/api/stream?after={page.Entries[^1].Id}&text=after%20the%20restart", HttpCompletionOption.ResponseHeadersRead, cancellation.Token);
            using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(cancellation.Token));
            app.Services.GetRequiredService<ILogger<ApiTests>>().LogInformation("after the restart");
            string? data = null;
            while (data is null && await reader.ReadLineAsync(cancellation.Token) is { } line)
            {
                if (line.StartsWith("data: ", StringComparison.Ordinal))
                    data = line["data: ".Length..];
            }
            Assert.Equal("after the restart", JsonSerializer.Deserialize<EntryRowDto>(data!, Json)!.Message);
        }
    }

    [Fact]
    public async Task Stream_WithAnAfterOfAnotherInstance_ResetsEvenWhenTheNewBufferHasPassedIt()
    {
        // A quiet application: the client read up to 20 before the restart and no entry came since.
        long oldInstance;
        await using (var before = await StartAsync())
        {
            var logger = before.Services.GetRequiredService<ILogger<ApiTests>>();
            for (var i = 0; i < 20; i++)
                logger.LogInformation("old {Index}", i);
            oldInstance = before.Services.GetRequiredService<Kododo.MonitorWay.Memory.MemoryLogBuffer>().Instance;
        }

        // The new instance logs more than that before the browser reconnects with the after of its first request.
        await using var app = await StartAsync();
        for (var i = 0; i < 50; i++)
            app.Services.GetRequiredService<ILogger<ApiTests>>().LogInformation("new {Index}", i);
        var buffer = app.Services.GetRequiredService<Kododo.MonitorWay.Memory.MemoryLogBuffer>();
        Assert.True(buffer.GetStats().LastId > 20);

        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var body = await app.GetTestClient().GetStringAsync($"/monitor/api/stream?after=20&version={oldInstance}", cancellation.Token);
        Assert.StartsWith("event: reset", body);

        // The version of the current buffer continues from after.
        using var response = await app.GetTestClient().GetAsync($"/monitor/api/stream?after=20&version={buffer.Instance}",
            HttpCompletionOption.ResponseHeadersRead, cancellation.Token);
        using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(cancellation.Token));
        Assert.Equal($"id: p{buffer.Instance}:20", await reader.ReadLineAsync(cancellation.Token));
    }

    [Fact]
    public async Task Stream_WithoutEntries_SendsItsPositionWhenItOpens()
    {
        await using var app = await StartAsync();
        app.Services.GetRequiredService<ILogger<ApiTests>>().LogInformation("before");
        var buffer = app.Services.GetRequiredService<Kododo.MonitorWay.Memory.MemoryLogBuffer>();
        var lastId = buffer.GetStats().LastId;

        // Nothing is logged after connecting; a reconnect must still carry the buffer's instance.
        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        using var response = await app.GetTestClient().GetAsync("/monitor/api/stream?levels=Error",
            HttpCompletionOption.ResponseHeadersRead, cancellation.Token);
        using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(cancellation.Token));

        Assert.Equal($"id: p{buffer.Instance}:{lastId}", await reader.ReadLineAsync(cancellation.Token));
    }

    [Theory]
    [InlineData(false, 0)]
    [InlineData(true, 1)]
    public async Task OwnRequests_AreNotCapturedUnlessAskedFor(bool captureOwnRequests, int expectedAtLeast)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.Logging.SetMinimumLevel(LogLevel.Information);
        builder.AddMonitorWay(x => x.AddUi(ui => ui.CaptureOwnRequests = captureOwnRequests));
        builder.Services.AddOpenTelemetry().WithLogging(l => l.AddMonitorWay());
        await using var app = builder.Build();
        app.MapGet("/orders", () => "ok");
        app.UseMonitorWay();
        await app.StartAsync();
        var client = app.GetTestClient();

        await client.PostAsJsonAsync("/monitor/api/GetStats", new { sourceId = "memory" });
        await client.GetAsync("/orders");

        var entries = app.Services.GetRequiredService<Kododo.MonitorWay.Memory.MemoryLogBuffer>()
            .ReadBefore(null, 1000, Kododo.MonitorWay.Querying.LogQueryMatcher.All, out _);
        string? PathOf(Core.Model.LogEntry e) => e.Properties.FirstOrDefault(p => p.Key == "RequestPath").Value;
        Assert.Contains(entries, e => PathOf(e) == "/orders");
        Assert.True(entries.Count(e => PathOf(e)?.StartsWith("/monitor", StringComparison.Ordinal) == true) >= expectedAtLeast);
        if (!captureOwnRequests)
            Assert.DoesNotContain(entries, e => PathOf(e)?.StartsWith("/monitor", StringComparison.Ordinal) == true);
    }

    [Fact]
    public async Task OwnRequests_UnderAPathBase_AreNotCaptured()
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.Logging.SetMinimumLevel(LogLevel.Information);
        builder.AddMonitorWay(x => x.AddUi());
        builder.Services.AddOpenTelemetry().WithLogging(l => l.AddMonitorWay());
        await using var app = builder.Build();
        app.UsePathBase("/app");
        app.UseRouting();
        app.MapGet("/orders", () => "ok");
        app.UseMonitorWay();
        await app.StartAsync();
        var client = app.GetTestClient();
        var buffer = app.Services.GetRequiredService<Kododo.MonitorWay.Memory.MemoryLogBuffer>();

        // The first request to the UI tells the path base.
        (await client.PostAsJsonAsync("/app/monitor/api/GetStats", new { sourceId = "memory" })).EnsureSuccessStatusCode();
        var before = buffer.GetStats().LastId;
        (await client.PostAsJsonAsync("/app/monitor/api/GetStats", new { sourceId = "memory" })).EnsureSuccessStatusCode();
        await client.GetAsync("/app/orders");

        var entries = buffer.ReadAfter(before, 1000, Kododo.MonitorWay.Querying.LogQueryMatcher.All, out _);
        string? PathOf(Core.Model.LogEntry e) => e.Properties.FirstOrDefault(p => p.Key == "RequestPath").Value;
        Assert.Contains(entries, e => PathOf(e) is "/app/orders" or "/orders");
        Assert.DoesNotContain(entries, e => PathOf(e)?.Contains("/monitor", StringComparison.Ordinal) == true);
    }

    private static async Task<WebApplication> StartAsync(
        string environment = "Development",
        bool allowAnonymous = false,
        Action<RouteGroupBuilder>? configureEndpoints = null)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = environment });
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.Logging.SetMinimumLevel(LogLevel.Trace);
        builder.Logging.AddFilter((category, _) => category == typeof(ApiTests).FullName);
        builder.Services.AddAuthentication("Test").AddScheme<AuthenticationSchemeOptions, AllowAllHandler>("Test", null);
        builder.Services.AddAuthorization();

        builder.AddMonitorWay(x => x.AddUi());
        builder.Services.AddWayShell(o => o.AllowAnonymous = allowAnonymous);
        builder.Services.AddOpenTelemetry().WithLogging(l => l.AddMonitorWay());

        var app = builder.Build();
        app.UseAuthentication();
        app.UseAuthorization();
        var endpoints = app.UseMonitorWay();
        configureEndpoints?.Invoke(endpoints);

        await app.StartAsync();
        return app;
    }

    private static async Task<T> PostAsync<T>(WebApplication app, string request, object body)
    {
        var response = await app.GetTestClient().PostAsJsonAsync($"/monitor/api/{request}", body);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<T>(Json))!;
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, true)]
    public async Task PathBase_IsLearnedOnlyFromRequestsAllowedToUseTheUi(bool authorized, bool learned)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = Environments.Production });
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.Services.AddAuthentication("Test").AddScheme<AuthenticationSchemeOptions, AllowAllHandler>("Test", null);
        builder.Services.AddAuthorization();
        builder.AddMonitorWay(x => x.AddUi());
        builder.Services.AddOpenTelemetry().WithLogging(l => l.AddMonitorWay());
        await using var app = builder.Build();
        // A prefix anyone can send, as a forwarded prefix would be.
        app.Use((context, next) =>
        {
            if (context.Request.Headers["X-Prefix"].ToString() is { Length: > 0 } prefix)
                context.Request.PathBase = prefix;
            return next(context);
        });
        app.UseRouting();
        app.UseAuthentication();
        app.UseAuthorization();
        var ui = app.UseMonitorWay();
        if (authorized)
            ui.RequireAuthorization();
        await app.StartAsync();
        var client = app.GetTestClient();

        using var request = new HttpRequestMessage(HttpMethod.Post, "/monitor/api/GetStats") { Content = JsonContent.Create(new { sourceId = "memory" }) };
        request.Headers.Add("X-Prefix", "/elsewhere");
        var response = await client.SendAsync(request);

        Assert.Equal(authorized ? HttpStatusCode.OK : HttpStatusCode.Forbidden, response.StatusCode);
        var bases = app.Services.GetRequiredService<Kododo.MonitorWay.Memory.IgnoredRequests>().PathBases;
        Assert.Equal(learned, bases.Contains("/elsewhere"));
    }

    [Fact]
    public void PathBases_KeepTheMostRecentlyUsed()
    {
        var ignored = new Kododo.MonitorWay.Memory.IgnoredRequests();
        ignored.Add("/monitor");
        ignored.AddPathBase("/first");
        for (var i = 0; i < 20; i++)
            ignored.AddPathBase($"/other-{i}");
        // A base in use again comes back and pushes out the least recently used.
        ignored.AddPathBase("/first");

        Assert.Equal(8, ignored.PathBases.Count);
        Assert.Equal("/first", ignored.PathBases[0]);
        Assert.True(ignored.MatchesPath("/first/monitor/api"));
        Assert.True(ignored.MatchesPath("/other-19/monitor"));
        Assert.False(ignored.MatchesPath("/other-0/monitor"));
    }

    private sealed class AllowAllHandler(
        IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder)
        : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            var identity = new ClaimsIdentity([new Claim(ClaimTypes.Name, "tester")], Scheme.Name);
            return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(identity), Scheme.Name)));
        }
    }

    private sealed record SourceDto(string Id, string Name, string Kind);
    private sealed record EntryRowDto(long Id, DateTimeOffset? Timestamp, string Level, string? Category, string Message, bool HasException);
    private sealed record EntriesPageDto(EntryRowDto[] Entries, bool HasMore, string? Error);
    private sealed record PropertyDto(string Key, string? Value);
    private sealed record EntryDetailDto(long Id, string? MessageTemplate, PropertyDto[] Properties);
    private sealed record LevelStatsDto(string Level, int Count, int Pool);
    private sealed record PoolDto(string[] Levels, int Count);
    private sealed record StatsDto(LevelStatsDto[] Levels, PoolDto[] Pools);
}
