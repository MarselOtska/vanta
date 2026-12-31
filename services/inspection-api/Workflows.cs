using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace Vanta.Api;

public record WorkflowContext(VantaDb Db, OutboxMessage Run, Inspection? Inspection)
{
    public Inspection Subject => Inspection ?? throw new InvalidOperationException("This step needs an inspection.");

    public void Notify(string[] roles, string title, string body) => Db.Add(new Notification
    {
        Id = Guid.CreateVersion7(), OrganizationId = Run.OrganizationId, Roles = roles, Title = title, Body = body,
        InspectionId = Run.InspectionId, CreatedAt = DateTimeOffset.UtcNow,
    });
}

public record Step(string Name, Func<WorkflowContext, CancellationToken, Task<string>> Run);
public record Workflow(string Type, string Name, string Trigger, Step[] Steps);

/// <summary>
/// The rules of every workflow live here once. n8n and the native fallback only decide when a step runs: both call
/// <see cref="ExecuteAsync"/>, which saves a step and its effect in one transaction, so neither can repeat the other.
/// </summary>
public static class Workflows
{
    public static readonly Workflow[] All =
    [
        new("inspection.received", "01-inspection-received", "A capture is stored",
        [
            new("validate", (c, _) => Task.FromResult($"Source {c.Subject.Source}, captured {c.Subject.CapturedAt:u}")),
            new("check-duplicate", async (c, ct) =>
            {
                var same = await c.Db.Inspections.IgnoreQueryFilters().CountAsync(x => x.OrganizationId == c.Run.OrganizationId
                    && x.ImageSha256 == c.Subject.ImageSha256 && x.Id != c.Subject.Id && x.ReceivedAt <= c.Subject.ReceivedAt, ct);
                if (same > 0) c.Notify(Roles.Reviewers, "Same image submitted again", $"{Views.Code(c.Subject)} has the same bytes as {same} earlier capture(s).");
                return same == 0 ? "No earlier capture has this image" : $"{same} earlier capture(s) have this image";
            }),
            new("load-asset", (c, _) => Task.FromResult($"{c.Subject.Asset!.Tag}, {c.Subject.Asset.Location}")),
        ]),
        new("review.requested", "02-anomaly-review", "Scoring finishes",
        [
            new("notify-reviewers", (c, _) =>
            {
                var flagged = c.Subject.Decision == "review_required";
                if (flagged) c.Notify(Roles.Reviewers, "Visual anomaly to review", $"{Views.Code(c.Subject)} on {c.Subject.Asset!.Tag} is above its threshold.");
                return Task.FromResult(flagged ? "Reviewers notified in the console" : "Below threshold, left in the queue without a notification");
            }),
        ]),
        new("inspection.approved", "03-supervisor-approval", "A reviewer confirms an anomaly",
        [
            new("verify-reviewer", async (c, ct) =>
            {
                var x = c.Subject;
                if (x.State is not (InspectionState.Approved or InspectionState.WorkOrderCreated)) throw new DomainException($"The inspection is {x.State}, not approved.");
                var reviewer = await c.Db.Users.FirstOrDefaultAsync(u => u.Id == x.ReviewedById && u.OrganizationId == x.OrganizationId, ct);
                if (reviewer is null || !reviewer.Active || !Roles.Reviewers.Contains(reviewer.Role) || reviewer.Id == x.CreatedById)
                    throw new DomainException("The approval was not made by an active reviewer other than the person who captured it.");
                return $"{reviewer.Name}, {reviewer.Role}";
            }),
            new("request-work-order", async (c, ct) =>
            {
                await EnqueueAsync(c.Db, c.Run.OrganizationId, "work-order.requested", c.Subject.Id.ToString(), c.Subject.Id, ct);
                return "Queued";
            }),
        ]),
        new("work-order.requested", "04-work-order", "An approval is verified",
        [
            new("create-work-order", (c, _) =>
            {
                var x = c.Subject;
                if (x.WorkOrder is not null) return Task.FromResult($"{x.WorkOrder.Number} already exists");
                x.WorkOrder = new WorkOrder
                {
                    Id = Guid.CreateVersion7(), OrganizationId = x.OrganizationId, InspectionId = x.Id,
                    Number = $"WO-SIM-{x.Number:D5}", CreatedAt = DateTimeOffset.UtcNow, Title = $"Check visual anomaly on {x.Asset!.Tag}",
                };
                c.Db.Add(x.WorkOrder);
                x.MoveTo(InspectionState.WorkOrderCreated, "system", x.WorkOrder.Number);
                return Task.FromResult($"{x.WorkOrder.Number} in the simulated ERP");
            }),
            new("notify-technicians", (c, _) =>
            {
                c.Notify([Roles.Technician], "Work order created", $"{c.Subject.WorkOrder!.Number}: {c.Subject.WorkOrder.Title}");
                return Task.FromResult("Technicians notified in the console");
            }),
        ]),
        new("report.daily", "05-daily-report", "Every day, or on request",
        [
            new("compile", async (c, ct) => await Reports.CompileAsync(c.Db, c.Run.OrganizationId, Day(c.Run), ct)),
            new("notify", (c, _) =>
            {
                c.Notify([Roles.PlantManager, Roles.QualityEngineer], "Daily report ready", $"Inspections received on {Day(c.Run):yyyy-MM-dd} (UTC).");
                return Task.FromResult("Plant managers and quality engineers notified");
            }),
        ]),
        new("model.check", "06-model-monitoring", "Every day, or on request",
        [
            new("measure", async (c, ct) => await Reports.CheckModelsAsync(c, Day(c.Run), ct)),
        ]),
        new("offline.synced", "07-offline-sync", "A capture arrives late or with an on-device result",
        [
            new("check-timestamps", (c, _) => Task.FromResult(
                $"Captured {c.Subject.CapturedAt:u}, received {(c.Subject.ReceivedAt - c.Subject.CapturedAt).TotalMinutes:F0} min later. Both are kept.")),
            new("detect-conflicts", (c, _) =>
            {
                var x = c.Subject;
                if (x.Edge is null) return Task.FromResult("No on-device result to compare");
                if (x.Decision is null) return Task.FromResult("No server result to compare");
                if (x.Edge.Decision == x.Decision) return Task.FromResult("Phone and server agree");
                c.Notify(Roles.Reviewers, "Phone and server disagree", $"{Views.Code(x)}: the phone said {x.Edge.Decision}, the server says {x.Decision}. Both are kept.");
                return Task.FromResult($"Conflict: phone {x.Edge.Decision}, server {x.Decision}");
            }),
        ]),
        new("workflow.failed", "08-error-recovery", "A workflow runs out of retries",
        [
            new("queue-for-review", (c, _) =>
            {
                c.Notify([Roles.Administrator, .. Roles.Reviewers], "A workflow needs attention", "It failed after every retry. Open Automation to see why and run it again.");
                return Task.FromResult("Administrators and reviewers notified");
            }),
        ]),
    ];

