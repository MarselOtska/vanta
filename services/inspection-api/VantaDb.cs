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

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.Entity<User>().HasOne<Organization>().WithMany().HasForeignKey(x => x.OrganizationId);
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
        b.Entity<OutboxMessage>().HasIndex(x => x.CreatedAt).HasFilter("\"ProcessedAt\" IS NULL");
    }
}

public static class Seed
{
    public static readonly Guid DemoOrg = Guid.Parse("0197a000-0000-7000-8000-000000000001");
    public static readonly Guid OtherOrg = Guid.Parse("0197a000-0000-7000-8000-000000000002");

    public static async Task RunAsync(VantaDb db)
    {
        if (await db.Organizations.AnyAsync()) return;
        db.AddRange(new Organization { Id = DemoOrg, Name = "VANTA Demo Works" },
                    new Organization { Id = OtherOrg, Name = "Second Demo Tenant" });
        foreach (var (org, name, role) in new[]
        {
            (DemoOrg, "Demo Technician", Roles.Technician), (DemoOrg, "Demo Supervisor", Roles.Supervisor),
            (DemoOrg, "Demo Quality Engineer", Roles.QualityEngineer), (OtherOrg, "Other Supervisor", Roles.Supervisor),
        })
            db.Add(new User { Id = Guid.CreateVersion7(), OrganizationId = org, Name = name, Role = role });
        db.AddRange(
            new Asset { Id = Guid.CreateVersion7(), OrganizationId = DemoOrg, Tag = "MOTOR-AX-042",
                Name = "Axial drive motor, flange nuts", Location = "Mannheim / Demo Plant", Category = "metal_nut" },
            new Asset { Id = Guid.CreateVersion7(), OrganizationId = OtherOrg, Tag = "PUMP-B-007",
                Name = "Coolant pump, housing nuts", Location = "Second Plant", Category = "metal_nut" });
        await db.SaveChangesAsync();
    }
}
