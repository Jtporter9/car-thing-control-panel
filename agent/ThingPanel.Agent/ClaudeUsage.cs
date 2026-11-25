using System.Globalization;
using System.Text;
using System.Text.Json;

namespace ThingPanel.Agent;

/// <summary>Token counts of one bucket (a window, a model, a project, a day).</summary>
public sealed record UsageTotals(long Input, long Output, long CacheWrite, long CacheRead, double Cost, int Messages, int Sessions)
{
    public long Total => Input + Output + CacheWrite + CacheRead;
}

public sealed record UsageModel(string Id, string Name, long Tokens, double Cost, int Messages);
public sealed record UsageProject(string Name, long Tokens, double Cost, int Messages, long LastAt);
public sealed record UsageDay(string Date, long Tokens, double Cost, int Messages);

/// <summary>
/// Claude Code usage from this computer: tokens, estimated API-equivalent cost, burn rate, models, projects and days.
/// </summary>
public sealed record ClaudeUsageReport(
    UsageTotals Today, UsageTotals Last5h, UsageTotals Week, UsageTotals Month,
    double BurnTokensPerMin, double BurnCostPerHour,
    IReadOnlyList<UsageModel> Models, IReadOnlyList<UsageProject> Projects, IReadOnlyList<UsageDay> Days,
    int ActiveSessions, long? LastAt, long UpdatedAt, bool Found, string Note);

/// <summary>
/// Reads Claude Code's own session logs (~/.claude/projects/**/*.jsonl, or $CLAUDE_CONFIG_DIR/projects) and adds up
/// the "usage" of every assistant message. Fully local: nothing is sent anywhere. Files are read incrementally (only
/// the bytes appended since the last pass), and only the last 31 days are kept in memory.
///
/// Cost is what the same tokens would cost at Anthropic API list prices; on a Pro/Max subscription it is a measure of
/// how much was used, not a bill.
/// </summary>
public sealed class ClaudeUsage : BackgroundService
{
    private const int KeepDays = 31;
    private readonly IReadOnlyList<string> _roots;
    private readonly Func<DateTimeOffset> _now;
    private readonly ILogger<ClaudeUsage>? _log;
    private readonly Dictionary<string, long> _offsets = new(StringComparer.Ordinal);
    // one entry per API response: Claude Code writes a line per content block, all carrying the same usage
    private readonly Dictionary<string, Entry> _entries = new(StringComparer.Ordinal);
    private readonly object _lock = new();
    private volatile ClaudeUsageReport? _report;
    private volatile bool _found;
    private long _reportAt;

    internal readonly record struct Entry(long At, string Model, string Project, string Session,
        long Input, long Output, long Write5m, long Write1h, long Read, bool Fast)
    {
        public long Tokens => Input + Output + Write5m + Write1h + Read;
        public double Cost => ClaudePricing.Cost(Model, Input, Output, Write5m, Write1h, Read, Fast);
    }

    public ClaudeUsage(ILogger<ClaudeUsage> log) : this(DefaultRoots(), () => DateTimeOffset.Now, log) { }

    internal ClaudeUsage(IReadOnlyList<string> roots, Func<DateTimeOffset> now, ILogger<ClaudeUsage>? log = null)
    {
        _roots = roots;
        _now = now;
        _log = log;
    }