    public static Workflow Of(string type) => All.Single(x => x.Type == type);

    static DateOnly Day(OutboxMessage run) => DateOnly.ParseExact(run.Key.Split(':')[1], "yyyy-MM-dd");

    public static async Task<OutboxMessage?> EnqueueAsync(VantaDb db, Guid org, string type, string subject, Guid? inspection, CancellationToken ct)
    {
        var key = $"{type}:{subject}";
        if (await db.Outbox.AnyAsync(x => x.OrganizationId == org && x.Key == key, ct)) return null;
        var run = new OutboxMessage { Id = Guid.CreateVersion7(), OrganizationId = org, Type = type, Key = key, InspectionId = inspection, CreatedAt = DateTimeOffset.UtcNow };
        db.Add(run);
        return run;
    }

    /// <summary>Runs one step, or returns the recorded result if it already ran.</summary>
    public static async Task<(StepResult Step, OutboxMessage Run, Inspection? Inspection)?> ExecuteAsync(VantaDb db, Guid runId, string stepName, string engine, CancellationToken ct)
    {
        var run = await db.Outbox.FirstOrDefaultAsync(x => x.Id == runId, ct);
        if (run is null || All.FirstOrDefault(x => x.Type == run.Type) is not { } workflow) return null;
        var index = Array.FindIndex(workflow.Steps, x => x.Name == stepName);
        if (index < 0) return null;
        if (run.Steps.FirstOrDefault(x => x.Name == stepName) is { } known)
        {
            if (run.ProcessedAt is null && run.Steps.Count == workflow.Steps.Length)
            {
                run.ProcessedAt = DateTimeOffset.UtcNow;
                await db.SaveChangesAsync(ct);
            }
            return (known, run, null);
        }
        if (run.FailedAt is not null) throw new DomainException("This run has failed. Run it again from Automation.");
        if (index != run.Steps.Count) throw new DomainException($"{workflow.Steps[run.Steps.Count].Name} must run before {stepName}.");
        var inspection = run.InspectionId is not { } id ? null : await db.Inspections.IgnoreQueryFilters()
            .Include(x => x.WorkOrder).Include(x => x.Asset).SingleAsync(x => x.Id == id && x.OrganizationId == run.OrganizationId, ct);
        var result = new StepResult(stepName, engine, DateTimeOffset.UtcNow, await workflow.Steps[index].Run(new(db, run, inspection), ct));
        run.Steps.Add(result);
        run.Engine = engine;
        if (run.Steps.Count == workflow.Steps.Length) run.ProcessedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
        return (result, run, inspection);
    }

