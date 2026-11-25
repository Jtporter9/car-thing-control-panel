using System.Diagnostics;
using System.Runtime.InteropServices;

namespace ThingPanel.Agent;

/// <summary>Facts about this computer for the panel's system page: what it is, its load, swap, processes and addresses.</summary>
public sealed record HostInfoSnapshot(
    string Host, string Os, string Arch, int Cores, string Runtime, string AgentVersion,
    long UptimeSec, long BootAt, int Processes, int Threads,
    double[]? LoadAvg, double? SwapUsedGb, double? SwapTotalGb, string SwapLabel,
    IReadOnlyList<string> Addresses, long UpdatedAt);

public static class HostInfo
{
    private static HostInfoSnapshot? _cache;
    private static long _cacheAt;
    private static readonly object Lock = new();

    /// <summary>The current facts (process counts are a few ms of work, so they are cached for 5 s).</summary>
    public static HostInfoSnapshot Snapshot()
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        lock (Lock)
        {
            if (_cache is { } c && now - _cacheAt < 5000) return c;
            var uptime = Environment.TickCount64 / 1000;
            var (procs, threads) = Processes();
            var (swapUsed, swapTotal, swapLabel) = Swap();
            _cache = new HostInfoSnapshot(
                Host: Environment.MachineName,
                Os: OsName(),
                Arch: RuntimeInformation.OSArchitecture.ToString().ToLowerInvariant(),
                Cores: Environment.ProcessorCount,
                Runtime: RuntimeInformation.FrameworkDescription,
                AgentVersion: AppPaths.Version,
                UptimeSec: uptime,
                BootAt: now - uptime * 1000,
                Processes: procs,
                Threads: threads,
                LoadAvg: LoadAverage(),
                SwapUsedGb: swapUsed,
                SwapTotalGb: swapTotal,
                SwapLabel: swapLabel,
                Addresses: SafeAddresses(),
                UpdatedAt: now);
            _cacheAt = now;
            return _cache;
        }
    }

    private static IReadOnlyList<string> SafeAddresses()
    {
        try { return Lan.Addresses(); } catch { return []; }
    }

    private static string OsName()
    {
        if (OperatingSystem.IsMacOS()) return $"macOS {Environment.OSVersion.Version.Major}.{Environment.OSVersion.Version.Minor}";
        if (OperatingSystem.IsWindows())
            return Environment.OSVersion.Version.Build >= 22000 ? $"Windows 11 ({Environment.OSVersion.Version.Build})" : $"Windows 10 ({Environment.OSVersion.Version.Build})";
        if (OperatingSystem.IsLinux())
        {
            try
            {
                foreach (var line in File.ReadLines("/etc/os-release"))
                    if (line.StartsWith("PRETTY_NAME=", StringComparison.Ordinal)) return line[12..].Trim('"');
            }
            catch { }
        }
        return RuntimeInformation.OSDescription;
    }

    /// <summary>
    /// How many processes run. Thread counts are left out: reading them means opening every process, which takes long
    /// enough on Windows to stall the machine every time the panel asks.
    /// </summary>
    private static (int Procs, int Threads) Processes()
    {
        var all = Process.GetProcesses();
        foreach (var p in all) p.Dispose();
        return (all.Length, 0);
    }

    // ------------------------------------------------------------------ load average (Linux, macOS)
    [DllImport("libc", EntryPoint = "getloadavg")] private static extern int GetLoadAvgLibc([Out] double[] loadavg, int nelem);

    private static double[]? LoadAverage()
    {
        if (OperatingSystem.IsWindows()) return null; // Windows has no load average
        try
        {
            var a = new double[3];
            if (GetLoadAvgLibc(a, 3) == 3) return a.Select(v => Math.Round(v, 2)).ToArray();
        }
        catch { }
        try
        {
            var parts = File.ReadAllText("/proc/loadavg").Split(' ');
            return parts.Take(3).Select(s => double.Parse(s, System.Globalization.CultureInfo.InvariantCulture)).ToArray();
        }
        catch { return null; }
    }

    // ------------------------------------------------------------------ swap / page file
    private const double Gb = 1024d * 1024 * 1024;

    private static (double? Used, double? Total, string Label) Swap()
    {
        try
        {
            if (OperatingSystem.IsLinux())
            {
                long total = 0, free = 0;
                foreach (var line in File.ReadLines("/proc/meminfo"))
                {
                    if (line.StartsWith("SwapTotal:", StringComparison.Ordinal)) total = Kb(line);
                    else if (line.StartsWith("SwapFree:", StringComparison.Ordinal)) free = Kb(line);
                }
                return (Math.Round((total - free) * 1024 / Gb, 1), Math.Round(total * 1024 / Gb, 1), "Swap");
            }
            if (OperatingSystem.IsMacOS())
            {
                var size = (nint)Marshal.SizeOf<XswUsage>();
                if (sysctlbyname("vm.swapusage", out var u, ref size, 0, 0) == 0)
                    return (Math.Round(u.Used / Gb, 1), Math.Round(u.Total / Gb, 1), "Swap");
            }
            if (OperatingSystem.IsWindows())
            {
                var m = new MemoryStatusEx { Length = (uint)Marshal.SizeOf<MemoryStatusEx>() };
                if (GlobalMemoryStatusEx(ref m))
                    return (Math.Round((m.TotalPageFile - m.AvailPageFile) / Gb, 1), Math.Round(m.TotalPageFile / Gb, 1), "Committed");
            }
        }
        catch { }
        return (null, null, "Swap");
    }

    private static long Kb(string line) =>
        long.TryParse(line.Split(':', 2)[1].Trim().Split(' ')[0], out var v) ? v : 0;

    [StructLayout(LayoutKind.Sequential)]
    private struct XswUsage { public ulong Total, Avail, Used; public uint PageSize; public int Encrypted; }

    [DllImport("/usr/lib/libSystem.dylib")]
    private static extern int sysctlbyname(string name, out XswUsage oldp, ref nint oldlenp, nint newp, nint newlen);

    [StructLayout(LayoutKind.Sequential)]
    private struct MemoryStatusEx
    {
        public uint Length, MemoryLoad;
        public ulong TotalPhys, AvailPhys, TotalPageFile, AvailPageFile, TotalVirtual, AvailVirtual, AvailExtendedVirtual;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GlobalMemoryStatusEx(ref MemoryStatusEx m);
}
