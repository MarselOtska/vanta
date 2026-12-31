using Microsoft.EntityFrameworkCore;

namespace Vanta.Api;

/// <summary>Deletes images past their organisation's limit once the inspection is closed. Records and scores stay.</summary>
public class RetentionWorker(IServiceScopeFactory scopes, ILogger<RetentionWorker> log) : BackgroundService
{
    public static readonly TimeSpan TelemetryLimit = TimeSpan.FromDays(7);
    public static readonly InspectionState[] Closed =
        [InspectionState.Reviewed, InspectionState.Rejected, InspectionState.WorkOrderCreated, InspectionState.NeedsRetake, InspectionState.Failed];

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                await StepAsync(ct);
                await ScheduleAsync(ct);
            }
            catch (Exception e) when (e is not OperationCanceledException) { log.LogError(e, "Retention step failed"); }
            await Task.Delay(TimeSpan.FromHours(1), ct);
        }
    }

    public async Task<int> StepAsync(CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<VantaDb>();
        var media = scope.ServiceProvider.GetRequiredService<MediaStore>();
        var deleted = 0;
        foreach (var org in await db.Organizations.Where(x => x.ImageRetentionDays != null).AsNoTracking().ToListAsync(ct))
        {
            var limit = DateTimeOffset.UtcNow.AddDays(-org.ImageRetentionDays!.Value);
            var due = await db.Inspections.IgnoreQueryFilters().Where(x => x.OrganizationId == org.Id && x.ImagesDeletedAt == null
                && x.ReceivedAt < limit && Closed.Contains(x.State)).ToListAsync(ct);
            foreach (var item in due)
            {
                await DeleteImagesAsync(db, media, item, new AuditEvent
                {
                    Id = Guid.CreateVersion7(), OrganizationId = org.Id, Actor = "system", Action = "images.deleted",
                    Subject = item.Id.ToString(), Detail = $"Retention limit of {org.ImageRetentionDays} days", At = DateTimeOffset.UtcNow,
                }, ct);
                deleted++;
            }
        }
        var old = DateTimeOffset.UtcNow - TelemetryLimit;
        await db.Telemetry.IgnoreQueryFilters().Where(x => x.At < old).ExecuteDeleteAsync(ct);
        return deleted;
    }

    /// <summary>Queues yesterday's report and model check once per organisation. The run key makes repeats harmless.</summary>
    public async Task ScheduleAsync(CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<VantaDb>();
        var day = $"{DateTime.UtcNow.AddDays(-1):yyyy-MM-dd}";
        foreach (var org in await db.Organizations.Select(x => x.Id).ToListAsync(ct))
            foreach (var type in new[] { "report.daily", "model.check" })
                await Workflows.EnqueueAsync(db, org, type, day, null, ct);
        await db.SaveChangesAsync(ct);
    }

    /// <summary>Files go first: if the save then fails, the next run repeats a harmless delete instead of leaving a file behind.</summary>
    public static async Task DeleteImagesAsync(VantaDb db, MediaStore media, Inspection item, AuditEvent audit, CancellationToken ct)
    {
        media.Delete(item.Id);
        item.ImagesDeletedAt = DateTimeOffset.UtcNow;
        db.Add(audit);
        await db.SaveChangesAsync(ct);
    }
}