    public static void MapWorkflows(this WebApplication app, RouteGroupBuilder api, string? serviceKey)
    {
        if (serviceKey is not null)
            // For n8n. The caller names a run and a step, never data: tenant and subject come from the stored run.
            app.MapPost("/api/workflow/runs/{id:guid}/steps/{step}", async (Guid id, string step, HttpRequest request, VantaDb db, Live live, CancellationToken ct) =>
            {
                var given = Encoding.UTF8.GetBytes(request.Headers["X-Vanta-Workflow-Key"].ToString());
                if (!CryptographicOperations.FixedTimeEquals(given, Encoding.UTF8.GetBytes(serviceKey))) return Results.Unauthorized();
                (StepResult Step, OutboxMessage Run, Inspection? Inspection)? found;
                try { found = await ExecuteAsync(db, id, step, "n8n", ct); }
                catch (DbUpdateConcurrencyException)
                {
                    // The dispatcher stored the execution id, or the fallback ran this step, at the same moment. Look again once.
                    db.ChangeTracker.Clear();
                    found = await ExecuteAsync(db, id, step, "n8n", ct);
                }
                if (found is not { } done) return Results.NotFound();
                if (done.Inspection is not null) await live.Changed(done.Inspection);
                return Results.Ok(new { RunId = id, Step = done.Step.Name, done.Step.Result, Finished = done.Run.ProcessedAt is not null });
            });

        api.MapGet("/workflows", async (ClaimsPrincipal me, VantaDb db, IConfiguration config) =>
        {
            var org = me.Org();
            var runs = await db.Outbox.Where(x => x.OrganizationId == org).OrderByDescending(x => x.CreatedAt).Take(100).AsNoTracking().ToListAsync();
            var counts = await db.Outbox.Where(x => x.OrganizationId == org).GroupBy(x => x.Type)
                .Select(g => new { Type = g.Key, Total = g.Count(), Done = g.Count(x => x.ProcessedAt != null), Failed = g.Count(x => x.FailedAt != null) }).ToListAsync();
            return new
            {
                Engine = config["Workflow:Url"] is { Length: > 0 } ? "n8n" : "native",
                Definitions = All.Select(w => new { w.Type, w.Name, w.Trigger, Steps = w.Steps.Select(s => s.Name), Counts = counts.FirstOrDefault(c => c.Type == w.Type) }),
                Runs = runs.Select(View),
            };
        });

        api.MapPost("/workflows/runs/{id:guid}/retry", async (Guid id, ClaimsPrincipal me, VantaDb db) =>
        {
            var org = me.Org();
            if (await db.Outbox.FirstOrDefaultAsync(x => x.Id == id && x.OrganizationId == org) is not { } run) return Results.NotFound();
            if (run.FailedAt is null) return Results.Problem("Only a failed run can be run again.", statusCode: 409);
            run.FailedAt = null;
            run.Attempts = 0;
            run.NextAttemptAt = run.DispatchedAt = null;
            db.Add(me.Audit("workflow.retried", run.Type, run.Id.ToString()));
            await db.SaveChangesAsync();
            return Results.Ok(View(run));
        }).RequireAuthorization(p => p.RequireRole([Roles.Administrator, .. Roles.Reviewers]));

        api.MapPost("/reports/{kind}", async (string kind, ClaimsPrincipal me, VantaDb db, CancellationToken ct) =>
        {
            var type = kind switch { "daily" => "report.daily", "model" => "model.check", _ => null };
            if (type is null) return Results.NotFound();
            var run = await EnqueueAsync(db, me.Org(), type, $"{DateTime.UtcNow:yyyy-MM-dd}:{Guid.CreateVersion7()}", null, ct);
            await db.SaveChangesAsync(ct);
            return Results.Accepted(value: View(run!));
        }).RequireAuthorization(p => p.RequireRole(Roles.PlantManager, Roles.QualityEngineer, Roles.Administrator));

        api.MapGet("/reports", async (VantaDb db) => (await db.Reports.OrderByDescending(x => x.Day).ThenByDescending(x => x.GeneratedAt).Take(60).AsNoTracking().ToListAsync())
            .Select(x => new { x.Id, x.Kind, x.Day, x.GeneratedAt, Content = JsonSerializer.Deserialize<JsonElement>(x.Content) }));

        api.MapGet("/notifications", async (ClaimsPrincipal me, VantaDb db) =>
        {
            var role = me.FindFirst("role")!.Value;
            return await db.Notifications.Where(x => x.Roles.Contains(role)).OrderByDescending(x => x.CreatedAt).Take(50)
                .Select(x => new { x.Id, x.Title, x.Body, x.InspectionId, x.CreatedAt, x.ReadAt }).ToListAsync();
        });

        // Shared by a role, like a team inbox: read by one is read for all.
        api.MapPost("/notifications/read", async (ClaimsPrincipal me, VantaDb db) =>
        {
            var role = me.FindFirst("role")!.Value;
            var now = DateTimeOffset.UtcNow;
            await db.Notifications.Where(x => x.ReadAt == null && x.Roles.Contains(role)).ExecuteUpdateAsync(s => s.SetProperty(x => x.ReadAt, now));
            return Results.NoContent();
        });
    }

