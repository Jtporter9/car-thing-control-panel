using System.Text.Json;
using ThingPanel.Agent;
using Xunit;

/// <summary>The Car Thing has 512 MB: a page holds at most Display.MaxWidgets widgets (default 3, never more than 4).</summary>
public sealed class PageLimitTests
{
    private static (ConfigStore Store, string Path) Store(string json = "{}")
    {
        var path = Path.Combine(Path.GetTempPath(), $"thingpanel-limit-{Guid.NewGuid():N}.json");
        File.WriteAllText(path, json);
        return (new ConfigStore(path), path);
    }

    private static string PageWith(int widgets, int max) => JsonSerializer.Serialize(new
    {
        display = new { maxWidgets = max },
        pages = new[]
        {
            new { id = "p", title = "Crowded", enabled = true, widgets = Enumerable.Range(0, widgets).Select(i => new { type = "stat", x = (i % 4) * 3, y = (i / 4) * 2, w = 3, h = 2 }).ToArray() },
        },
    });

    [Fact]
    public void WeatherUnitIsCelsiusOrFahrenheit()
    {
        foreach (var (json, want) in new[] { ("{}", "c"), ("""{"weather":{"unit":"F"}}""", "f"), ("""{"weather":{"unit":"kelvin"}}""", "c") })
        {
            var (s, path) = Store(json);
            try { Assert.Equal(want, s.Get().Weather.Unit); }
            finally { File.Delete(path); }
        }
    }

    [Fact]
    public void EveryTemplateFitsTheDefaultLimit()
    {
        Assert.All(Catalog.Templates, t => Assert.True(t.Widgets.Count <= 3, $"{t.Id} has {t.Widgets.Count} widgets"));
        Assert.Equal(Catalog.Templates.Count, Catalog.Templates.Select(t => t.Id).Distinct().Count());
    }

    [Fact]
    public void DefaultPagesComeFromTemplatesAndFit()
    {
        var (s, path) = Store();
        try
        {
            var c = s.Get();
            Assert.Equal(3, c.Display.MaxWidgets);
            Assert.All(c.Pages, p => Assert.InRange(p.Widgets!.Count, 1, 3));
            Assert.All(ConfigStore.DefaultPages, id => Assert.NotNull(Catalog.Template(id)));
        }
        finally { File.Delete(path); }
    }

    [Fact]
    public void SavingMoreThanTheLimitIsRefused()
    {
        var (s, path) = Store();
        try
        {
            Assert.Null(s.Save(PageWith(3, 3)));
            var err = s.Save(PageWith(4, 3));
            Assert.NotNull(err);
            Assert.Contains("Crowded", err);
            Assert.Null(s.Save(PageWith(4, 4)));    // raised to 4 in the settings
        }
        finally { File.Delete(path); File.Delete(path + ".bak"); }
    }

    [Theory]
    [InlineData(0, 3)]
    [InlineData(-2, 3)]
    [InlineData(1, 1)]
    [InlineData(4, 4)]
    [InlineData(9, 4)]   // never more than 4
    public void TheLimitIsClamped(int asked, int got)
    {
        var (s, path) = Store("{\"display\":{\"maxWidgets\":" + asked + "}}");
        try { Assert.Equal(got, s.Get().Display.MaxWidgets); }
        finally { File.Delete(path); }
    }
}
