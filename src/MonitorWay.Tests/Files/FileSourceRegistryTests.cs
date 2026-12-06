using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Principal;
using Kododo.MonitorWay.Files;
using Xunit;

namespace Kododo.MonitorWay.Tests.Files;

public class FileSourceRegistryTests
{
    private static FileSourceRegistry Registry(string root, params string[] patterns) =>
        new(patterns.Select(p => new FileSourceOptions { Pattern = p }).ToArray(), root, TimeProvider.System);

    [Fact]
    public void RelativePattern_IsResolvedAgainstContentRoot()
    {
        using var file = new ClefFile();
        Directory.CreateDirectory(Path.Combine(file.Directory, "logs"));
        File.WriteAllText(Path.Combine(file.Directory, "logs", "a.clef"), "");
        File.WriteAllText(Path.Combine(file.Directory, "logs", "b.txt"), "");

        var sources = Registry(file.Directory, "logs/*.clef").Sources;

        Assert.Equal(["logs/a.clef"], sources.Select(s => s.Name));
    }

    [Fact]
    public void AbsolutePattern_AndRecursiveGlob()
    {
        using var file = new ClefFile();
        Directory.CreateDirectory(Path.Combine(file.Directory, "x", "y"));
        File.WriteAllText(Path.Combine(file.Directory, "x", "y", "deep.clef"), "");

        var sources = Registry(Path.GetTempPath(), Path.Combine(file.Directory, "**", "*.clef")).Sources;

        Assert.Contains(sources, s => s.Path.EndsWith("deep.clef", StringComparison.Ordinal));
        Assert.Contains(sources, s => s.Path == file.Path);
    }

    [Fact]
    public void FileOutsideContentRoot_IsNamedRelativeToThePatternAndGroupedByIt()
    {
        using var file = new ClefFile();
        Directory.CreateDirectory(Path.Combine(file.Directory, "api", "old"));
        File.WriteAllText(Path.Combine(file.Directory, "api", "old", "app.clef"), "");
        var contentRoot = Path.Combine(file.Directory, "app");

        var source = Assert.Single(Registry(contentRoot, Path.Combine(file.Directory, "api", "**", "*.clef")).Sources);

        Assert.Equal("old/app.clef", source.Name);
        Assert.Equal(Path.Combine(file.Directory, "api").Replace('\\', '/'), source.Group);
    }

    [Fact]
    public void Describe_NamesGroupsAndLeavesOutFiles()
    {
        using var file = new ClefFile();
        File.WriteAllText(Path.Combine(file.Directory, "skip.clef"), "");
        var calls = 0;
        var options = new FileSourceOptions
        {
            Pattern = "*.clef",
            Describe = path =>
            {
                calls++;
                return Path.GetFileName(path) == "skip.clef" ? null : new FileDescription("web-1") { Group = "shop / web" };
            },
        };
        var registry = new FileSourceRegistry([options], file.Directory, TimeProvider.System);

        var source = Assert.Single(registry.Sources);
        registry.Rescan();

        Assert.Equal("web-1", source.Name);
        Assert.Equal("shop / web", source.Group);
        Assert.Single(registry.Sources);
        // Each file is described once, also the one left out.
        Assert.Equal(2, calls);
    }

    [Fact]
    public void Rescan_PicksUpNewFilesAndKeepsExistingSources()
    {
        using var file = new ClefFile();
        var registry = Registry(file.Directory, "*.clef");
        var first = Assert.Single(registry.Sources);

        File.WriteAllText(Path.Combine(file.Directory, "rotated.clef"), "");
        registry.Rescan();

        Assert.Equal(2, registry.Sources.Count);
        Assert.Same(first, registry.Find(first.Id));
    }

    [Fact]
    public void MissingDirectory_HasNoSources()
    {
        Assert.Empty(Registry(Path.GetTempPath(), "does-not-exist-" + Guid.NewGuid() + "/*.clef").Sources);
    }

    [Fact]
    public void Ids_AreStableAcrossRegistries()
    {
        using var file = new ClefFile();

        Assert.Equal(
            Registry(file.Directory, "*.clef").Sources.Single().Id,
            Registry(file.Directory, "*.clef").Sources.Single().Id);
    }

    [Fact]
    public void UnreadableDirectory_IsSkipped()
    {
        using var file = new ClefFile();
        var locked = Path.Combine(file.Directory, "locked");
        Directory.CreateDirectory(locked);
        File.WriteAllText(Path.Combine(locked, "hidden.clef"), "");
        DenyListing(locked);
        try
        {
            if (CanList(locked))
                Assert.Skip("The directory could not be made unreadable (e.g. running as root).");

            var registry = Registry(file.Directory, "**/*.clef");

            Assert.Equal([file.Path], registry.Sources.Select(s => s.Path));
            Assert.Single(registry.Views);
            registry.Tick();
        }
        finally
        {
            AllowListing(locked);
        }
    }

    [Fact]
    public async Task FailingRefresh_DoesNotStopTheService()
    {
        using var file = new ClefFile();
        var options = new FileSourceOptions
        {
            Pattern = "*.clef",
            Describe = _ => throw new InvalidOperationException("Broken description."),
        };
        var registry = new FileSourceRegistry([options], file.Directory, TimeProvider.System);

        await registry.StartAsync(CancellationToken.None);
        try
        {
            await Task.Delay(50);
            Assert.False(registry.ExecuteTask!.IsCompleted);
        }
        finally
        {
            await registry.StopAsync(CancellationToken.None);
        }
    }