    static object View(OutboxMessage x) => new
    {
        x.Id, x.Type, Of(x.Type).Name, x.InspectionId, x.CreatedAt, x.ProcessedAt, x.FailedAt, x.Attempts, x.LastError, x.Engine, x.ExternalId,
        Status = x.ProcessedAt is not null ? "done" : x.FailedAt is not null ? "failed" : x.Attempts > 0 ? "retrying" : "running", x.Steps,
    };
}

/// <summary>Statistics counted from stored inspections. A value that was not measured is null.</summary>
public static class Reports
{
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    const int MinReviewed = 10;
    const double MaxRejected = 0.3, MaxRetake = 0.3;

    static double? Percentile(IEnumerable<double?> values, double p)
    {
        var v = values.OfType<double>().Order().ToArray();
        return v.Length == 0 ? null : v[(int)Math.Ceiling(p * v.Length) - 1];
    }

    static async Task SaveAsync(VantaDb db, Guid org, string kind, DateOnly day, object content, CancellationToken ct)
    {
        var json = JsonSerializer.Serialize(content, Json);
        var report = await db.Reports.IgnoreQueryFilters().FirstOrDefaultAsync(x => x.OrganizationId == org && x.Kind == kind && x.Day == day, ct);
        if (report is null) db.Add(new Report { Id = Guid.CreateVersion7(), OrganizationId = org, Kind = kind, Day = day, GeneratedAt = DateTimeOffset.UtcNow, Content = json });
        else (report.Content, report.GeneratedAt) = (json, DateTimeOffset.UtcNow);
    }

