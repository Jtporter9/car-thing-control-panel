using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using ThingPanel.Agent;
using Xunit;

/// <summary>Plan limits from Claude Code's status-line JSON (when the agent cannot read the OAuth token itself).</summary>
public sealed class StatusLineQuotaTests
{
    private static readonly long Now = new DateTimeOffset(2026, 11, 25, 12, 0, 0, TimeSpan.Zero).ToUnixTimeMilliseconds();
    private static long Sec(TimeSpan fromNow) => (Now + (long)fromNow.TotalMilliseconds) / 1000;

    private static JsonElement Json(string s) => JsonDocument.Parse(s).RootElement;

    private static string Payload(double five, double week) => JsonSerializer.Serialize(new
    {
        model = new { id = "claude-opus-5-5", display_name = "Opus 5.5" },
        cwd = "/Users/me/repos/app",
        rate_limits = new
        {
            five_hour = new { used_percentage = five, resets_at = Sec(TimeSpan.FromMinutes(130)) },
            seven_day = new { used_percentage = week, resets_at = Sec(TimeSpan.FromDays(2.5)) },
        },
    });

    [Fact]
    public void LimitsAreReadFromTheStatusLine()
    {
        var limits = QuotaMonitor.ParseStatusLineLimits(Json(Payload(23.5, 81.2)));
        Assert.Equal(2, limits.Count);
        Assert.Equal("5-hour session", limits[0].Label);
        Assert.Equal(23.5, limits[0].Percent);
        Assert.Equal(5 * 3600, limits[0].WindowSec);
        Assert.Equal(Now + 130 * 60_000, limits[0].ResetsAt);
        Assert.Equal("normal", limits[0].Severity);
        Assert.Equal("Weekly", limits[1].Label);
        Assert.Equal("warning", limits[1].Severity);
    }

    [Fact]
    public void MissingWindowsAreSkipped()
    {
        Assert.Empty(QuotaMonitor.ParseStatusLineLimits(Json("""{"model":{"display_name":"Opus 5.5"}}""")));
        var one = QuotaMonitor.ParseStatusLineLimits(Json("""{"rate_limits":{"seven_day":{"used_percentage":12}}}"""));
        Assert.Single(one);
        Assert.Null(one[0].ResetsAt);
    }

    [Fact]
    public void TheStatusLineTextIsShort()
    {
        var root = Json(Payload(23.5, 41.2));
        var text = QuotaMonitor.StatusLineText(root, QuotaMonitor.ParseStatusLineLimits(root), Now);
        Assert.Equal("Opus 5.5 · 5h 24% (2h 10m) · 7d 41% (2d 12h)", text);
        Assert.Equal("Claude Code", QuotaMonitor.StatusLineText(Json("{}"), [], Now));
    }

    [Fact]
    public void PushedLimitsFillTheClaudeQuotaWhenTheAgentHasNone()
    {
        var q = new QuotaMonitor(NullLogger<QuotaMonitor>.Instance);
        q.SetStateForTest(claude: new QuotaProvider("claude", "Claude", "Pro", [], null, null, "Not signed in to Claude Code"));
        q.PushStatusLine(Json(Payload(23.5, 41.2)), DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        var claude = q.Snapshot().Single(p => p.Id == "claude");
        Assert.Null(claude.Error);
        Assert.Equal("Pro", claude.Plan);
        Assert.Equal("statusline", claude.Source);
        Assert.Equal(2, claude.Limits.Count);
    }

    [Fact]
    public void ANewerOwnReadingWins()
    {
        var q = new QuotaMonitor(NullLogger<QuotaMonitor>.Instance);
        q.PushStatusLine(Json(Payload(23.5, 41.2)), DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - 60_000);
        var own = new QuotaProvider("claude", "Claude", "Max", [new QuotaLimit("5-hour session", 50, null, 5 * 3600, "normal")], null,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), null);
        q.SetStateForTest(claude: own);
        var claude = q.Snapshot().Single(p => p.Id == "claude");
        Assert.Equal(50, claude.Limits[0].Percent);
    }
}
