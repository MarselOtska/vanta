using System.Security.Claims;
using Microsoft.EntityFrameworkCore;

namespace Vanta.Api;

/// <summary>The caller's organisation. Null outside a request, where workers opt out of the filter explicitly.</summary>
public class Tenant(IHttpContextAccessor accessor)
{
    public Guid? OrganizationId =>
        Guid.TryParse(accessor.HttpContext?.User.FindFirstValue("org"), out var id) ? id : null;
}

public class VantaDb(DbContextOptions<VantaDb> options, Tenant tenant) : DbContext(options)
{
    Guid? OrgId => tenant.OrganizationId;

    public DbSet<Organization> Organizations => Set<Organization>();
    public DbSet<User> Users => Set<User>();
    public DbSet<Asset> Assets => Set<Asset>();
    public DbSet<Inspection> Inspections => Set<Inspection>();
    public DbSet<InspectionEvent> Events => Set<InspectionEvent>();
    public DbSet<WorkOrder> WorkOrders => Set<WorkOrder>();
    public DbSet<OutboxMessage> Outbox => Set<OutboxMessage>();
    public DbSet<Notification> Notifications => Set<Notification>();
    public DbSet<Report> Reports => Set<Report>();
    public DbSet<AuditEvent> Audit => Set<AuditEvent>();
    public DbSet<TelemetryReading> Telemetry => Set<TelemetryReading>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.Entity<Organization>().HasIndex(x => x.Slug).IsUnique();
        // Users have no query filter: sign-in has no tenant yet. Every other use filters by organisation explicitly.
        b.Entity<User>(e =>
        {
            e.HasOne<Organization>().WithMany().HasForeignKey(x => x.OrganizationId);
            e.HasIndex(x => x.Email).IsUnique();
            e.Property(x => x.Active).HasDefaultValue(true).HasSentinel(true);
        });
        b.Entity<Asset>(e =>
        {
            e.HasOne<Organization>().WithMany().HasForeignKey(x => x.OrganizationId);
            e.HasIndex(x => new { x.OrganizationId, x.Tag }).IsUnique();
            e.HasQueryFilter(x => x.OrganizationId == OrgId);
        });
        b.Entity<Inspection>(e =>
        {
            e.HasOne<Organization>().WithMany().HasForeignKey(x => x.OrganizationId);
            e.HasOne<User>().WithMany().HasForeignKey(x => x.CreatedById);
            e.Property(x => x.Number).UseIdentityAlwaysColumn();
            e.Property(x => x.State).HasConversion<string>().HasMaxLength(32);
            e.Property(x => x.Version).IsRowVersion();
            e.OwnsMany(x => x.Regions, r => r.ToJson());
            e.OwnsOne(x => x.Edge, r => r.ToJson());
            e.HasIndex(x => new { x.OrganizationId, x.IdempotencyKey }).IsUnique();
            e.HasIndex(x => new { x.OrganizationId, x.ReceivedAt });
            e.HasIndex(x => x.State);
            e.HasMany(x => x.Events).WithOne().HasForeignKey(x => x.InspectionId);
            e.HasOne(x => x.WorkOrder).WithOne().HasForeignKey<WorkOrder>(x => x.InspectionId);
            e.HasQueryFilter(x => x.OrganizationId == OrgId);
        });
        b.Entity<InspectionEvent>(e =>
        {
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.From).HasConversion<string>();
            e.Property(x => x.To).HasConversion<string>();
            e.HasQueryFilter(x => x.OrganizationId == OrgId);
        });
        // One work order per inspection is enforced by the unique index behind the one-to-one key.
        b.Entity<WorkOrder>().HasQueryFilter(x => x.OrganizationId == OrgId);
        b.Entity<WorkOrder>().Property(x => x.Id).ValueGeneratedNever();
        b.Entity<OutboxMessage>(e =>
        {
            e.HasIndex(x => x.CreatedAt).HasFilter("\"ProcessedAt\" IS NULL");
            e.HasIndex(x => new { x.OrganizationId, x.Key }).IsUnique();
            e.OwnsMany(x => x.Steps, s => s.ToJson());
            e.Property(x => x.Version).IsRowVersion();
        });
        b.Entity<Notification>(e =>
        {
            e.HasIndex(x => new { x.OrganizationId, x.CreatedAt });
            e.HasQueryFilter(x => x.OrganizationId == OrgId);
        });
        b.Entity<Report>(e =>
        {
            e.Property(x => x.Content).HasColumnType("jsonb");
            e.HasIndex(x => new { x.OrganizationId, x.Kind, x.Day }).IsUnique();
            e.HasQueryFilter(x => x.OrganizationId == OrgId);
        });
        b.Entity<AuditEvent>(e =>
        {
            e.HasIndex(x => new { x.OrganizationId, x.At });
            e.HasQueryFilter(x => x.OrganizationId == OrgId);
        });
        b.Entity<TelemetryReading>(e =>
        {
            e.HasOne<Asset>().WithMany().HasForeignKey(x => x.AssetId);
            e.HasIndex(x => new { x.AssetId, x.At }).IsUnique();
            e.HasIndex(x => x.At);
            e.HasQueryFilter(x => x.OrganizationId == OrgId);
        });
    }
}

public static class Seed
{
    public static readonly Guid DemoOrg = Guid.Parse("0197a000-0000-7000-8000-000000000001");
    public static readonly Guid OtherOrg = Guid.Parse("0197a000-0000-7000-8000-000000000002");

    /// <summary>Adds whatever demo data is missing, so an existing demo database gains new roles on upgrade.</summary>
    public static async Task RunAsync(VantaDb db)
    {
        foreach (var (id, name, slug) in new[] { (DemoOrg, "VANTA Demo Works", "demo"), (OtherOrg, "Second Demo Tenant", "second") })
        {
            var org = await db.Organizations.FindAsync(id);
            if (org is null) db.Add(org = new Organization { Id = id, Name = name });
            org.Slug ??= slug;
        }
        foreach (var (org, name, role) in new[]
        {
            (DemoOrg, "Demo Technician", Roles.Technician), (DemoOrg, "Demo Supervisor", Roles.Supervisor),
            (DemoOrg, "Demo Quality Engineer", Roles.QualityEngineer), (DemoOrg, "Demo Plant Manager", Roles.PlantManager),
            (DemoOrg, "Demo Administrator", Roles.Administrator), (OtherOrg, "Other Supervisor", Roles.Supervisor),
            (OtherOrg, "Other Administrator", Roles.Administrator),
        })
            if (!await db.Users.AnyAsync(x => x.OrganizationId == org && x.Name == name && x.Email == null))
                db.Add(new User { Id = Guid.CreateVersion7(), OrganizationId = org, Name = name, Role = role });
        foreach (var (org, tag, name, location) in new[]
        {
            (DemoOrg, "MOTOR-AX-042", "Axial drive motor, flange nuts", "Mannheim / Demo Plant"),
            (OtherOrg, "PUMP-B-007", "Coolant pump, housing nuts", "Second Plant"),
        })
            if (!await db.Assets.IgnoreQueryFilters().AnyAsync(x => x.OrganizationId == org && x.Tag == tag))
                db.Add(new Asset { Id = Guid.CreateVersion7(), OrganizationId = org, Tag = tag, Name = name, Location = location, Category = "metal_nut" });
        await db.SaveChangesAsync();
    }
}