    public static IReadOnlyList<string> DefaultRoots()
    {
        var env = Environment.GetEnvironmentVariable("CLAUDE_CONFIG_DIR");
        if (!string.IsNullOrWhiteSpace(env))
            return env.Split(new[] { ',', Path.PathSeparator }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Select(d => Path.Combine(d, "projects")).ToList();
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var xdg = Environment.GetEnvironmentVariable("XDG_CONFIG_HOME") is { Length: > 0 } x ? x : Path.Combine(home, ".config");
        return [Path.Combine(home, ".claude", "projects"), Path.Combine(xdg, "claude", "projects")];
    }

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try { Scan(); }
            catch (Exception e) { _log?.LogWarning("Claude usage scan failed: {Message}", e.Message); }
            await Task.Delay(TimeSpan.FromSeconds(30), ct);
        }
    }

    /// <summary>The latest report (recomputed at most every 5 s).</summary>
    public ClaudeUsageReport Report()
    {
        var now = _now().ToUnixTimeMilliseconds();
        if (_report is { } r && now - Interlocked.Read(ref _reportAt) < 5000) return r;
        Entry[] entries;
        lock (_lock) entries = _entries.Values.ToArray();
        r = Build(entries, _now(), _found);
        _report = r;
        Interlocked.Exchange(ref _reportAt, now);
        return r;
    }

    /// <summary>One pass over the log folders: reads what was appended, drops what is older than 31 days.</summary>
    internal void Scan()
    {
        var cutoff = _now().AddDays(-KeepDays);
        foreach (var root in _roots)
        {
            if (!Directory.Exists(root)) continue;
            _found = true;
            IEnumerable<string> files;
            try { files = Directory.EnumerateFiles(root, "*.jsonl", SearchOption.AllDirectories); }
            catch (Exception) { continue; }
            foreach (var file in files)
            {
                try
                {
                    var info = new FileInfo(file);
                    if (info.LastWriteTimeUtc < cutoff.UtcDateTime) continue;
                    // 16 MB at a time, until the file is read up to its end (a big log on the first pass)
                    for (var chunk = 0; chunk < 64 && ReadFile(file, info.Length); chunk++) { }
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }
        var min = cutoff.ToUnixTimeMilliseconds();
        lock (_lock)
            foreach (var k in _entries.Where(kv => kv.Value.At < min).Select(kv => kv.Key).ToList())
                _entries.Remove(k);
        _report = null;
    }

    /// <summary>Reads the next chunk of a log; true when there is more to read.</summary>
    private bool ReadFile(string file, long length)
    {
        _offsets.TryGetValue(file, out var offset);
        if (length < offset) offset = 0; // rewritten: read it again (entries are de-duplicated)
        if (length == offset) return false;
        using var fs = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        fs.Seek(offset, SeekOrigin.Begin);
        var buffer = new byte[Math.Min(length - offset, 16L * 1024 * 1024)];
        var read = 0;
        while (read < buffer.Length)
        {
            var n = fs.Read(buffer, read, buffer.Length - read);
            if (n <= 0) break;
            read += n;
        }
        // only whole lines: a line still being written is read on the next pass
        var end = Array.LastIndexOf(buffer, (byte)'\n', Math.Max(0, read - 1));
        if (end < 0) return false;
        var start = 0;
        var project = ProjectFromFolder(file);
        for (var i = 0; i <= end; i++)
        {
            if (buffer[i] != (byte)'\n') continue;
            if (i > start) ParseLine(buffer.AsSpan(start, i - start), project);
            start = i + 1;
        }
        _offsets[file] = offset + end + 1;
        return offset + end + 1 < length;
    }

    private static readonly byte[] UsageMarker = Encoding.UTF8.GetBytes("\"usage\"");

    internal void ParseLine(ReadOnlySpan<byte> line, string fallbackProject = "")
    {
        if (line.IndexOf(UsageMarker) < 0) return;
        try
        {
            var reader = new Utf8JsonReader(line);
            using var doc = JsonDocument.ParseValue(ref reader);
            var root = doc.RootElement;
            if (Str(root, "type") != "assistant") return;
            if (!root.TryGetProperty("message", out var msg) || msg.ValueKind != JsonValueKind.Object) return;
            if (!msg.TryGetProperty("usage", out var u) || u.ValueKind != JsonValueKind.Object) return;
            var model = Str(msg, "model") ?? "";
            if (model.Length == 0 || model.StartsWith('<')) return; // "<synthetic>": local messages, no API call
            if (!DateTimeOffset.TryParse(Str(root, "timestamp"), CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var at)) return;

            long input = Num(u, "input_tokens"), output = Num(u, "output_tokens"), cacheRead = Num(u, "cache_read_input_tokens");
            long w5 = 0, w1h = 0;
            if (u.TryGetProperty("cache_creation", out var cc) && cc.ValueKind == JsonValueKind.Object)
            {
                w5 = Num(cc, "ephemeral_5m_input_tokens");
                w1h = Num(cc, "ephemeral_1h_input_tokens");
            }
            if (w5 + w1h == 0) w5 = Num(u, "cache_creation_input_tokens"); // older logs: no TTL split
            var fast = Str(u, "speed") == "fast";

            var cwd = Str(root, "cwd");
            var project = string.IsNullOrEmpty(cwd) ? fallbackProject : ProjectName(cwd);
            var session = Str(root, "sessionId") ?? "";
            var key = (Str(msg, "id") ?? Guid.NewGuid().ToString()) + ":" + (Str(root, "requestId") ?? "");
            var e = new Entry(at.ToUnixTimeMilliseconds(), model, project, session, input, output, w5, w1h, cacheRead, fast);
            lock (_lock)
            {
                // the last line of a response has the final output count; keep the largest
                if (!_entries.TryGetValue(key, out var old) || e.Output >= old.Output) _entries[key] = e;
            }
        }
        catch (JsonException) { }
    }

    internal static ClaudeUsageReport Build(IReadOnlyCollection<Entry> all, DateTimeOffset now, bool found)
    {
        var nowMs = now.ToUnixTimeMilliseconds();
        var todayStart = new DateTimeOffset(now.Date, now.Offset).ToUnixTimeMilliseconds();
        long Ago(TimeSpan t) => nowMs - (long)t.TotalMilliseconds;

        UsageTotals Totals(IEnumerable<Entry> es)
        {
            long i = 0, o = 0, w = 0, r = 0; double c = 0; int m = 0;
            var sessions = new HashSet<string>();
            foreach (var e in es) { i += e.Input; o += e.Output; w += e.Write5m + e.Write1h; r += e.Read; c += e.Cost; m++; sessions.Add(e.Session); }
            return new UsageTotals(i, o, w, r, Math.Round(c, 2), m, sessions.Count);
        }

        var month = all.Where(e => e.At >= Ago(TimeSpan.FromDays(30))).ToList();
        var week = month.Where(e => e.At >= Ago(TimeSpan.FromDays(7))).ToList();
        var hour = month.Where(e => e.At >= Ago(TimeSpan.FromHours(1))).ToList();

        var models = month.GroupBy(e => ClaudePricing.Family(e.Model))
            .Select(g => new UsageModel(g.Key, ClaudePricing.DisplayName(g.First().Model), g.Sum(e => e.Tokens), Math.Round(g.Sum(e => e.Cost), 2), g.Count()))
            .OrderByDescending(m => m.Cost).ToList();
        var projects = week.GroupBy(e => e.Project)
            .Select(g => new UsageProject(g.Key, g.Sum(e => e.Tokens), Math.Round(g.Sum(e => e.Cost), 2), g.Count(), g.Max(e => e.At)))
            .OrderByDescending(p => p.Cost).Take(8).ToList();
        var days = Enumerable.Range(0, 14).Select(d => now.Date.AddDays(-13 + d)).Select(d =>
        {
            var from = new DateTimeOffset(d, now.Offset).ToUnixTimeMilliseconds();
            var to = from + 86_400_000;
            var es = month.Where(e => e.At >= from && e.At < to).ToList();
            return new UsageDay(d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), es.Sum(e => e.Tokens), Math.Round(es.Sum(e => e.Cost), 2), es.Count);
        }).ToList();

        var active = month.Where(e => e.At >= Ago(TimeSpan.FromMinutes(10))).Select(e => e.Session).Distinct().Count();
        return new ClaudeUsageReport(
            Today: Totals(month.Where(e => e.At >= todayStart)),
            Last5h: Totals(month.Where(e => e.At >= Ago(TimeSpan.FromHours(5)))),
            Week: Totals(week),
            Month: Totals(month),
            BurnTokensPerMin: Math.Round(hour.Sum(e => e.Tokens) / 60.0),
            BurnCostPerHour: Math.Round(hour.Sum(e => e.Cost), 2),
            Models: models, Projects: projects, Days: days,
            ActiveSessions: active,
            LastAt: all.Count > 0 ? all.Max(e => e.At) : null,
            UpdatedAt: nowMs,
            Found: found,
            Note: "Estimated at API list prices");
    }

    /// <summary>"/Users/me/repos/My App" → "My App"</summary>
    internal static string ProjectName(string cwd)
    {
        var trimmed = cwd.TrimEnd('/', '\\');
        var i = trimmed.LastIndexOfAny(['/', '\\']);
        var name = i >= 0 ? trimmed[(i + 1)..] : trimmed;
        return name.Length == 0 ? "~" : name;
    }

    /// <summary>The project folder name Claude Code uses ("-Users-me-repos-app") when a line has no cwd.</summary>
    private string ProjectFromFolder(string file)
    {
        foreach (var root in _roots)
        {
            if (!file.StartsWith(root, StringComparison.Ordinal)) continue;
            var rel = file[root.Length..].TrimStart('/', '\\');
            var first = rel.Split('/', '\\')[0];
            var parts = first.Split('-', StringSplitOptions.RemoveEmptyEntries);
            return parts.Length > 0 ? parts[^1] : first;
        }
        return "";
    }

    private static string? Str(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static long Num(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out var n) && n > 0 ? n : 0;
}

/// <summary>Anthropic API list prices (USD per million tokens), used to put a price on logged usage.</summary>
public static class ClaudePricing
{
    // input, output, cache read. Cache writes: 1.25× input (5-minute TTL), 2× input (1-hour TTL).
    // Longest prefix first: "claude-opus-5-5" must win over "claude-opus-5".
    private static readonly (string Prefix, string Name, double In, double Out, double Read)[] Table =
    [
        ("claude-fable-5-2", "Fable 5.2", 8, 40, 0.20),
        ("claude-mythos-5-2", "Mythos 5.2", 8, 40, 0.20),
        ("claude-fable-5-1", "Fable 5.1", 10, 50, 0.25),
        ("claude-mythos-5-1", "Mythos 5.1", 10, 50, 0.25),
        ("claude-fable-5", "Fable 5", 10, 50, 1.00),
        ("claude-mythos-5", "Mythos 5", 10, 50, 1.00),
        ("claude-opus-5-5", "Opus 5.5", 4, 20, 0.20),
        ("claude-opus-5", "Opus 5", 5, 25, 0.50),
        ("claude-opus-4-8", "Opus 4.8", 5, 25, 0.50),
        ("claude-opus-4-7", "Opus 4.7", 5, 25, 0.50),
        ("claude-opus-4-6", "Opus 4.6", 5, 25, 0.50),
        ("claude-opus-4-5", "Opus 4.5", 5, 25, 0.50),
        ("claude-opus-4-1", "Opus 4.1", 15, 75, 1.50),
        ("claude-opus-4", "Opus 4", 15, 75, 1.50),
        ("claude-sonnet-5-5", "Sonnet 5.5", 2, 10, 0.10),
        ("claude-sonnet-5", "Sonnet 5", 2, 10, 0.20),
        ("claude-sonnet-4-6", "Sonnet 4.6", 3, 15, 0.30),
        ("claude-sonnet-4-5", "Sonnet 4.5", 3, 15, 0.30),
        ("claude-sonnet-4", "Sonnet 4", 3, 15, 0.30),
        ("claude-3-7-sonnet", "Sonnet 3.7", 3, 15, 0.30),
        ("claude-haiku-5-5", "Haiku 5.5", 0.10, 0.50, 0.01),
        ("claude-haiku-4-5", "Haiku 4.5", 1, 5, 0.10),
        ("claude-3-5-haiku", "Haiku 3.5", 0.80, 4, 0.08),
    ];

    private static (string Prefix, string Name, double In, double Out, double Read)? Find(string model)
    {
        var m = model.StartsWith("anthropic.", StringComparison.Ordinal) ? model["anthropic.".Length..] : model;
        foreach (var row in Table)
            if (m.StartsWith(row.Prefix, StringComparison.Ordinal)) return row;
        return null;
    }

    public static double Cost(string model, long input, long output, long write5m, long write1h, long read, bool fast = false)
    {
        if (Find(model) is not { } p) return 0;
        var usd = (input * p.In + output * p.Out + write5m * p.In * 1.25 + write1h * p.In * 2 + read * p.Read) / 1_000_000d;
        return fast ? usd * 2 : usd; // fast mode: twice the standard rate
    }

    /// <summary>Groups dated and suffixed ids ("claude-sonnet-4-5-20250929", "claude-opus-5-5[1m]") under one name.</summary>
    public static string Family(string model) => Find(model)?.Prefix ?? model;

    public static string DisplayName(string model) => Find(model)?.Name ?? model.Replace("claude-", "", StringComparison.Ordinal);
}
