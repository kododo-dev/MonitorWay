using System.Net.Http.Json;
using System.Text.Json;
using Kododo.MonitorWay.UI;
using Kododo.MonitorWay.Memory;
using Kododo.MonitorWay.Core.Model;
using Kododo.Way.Shell;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using OpenTelemetry;
using OpenTelemetry.Metrics;
using Xunit;

namespace Kododo.MonitorWay.Tests.Integration;

public class MetricApiTests
{
    private const string Duration = "Microsoft.AspNetCore.Hosting/http.server.request.duration";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    [Fact]
    public async Task BusyRouteRetainsErrorsOutsideTopHundredByErrorCount()
    {
        await using var app = await StartAsync();
        var store = app.Services.GetRequiredService<MemoryMetricStore>();
        var instrument = new MetricInstrument("Microsoft.AspNetCore.Hosting", "http.server.request.duration", "s", null, MetricKind.Histogram);
        void Record(string route, string status, int count) =>
            store.Record(instrument, [new("service.name", "rank"), new("http.route", route), new("http.response.status_code", status)],
                store.Now, new Measurement(count, count));

        Record("/busy", "200", 999);
        Record("/busy", "500", 1);
        for (var i = 0; i < 100; i++) Record($"/other/{i}", "500", 2);

        var overview = await PostAsync<OverviewDto>(app, "GetServiceOverview", new { service = "rank" });
        Assert.Equal(201, overview.TotalErrors);
        Assert.Equal(1, Assert.Single(overview.Routes, r => r.Route == "/busy").Errors);
    }

    [Fact]
    public async Task Overview_ShowsTheRoutesWithTheirErrorsAndDurations_NotTheUiOwn()
    {
        await using var app = await StartAsync();
        var client = app.GetTestClient();
        await client.GetAsync("/metric-tests/1");
        await client.GetAsync("/metric-tests/2");
        await client.GetAsync("/metric-tests-fail");
        await client.PostAsJsonAsync("/monitor/api/GetMetricStats", new { });
        Collect(app);

        var overview = await PostAsync<OverviewDto>(app, "GetServiceOverview", new { });
        Assert.True(overview.Exported);
        Assert.True(overview.Available);
        // The meter of ASP.NET Core is shared by every server in the process, so tests running alongside add their routes.
        var route = Assert.Single(overview.Routes, r => r.Route == "/metric-tests/{id}");
        Assert.Equal("GET", route.Method);
        Assert.Equal(2, route.Requests);
        Assert.Equal(0, route.Errors);
        Assert.NotNull(route.P95);
        Assert.Equal(1, Assert.Single(overview.Routes, r => r.Route == "/metric-tests-fail").Errors);
        Assert.DoesNotContain(overview.Routes, r => r.Route.StartsWith("/monitor", StringComparison.Ordinal));
        Assert.True(overview.TotalRequests >= 3);
        Assert.Equal(overview.Times.Length, overview.Requests.Length);
    }

    [Fact]
    public async Task MetricTrends_GiveAShortLineOfTheLastHourPerInstrument()
    {
        await using var app = await StartAsync();
        await app.GetTestClient().GetAsync("/metric-tests/1");
        Collect(app);

        var trends = await PostAsync<TrendDto[]>(app, "GetMetricTrends", new { });
        var duration = Assert.Single(trends, t => t.Key == Duration);
        Assert.InRange(duration.Values.Length, 1, 30);
        // A histogram's line is the number of measurements.
        Assert.True(duration.Values.Sum(v => v ?? 0) >= 1);
    }

    [Fact]
    public async Task MetricTrends_ThatAddUpPastTheLargestNumber_AreLeftOut()
    {
        var time = new Microsoft.Extensions.Time.Testing.FakeTimeProvider(new DateTimeOffset(2026, 12, 5, 12, 0, 0, TimeSpan.Zero));
        using var store = new Kododo.MonitorWay.Memory.MemoryMetricStore(new Kododo.MonitorWay.Memory.MetricStoreOptions(), time);
        var counter = new Kododo.MonitorWay.Core.Model.MetricInstrument("shop", "bytes", "By", null, Kododo.MonitorWay.Core.Model.MetricKind.Counter);
        // Each minute is a finite number; three in a row put two into one point of the line, whose sum is not.
        for (var i = 0; i < 3; i++)
        {
            time.Advance(TimeSpan.FromMinutes(1));
            store.Record(counter, [], time.GetUtcNow(), new Kododo.MonitorWay.Memory.Measurement(double.MaxValue / 1.5));
        }

        var trends = await new Kododo.MonitorWay.UI.API.GetMetricTrendsHandler(store)
            .HandleAsync(new Kododo.MonitorWay.UI.API.GetMetricTrends(), CancellationToken.None);

        var values = Assert.Single(trends).Values;
        Assert.All(values, v => Assert.True(v is null || double.IsFinite(v.Value)));
        JsonSerializer.Serialize(trends, Json);
    }

