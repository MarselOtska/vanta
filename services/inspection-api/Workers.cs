using System.Net;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;

namespace Vanta.Api;

[Authorize]
public class LiveHub : Hub
{
    public override async Task OnConnectedAsync()
    {
        await Groups.AddToGroupAsync(Context.ConnectionId, Context.User!.FindFirst("org")!.Value);
        await base.OnConnectedAsync();
    }
}

public class Live(IHubContext<LiveHub> hub)
{
    public Task Changed(Inspection i) => hub.Clients.Group(i.OrganizationId.ToString())
        .SendAsync("inspectionChanged", new { i.Id, State = i.State.ToString() });
}

public record VisionResult(string ModelVersion, double? AnomalyScore, double Threshold, string Decision,
    List<Region> Regions, double? InferenceMs, string ImageQuality, string? HeatmapPngBase64);

public class VisionException(string message) : Exception(message);

public interface IVision
{
    Task<VisionResult> InspectAsync(Guid id, string category, byte[] image, CancellationToken ct);
}

public class VisionClient(HttpClient http) : IVision
{
    public async Task<VisionResult> InspectAsync(Guid id, string category, byte[] image, CancellationToken ct)
    {
        using var form = new MultipartFormDataContent
        {
            { new ByteArrayContent(image), "image", "capture.png" },
            { new StringContent(category), "category" },
            { new StringContent(id.ToString()), "inspectionId" },
        };
        try
        {
            using var response = await http.PostAsync("/v1/inspect", form, ct);
            if (response.IsSuccessStatusCode)
                return await response.Content.ReadFromJsonAsync<VisionResult>(ct) ?? throw new VisionException("Empty response from the vision service.");
            throw new VisionException(response.StatusCode switch
            {
                HttpStatusCode.UnprocessableEntity => $"No evaluated model exists for '{category}'.",
                HttpStatusCode.ServiceUnavailable => "The model is not installed or failed its integrity check.",
                HttpStatusCode.BadRequest => "The vision service could not read the image.",
                _ => $"The vision service returned {(int)response.StatusCode}.",
            });
        }
        catch (HttpRequestException) { throw new VisionException("The vision service is unreachable."); }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested) { throw new VisionException("The vision service timed out."); }
    }
}

/// <summary>Scores captured inspections. Any failure becomes Failed with a reason, never a passed inspection.</summary>
public class InspectionWorker(IServiceScopeFactory scopes, ILogger<InspectionWorker> log) : BackgroundService
{
    static readonly TimeSpan Lease = TimeSpan.FromMinutes(2);

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            var worked = false;
            try { worked = await StepAsync(ct); }
            catch (Exception e) when (e is not OperationCanceledException) { log.LogError(e, "Inspection worker step failed"); }
            if (!worked) await Task.Delay(400, ct);
        }
    }

    public async Task<bool> StepAsync(CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<VantaDb>();
        var live = scope.ServiceProvider.GetRequiredService<Live>();
        var media = scope.ServiceProvider.GetRequiredService<MediaStore>();

        var all = db.Inspections.IgnoreQueryFilters().Include(x => x.Asset);
        var expired = DateTimeOffset.UtcNow - Lease;
        // A worker that died mid-inference leaves a stale Processing row. It is failed visibly and can be retried.
        var stale = await all.FirstOrDefaultAsync(x => x.State == InspectionState.Processing && x.StateChangedAt < expired, ct);
        if (stale is not null) return await FinishAsync(stale, InspectionState.Failed, "Processing was interrupted.");

        var item = await all.Where(x => x.State == InspectionState.Captured).OrderBy(x => x.ReceivedAt).FirstOrDefaultAsync(ct);
        if (item is null) return false;
        item.MoveTo(InspectionState.Processing, "system");
        // The row version makes this a claim: a second worker loses the race and moves on.
        try { await db.SaveChangesAsync(ct); }
        catch (DbUpdateConcurrencyException) { return true; }
        await live.Changed(item);

        try
        {
            var vision = scope.ServiceProvider.GetRequiredService<IVision>();
            var r = await vision.InspectAsync(item.Id, item.Asset!.Category, await media.ReadAsync(item.Id, "original", ct), ct);
            if (r.HeatmapPngBase64 is not null)
                await media.SaveAsync(item.Id, "heatmap", Convert.FromBase64String(r.HeatmapPngBase64), ct);
            item.ModelVersion = r.ModelVersion;
            item.AnomalyScore = r.AnomalyScore;
            item.Threshold = r.Threshold;
            item.Decision = r.Decision;
            item.ImageQuality = r.ImageQuality;
            item.InferenceMs = r.InferenceMs;
            item.Regions = r.Regions;
            return r.Decision == "retake_required"
                ? await FinishAsync(item, InspectionState.NeedsRetake, $"Image quality: {r.ImageQuality}.")
                : await FinishAsync(item, InspectionState.ReviewRequired, null);
        }
        catch (Exception e) when (e is VisionException or IOException)
        {
            log.LogWarning("Inspection {InspectionId} failed: {Reason}", item.Id, e.Message);
            return await FinishAsync(item, InspectionState.Failed, e is VisionException ? e.Message : "The stored image could not be read.");
        }

        async Task<bool> FinishAsync(Inspection i, InspectionState state, string? note)
        {
            i.MoveTo(state, "system", note);
            i.FailureReason = state == InspectionState.Failed ? note : null;
            await db.SaveChangesAsync(ct);
            await live.Changed(i);
            return true;
        }
    }
}

/// <summary>Turns approvals into simulated work orders. Delivery is at-least-once; the handler is idempotent.</summary>
public class OutboxWorker(IServiceScopeFactory scopes, ILogger<OutboxWorker> log) : BackgroundService
{
    const int MaxAttempts = 5;

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            var worked = false;
            try { worked = await StepAsync(ct); }
            catch (Exception e) when (e is not OperationCanceledException) { log.LogError(e, "Outbox step failed"); }
            if (!worked) await Task.Delay(400, ct);
        }
    }

    public async Task<bool> StepAsync(CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<VantaDb>();
        var message = await db.Outbox.Where(x => x.ProcessedAt == null && x.Attempts < MaxAttempts)
            .OrderBy(x => x.CreatedAt).FirstOrDefaultAsync(ct);
        if (message is null) return false;
        try
        {
            var inspection = await db.Inspections.IgnoreQueryFilters().Include(x => x.WorkOrder).Include(x => x.Asset)
                .SingleAsync(x => x.Id == message.InspectionId, ct);
            if (inspection.WorkOrder is null)
            {
                inspection.WorkOrder = new WorkOrder
                {
                    Id = Guid.CreateVersion7(), OrganizationId = inspection.OrganizationId, InspectionId = inspection.Id,
                    Number = $"WO-SIM-{inspection.Number:D5}", CreatedAt = DateTimeOffset.UtcNow,
                    Title = $"Check visual anomaly on {inspection.Asset!.Tag}",
                };
                db.Add(inspection.WorkOrder);
                inspection.MoveTo(InspectionState.WorkOrderCreated, "system", inspection.WorkOrder.Number);
            }
            message.ProcessedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync(ct);
            await scope.ServiceProvider.GetRequiredService<Live>().Changed(inspection);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogError(e, "Outbox message {MessageId} failed", message.Id);
            await db.Outbox.Where(x => x.Id == message.Id).ExecuteUpdateAsync(s => s
                .SetProperty(x => x.Attempts, x => x.Attempts + 1).SetProperty(x => x.LastError, e.Message), ct);
        }
        return true;
    }
}
