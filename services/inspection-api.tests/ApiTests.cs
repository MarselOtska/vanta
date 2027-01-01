using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.IdentityModel.Tokens;
using SkiaSharp;
using Testcontainers.PostgreSql;
using Vanta.Api;

namespace Vanta.Api.Tests;

public class FakeVision : IVision
{
    public Func<string, VisionResult> Respond { get; set; } = _ => Flagged;
    public static readonly VisionResult Flagged = new("patchcore-test", 30, 20, "review_required",
        [new Region(.1, .2, .3, .4, 30)], 12, "ok", Convert.ToBase64String([1, 2, 3]));
    public Task<VisionResult> InspectAsync(Guid id, string category, byte[] image, CancellationToken ct) => Task.FromResult(Respond(category));
}

public class ApiFactory : WebApplicationFactory<Program>, IAsyncLifetime
{
    const string Key = "test-signing-key-that-is-long-enough-123456";
    public const string WorkflowKey = "test-workflow-key-123456";
    readonly PostgreSqlContainer postgres = new PostgreSqlBuilder("postgres:17-alpine").Build();
    readonly string media = Path.Combine(Path.GetTempPath(), "vanta-tests-" + Guid.NewGuid());
    public FakeVision Vision { get; } = new();

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Testing");
        Directory.CreateDirectory(Path.Combine(media, "models/manifests"));
        Directory.CreateDirectory(Path.Combine(media, "models/artifacts"));
        foreach (var name in new[] { "phone", "unlisted" })
        {
            File.WriteAllText(Path.Combine(media, "models/manifests", name + ".json"), JsonSerializer.Serialize(new { modelId = name, modelVersion = name + "-1", file = name + ".onnx", threshold = 2, config = new { seed = 42 } }));
            File.WriteAllBytes(Path.Combine(media, "models/artifacts", name + ".onnx"), [1, 2, 3]);
        }
        foreach (var (k, v) in new Dictionary<string, string>
        {
            ["Auth:SigningKey"] = Key, ["Media:SigningKey"] = "media-key", ["Media:Root"] = media, ["Demo:Enabled"] = "true",
            ["Database:Migrate"] = "true", ["Workers:Enabled"] = "false", ["Vision:Url"] = "http://unused", ["Vision:Key"] = "x",
            ["Auth:LoginsPerMinute"] = "10000", ["Workflow:Key"] = WorkflowKey,
            ["Edge:Root"] = Path.Combine(media, "models"), ["Edge:Models:0"] = "phone", ["Edge:Models:1"] = "never-built",
            ["ConnectionStrings:Vanta"] = postgres.GetConnectionString(),
        }) builder.UseSetting(k, v);
        builder.ConfigureTestServices(s => s.AddSingleton<IVision>(Vision));
    }

    public Task InitializeAsync() => postgres.StartAsync();
    async Task IAsyncLifetime.DisposeAsync()
    {
        await base.DisposeAsync();
        await postgres.DisposeAsync();
        if (Directory.Exists(media)) Directory.Delete(media, true);
    }

    public async Task<T> Db<T>(Func<VantaDb, Task<T>> run)
    {
        await using var scope = Services.CreateAsyncScope();
        return await run(scope.ServiceProvider.GetRequiredService<VantaDb>());
    }

    public async Task<HttpClient> As(string role, Guid? org = null)
    {
        var client = CreateClient();
        var user = await Db(db => db.Users.FirstAsync(x => x.Role == role && x.OrganizationId == (org ?? Seed.DemoOrg)));
        var token = Tokens.Issue(user, new SymmetricSecurityKey(Encoding.UTF8.GetBytes(Key)));
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    public async Task Work()
    {
        var worker = new InspectionWorker(Services.GetRequiredService<IServiceScopeFactory>(), NullLogger<InspectionWorker>.Instance);
        while (await worker.StepAsync(default)) { }
    }

    public async Task Deliver(string? url = null, HttpMessageHandler? n8n = null)
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection([new("Workflow:Url", url), new("Workflow:Key", WorkflowKey)]).Build();
        var worker = new OutboxWorker(Services.GetRequiredService<IServiceScopeFactory>(), config, NullLogger<OutboxWorker>.Instance, n8n);
        while (await worker.StepAsync(default)) { }
    }
}

public class ApiTests(ApiFactory app) : IClassFixture<ApiFactory>, IAsyncLifetime
{
    HttpClient tech = null!, supervisor = null!, outsider = null!;

    public async Task InitializeAsync()
    {
        app.Vision.Respond = _ => FakeVision.Flagged;
        tech = await app.As(Roles.Technician);
        supervisor = await app.As(Roles.Supervisor);
        outsider = await app.As(Roles.Supervisor, Seed.OtherOrg);
    }

    public Task DisposeAsync() => Task.CompletedTask;

    static byte[] Image(SKColor color, int size = 300)
    {
        using var bitmap = new SKBitmap(size, size);
        bitmap.Erase(color);
        return bitmap.Encode(SKEncodedImageFormat.Jpeg, 90).ToArray();
    }