    private sealed record TrendDto(string Key, double?[] Values);

    [Fact]
    public async Task Metrics_AreListed_AndReadAsSeries()
    {
        await using var app = await StartAsync();
        await app.GetTestClient().GetAsync("/metric-tests/1");
        Collect(app);

        var metrics = await PostAsync<InstrumentDto[]>(app, "GetMetrics", new { });
        var duration = Assert.Single(metrics, m => m.Key == Duration);
        Assert.Equal("Histogram", duration.Kind);
        Assert.Equal("s", duration.Unit);
        Assert.Contains(duration.Attributes, a => a.Key == "http.route");
        Assert.Equal("p50", duration.Stats[0]);

        var percentiles = await PostAsync<SeriesPageDto>(app, "GetMetricSeries", new { key = Duration, stat = "percentiles" });
        Assert.Equal(["p50", "p95", "p99"], percentiles.Series.Select(s => s.Label));
        Assert.Equal(10, percentiles.ResolutionSeconds);
        Assert.All(percentiles.Series, s => Assert.Equal(percentiles.Times.Length, s.Values.Length));

        var byRoute = await PostAsync<SeriesPageDto>(app, "GetMetricSeries", new
        {
            key = Duration, stat = "count", groupBy = new[] { "http.route" },
            filter = new[] { new { key = "http.route", value = "/metric-tests/{id}" } },
        });
        var series = Assert.Single(byRoute.Series);
        Assert.Equal("/metric-tests/{id}", series.Label);
        Assert.True(series.Total >= 1);

        var invalid = await PostAsync<SeriesPageDto>(app, "GetMetricSeries", new { key = Duration, stat = "last" });
        Assert.NotNull(invalid.Error);
    }

    [Fact]
    public async Task UnknownInstrument_ReturnsNull()
    {
        await using var app = await StartAsync();

        var response = await app.GetTestClient().PostAsJsonAsync("/monitor/api/GetMetricSeries", new { key = "none/none" });

        response.EnsureSuccessStatusCode();
        Assert.Equal("null", await response.Content.ReadAsStringAsync());
    }

    private static async Task<WebApplication> StartAsync()
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.AddMonitorWay(x => x.AddUi());
        builder.Services.AddWayShell();
        builder.Services.AddOpenTelemetry().WithMetrics(m => m.AddAspNetCoreInstrumentation().AddMonitorWay());

        var app = builder.Build();
        app.MapGet("/metric-tests/{id}", (int id) => "ok");
        app.MapGet("/metric-tests-fail", () => Results.StatusCode(500));
        app.UseMonitorWay();
        await app.StartAsync();
        return app;
    }

    private static void Collect(WebApplication app) =>
        Assert.True(app.Services.GetRequiredService<MeterProvider>().ForceFlush());

    private static async Task<T> PostAsync<T>(WebApplication app, string request, object body)
    {
        var response = await app.GetTestClient().PostAsJsonAsync($"/monitor/api/{request}", body);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<T>(Json))!;
    }

    private sealed record RouteDto(string? Method, string Route, long Requests, long Errors, double? P95);
    private sealed record OverviewDto(bool Exported, bool Available, long[] Times, double?[] Requests, long TotalRequests, long TotalErrors, RouteDto[] Routes);
    private sealed record AttributeDto(string Key, int Values);
    private sealed record InstrumentDto(string Key, string Kind, string? Unit, AttributeDto[] Attributes, string[] Stats);
    private sealed record SeriesDto(string Label, double?[] Values, double? Total);
    private sealed record SeriesPageDto(int ResolutionSeconds, long[] Times, SeriesDto[] Series, string? Error);
}