    public static async Task<string> CompileAsync(VantaDb db, Guid org, DateOnly day, CancellationToken ct)
    {
        var from = new DateTimeOffset(day.ToDateTime(TimeOnly.MinValue), TimeSpan.Zero);
        var to = from.AddDays(1);
        var rows = await db.Inspections.IgnoreQueryFilters().Include(x => x.Events)
            .Where(x => x.OrganizationId == org && x.ReceivedAt >= from && x.ReceivedAt < to).AsNoTracking().ToListAsync(ct);
        var waits = rows.Select(x => (Ready: x.Events.LastOrDefault(e => e.To == InspectionState.ReviewRequired)?.At, Decided: x.Events.FirstOrDefault(e => e.From == InspectionState.ReviewRequired)?.At))
            .Where(x => x is { Ready: not null, Decided: not null }).Select(x => (double?)(x.Decided!.Value - x.Ready!.Value).TotalMinutes).ToList();
        await SaveAsync(db, org, "daily", day, new
        {
            Received = rows.Count,
            States = rows.GroupBy(x => x.State.ToString()).ToDictionary(g => g.Key, g => g.Count()),
            Sources = rows.GroupBy(x => x.Source).ToDictionary(g => g.Key, g => g.Count()),
            Flagged = rows.Count(x => x.Decision == "review_required"),
            Confirmed = rows.Count(x => x.State is InspectionState.Approved or InspectionState.WorkOrderCreated),
            InferenceP50Ms = Percentile(rows.Select(x => x.InferenceMs), .5), InferenceP95Ms = Percentile(rows.Select(x => x.InferenceMs), .95),
            MedianReviewMinutes = Percentile(waits, .5),
        }, ct);
        return $"{rows.Count} inspections counted";
    }

    public static async Task<string> CheckModelsAsync(WorkflowContext c, DateOnly day, CancellationToken ct)
    {
        var from = DateTimeOffset.UtcNow.AddDays(-30);
        var rows = await c.Db.Inspections.IgnoreQueryFilters().Where(x => x.OrganizationId == c.Run.OrganizationId && x.ModelVersion != null && x.ReceivedAt >= from)
            .Select(x => new { x.ModelVersion, x.State, x.Decision, x.InferenceMs }).ToListAsync(ct);
        InspectionState[] confirmed = [InspectionState.Approved, InspectionState.WorkOrderCreated];
        var models = rows.GroupBy(x => x.ModelVersion!).Select(g =>
        {
            var flagged = g.Where(x => x.Decision == "review_required").ToList();
            var agreed = flagged.Count(x => confirmed.Contains(x.State));
            var rejected = flagged.Count(x => x.State == InspectionState.Rejected);
            var reviewed = agreed + rejected;
            double? falseAlarms = reviewed == 0 ? null : (double)rejected / reviewed;
            var retakes = (double)g.Count(x => x.Decision == "retake_required") / g.Count();
            var alerts = new List<string>();
            if (reviewed >= MinReviewed && falseAlarms > MaxRejected) alerts.Add($"Reviewers rejected {falseAlarms:P0} of its flags");
            if (g.Count() >= MinReviewed && retakes > MaxRetake) alerts.Add($"{retakes:P0} of captures needed a retake");
            return new { ModelVersion = g.Key, Inspections = g.Count(), Flagged = flagged.Count, Reviewed = reviewed, RejectedShare = falseAlarms, RetakeShare = retakes,
                InferenceP50Ms = Percentile(g.Select(x => x.InferenceMs), .5), InferenceP95Ms = Percentile(g.Select(x => x.InferenceMs), .95), Alerts = alerts };
        }).ToList();
        await SaveAsync(c.Db, c.Run.OrganizationId, "model", day, new { Days = 30, MinReviewed, Models = models }, ct);
        foreach (var m in models.Where(x => x.Alerts.Count > 0))
            c.Notify([Roles.QualityEngineer], "Model needs a look", $"{m.ModelVersion}: {string.Join(". ", m.Alerts)}.");
        return $"{models.Count} model version(s), {models.Sum(x => x.Alerts.Count)} alert(s)";
    }
}

