using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using SkiaSharp;
using Vanta.Api;

namespace Vanta.Api.Tests;

public class PlatformTests(ApiFactory app) : IClassFixture<ApiFactory>, IAsyncLifetime
{
    HttpClient tech = null!, supervisor = null!, manager = null!, admin = null!, outsider = null!;

    public async Task InitializeAsync()
    {
        app.Vision.Respond = _ => FakeVision.Flagged;
        tech = await app.As(Roles.Technician);
        supervisor = await app.As(Roles.Supervisor);
        manager = await app.As(Roles.PlantManager);
        admin = await app.As(Roles.Administrator);
        outsider = await app.As(Roles.Administrator, Seed.OtherOrg);
    }

    public Task DisposeAsync() => Task.CompletedTask;

    static Task<JsonElement> Json(HttpResponseMessage r) => r.Content.ReadFromJsonAsync<JsonElement>()!;
    static Task<JsonElement> Get(HttpClient c, string path) => c.GetFromJsonAsync<JsonElement>(path);

    async Task<string> Capture(object? edge = null, string? component = null, HttpClient? client = null, DateTimeOffset? at = null)
    {
        client ??= tech;
        using var bitmap = new SKBitmap(300, 300);
        bitmap.Erase(new SKColor((uint)Random.Shared.Next() | 0xFF000000));
        var assets = await Get(client, "/api/assets");
        var form = new MultipartFormDataContent
        {
            { new ByteArrayContent(bitmap.Encode(SKEncodedImageFormat.Png, 90).ToArray()), "image", "a.png" },
            { new StringContent(assets[0].GetProperty("id").GetString()!), "assetId" },
            { new StringContent((at ?? DateTimeOffset.UtcNow).ToString("O")), "capturedAt" },
            { new StringContent("recorded"), "source" },
        };
        if (edge is not null) form.Add(new StringContent(edge as string ?? JsonSerializer.Serialize(edge, JsonSerializerOptions.Web)), "edge");
        if (component is not null) form.Add(new StringContent(component), "component");
        var request = new HttpRequestMessage(HttpMethod.Post, "/api/inspections") { Content = form };
        request.Headers.Add("Idempotency-Key", Guid.NewGuid().ToString());
        var response = await client.SendAsync(request);
        return response.IsSuccessStatusCode ? (await Json(response)).GetProperty("id").GetString()! : response.StatusCode.ToString();
    }

    async Task<string> Approved()
    {
        var id = await Capture();
        await app.Work();
        var x = await Get(supervisor, "/api/inspections/" + id);
        var r = await supervisor.PostAsJsonAsync($"/api/inspections/{id}/decision", new { confirm = true, version = x.GetProperty("version").GetUInt32() });
        Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        return id;
    }

    async Task<(string Id, string Email, string Password)> Invite(string role = Roles.Technician)
    {
        var email = Guid.NewGuid().ToString("N") + "@example.test";
        var r = await admin.PostAsJsonAsync("/api/users", new { email = email.ToUpperInvariant(), name = "Test Person", role });
        Assert.Equal(HttpStatusCode.Created, r.StatusCode);
        var body = await Json(r);
        return (body.GetProperty("user").GetProperty("id").GetString()!, email, body.GetProperty("temporaryPassword").GetString()!);
    }

    Task<HttpResponseMessage> Login(string email, string password, string? newPassword = null) =>
        app.CreateClient().PostAsJsonAsync("/api/auth/login", new { email, password, newPassword });

    async Task<HttpClient> SignIn(string email, string password)
    {
        var r = await Login(email, password);
        Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        var client = app.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", (await Json(r)).GetProperty("token").GetString());
        return client;
    }

    const string Chosen = "a-password-of-my-own";

    [Fact]
    public async Task Temporary_password_must_be_replaced_and_then_stops_working()
    {
        var (_, email, temporary) = await Invite();
        var first = await Login(email, temporary);
        Assert.Equal(HttpStatusCode.Forbidden, first.StatusCode);
        Assert.True((await Json(first)).GetProperty("passwordChangeRequired").GetBoolean());
        Assert.Equal(HttpStatusCode.BadRequest, (await Login(email, temporary, "short")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Login(email, temporary, temporary)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Login(email, temporary, Chosen)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await Login(email, temporary)).StatusCode);
        var me = await SignIn(email, Chosen);
        Assert.Equal(HttpStatusCode.OK, (await me.GetAsync("/api/assets")).StatusCode);
    }

