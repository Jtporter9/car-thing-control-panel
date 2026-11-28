using System.Runtime.InteropServices;
using ThingPanel.Agent;
using Xunit;

/// <summary>Apple Silicon CPU temperature from the die sensors.</summary>
public sealed class MacTempsTests
{
    [Fact]
    public void CpuIsTheAverageOfTheDieSensors()
    {
        var sensors = new Dictionary<string, double>
        {
            ["PMU tdie1"] = 44, ["PMU tdie2"] = 46, ["PMU2 tdie1"] = 42,
            ["PMU tdev1"] = 30, ["NAND CH0 temp"] = 33, ["gas gauge battery"] = 27,
        };
        Assert.Equal(44.0, MacTemps.CpuFrom(sensors));
        Assert.Null(MacTemps.CpuFrom(new Dictionary<string, double> { ["gas gauge battery"] = 27 }));
    }

    [Fact]
    public void AppleSiliconReportsACpuTemperature()
    {
        if (!OperatingSystem.IsMacOS() || RuntimeInformation.ProcessArchitecture != Architecture.Arm64) return;
        if (MacTemps.Sensors().Count == 0) return; // a virtual Mac (CI runners) has no thermal sensors
        var cpu = MacTemps.Cpu();
        Assert.NotNull(cpu);
        Assert.InRange(cpu!.Value, 10, 110);
    }
}
