namespace Vanta.Api;

public enum InspectionState
{
    Draft, Captured, Processing, NeedsRetake, ReviewRequired, Reviewed, Approved, Rejected, WorkOrderCreated, Failed
}

public static class Roles
{
    public const string Technician = "Technician", Supervisor = "Supervisor", QualityEngineer = "QualityEngineer",
        PlantManager = "PlantManager", Administrator = "Administrator";
    public static readonly string[] All = [Technician, Supervisor, QualityEngineer, PlantManager, Administrator];
    public static readonly string[] Reviewers = [Supervisor, QualityEngineer];
    /// <summary>Plant managers read and report, administrators manage accounts and data. Neither captures nor reviews.</summary>
    public static readonly string[] Capturers = [Technician, Supervisor, QualityEngineer];
}

public class DomainException(string message) : Exception(message);

public class Organization
{
    public Guid Id { get; init; }
    public required string Name { get; init; }
    /// <summary>The organisation segment of its MQTT topics.</summary>
    public string? Slug { get; set; }
    /// <summary>Null keeps images until someone deletes them.</summary>
    public int? ImageRetentionDays { get; set; }
}

public class User
{
    public Guid Id { get; init; }
    public Guid OrganizationId { get; init; }
    public required string Name { get; init; }
    public required string Role { get; set; }
    /// <summary>Lower case. Null for the demo accounts, which cannot sign in with a password.</summary>
    public string? Email { get; init; }
    public string? PasswordHash { get; set; }
    public bool MustChangePassword { get; set; }
    public bool Active { get; set; } = true;
    public int FailedLogins { get; set; }
    public DateTimeOffset? LockedUntil { get; set; }
    /// <summary>Carried in every token. Raising it signs the user out everywhere.</summary>
    public int TokenVersion { get; set; }
}

public class Asset
{
    public Guid Id { get; init; }
    public Guid OrganizationId { get; init; }
    public required string Tag { get; init; }
    public required string Name { get; init; }
    public required string Location { get; init; }
    public required string Category { get; init; }
}

/// <summary>Motor parts a person can link an inspection to. The link is manual; nothing here claims a measured position.</summary>
public static class Components
{
    public static readonly string[] All = ["housing", "rotor", "stator", "bearings", "fan", "shaft", "terminal-box"];
}

/// <summary>What the phone concluded offline. Kept beside the server result, never in place of it.</summary>
public record EdgeResult(string ModelVersion, double? Score, string Decision, double? InferenceMs);

public record Region(double X, double Y, double Width, double Height, double Peak);

public class Inspection
{
    static readonly Dictionary<InspectionState, InspectionState[]> Allowed = new()
    {
        [InspectionState.Draft] = [InspectionState.Captured],
        [InspectionState.Captured] = [InspectionState.Processing],
        [InspectionState.Processing] = [InspectionState.ReviewRequired, InspectionState.NeedsRetake, InspectionState.Failed],
        [InspectionState.Failed] = [InspectionState.Captured],
        [InspectionState.ReviewRequired] = [InspectionState.Reviewed, InspectionState.Approved, InspectionState.Rejected],
        [InspectionState.Approved] = [InspectionState.WorkOrderCreated],
    };

    public Guid Id { get; init; }
    public Guid OrganizationId { get; init; }
    public int Number { get; init; }
    public Guid AssetId { get; init; }
    public Asset? Asset { get; init; }
    public Guid CreatedById { get; init; }
    public required string IdempotencyKey { get; init; }
    public required string ImageSha256 { get; init; }
    /// <summary>live, recorded or synthetic: shown wherever the inspection is, so replayed data never passes as live.</summary>
    public required string Source { get; init; }
    public DateTimeOffset CapturedAt { get; init; }
    public DateTimeOffset ReceivedAt { get; init; }
    public InspectionState State { get; private set; } = InspectionState.Draft;
    public DateTimeOffset StateChangedAt { get; private set; }
    public string? ModelVersion { get; set; }
    public double? AnomalyScore { get; set; }
    public double? Threshold { get; set; }
    public string? Decision { get; set; }
    public string? ImageQuality { get; set; }
    public double? InferenceMs { get; set; }
    public List<Region> Regions { get; set; } = [];
    public string? FailureReason { get; set; }
    public string? Component { get; set; }
    public EdgeResult? Edge { get; init; }
    public Guid? ReviewedById { get; set; }
    public DateTimeOffset? ImagesDeletedAt { get; set; }
    public uint Version { get; init; }
    public List<InspectionEvent> Events { get; } = [];
    public WorkOrder? WorkOrder { get; set; }