    async Task<HttpResponseMessage> Upload(HttpClient client, string key, byte[]? image = null)
    {
        var assets = await client.GetFromJsonAsync<JsonElement>("/api/assets");
        var form = new MultipartFormDataContent
        {
            { new ByteArrayContent(image ?? Image(SKColors.Gray)), "image", "a.jpg" },
            { new StringContent(assets[0].GetProperty("id").GetString()!), "assetId" },
            { new StringContent(DateTimeOffset.UtcNow.ToString("O")), "capturedAt" },
            { new StringContent("recorded"), "source" },
        };
        var request = new HttpRequestMessage(HttpMethod.Post, "/api/inspections") { Content = form };
        request.Headers.Add("Idempotency-Key", key);
        return await client.SendAsync(request);
    }

    async Task<string> Create()
    {
        var response = await Upload(tech, Guid.NewGuid().ToString());
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
    }

    static Task<JsonElement> Get(HttpClient client, string id) => client.GetFromJsonAsync<JsonElement>($"/api/inspections/{id}");

    static async Task<HttpResponseMessage> Decide(HttpClient client, string id, uint version, bool confirm = true) =>
        await client.PostAsJsonAsync($"/api/inspections/{id}/decision", new { confirm, version, note = "checked" });

    [Fact]
    public async Task Flagged_capture_is_approved_and_gets_exactly_one_work_order()
    {
        var id = await Create();
        await app.Work();
        var scored = await Get(supervisor, id);
        Assert.Equal("ReviewRequired", scored.GetProperty("state").GetString());
        Assert.Equal(1, scored.GetProperty("regions").GetArrayLength());

        var decided = await Decide(supervisor, id, scored.GetProperty("version").GetUInt32());
        Assert.Equal(HttpStatusCode.OK, decided.StatusCode);
        await app.Deliver();
        // Redeliver the same message, as an at-least-once queue may.
        await app.Db(db => db.Outbox.Where(x => x.InspectionId == Guid.Parse(id)).ExecuteUpdateAsync(s => s.SetProperty(x => x.ProcessedAt, (DateTimeOffset?)null)));
        await app.Deliver();

        var final = await Get(supervisor, id);
        Assert.Equal("WorkOrderCreated", final.GetProperty("state").GetString());
        Assert.Equal(5, final.GetProperty("events").GetArrayLength());
        Assert.Equal(1, await app.Db(db => db.WorkOrders.IgnoreQueryFilters().CountAsync(x => x.InspectionId == Guid.Parse(id))));
        Assert.Equal(0, await app.Db(db => db.Outbox.CountAsync(x => x.InspectionId == Guid.Parse(id) && x.ProcessedAt == null)));
    }

    [Fact]
    public async Task Unavailable_inference_fails_visibly_and_can_be_retried()
    {
        app.Vision.Respond = _ => throw new VisionException("The vision service is unreachable.");
        var id = await Create();
        await app.Work();
        var failed = await Get(tech, id);
        Assert.Equal("Failed", failed.GetProperty("state").GetString());
        Assert.Equal("The vision service is unreachable.", failed.GetProperty("failureReason").GetString());
        Assert.Equal(JsonValueKind.Null, failed.GetProperty("decision").ValueKind);

        app.Vision.Respond = _ => FakeVision.Flagged;
        Assert.Equal(HttpStatusCode.OK, (await tech.PostAsync($"/api/inspections/{id}/retry", null)).StatusCode);
        await app.Work();
        Assert.Equal("ReviewRequired", (await Get(tech, id)).GetProperty("state").GetString());
    }

    [Fact]
    public async Task Poor_image_asks_for_a_retake_without_a_score()
    {
        app.Vision.Respond = _ => new VisionResult("m", null, 20, "retake_required", [], null, "blurred", null);
        var id = await Create();
        await app.Work();
        var x = await Get(tech, id);
        Assert.Equal("NeedsRetake", x.GetProperty("state").GetString());
        Assert.Equal(JsonValueKind.Null, x.GetProperty("anomalyScore").ValueKind);
        Assert.Equal(HttpStatusCode.Conflict, (await Decide(supervisor, id, x.GetProperty("version").GetUInt32())).StatusCode);
    }

    [Fact]
    public async Task Confirming_an_unflagged_image_creates_no_work_order()
    {
        app.Vision.Respond = _ => FakeVision.Flagged with { AnomalyScore = 5, Decision = "no_anomaly_flagged", Regions = [] };
        var id = await Create();
        await app.Work();
        var x = await Get(supervisor, id);
        Assert.Equal("ReviewRequired", x.GetProperty("state").GetString());
        await Decide(supervisor, id, x.GetProperty("version").GetUInt32());
        await app.Deliver();
        Assert.Equal("Reviewed", (await Get(supervisor, id)).GetProperty("state").GetString());
    }

