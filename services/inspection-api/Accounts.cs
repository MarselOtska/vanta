using System.Security.Claims;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using Npgsql;

namespace Vanta.Api;

public record Login(string Email, string Password, string? NewPassword);
public record NewUser(string Email, string Name, string Role);
public record UserChange(string? Role, bool? Active);
public record Settings(int? ImageRetentionDays);

public static class Accounts
{
    const int MaxFailures = 5, MinPassword = 12;
    static readonly TimeSpan Lockout = TimeSpan.FromMinutes(15);
    static readonly PasswordHasher<User> Hasher = new();
    // Checked when the address is unknown, so both cases take the same time.
    static readonly string Decoy = Hasher.HashPassword(null!, "decoy");

    public static Guid Org(this ClaimsPrincipal user) => Guid.Parse(user.FindFirstValue("org")!);
    public static Guid Id(this ClaimsPrincipal user) => Guid.Parse(user.FindFirstValue("sub")!);
    public static string Name(this ClaimsPrincipal user) => user.FindFirstValue("name")!;

    public static AuditEvent Audit(this ClaimsPrincipal user, string action, string subject, string? detail = null) => new()
    {
        Id = Guid.CreateVersion7(), OrganizationId = user.Org(), Actor = user.Name(), Action = action, Subject = subject,
        Detail = detail, At = DateTimeOffset.UtcNow,
    };

    static AuditEvent Audit(User user, string action) => new()
    {
        Id = Guid.CreateVersion7(), OrganizationId = user.OrganizationId, Actor = user.Name, Action = action,
        Subject = user.Email!, At = DateTimeOffset.UtcNow,
    };

