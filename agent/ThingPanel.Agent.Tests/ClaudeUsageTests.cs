using System.Text;
using ThingPanel.Agent;
using Xunit;

/// <summary>Claude Code usage from the local session logs: parsing, de-duplication, pricing, windows and incremental reads.</summary>
public sealed class ClaudeUsageTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "tp-claude-" + Guid.NewGuid().ToString("N"));
    private static readonly DateTimeOffset Now = new(2026, 11, 25, 15, 0, 0, TimeSpan.Zero);

    public ClaudeUsageTests() => Directory.CreateDirectory(Path.Combine(_dir, "-Users-me-repos-app"));
    public void Dispose() { try { Directory.Delete(_dir, true); } catch { } }

    private static string Line(string id, string model, DateTimeOffset at, int input = 10, int output = 100, int w5 = 0, int w1h = 0, int read = 0,
        string cwd = "/Users/me/repos/app", string session = "s1", string speed = "standard") =>
        System.Text.Json.JsonSerializer.Serialize(new
        {
            type = "assistant",
            timestamp = at.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", System.Globalization.CultureInfo.InvariantCulture),
            cwd,
            sessionId = session,
            requestId = "r-" + id,
            message = new
            {
                id = "m-" + id,
                model,
                usage = new
                {
                    input_tokens = input,
                    output_tokens = output,
                    cache_read_input_tokens = read,
                    cache_creation_input_tokens = w5 + w1h,
                    cache_creation = new { ephemeral_5m_input_tokens = w5, ephemeral_1h_input_tokens = w1h },
                    speed,
                },
            },
        });

    private ClaudeUsage Usage() => new([_dir], () => Now);
    private string File1 => Path.Combine(_dir, "-Users-me-repos-app", "a.jsonl");

    [Fact]
    public void PricesFollowTheModelTable()
    {
        // Opus 5.5: $4 in, $20 out, $0.20 cache read, writes 1.25× / 2× input
        Assert.Equal(4.0, ClaudePricing.Cost("claude-opus-5-5", 1_000_000, 0, 0, 0, 0), 6);
        Assert.Equal(20.0, ClaudePricing.Cost("claude-opus-5-5", 0, 1_000_000, 0, 0, 0), 6);
        Assert.Equal(5.0, ClaudePricing.Cost("claude-opus-5-5", 0, 0, 1_000_000, 0, 0), 6);
        Assert.Equal(8.0, ClaudePricing.Cost("claude-opus-5-5", 0, 0, 0, 1_000_000, 0), 6);
        Assert.Equal(0.2, ClaudePricing.Cost("claude-opus-5-5", 0, 0, 0, 0, 1_000_000), 6);
        // the longer prefix wins: Opus 5 is not Opus 5.5
        Assert.Equal(5.0, ClaudePricing.Cost("claude-opus-5", 1_000_000, 0, 0, 0, 0), 6);
        // dated ids and Bedrock prefixes resolve; fast mode doubles
        Assert.Equal(3.0, ClaudePricing.Cost("claude-sonnet-4-5-20250929", 1_000_000, 0, 0, 0, 0), 6);
        Assert.Equal(2.0, ClaudePricing.Cost("anthropic.claude-sonnet-5-5", 1_000_000, 0, 0, 0, 0), 6);
        Assert.Equal(8.0, ClaudePricing.Cost("claude-opus-5-5", 1_000_000, 0, 0, 0, 0, fast: true), 6);
        Assert.Equal(0, ClaudePricing.Cost("some-other-model", 1_000_000, 0, 0, 0, 0));
        Assert.Equal("Opus 5.5", ClaudePricing.DisplayName("claude-opus-5-5[1m]"));
    }

    [Fact]
    public void RepeatedLinesOfOneResponseCountOnce()
    {
        File.WriteAllLines(File1, [
            Line("1", "claude-opus-5-5", Now.AddMinutes(-5), output: 10),
            Line("1", "claude-opus-5-5", Now.AddMinutes(-5), output: 120), // same response, final output count
            Line("2", "claude-opus-5-5", Now.AddMinutes(-4), output: 50),
        ]);
        var u = Usage();
        u.Scan();
        var r = u.Report();
        Assert.Equal(2, r.Today.Messages);
        Assert.Equal(170, r.Today.Output);
        Assert.Equal(20, r.Today.Input);
        Assert.True(r.Found);
    }

    [Fact]
    public void WindowsModelsProjectsAndDays()
    {
        File.WriteAllLines(File1, [
            Line("a", "claude-opus-5-5", Now.AddMinutes(-5), input: 1_000_000, output: 0, session: "s1"),
            Line("b", "claude-sonnet-5-5", Now.AddHours(-3), input: 1_000_000, output: 0, cwd: "/Users/me/repos/other", session: "s2"),
            Line("c", "claude-opus-5-5", Now.AddDays(-3), input: 1_000_000, output: 0),
            Line("d", "claude-opus-5-5", Now.AddDays(-20), input: 1_000_000, output: 0),
            Line("e", "claude-opus-5-5", Now.AddDays(-40), input: 1_000_000, output: 0), // older than 31 days: dropped
            Line("f", "<synthetic>", Now.AddMinutes(-1)),                                  // not an API call
            """{"type":"user","message":{"role":"user","content":"hi"}}""",
            "not json at all, with \"usage\" in it",
        ]);
        var u = Usage();
        u.Scan();
        var r = u.Report();
        Assert.Equal(2, r.Today.Messages);
        Assert.Equal(6.0, r.Today.Cost, 2);   // $4 + $2
        Assert.Equal(2, r.Last5h.Messages);
        Assert.Equal(2, r.Last5h.Sessions);
        Assert.Equal(3, r.Week.Messages);
        Assert.Equal(4, r.Month.Messages);
        Assert.Equal(1_000_000 / 60.0, r.BurnTokensPerMin, 0);
        Assert.Equal(4.0, r.BurnCostPerHour, 2);
        Assert.Equal("Opus 5.5", r.Models[0].Name);
        Assert.Equal(12.0, r.Models[0].Cost, 2);
        Assert.Equal("Sonnet 5.5", r.Models[1].Name);
        Assert.Equal("app", r.Projects[0].Name);
        Assert.Contains(r.Projects, p => p.Name == "other");
        Assert.Equal(14, r.Days.Count);
        Assert.Equal("2026-11-25", r.Days[^1].Date);
        Assert.Equal(6.0, r.Days[^1].Cost, 2);
        Assert.Equal(4.0, r.Days.Single(d => d.Date == "2026-11-22").Cost, 2);
        Assert.Equal(1, r.ActiveSessions); // only s1 in the last 10 minutes
    }

    [Fact]
    public void OnlyAppendedWholeLinesAreReadOnTheNextPass()
    {
        File.WriteAllText(File1, Line("1", "claude-opus-5-5", Now.AddMinutes(-3)) + "\n");
        var u = Usage();
        u.Scan();
        Assert.Equal(1, u.Report().Today.Messages);

        // a second response, the last line still being written (no newline yet)
        var second = Line("2", "claude-opus-5-5", Now.AddMinutes(-2));
        File.AppendAllText(File1, second[..40]);
        u.Scan();
        Assert.Equal(1, Usage2(u).Today.Messages);

        File.AppendAllText(File1, second[40..] + "\n");
        u.Scan();
        Assert.Equal(2, Usage2(u).Today.Messages);
    }

    [Fact]
    public void ABigLogIsReadInOnePass()
    {
        // more than the 16 MB read per chunk: the first scan must still see every reply
        using (var w = new StreamWriter(File1))
            for (var i = 0; i < 60_000; i++)
                w.WriteLine(Line("big" + i, "claude-opus-5-5", Now.AddMinutes(-30), cwd: "/Users/me/repos/" + new string('x', 200)));
        Assert.True(new FileInfo(File1).Length > 17L * 1024 * 1024);
        var u = Usage();
        u.Scan();
        Assert.Equal(60_000, u.Report().Today.Messages);
    }

    // Report() caches for 5 s of the injected clock; Scan() clears that cache.
    private static ClaudeUsageReport Usage2(ClaudeUsage u) => u.Report();

    [Fact]
    public void NoLogFolderMeansNotFound()
    {
        var u = new ClaudeUsage([Path.Combine(_dir, "missing")], () => Now);
        u.Scan();
        var r = u.Report();
        Assert.False(r.Found);
        Assert.Equal(0, r.Month.Messages);
    }

    [Fact]
    public void ProjectNameIsTheLastFolder()
    {
        Assert.Equal("Car Thing Control Panel", ClaudeUsage.ProjectName("/Users/me/repos/Car Thing Control Panel"));
        Assert.Equal("app", ClaudeUsage.ProjectName(@"C:\Users\me\app\"));
    }

    [Fact]
    public void HostInfoAnswers()
    {
        var h = HostInfo.Snapshot();
        Assert.False(string.IsNullOrEmpty(h.Host));
        Assert.True(h.Cores > 0);
        Assert.True(h.Processes > 0);
        Assert.False(string.IsNullOrEmpty(h.Os));
    }
}