    [Fact]
    public async Task Duplicate_upload_replays_and_a_reused_key_is_refused()
    {
        var key = Guid.NewGuid().ToString();
        var first = await (await Upload(tech, key)).Content.ReadFromJsonAsync<JsonElement>();
        var again = await Upload(tech, key);
        Assert.Equal(HttpStatusCode.OK, again.StatusCode);
        Assert.Equal(first.GetProperty("id").GetString(), (await again.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString());
        Assert.Equal(HttpStatusCode.UnprocessableEntity, (await Upload(tech, key, Image(SKColors.Red))).StatusCode);
    }

    [Fact]
    public async Task Concurrent_duplicates_create_one_inspection()
    {
        var key = Guid.NewGuid().ToString();
        var responses = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => Upload(tech, key)));
        Assert.All(responses, r => Assert.True(r.IsSuccessStatusCode, r.StatusCode.ToString()));
        Assert.Equal(1, await app.Db(db => db.Inspections.IgnoreQueryFilters().CountAsync(x => x.IdempotencyKey == key)));
    }

    [Fact]
    public async Task Only_reviewers_decide_never_on_their_own_capture_or_a_stale_version()
    {
        var id = await Create();
        await app.Work();
        var version = (await Get(tech, id)).GetProperty("version").GetUInt32();
        Assert.Equal(HttpStatusCode.Forbidden, (await Decide(tech, id, version)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Decide(supervisor, id, version + 1)).StatusCode);

        var own = await (await Upload(supervisor, Guid.NewGuid().ToString())).Content.ReadFromJsonAsync<JsonElement>();
        await app.Work();
        var ownId = own.GetProperty("id").GetString()!;
        Assert.Equal(HttpStatusCode.Forbidden, (await Decide(supervisor, ownId, (await Get(supervisor, ownId)).GetProperty("version").GetUInt32())).StatusCode);
    }

    [Fact]
    public async Task Other_tenants_see_nothing()
    {
        var id = await Create();
        await app.Work();
        var version = (await Get(tech, id)).GetProperty("version").GetUInt32();
        Assert.Equal(HttpStatusCode.NotFound, (await outsider.GetAsync($"/api/inspections/{id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Decide(outsider, id, version)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await outsider.PostAsync($"/api/inspections/{id}/retry", null)).StatusCode);
        Assert.DoesNotContain(id, await outsider.GetStringAsync("/api/inspections"));
        Assert.DoesNotContain("MOTOR-AX-042", await outsider.GetStringAsync("/api/assets"));
    }

    [Fact]
    public async Task Requests_without_a_token_are_refused()
    {
        var anonymous = app.CreateClient();
        foreach (var path in new[] { "/api/assets", "/api/overview", "/api/inspections" })
            Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.GetAsync(path)).StatusCode);
    }

    [Fact]
    public async Task Image_links_need_a_valid_signature_for_that_exact_image()
    {
        var a = await Get(tech, await Create());
        var b = await Create();
        var url = a.GetProperty("imageUrl").GetString()!;
        var anonymous = app.CreateClient();
        Assert.Equal(HttpStatusCode.OK, (await anonymous.GetAsync(url)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await anonymous.GetAsync(url.Replace(a.GetProperty("id").GetString()!, b))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await anonymous.GetAsync(url.Replace("original", "heatmap"))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await anonymous.GetAsync(url.Replace("expires=", "expires=9"))).StatusCode);
    }

    [Theory]
    [InlineData("not an image")]
    [InlineData("<svg xmlns='http://www.w3.org/2000/svg'/>")]
    public async Task Non_images_are_refused(string content) =>
        Assert.Equal(HttpStatusCode.BadRequest, (await Upload(tech, Guid.NewGuid().ToString(), Encoding.UTF8.GetBytes(content))).StatusCode);

    [Fact]
    public async Task Tiny_images_are_refused() =>
        Assert.Equal(HttpStatusCode.BadRequest, (await Upload(tech, Guid.NewGuid().ToString(), Image(SKColors.Gray, 100))).StatusCode);
}

public class SanitizerTests
{
    [Fact]
    public void Exif_is_removed_and_rotation_is_applied()
    {
        using var bitmap = new SKBitmap(400, 300);
        bitmap.Erase(SKColors.Blue);
        using (var canvas = new SKCanvas(bitmap)) canvas.DrawRect(0, 0, 100, 100, new SKPaint { Color = SKColors.Red });
        var jpeg = bitmap.Encode(SKEncodedImageFormat.Jpeg, 95).ToArray();
        // APP1 with a single orientation tag: 6, rotate 90 degrees clockwise.
        byte[] tiff = [.. "MM"u8, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
        byte[] body = [.. "Exif\0\0"u8, .. tiff];
        byte[] tagged = [.. jpeg[..2], 0xFF, 0xE1, 0, (byte)(body.Length + 2), .. body, .. jpeg[2..]];

        var clean = ImageSanitizer.Clean(tagged);
        using var result = SKBitmap.Decode(clean);
        Assert.Equal((300, 400), (result.Width, result.Height));
        Assert.True(result.GetPixel(270, 30).Red > 200, "the red corner should move to the top right");
        Assert.True(result.GetPixel(30, 30).Blue > 200);
        Assert.DoesNotContain("Exif", Encoding.Latin1.GetString(clean));
    }
}