    public void MoveTo(InspectionState next, string actor, string? note = null)
    {
        if (!Allowed.TryGetValue(State, out var targets) || !targets.Contains(next))
            throw new DomainException($"An inspection cannot go from {State} to {next}.");
        Events.Add(new InspectionEvent
        {
            Id = Guid.CreateVersion7(), OrganizationId = OrganizationId, InspectionId = Id,
            From = State, To = next, Actor = actor, Note = note, At = DateTimeOffset.UtcNow,
        });
        State = next;
        StateChangedAt = DateTimeOffset.UtcNow;
    }
}

public class InspectionEvent
{
    public Guid Id { get; init; }
    public Guid OrganizationId { get; init; }
    public Guid InspectionId { get; init; }
    public InspectionState From { get; init; }
    public InspectionState To { get; init; }
    public required string Actor { get; init; }
    public string? Note { get; init; }
    public DateTimeOffset At { get; init; }
}

public class WorkOrder
{
    public Guid Id { get; init; }
    public Guid OrganizationId { get; init; }
    public Guid InspectionId { get; init; }
    public required string Number { get; init; }
    public required string Title { get; init; }
    public DateTimeOffset CreatedAt { get; init; }
}

/// <summary>One workflow run: queued in the same transaction as its cause, then executed step by step by n8n or by the API.</summary>
public class OutboxMessage
{
    public Guid Id { get; init; }
    public Guid OrganizationId { get; init; }
    public required string Type { get; init; }
    /// <summary>Unique per organisation, so the same cause cannot start a workflow twice.</summary>
    public required string Key { get; init; }
    public Guid? InspectionId { get; init; }
    public DateTimeOffset CreatedAt { get; init; }
    public DateTimeOffset? DispatchedAt { get; set; }
    public DateTimeOffset? NextAttemptAt { get; set; }
    public DateTimeOffset? ProcessedAt { get; set; }
    public DateTimeOffset? FailedAt { get; set; }
    public string? Engine { get; set; }
    public string? ExternalId { get; set; }
    public int Attempts { get; set; }
    public string? LastError { get; set; }
    public List<StepResult> Steps { get; set; } = [];
    public uint Version { get; init; }
}

public record StepResult(string Name, string Engine, DateTimeOffset At, string Result);

public class Notification
{
    public Guid Id { get; init; }
    public Guid OrganizationId { get; init; }
    public required string[] Roles { get; init; }
    public required string Title { get; init; }
    public required string Body { get; init; }
    public Guid? InspectionId { get; init; }
    public DateTimeOffset CreatedAt { get; init; }
    public DateTimeOffset? ReadAt { get; set; }
}

public class Report
{
    public Guid Id { get; init; }
    public Guid OrganizationId { get; init; }
    public required string Kind { get; init; }
    public DateOnly Day { get; init; }
    public DateTimeOffset GeneratedAt { get; set; }
    public required string Content { get; set; }
}

/// <summary>Append-only: a database trigger refuses updates and deletes.</summary>
public class AuditEvent
{
    public Guid Id { get; init; }
    public Guid OrganizationId { get; init; }
    public required string Actor { get; init; }
    public required string Action { get; init; }
    public required string Subject { get; init; }
    public string? Detail { get; init; }
    public DateTimeOffset At { get; init; }
}

public class TelemetryReading
{
    public long Id { get; init; }
    public Guid OrganizationId { get; init; }
    public Guid AssetId { get; init; }
    /// <summary>When the device measured. Charts order by this, so late messages land in their place.</summary>
    public DateTimeOffset At { get; init; }
    public DateTimeOffset ReceivedAt { get; init; }
    public long Sequence { get; init; }
    public double Temperature { get; init; }
    public double Vibration { get; init; }
    public double Rpm { get; init; }
    public double PowerKw { get; init; }
    public double OperatingHours { get; init; }
    public required string Scenario { get; init; }
}
