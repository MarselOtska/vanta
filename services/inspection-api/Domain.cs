namespace Vanta.Api;

public enum InspectionState
{
    Draft, Captured, Processing, NeedsRetake, ReviewRequired, Reviewed, Approved, Rejected, WorkOrderCreated, Failed
}

public static class Roles
{
    public const string Technician = "Technician", Supervisor = "Supervisor", QualityEngineer = "QualityEngineer";
    public const string Reviewers = $"{Supervisor},{QualityEngineer}";
}

public class DomainException(string message) : Exception(message);

public class Organization
{
    public Guid Id { get; init; }
    public required string Name { get; init; }
}

public class User
{
    public Guid Id { get; init; }
    public Guid OrganizationId { get; init; }
    public required string Name { get; init; }
    public required string Role { get; init; }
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

public class OutboxMessage
{
    public Guid Id { get; init; }
    public Guid OrganizationId { get; init; }
    public required string Type { get; init; }
    public Guid InspectionId { get; init; }
    public DateTimeOffset CreatedAt { get; init; }
    public DateTimeOffset? ProcessedAt { get; set; }
    public int Attempts { get; set; }
    public string? LastError { get; set; }
}