    static string Temporary(User user)
    {
        var password = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(12));
        user.PasswordHash = Hasher.HashPassword(user, password);
        user.MustChangePassword = true;
        user.FailedLogins = 0;
        user.LockedUntil = null;
        user.TokenVersion++;
        return password;
    }

    static object View(User x) => new { x.Id, x.Name, x.Email, x.Role, x.Active, x.MustChangePassword, Demo = x.Email is null, x.LockedUntil };

    /// <summary>Creates the first administrator of a deployment that has no demo data.</summary>
    public static async Task BootstrapAsync(VantaDb db, IConfiguration config)
    {
        if (config["Bootstrap:AdminEmail"] is not { Length: > 0 } email || await db.Users.AnyAsync(x => x.Email != null)) return;
        var password = config["Bootstrap:AdminPassword"];
        if (password is not { Length: >= MinPassword }) throw new InvalidOperationException($"Bootstrap:AdminPassword needs at least {MinPassword} characters");
        var org = new Organization { Id = Guid.CreateVersion7(), Name = config["Bootstrap:Organization"] ?? "VANTA", Slug = config["Bootstrap:Slug"] ?? "plant" };
        var admin = new User { Id = Guid.CreateVersion7(), OrganizationId = org.Id, Name = "Administrator", Role = Roles.Administrator,
            Email = email.Trim().ToLowerInvariant(), MustChangePassword = true };
        admin.PasswordHash = Hasher.HashPassword(admin, password);
        db.AddRange(org, admin);
        await db.SaveChangesAsync();
    }

    public static void MapAccounts(this WebApplication app, RouteGroupBuilder api, SecurityKey key, bool demo)
    {
        app.MapGet("/api/auth/options", () => new { Demo = demo });

        app.MapPost("/api/auth/login", async (Login body, VantaDb db) =>
        {
            var email = (body.Email ?? "").Trim().ToLowerInvariant();
            var user = email.Length == 0 ? null : await db.Users.FirstOrDefaultAsync(x => x.Email == email);
            var ok = Hasher.VerifyHashedPassword(user!, user?.PasswordHash ?? Decoy, body.Password ?? "") != PasswordVerificationResult.Failed;
            var refused = Results.Problem("The email or password is wrong, or the account is locked.", statusCode: 401);
            if (user is null || !user.Active || user.LockedUntil > DateTimeOffset.UtcNow) return refused;
            if (!ok)
            {
                // Counted in the database, so parallel guesses cannot share one attempt.
                await db.Users.Where(x => x.Id == user.Id).ExecuteUpdateAsync(s => s.SetProperty(x => x.FailedLogins, x => x.FailedLogins + 1));
                var until = DateTimeOffset.UtcNow + Lockout;
                if (await db.Users.Where(x => x.Id == user.Id && x.FailedLogins >= MaxFailures)
                    .ExecuteUpdateAsync(s => s.SetProperty(x => x.LockedUntil, until).SetProperty(x => x.FailedLogins, 0)) > 0)
                {
                    db.Add(Audit(user, "account.locked"));
                    await db.SaveChangesAsync();
                }
                return refused;
            }
            if (user.MustChangePassword)
            {
                if (body.NewPassword is null) return Results.Json(new { PasswordChangeRequired = true }, statusCode: 403);
                if (body.NewPassword.Length < MinPassword || body.NewPassword == body.Password)
                    return Results.Problem($"Choose a different password of at least {MinPassword} characters.", statusCode: 400);
                user.PasswordHash = Hasher.HashPassword(user, body.NewPassword);
                user.MustChangePassword = false;
                user.TokenVersion++;
                db.Add(Audit(user, "password.changed"));
            }
            user.FailedLogins = 0;
            user.LockedUntil = null;
            db.Add(Audit(user, "signed.in"));
            await db.SaveChangesAsync();
            return Results.Ok(new { user.Name, user.Role, Token = Tokens.Issue(user, key) });
        }).RequireRateLimiting("login");

        if (demo)
            // Passwordless on purpose and only mapped when Demo:Enabled is set.
            app.MapPost("/api/auth/demo", async (DemoLogin body, VantaDb db) =>
            {
                var user = await db.Users.FirstOrDefaultAsync(x => x.OrganizationId == Seed.DemoOrg && x.Role == body.Role && x.Email == null && x.Active);
                return user is null ? Results.NotFound() : Results.Ok(new { user.Name, user.Role, Token = Tokens.Issue(user, key) });
            });

        var admin = api.MapGroup("").RequireAuthorization(p => p.RequireRole(Roles.Administrator));

        admin.MapGet("/users", async (ClaimsPrincipal me, VantaDb db) =>
        {
            var org = me.Org();
            return (await db.Users.Where(x => x.OrganizationId == org).OrderBy(x => x.Name).AsNoTracking().ToListAsync()).Select(View);
        });

        admin.MapPost("/users", async (NewUser body, ClaimsPrincipal me, VantaDb db) =>
        {
            var email = (body.Email ?? "").Trim().ToLowerInvariant();
            if (email.Length > 200 || !System.Net.Mail.MailAddress.TryCreate(email, out var parsed) || parsed.Address != email)
                return Results.Problem("Enter a valid email address.", statusCode: 400);
            if (body.Name?.Trim() is not { Length: > 0 and <= 100 } name) return Results.Problem("Enter a name of up to 100 characters.", statusCode: 400);
            if (!Roles.All.Contains(body.Role)) return Results.Problem("Unknown role.", statusCode: 400);
            var user = new User { Id = Guid.CreateVersion7(), OrganizationId = me.Org(), Name = name, Role = body.Role, Email = email };
            var password = Temporary(user);
            db.AddRange(user, me.Audit("user.created", email, body.Role));
            try { await db.SaveChangesAsync(); }
            catch (DbUpdateException e) when (e.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
            { return Results.Problem("That email address is already in use.", statusCode: 409); }
            return Results.Created($"/api/users/{user.Id}", new { User = View(user), TemporaryPassword = password });
        });

        admin.MapPatch("/users/{id:guid}", async (Guid id, UserChange body, ClaimsPrincipal me, VantaDb db) =>
        {
            var org = me.Org();
            if (await db.Users.FirstOrDefaultAsync(x => x.Id == id && x.OrganizationId == org) is not { } user) return Results.NotFound();
            // Someone else must do this, so an organisation cannot lose its last administrator.
            if (id == me.Id()) return Results.Problem("You cannot change your own role or access.", statusCode: 409);
            if (body.Role is not null && !Roles.All.Contains(body.Role)) return Results.Problem("Unknown role.", statusCode: 400);
            user.Role = body.Role ?? user.Role;
            user.Active = body.Active ?? user.Active;
            user.TokenVersion++;
            db.Add(me.Audit("user.changed", user.Email ?? user.Name, $"{user.Role}, {(user.Active ? "active" : "deactivated")}"));
            await db.SaveChangesAsync();
            return Results.Ok(View(user));
        });

        admin.MapPost("/users/{id:guid}/reset-password", async (Guid id, ClaimsPrincipal me, VantaDb db) =>
        {
            var org = me.Org();
            if (await db.Users.FirstOrDefaultAsync(x => x.Id == id && x.OrganizationId == org) is not { } user) return Results.NotFound();
            if (user.Email is null) return Results.Problem("Demo accounts have no password.", statusCode: 409);
            var password = Temporary(user);
            db.Add(me.Audit("password.reset", user.Email));
            await db.SaveChangesAsync();
            return Results.Ok(new { User = View(user), TemporaryPassword = password });
        });

        admin.MapGet("/settings", async (ClaimsPrincipal me, VantaDb db) =>
        {
            var org = me.Org();
            return await db.Organizations.Where(x => x.Id == org).Select(x => new { x.Name, x.Slug, x.ImageRetentionDays }).SingleAsync();
        });

        admin.MapPut("/settings", async (Settings body, ClaimsPrincipal me, VantaDb db) =>
        {
            if (body.ImageRetentionDays is < 1 or > 3650) return Results.Problem("Retention must be 1 to 3650 days, or empty to keep images.", statusCode: 400);
            var org = await db.Organizations.SingleAsync(x => x.Id == me.Org());
            org.ImageRetentionDays = body.ImageRetentionDays;
            db.Add(me.Audit("retention.changed", org.Name, body.ImageRetentionDays is { } d ? $"{d} days" : "keep"));
            await db.SaveChangesAsync();
            return Results.Ok(new { org.Name, org.Slug, org.ImageRetentionDays });
        });

        admin.MapGet("/audit", async (VantaDb db) => await db.Audit.OrderByDescending(x => x.At).Take(200)
            .Select(x => new { x.Id, x.At, x.Actor, x.Action, x.Subject, x.Detail }).ToListAsync());
    }
}