/// <summary>Starts queued workflows in n8n when it is configured and finishes them natively when it is not, or does not answer.</summary>
public class OutboxWorker(IServiceScopeFactory scopes, IConfiguration config, ILogger<OutboxWorker> log, HttpMessageHandler? handler = null) : BackgroundService
{
    const int MaxAttempts = 5;
    static readonly TimeSpan Takeover = TimeSpan.FromSeconds(60);
    readonly HttpClient http = new(handler ?? new HttpClientHandler()) { Timeout = TimeSpan.FromSeconds(5) };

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
        var now = DateTimeOffset.UtcNow;
        var run = await db.Outbox.Where(x => x.ProcessedAt == null && x.FailedAt == null && (x.NextAttemptAt == null || x.NextAttemptAt <= now))
            .OrderBy(x => x.CreatedAt).AsNoTracking().FirstOrDefaultAsync(ct);
        if (run is null) return false;
        if (run.DispatchedAt is null && await DispatchAsync(db, run, ct)) return true;
        try
        {
            foreach (var step in Workflows.Of(run.Type).Steps)
            {
                db.ChangeTracker.Clear();
                if (await Workflows.ExecuteAsync(db, run.Id, step.Name, "native", ct) is { Inspection: { } changed })
                    await scope.ServiceProvider.GetRequiredService<Live>().Changed(changed);
            }
        }
        catch (DbUpdateException e) when (e is DbUpdateConcurrencyException) { /* n8n finished the same step first. Look again. */ }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogError(e, "Workflow run {RunId} failed", run.Id);
            db.ChangeTracker.Clear();
            var failed = await db.Outbox.SingleAsync(x => x.Id == run.Id, ct);
            failed.Attempts++;
            failed.LastError = e is DomainException ? e.Message : "Unexpected error. See the API log.";
            failed.NextAttemptAt = DateTimeOffset.UtcNow.AddSeconds(Math.Pow(2, failed.Attempts));
            if (failed.Attempts >= MaxAttempts)
            {
                failed.FailedAt = DateTimeOffset.UtcNow;
                if (failed.Type != "workflow.failed")
                    await Workflows.EnqueueAsync(db, failed.OrganizationId, "workflow.failed", $"{failed.Id}:{failed.FailedAt:O}", failed.InspectionId, ct);
            }
            await db.SaveChangesAsync(ct);
        }
        return true;
    }

    async Task<bool> DispatchAsync(VantaDb db, OutboxMessage run, CancellationToken ct)
    {
        if (config["Workflow:Url"] is not { Length: > 0 } url) return false;
        var now = DateTimeOffset.UtcNow;
        // Claimed before the call: a callback can arrive before the webhook response does.
        if (await db.Outbox.Where(x => x.Id == run.Id && x.DispatchedAt == null).ExecuteUpdateAsync(s => s
            .SetProperty(x => x.DispatchedAt, now).SetProperty(x => x.NextAttemptAt, now + Takeover), ct) == 0) return true;
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, $"{url.TrimEnd('/')}/vanta-{Workflows.Of(run.Type).Name}")
            {
                Content = JsonContent.Create(new { RunId = run.Id, run.Type, run.InspectionId }),
            };
            request.Headers.Add("X-Vanta-Workflow-Key", config["Workflow:Key"]);
            using var response = await http.SendAsync(request, ct);
            if (response.IsSuccessStatusCode)
            {
                var body = await response.Content.ReadAsStringAsync(ct);
                string? external = null;
                try { external = JsonDocument.Parse(body).RootElement.GetProperty("executionId").ToString(); }
                catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException) { }
                await db.Outbox.Where(x => x.Id == run.Id).ExecuteUpdateAsync(s => s.SetProperty(x => x.ExternalId, external), ct);
                return true;
            }
            log.LogWarning("n8n answered {Status} for {Type}; running it natively", (int)response.StatusCode, run.Type);
        }
        catch (Exception e) when (e is HttpRequestException || (e is TaskCanceledException && !ct.IsCancellationRequested))
        {
            log.LogWarning("n8n is unreachable; running {Type} natively", run.Type);
        }
        return false;
    }
}
