using System.Runtime.InteropServices;

namespace ThingPanel.Agent;

/// <summary>
/// Apple Silicon temperatures from IOKit's HID event system (the thermal sensors the SMC publishes; no admin rights
/// needed). The CPU dies report as "PMU tdie1".."PMU tdieN" (and "PMU2 …" on chips with two PMUs); their average is
/// the CPU temperature. Intel Macs have no such sensors: null there.
/// </summary>
public static class MacTemps
{
    private const string IOKit = "/System/Library/Frameworks/IOKit.framework/IOKit";
    private const string CF = "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation";
    private const long TemperatureEvent = 15; // kIOHIDEventTypeTemperature
    private const int TemperatureLevel = 15 << 16; // the event's temperature field

    [DllImport(IOKit)] private static extern IntPtr IOHIDEventSystemClientCreate(IntPtr allocator);
    [DllImport(IOKit)] private static extern int IOHIDEventSystemClientSetMatching(IntPtr client, IntPtr matching);
    [DllImport(IOKit)] private static extern IntPtr IOHIDEventSystemClientCopyServices(IntPtr client);
    [DllImport(IOKit)] private static extern IntPtr IOHIDServiceClientCopyProperty(IntPtr service, IntPtr key);
    [DllImport(IOKit)] private static extern IntPtr IOHIDServiceClientCopyEvent(IntPtr service, long type, int options, long timestamp);
    [DllImport(IOKit)] private static extern double IOHIDEventGetFloatValue(IntPtr evt, int field);

    [DllImport(CF)] private static extern IntPtr CFStringCreateWithCString(IntPtr alloc, string s, uint encoding);
    [DllImport(CF)] private static extern bool CFStringGetCString(IntPtr s, byte[] buffer, long size, uint encoding);
    [DllImport(CF)] private static extern IntPtr CFNumberCreate(IntPtr alloc, long type, ref int value);
    [DllImport(CF)] private static extern IntPtr CFDictionaryCreate(IntPtr alloc, IntPtr[] keys, IntPtr[] values, long count, IntPtr keyCallbacks, IntPtr valueCallbacks);
    [DllImport(CF)] private static extern long CFArrayGetCount(IntPtr array);
    [DllImport(CF)] private static extern IntPtr CFArrayGetValueAtIndex(IntPtr array, long index);
    [DllImport(CF)] private static extern void CFRelease(IntPtr obj);

    private const uint Utf8 = 0x08000100;
    private static readonly Lock Gate = new();
    private static IntPtr _client;
    private static IntPtr _productKey;
    private static bool _failed;

    /// <summary>Every temperature sensor: name → °C (unreadable or implausible ones left out).</summary>
    public static Dictionary<string, double> Sensors()
    {
        var all = new Dictionary<string, double>();
        if (!OperatingSystem.IsMacOS()) return all;
        lock (Gate)
        {
            if (_failed || !Open()) return all;
            var services = IOHIDEventSystemClientCopyServices(_client);
            if (services == IntPtr.Zero) return all;
            try
            {
                var name = new byte[128];
                for (long i = 0, n = CFArrayGetCount(services); i < n; i++)
                {
                    var service = CFArrayGetValueAtIndex(services, i);
                    var product = IOHIDServiceClientCopyProperty(service, _productKey);
                    if (product == IntPtr.Zero) continue;
                    string label;
                    try { label = CFStringGetCString(product, name, name.Length, Utf8) ? CString(name) : ""; }
                    finally { CFRelease(product); }
                    if (label.Length == 0) continue;
                    var evt = IOHIDServiceClientCopyEvent(service, TemperatureEvent, 0, 0);
                    if (evt == IntPtr.Zero) continue;
                    var c = IOHIDEventGetFloatValue(evt, TemperatureLevel);
                    CFRelease(evt);
                    if (c is > 0 and < 150) all[all.ContainsKey(label) ? $"{label} #{i}" : label] = c;
                }
            }
            finally { CFRelease(services); }
        }
        return all;
    }

    /// <summary>CPU temperature in °C: the average of the CPU die sensors, or null without them.</summary>
    public static double? Cpu() => CpuFrom(Sensors());

    internal static double? CpuFrom(IReadOnlyDictionary<string, double> sensors)
    {
        var dies = sensors.Where(s => s.Key.Contains(" tdie", StringComparison.Ordinal) && s.Key.StartsWith("PMU", StringComparison.Ordinal))
            .Select(s => s.Value).ToList();
        return dies.Count == 0 ? null : Math.Round(dies.Average(), 1);
    }

    private static string CString(byte[] b) => System.Text.Encoding.UTF8.GetString(b, 0, Math.Max(0, Array.IndexOf(b, (byte)0)));

    private static bool Open()
    {
        if (_client != IntPtr.Zero) return true;
        try
        {
            _client = IOHIDEventSystemClientCreate(IntPtr.Zero);
            if (_client == IntPtr.Zero) { _failed = true; return false; }
            // only the thermal sensors: Apple vendor page 0xff00, usage 5
            int page = 0xff00, usage = 5;
            const long Int32Type = 3; // kCFNumberSInt32Type
            var cf = NativeLibrary.Load(CF);
            var keyCallbacks = NativeLibrary.GetExport(cf, "kCFTypeDictionaryKeyCallBacks");
            var valueCallbacks = NativeLibrary.GetExport(cf, "kCFTypeDictionaryValueCallBacks");
            IntPtr[] keys = [CFStringCreateWithCString(IntPtr.Zero, "PrimaryUsagePage", Utf8), CFStringCreateWithCString(IntPtr.Zero, "PrimaryUsage", Utf8)];
            IntPtr[] values = [CFNumberCreate(IntPtr.Zero, Int32Type, ref page), CFNumberCreate(IntPtr.Zero, Int32Type, ref usage)];
            var matching = CFDictionaryCreate(IntPtr.Zero, keys, values, 2, keyCallbacks, valueCallbacks);
            IOHIDEventSystemClientSetMatching(_client, matching);
            CFRelease(matching);
            foreach (var p in keys.Concat(values)) CFRelease(p);
            _productKey = CFStringCreateWithCString(IntPtr.Zero, "Product", Utf8);
            return true;
        }
        catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException or InvalidOperationException)
        {
            _failed = true;
            return false;
        }
    }
}