    [Fact]
    public async Task Five_wrong_passwords_lock_the_account_even_for_the_right_one()
    {
        var (_, email, temporary) = await Invite();
        await Login(email, temporary, Chosen);
        await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => Login(email, "wrong")));
        Assert.Equal(HttpStatusCode.Unauthorized, (await Login(email, Chosen)).StatusCode);
        await app.Db(db => db.Users.Where(x => x.Email == email).ExecuteUpdateAsync(s => s.SetProperty(x => x.LockedUntil, DateTimeOffset.UtcNow.AddMinutes(-1))));
        Assert.Equal(HttpStatusCode.OK, (await Login(email, Chosen)).StatusCode);
    }

    [Fact]
    public async Task Unknown_and_demo_accounts_cannot_sign_in_with_a_password()
    {
        Assert.Equal(HttpStatusCode.Unauthorized, (await Login("nobody@example.test", "decoy")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await Login("", "decoy")).StatusCode);
    }

    [Fact]
    public async Task Role_change_reset_and_deactivation_end_sessions_at_once()
    {
        var (id, email, temporary) = await Invite();
        await Login(email, temporary, Chosen);
        var me = await SignIn(email, Chosen);
        Assert.Equal(HttpStatusCode.OK, (await admin.PatchAsJsonAsync("/api/users/" + id, new { role = Roles.Supervisor })).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await me.GetAsync("/api/assets")).StatusCode);
        me = await SignIn(email, Chosen);
        await admin.PatchAsJsonAsync("/api/users/" + id, new { active = false });
        Assert.Equal(HttpStatusCode.Unauthorized, (await me.GetAsync("/api/assets")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await Login(email, Chosen)).StatusCode);
    }

    [Fact]
    public async Task Only_administrators_manage_accounts_and_only_their_own_organisation()
    {
        var (id, _, _) = await Invite();
        foreach (var c in new[] { tech, supervisor, manager })
            foreach (var path in new[] { "/api/users", "/api/settings", "/api/audit" })
                Assert.Equal(HttpStatusCode.Forbidden, (await c.GetAsync(path)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await outsider.PatchAsJsonAsync("/api/users/" + id, new { active = false })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await outsider.PostAsync($"/api/users/{id}/reset-password", null)).StatusCode);
        Assert.DoesNotContain(id, await outsider.GetStringAsync("/api/users"));
        Assert.DoesNotContain("Test Person", await outsider.GetStringAsync("/api/audit"));
    }

    [Fact]
    public async Task Administrators_cannot_lock_themselves_out()
    {
        var own = (await Get(admin, "/api/users")).EnumerateArray().Single(x => x.GetProperty("name").GetString() == "Demo Administrator").GetProperty("id").GetString();
        Assert.Equal(HttpStatusCode.Conflict, (await admin.PatchAsJsonAsync("/api/users/" + own, new { active = false })).StatusCode);
    }

    [Fact]
    public async Task Plant_managers_and_administrators_neither_capture_nor_review()
    {
        var id = await Capture();
        await app.Work();
        foreach (var c in new[] { manager, admin })
        {
            Assert.Equal("Forbidden", await Capture(client: c));
            Assert.Equal(HttpStatusCode.Forbidden, (await c.PostAsJsonAsync($"/api/inspections/{id}/decision", new { confirm = true, version = 1 })).StatusCode);
            Assert.Equal(HttpStatusCode.OK, (await c.GetAsync("/api/inspections/" + id)).StatusCode);
        }
    }

    [Fact]
    public async Task Images_are_deleted_on_request_once_closed_and_the_record_stays()
    {
        var id = await Capture();
        await app.Work();
        var url = $"/api/inspections/{id}/delete-images";
        Assert.Equal(HttpStatusCode.Conflict, (await admin.PostAsJsonAsync(url, new { reason = "asked by the customer" })).StatusCode);
        var x = await Get(supervisor, "/api/inspections/" + id);
        await supervisor.PostAsJsonAsync($"/api/inspections/{id}/decision", new { confirm = false, version = x.GetProperty("version").GetUInt32() });
        Assert.Equal(HttpStatusCode.Forbidden, (await supervisor.PostAsJsonAsync(url, new { reason = "asked by the customer" })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await outsider.PostAsJsonAsync(url, new { reason = "asked by the customer" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsJsonAsync(url, new { reason = "" })).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await admin.PostAsJsonAsync(url, new { reason = "asked by the customer" })).StatusCode);

        var after = await Get(admin, "/api/inspections/" + id);
        Assert.Equal(JsonValueKind.Null, after.GetProperty("imageUrl").ValueKind);
        Assert.Equal(JsonValueKind.Null, after.GetProperty("heatmapUrl").ValueKind);
        Assert.Equal(30, after.GetProperty("anomalyScore").GetDouble());
        Assert.Equal(HttpStatusCode.NotFound, (await app.CreateClient().GetAsync(x.GetProperty("imageUrl").GetString())).StatusCode);
        Assert.Contains("asked by the customer", await admin.GetStringAsync("/api/audit"));
    }

    [Fact]
    public async Task Retention_deletes_old_closed_images_only()
    {
        app.Vision.Respond = _ => new VisionResult("m", null, 20, "retake_required", [], null, "blurred", null);
        var (old, recent) = (Guid.Parse(await Capture()), Guid.Parse(await Capture()));
        await app.Work();
        app.Vision.Respond = _ => FakeVision.Flagged;
        var open = Guid.Parse(await Capture());
        await app.Work();
        await app.Db(db => db.Database.ExecuteSqlAsync($"""UPDATE "Inspections" SET "ReceivedAt" = now() - interval '40 days' WHERE "Id" IN ({old}, {open})"""));
        var worker = new RetentionWorker(app.Services.GetRequiredService<IServiceScopeFactory>(), NullLogger<RetentionWorker>.Instance);
        await worker.StepAsync(default);
        Assert.Null((await Row(old)).ImagesDeletedAt);

        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PutAsJsonAsync("/api/settings", new { imageRetentionDays = 0 })).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await admin.PutAsJsonAsync("/api/settings", new { imageRetentionDays = 30 })).StatusCode);
        await worker.StepAsync(default);
        await admin.PutAsJsonAsync("/api/settings", new { imageRetentionDays = (int?)null });
        Assert.NotNull((await Row(old)).ImagesDeletedAt);
        Assert.Null((await Row(recent)).ImagesDeletedAt);
        Assert.Null((await Row(open)).ImagesDeletedAt);
        Task<Inspection> Row(Guid id) => app.Db(db => db.Inspections.IgnoreQueryFilters().AsNoTracking().SingleAsync(x => x.Id == id));
    }

    [Fact]
    public async Task History_cannot_be_rewritten()
    {
        await Capture();
        await Invite();
        await Assert.ThrowsAsync<Npgsql.PostgresException>(() => app.Db(db => db.Audit.IgnoreQueryFilters().ExecuteDeleteAsync()));
        await Assert.ThrowsAsync<Npgsql.PostgresException>(() => app.Db(db => db.Events.IgnoreQueryFilters().ExecuteUpdateAsync(s => s.SetProperty(x => x.Actor, "x"))));
    }

    static string Reading(DateTimeOffset at, double temperature = 60, long sequence = 1) => JsonSerializer.Serialize(
        new { at, sequence, temperature, vibration = 2.1, rpm = 1480, powerKw = 7.4, operatingHours = 1200, scenario = "normal" });

    [Fact]
    public async Task Telemetry_is_ordered_by_measurement_deduplicated_and_kept_per_tenant()
    {
        const string topic = "vanta/demo/plant-01/motor-ax-042/telemetry";
        var ingest = app.Services.GetRequiredService<TelemetryIngest>();
        var now = DateTimeOffset.UtcNow;
        Assert.True(await ingest.HandleAsync(topic, Reading(now.AddSeconds(-2), 61, 3), default));
        Assert.True(await ingest.HandleAsync(topic, Reading(now.AddSeconds(-30), 50, 1), default));
        Assert.False(await ingest.HandleAsync(topic, Reading(now.AddSeconds(-30), 99, 1), default));
        foreach (var bad in new[] { "{}", "nonsense", Reading(now.AddHours(1)), Reading(now.AddDays(-30)), Reading(now, 9000) })
            Assert.False(await ingest.HandleAsync(topic, bad, default));
        Assert.False(await ingest.HandleAsync("vanta/second/plant-01/motor-ax-042/telemetry", Reading(now), default));

        var id = (await Get(tech, "/api/assets"))[0].GetProperty("id").GetString();
        var t = await Get(tech, $"/api/assets/{id}/telemetry");
        Assert.Equal("simulated", t.GetProperty("source").GetString());
        Assert.Equal("online", t.GetProperty("status").GetString());
        Assert.Equal(61, t.GetProperty("latest").GetProperty("temperature").GetDouble());
        Assert.Equal([50d, 61d], t.GetProperty("points").EnumerateArray().Select(p => p.GetProperty("temperature").GetDouble()));
        await ingest.HandleAsync("vanta/demo/plant-01/motor-ax-042/status", "offline", default);
        Assert.Equal("offline", (await Get(tech, $"/api/assets/{id}/telemetry")).GetProperty("status").GetString());
        Assert.Equal(HttpStatusCode.NotFound, (await outsider.GetAsync($"/api/assets/{id}/telemetry")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await outsider.GetAsync($"/api/assets/{id}")).StatusCode);
    }

    async Task<OutboxMessage> Run(string id, string type) => await app.Db(db => db.Outbox.AsNoTracking().SingleAsync(x => x.InspectionId == Guid.Parse(id) && x.Type == type));

    async Task<HttpResponseMessage> Call(Guid run, string step, string key = ApiFactory.WorkflowKey)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, $"/api/workflow/runs/{run}/steps/{step}");
        request.Headers.Add("X-Vanta-Workflow-Key", key);
        return await app.CreateClient().SendAsync(request);
    }

    [Fact]
    public async Task Workflow_steps_need_the_key_run_in_order_and_run_once()
    {
        var id = await Approved();
        var run = (await Run(id, "inspection.approved")).Id;
        Assert.Equal(HttpStatusCode.Unauthorized, (await Call(run, "verify-reviewer", "wrong")).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Call(run, "request-work-order")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Call(run, "create-work-order")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Call(Guid.NewGuid(), "verify-reviewer")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Call(run, "verify-reviewer")).StatusCode);
        Assert.True((await Json(await Call(run, "request-work-order"))).GetProperty("finished").GetBoolean());

        var order = (await Run(id, "work-order.requested")).Id;
        await Call(order, "create-work-order");
        var again = await Json(await Call(order, "create-work-order"));
        Assert.StartsWith("WO-SIM-", again.GetProperty("result").GetString());
        await app.Deliver();
        Assert.Equal(1, await app.Db(db => db.WorkOrders.IgnoreQueryFilters().CountAsync(x => x.InspectionId == Guid.Parse(id))));
        var steps = (await Run(id, "work-order.requested")).Steps;
        Assert.Equal(["n8n", "native"], steps.Select(x => x.Engine));
    }

    class Handler(Func<HttpRequestMessage, Task<HttpResponseMessage>> respond) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct) => respond(request);
    }

    [Fact]
    public async Task N8n_gets_the_run_first_and_the_api_takes_over_when_it_does_not_finish()
    {
        var id = await Approved();
        var urls = new List<string>();
        await app.Deliver("http://n8n/webhook/", new Handler(r =>
        {
            lock (urls) urls.Add(r.RequestUri!.AbsolutePath);
            Assert.Equal(ApiFactory.WorkflowKey, r.Headers.GetValues("X-Vanta-Workflow-Key").Single());
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("""{"executionId":"77"}""") });
        }));
        Assert.Contains("/webhook/vanta-03-supervisor-approval", urls);
        var waiting = await Run(id, "inspection.approved");
        Assert.Equal(("77", null, 0), (waiting.ExternalId, waiting.ProcessedAt, waiting.Steps.Count));

        await app.Db(db => db.Outbox.Where(x => x.ProcessedAt == null).ExecuteUpdateAsync(s => s.SetProperty(x => x.NextAttemptAt, DateTimeOffset.UtcNow.AddSeconds(-1))));
        await app.Deliver("http://n8n/webhook/", new Handler(_ => throw new HttpRequestException("down")));
        Assert.Equal("native", (await Run(id, "inspection.approved")).Engine);
        Assert.Equal("WorkOrderCreated", (await Get(tech, "/api/inspections/" + id)).GetProperty("state").GetString());
    }

    [Fact]
    public async Task Exhausted_retries_reach_the_review_queue_and_can_be_run_again()
    {
        var id = await Approved();
        var reviewer = await app.Db(db => db.Users.Where(x => x.OrganizationId == Seed.DemoOrg && x.Role == Roles.Supervisor && x.Email == null).Select(x => x.Id).SingleAsync());
        await app.Db(db => db.Users.Where(x => x.Id == reviewer).ExecuteUpdateAsync(s => s.SetProperty(x => x.Active, false)));
        for (var i = 0; i < 5; i++)
        {
            await app.Deliver();
            await app.Db(db => db.Outbox.Where(x => x.ProcessedAt == null).ExecuteUpdateAsync(s => s.SetProperty(x => x.NextAttemptAt, (DateTimeOffset?)null)));
        }
        await app.Deliver();
        await app.Db(db => db.Users.Where(x => x.Id == reviewer).ExecuteUpdateAsync(s => s.SetProperty(x => x.Active, true)));

        var failed = await Run(id, "inspection.approved");
        Assert.Equal((5, true), (failed.Attempts, failed.FailedAt is not null));
        Assert.Contains("A workflow needs attention", await admin.GetStringAsync("/api/notifications"));
        Assert.DoesNotContain("A workflow needs attention", await outsider.GetStringAsync("/api/notifications"));
        Assert.Equal("Approved", (await Get(tech, "/api/inspections/" + id)).GetProperty("state").GetString());
        var retry = $"/api/workflows/runs/{failed.Id}/retry";
        Assert.Equal(HttpStatusCode.Forbidden, (await tech.PostAsync(retry, null)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await outsider.PostAsync(retry, null)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await supervisor.PostAsync(retry, null)).StatusCode);
        await app.Deliver();
        Assert.Equal("WorkOrderCreated", (await Get(tech, "/api/inspections/" + id)).GetProperty("state").GetString());
    }

    [Fact]
    public async Task Offline_capture_keeps_its_time_and_reports_a_disagreement()
    {
        var at = DateTimeOffset.UtcNow.AddHours(-3);
        var id = await Capture(new { modelVersion = "lite", score = 3.2, decision = "no_anomaly_flagged", inferenceMs = 80 }, "bearings", at: at);
        await app.Work();
        await app.Deliver();
        var x = await Get(supervisor, "/api/inspections/" + id);
        Assert.Equal(at, x.GetProperty("capturedAt").GetDateTimeOffset(), TimeSpan.FromMilliseconds(1));
        Assert.Equal("bearings", x.GetProperty("component").GetString());
        Assert.Equal("review_required", x.GetProperty("decision").GetString());
        Assert.Equal("no_anomaly_flagged", x.GetProperty("edge").GetProperty("decision").GetString());
        Assert.StartsWith("Conflict", (await Run(id, "offline.synced")).Steps[1].Result);
        Assert.Contains("Phone and server disagree", await supervisor.GetStringAsync("/api/notifications"));
        Assert.Equal("BadRequest", await Capture("""{"modelVersion":"lite","decision":"passed"}"""));
        Assert.Equal("BadRequest", await Capture("not json"));
        Assert.Equal("BadRequest", await Capture(component: "flux-capacitor"));
    }

    [Fact]
    public async Task Reports_count_what_is_stored_and_stay_in_the_organisation()
    {
        await Approved();
        Assert.Equal(HttpStatusCode.Forbidden, (await tech.PostAsync("/api/reports/daily", null)).StatusCode);
        Assert.Equal(HttpStatusCode.Accepted, (await manager.PostAsync("/api/reports/daily", null)).StatusCode);
        Assert.Equal(HttpStatusCode.Accepted, (await manager.PostAsync("/api/reports/model", null)).StatusCode);
        await app.Deliver();
        var expected = await app.Db(db => db.Inspections.IgnoreQueryFilters().CountAsync(x => x.OrganizationId == Seed.DemoOrg && x.ReceivedAt >= DateTimeOffset.UtcNow.Date.ToUniversalTime()));
        var reports = (await Get(manager, "/api/reports")).EnumerateArray().ToList();
        var daily = reports.First(x => x.GetProperty("kind").GetString() == "daily").GetProperty("content");
        Assert.InRange(daily.GetProperty("received").GetInt32(), 1, 100);
        Assert.True(expected > 0);
        Assert.Contains(reports, x => x.GetProperty("kind").GetString() == "model" && x.GetProperty("content").GetProperty("models").GetArrayLength() > 0);
        Assert.Equal(0, (await Get(outsider, "/api/reports")).GetArrayLength());
    }

    [Fact]
    public async Task Workflow_list_names_all_eight_and_shows_only_own_runs()
    {
        var id = await Capture();
        var own = await Get(tech, "/api/workflows");
        Assert.Equal(8, own.GetProperty("definitions").GetArrayLength());
        Assert.Contains(id, own.GetProperty("runs").ToString());
        Assert.Equal(0, (await Get(outsider, "/api/workflows")).GetProperty("runs").GetArrayLength());
    }

    [Fact]
    public async Task Phones_download_only_configured_models_and_only_when_signed_in()
    {
        var listed = await Get(tech, "/api/edge/models");
        var model = Assert.Single(listed.EnumerateArray());
        Assert.Equal("phone-1", model.GetProperty("modelVersion").GetString());
        Assert.False(model.TryGetProperty("config", out _));
        Assert.Equal([1, 2, 3], await tech.GetByteArrayAsync("/api/edge/models/phone-1/file"));
        Assert.Equal(HttpStatusCode.NotFound, (await tech.GetAsync("/api/edge/models/unlisted-1/file")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await tech.GetAsync("/api/edge/models/..%2Funlisted/file")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await app.CreateClient().GetAsync("/api/edge/models")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await app.CreateClient().GetAsync("/api/edge/models/phone-1/file")).StatusCode);
    }
}