    [Fact]
    public void Describe_ThatThrows_LeavesOutOnlyThatFileAndDoesNotRescanOnEveryAccess()
    {
        using var file = new ClefFile();
        var broken = Path.Combine(file.Directory, "broken.clef");
        File.WriteAllText(broken, "");
        var calls = 0;
        var fail = true;
        var options = new FileSourceOptions
        {
            Pattern = "*.clef",
            Describe = path =>
            {
                calls++;
                if (fail && path == broken)
                    throw new InvalidOperationException("Broken description.");
                return new FileDescription(Path.GetFileName(path));
            },
        };
        var registry = new FileSourceRegistry([options], file.Directory, TimeProvider.System);

        Assert.Equal(["app.clef"], registry.Sources.Select(s => s.Name));
        Assert.Single(registry.Views);
        var afterFirstScan = calls;
        _ = registry.Sources;
        _ = registry.Views;
        Assert.Equal(afterFirstScan, calls);

        // Described again in the next scan, and listed once it works.
        fail = false;
        registry.Rescan();
        Assert.Equal(["app.clef", "broken.clef"], registry.Sources.Select(s => s.Name).Order());
    }

    [Fact]
    public void Tick_RefreshesTheFilesWhenADescriptionFails()
    {
        using var file = new ClefFile().AppendMany(2);
        File.WriteAllText(Path.Combine(file.Directory, "broken.clef"), "");
        var time = new Microsoft.Extensions.Time.Testing.FakeTimeProvider();
        var options = new FileSourceOptions
        {
            Pattern = "*.clef",
            Describe = path => path.EndsWith("broken.clef", StringComparison.Ordinal)
                ? throw new InvalidOperationException("Broken description.")
                : new FileDescription("app"),
        };
        var registry = new FileSourceRegistry([options], file.Directory, time);
        var source = Assert.Single(registry.Sources);
        Assert.Equal(2, source.ReadBefore(null, 10, Kododo.MonitorWay.Querying.LogQueryMatcher.All, CancellationToken.None).Entries.Count);

        file.AppendMany(1, from: 2);
        time.Advance(TimeSpan.FromSeconds(10));
        registry.Tick();

        // The refresh indexes in the background.
        var deadline = DateTime.UtcNow.AddSeconds(10);
        while (source.GetStats().LevelCounts.Sum() < 3 && DateTime.UtcNow < deadline)
            Thread.Sleep(10);
        Assert.Equal(3, source.GetStats().LevelCounts.Sum());
    }

    [Fact]
    public void DirectoryAway_KeepsTheFilesFoundBefore()
    {
        using var file = new ClefFile();
        var logs = Path.Combine(file.Directory, "logs");
        Directory.CreateDirectory(logs);
        File.WriteAllText(Path.Combine(logs, "a.clef"), "");
        var registry = Registry(file.Directory, "logs/*.clef");
        var source = Assert.Single(registry.Sources);

        // A network share away for a moment looks like a missing directory.
        var away = Path.Combine(file.Directory, "away");
        Directory.Move(logs, away);
        registry.Rescan();
        Assert.Same(source, Assert.Single(registry.Sources));

        Directory.Move(away, logs);
        registry.Rescan();
        Assert.Same(source, Assert.Single(registry.Sources));

        // An empty directory that can be listed is empty.
        File.Delete(Path.Combine(logs, "a.clef"));
        registry.Rescan();
        Assert.Empty(registry.Sources);
    }

    [Fact]
    public void UnreadableRoot_KeepsTheFilesFoundBefore()
    {
        using var file = new ClefFile();
        var logs = Path.Combine(file.Directory, "logs");
        Directory.CreateDirectory(logs);
        File.WriteAllText(Path.Combine(logs, "a.clef"), "");
        var registry = Registry(file.Directory, "logs/*.clef");
        var source = Assert.Single(registry.Sources);

        DenyListing(logs);
        try
        {
            if (CanList(logs))
                Assert.Skip("The directory could not be made unreadable (e.g. running as root).");
            registry.Rescan();
            Assert.Same(source, Assert.Single(registry.Sources));
        }
        finally
        {
            AllowListing(logs);
        }
    }

    [Fact]
    public void DirectoryInThePattern_TakesItsNameFromTheDisk()
    {
        if (!OperatingSystem.IsWindows())
            Assert.Skip("Patterns ignore case only on Windows.");
        using var file = new ClefFile();
        Directory.CreateDirectory(Path.Combine(file.Directory, "logs", "api"));
        File.WriteAllText(Path.Combine(file.Directory, "logs", "api", "a.clef"), "");

        var source = Assert.Single(Registry(file.Directory, "*/api/*.clef", "*/API/*.clef").Sources);

        Assert.Equal(Path.Combine(file.Directory, "logs", "api", "a.clef"), source.Path);
    }

    private static bool CanList(string directory)
    {
        try
        {
            _ = new DirectoryInfo(directory).EnumerateFileSystemInfos().ToArray();
            return true;
        }
        catch (UnauthorizedAccessException)
        {
            return false;
        }
    }

    private static void DenyListing(string directory)
    {
        if (OperatingSystem.IsWindows())
            ChangeListingRule(directory, deny: true);
        else
            File.SetUnixFileMode(directory, UnixFileMode.None);
    }

    private static void AllowListing(string directory)
    {
        if (OperatingSystem.IsWindows())
            ChangeListingRule(directory, deny: false);
        else
            File.SetUnixFileMode(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }

    [SupportedOSPlatform("windows")]
    private static void ChangeListingRule(string directory, bool deny)
    {
        var info = new DirectoryInfo(directory);
        var rule = new FileSystemAccessRule(
            WindowsIdentity.GetCurrent().User!, FileSystemRights.ListDirectory, AccessControlType.Deny);
        var security = info.GetAccessControl();
        if (deny)
            security.AddAccessRule(rule);
        else
            security.RemoveAccessRule(rule);
        info.SetAccessControl(security);
    }
}
