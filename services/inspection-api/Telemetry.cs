using System.Collections.Concurrent;
using System.Text.Json;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using MQTTnet;

namespace Vanta.Api;

public record TelemetryMessage(DateTimeOffset At, long Sequence, double Temperature, double Vibration, double Rpm,
    double PowerKw, double OperatingHours, string Scenario);

/// <summary>Stores readings from vanta/{org}/{plant}/{asset}/telemetry. Independent of the broker so it can be tested alone.</summary>
public class TelemetryIngest(IServiceScopeFactory scopes, IHubContext<LiveHub> hub, ILogger<TelemetryIngest> log)
{
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { RespectRequiredConstructorParameters = true };
    /// <summary>Device status from the broker's last-will message. Unknown after a restart until the next message.</summary>
    public ConcurrentDictionary<Guid, bool> Online { get; } = new();

    public async Task<bool> HandleAsync(string topic, string payload, CancellationToken ct)
    {
        if (topic.Split('/') is not ["vanta", var slug, _, var tag, var kind] || kind is not ("telemetry" or "status")) return false;
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<VantaDb>();
        var asset = await (from a in db.Assets.IgnoreQueryFilters()
                           join o in db.Organizations on a.OrganizationId equals o.Id
                           where o.Slug == slug && a.Tag.ToLower() == tag
                           select new { a.Id, a.OrganizationId }).FirstOrDefaultAsync(ct);
        if (asset is null) { log.LogWarning("Telemetry for an unknown asset on {Topic}", topic); return false; }

        if (kind == "status")
        {
            Online[asset.Id] = payload == "online";
            await hub.Clients.Group(asset.OrganizationId.ToString()).SendAsync("telemetryStatus", new { AssetId = asset.Id, Online = Online[asset.Id] }, ct);
            return true;
        }

        TelemetryMessage? m;
        try { m = JsonSerializer.Deserialize<TelemetryMessage>(payload, Json); }
        catch (JsonException) { m = null; }
        var now = DateTimeOffset.UtcNow;
        if (m is null || m.At > now.AddMinutes(1) || m.At < now - RetentionWorker.TelemetryLimit || m.Scenario is not { Length: > 0 and <= 40 }
            || m.Temperature is < -60 or > 400 || m.Vibration is < 0 or > 200 || m.Rpm is < 0 or > 50000 || m.PowerKw is < 0 or > 10000 || m.OperatingHours < 0)
        {
            log.LogWarning("Refused telemetry on {Topic}", topic);
            return false;
        }
        var at = m.At.ToUniversalTime();
        // Redelivered readings hit the unique index and are dropped.
        var added = await db.Database.ExecuteSqlAsync($"""
            INSERT INTO "Telemetry" ("OrganizationId","AssetId","At","ReceivedAt","Sequence","Temperature","Vibration","Rpm","PowerKw","OperatingHours","Scenario")
            VALUES ({asset.OrganizationId},{asset.Id},{at},{now},{m.Sequence},{m.Temperature},{m.Vibration},{m.Rpm},{m.PowerKw},{m.OperatingHours},{m.Scenario})
            ON CONFLICT ("AssetId","At") DO NOTHING
            """, ct);
        if (added == 0) return false;
        await hub.Clients.Group(asset.OrganizationId.ToString()).SendAsync("telemetry", new
        {
            AssetId = asset.Id, At = at, m.Sequence, m.Temperature, m.Vibration, m.Rpm, m.PowerKw, m.OperatingHours, m.Scenario,
        }, ct);
        return true;
    }
}

public class MqttWorker(TelemetryIngest ingest, IConfiguration config, ILogger<MqttWorker> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        using var client = new MqttClientFactory().CreateMqttClient();
        client.ApplicationMessageReceivedAsync += async e =>
        {
            try { await ingest.HandleAsync(e.ApplicationMessage.Topic, e.ApplicationMessage.ConvertPayloadToString() ?? "", ct); }
            catch (Exception error) when (error is not OperationCanceledException) { log.LogError(error, "Telemetry message failed"); }
        };
        var options = new MqttClientOptionsBuilder().WithTcpServer(config["Mqtt:Host"], config.GetValue("Mqtt:Port", 1883))
            .WithClientId("vanta-api-" + Environment.MachineName).WithCredentials(config["Mqtt:Username"], config["Mqtt:Password"]).Build();
        while (!ct.IsCancellationRequested)
        {
            if (!client.IsConnected)
                try
                {
                    await client.ConnectAsync(options, ct);
                    await client.SubscribeAsync("vanta/+/+/+/telemetry", cancellationToken: ct);
                    await client.SubscribeAsync("vanta/+/+/+/status", cancellationToken: ct);
                    log.LogInformation("Connected to the MQTT broker");
                }
                catch (Exception e) when (e is not OperationCanceledException) { log.LogWarning("MQTT broker unavailable: {Reason}", e.Message); }
            await Task.Delay(TimeSpan.FromSeconds(5), ct);
        }
    }
}

public static class TelemetryEndpoints
{
    static readonly TimeSpan Fresh = TimeSpan.FromSeconds(15);

    public static void MapTelemetry(this RouteGroupBuilder api) =>
        api.MapGet("/assets/{id:guid}/telemetry", async (Guid id, VantaDb db, TelemetryIngest ingest, int minutes = 15) =>
        {
            if (!await db.Assets.AnyAsync(x => x.Id == id)) return Results.NotFound();
            minutes = Math.Clamp(minutes, 1, 360);
            var now = DateTimeOffset.UtcNow;
            var from = now.AddMinutes(-minutes);
            var rows = await db.Telemetry.Where(x => x.AssetId == id && x.At >= from).OrderBy(x => x.At).AsNoTracking().ToListAsync();
            var latest = rows.LastOrDefault() ?? await db.Telemetry.Where(x => x.AssetId == id).OrderByDescending(x => x.At).AsNoTracking().FirstOrDefaultAsync();
            // At most 240 averaged points. A bucket without readings stays absent, so a sensor dropout shows as a gap.
            var size = TimeSpan.FromMinutes(minutes) / 240;
            if (size < TimeSpan.FromSeconds(2)) size = TimeSpan.FromSeconds(2);
            return Results.Ok(new
            {
                Source = "simulated", Minutes = minutes, BucketSeconds = size.TotalSeconds,
                Status = latest is null ? "never" : ingest.Online.TryGetValue(id, out var on) && !on ? "offline" : now - latest.At < Fresh ? "online" : "stale",
                Latest = latest is null ? null : new { latest.At, latest.Sequence, latest.Temperature, latest.Vibration, latest.Rpm, latest.PowerKw, latest.OperatingHours, latest.Scenario },
                Points = rows.GroupBy(x => x.At.UtcTicks / size.Ticks).Select(g => new
                {
                    At = new DateTimeOffset(g.Key * size.Ticks, TimeSpan.Zero),
                    Temperature = g.Average(x => x.Temperature), Vibration = g.Average(x => x.Vibration), Rpm = g.Average(x => x.Rpm), PowerKw = g.Average(x => x.PowerKw),
                }),
            });
        });
}
