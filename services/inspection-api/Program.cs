using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Serialization;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using Npgsql;
using Vanta.Api;

var builder = WebApplication.CreateBuilder(args);
var config = builder.Configuration;
string Required(string name) => config[name] is { Length: > 0 } v ? v : throw new InvalidOperationException($"{name} is required");

var signingKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(Required("Auth:SigningKey")));
var demo = config.GetValue<bool>("Demo:Enabled");

builder.Logging.AddJsonConsole(o => o.IncludeScopes = true);
builder.WebHost.ConfigureKestrel(o => o.Limits.MaxRequestBodySize = ImageSanitizer.MaxBytes + 64 * 1024);
builder.Services.AddHttpContextAccessor();
builder.Services.AddSingleton<Tenant>();
builder.Services.AddSingleton<MediaStore>();
builder.Services.AddSingleton<Live>();
builder.Services.AddDbContext<VantaDb>(o => o.UseNpgsql(Required("ConnectionStrings:Vanta")));
builder.Services.AddHttpClient<IVision, VisionClient>(http =>
{
    http.BaseAddress = new Uri(Required("Vision:Url"));
    http.DefaultRequestHeaders.Add("X-Vanta-Key", Required("Vision:Key"));
    http.Timeout = TimeSpan.FromSeconds(60);
});
if (config.GetValue("Workers:Enabled", true))
{
    builder.Services.AddHostedService<InspectionWorker>();
    builder.Services.AddHostedService<OutboxWorker>();
}
builder.Services.AddSignalR();
builder.Services.AddOpenApi();
builder.Services.AddProblemDetails();
builder.Services.AddHealthChecks();
builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.Converters.Add(new JsonStringEnumConverter()));
builder.Services.AddAuthorization();
builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer(o =>
{
    o.MapInboundClaims = false;
    o.TokenValidationParameters = new()
    {
        ValidIssuer = "vanta", ValidAudience = "vanta", IssuerSigningKey = signingKey,
        NameClaimType = "name", RoleClaimType = "role", ClockSkew = TimeSpan.FromSeconds(30),
    };
    // Browsers cannot set headers on a WebSocket, so the hub, and only the hub, accepts a query token.
    o.Events = new() { OnMessageReceived = c =>
    {
        if (c.Request.Path.StartsWithSegments("/hubs")) c.Token = c.Request.Query["access_token"];
        return Task.CompletedTask;
    } };
});
builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    o.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(c => RateLimitPartition.GetFixedWindowLimiter(
        c.User.FindFirstValue("sub") ?? c.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new() { PermitLimit = 600, Window = TimeSpan.FromMinutes(1) }));
});

var app = builder.Build();

app.UseExceptionHandler(e => e.Run(async context =>
{
    var (status, detail) = context.Features.Get<IExceptionHandlerFeature>()?.Error switch
    {
        DomainException d => (409, d.Message),
        DbUpdateConcurrencyException => (409, "Someone else changed this inspection. Reload it and try again."),
        BadHttpRequestException b => (b.StatusCode, "The request is invalid."),
        _ => (500, "Unexpected error."),
    };
    await Results.Problem(detail, statusCode: status).ExecuteAsync(context);
}));
app.Use(async (context, next) =>
{
    var id = context.Request.Headers["X-Correlation-Id"].FirstOrDefault();
    if (!Guid.TryParse(id, out _)) id = Guid.CreateVersion7().ToString();
    context.Response.Headers["X-Correlation-Id"] = id;
    using (app.Logger.BeginScope(new Dictionary<string, object> { ["CorrelationId"] = id! })) await next();
});
app.UseAuthentication();
app.UseRateLimiter();
app.UseAuthorization();

app.MapOpenApi();
app.MapHealthChecks("/health");
app.MapHub<LiveHub>("/hubs/live");

if (demo)
    // Passwordless on purpose and only mapped when Demo:Enabled is set: there is no real identity provider yet.
    app.MapPost("/api/auth/demo", async (DemoLogin body, VantaDb db) =>
    {
        var user = await db.Users.FirstOrDefaultAsync(x => x.OrganizationId == Seed.DemoOrg && x.Role == body.Role);
        return user is null ? Results.NotFound() : Results.Ok(new { user.Name, user.Role, Token = Tokens.Issue(user, signingKey) });
    });

app.MapGet("/media/{id:guid}/{kind}", (Guid id, string kind, long expires, string signature, MediaStore media, HttpContext http) =>
{
    if (kind is not ("original" or "heatmap") || !media.Verify(id, kind, expires, signature)) return Results.NotFound();
    if (!media.Exists(id, kind)) return Results.NotFound();
    http.Response.Headers.CacheControl = "private, max-age=300";
    http.Response.Headers.XContentTypeOptions = "nosniff";
    return Results.Stream(async s => await s.WriteAsync(await media.ReadAsync(id, kind, http.RequestAborted)), "image/png");
});

var api = app.MapGroup("/api").RequireAuthorization();

api.MapGet("/assets", async (VantaDb db) => await db.Assets.OrderBy(x => x.Tag)
    .Select(x => new { x.Id, x.Tag, x.Name, x.Location, x.Category }).ToListAsync());

api.MapGet("/overview", async (VantaDb db) =>
{
    var states = await db.Inspections.GroupBy(x => x.State).Select(g => new { g.Key, Count = g.Count() }).ToListAsync();
    var recent = db.Inspections.Where(x => x.InferenceMs != null).OrderByDescending(x => x.ReceivedAt).Take(200);
    return new
    {
        Total = states.Sum(x => x.Count),
        States = states.ToDictionary(x => x.Key.ToString(), x => x.Count),
        Flagged = await db.Inspections.CountAsync(x => x.Decision == "review_required"),
        WorkOrders = await db.WorkOrders.CountAsync(),
        MeanInferenceMs = await recent.AverageAsync(x => x.InferenceMs),
    };
});

api.MapGet("/inspections", async (VantaDb db, MediaStore media, InspectionState? state, int page = 1, int pageSize = 25) =>
{
    page = Math.Max(page, 1);
    pageSize = Math.Clamp(pageSize, 1, 100);
    var query = db.Inspections.Include(x => x.Asset).Where(x => state == null || x.State == state);
    var items = await query.OrderByDescending(x => x.ReceivedAt).Skip((page - 1) * pageSize).Take(pageSize).AsNoTracking().ToListAsync();
    return new { Total = await query.CountAsync(), Page = page, PageSize = pageSize, Items = items.Select(x => Views.Summary(x, media)) };
});

api.MapGet("/inspections/{id:guid}", async (Guid id, VantaDb db, MediaStore media) =>
    await Views.Load(db, id) is { } x ? Results.Ok(Views.Detail(x, media)) : Results.NotFound());

api.MapPost("/inspections", async (HttpRequest request, ClaimsPrincipal user, VantaDb db, MediaStore media, Live live, CancellationToken ct) =>
{
    var key = request.Headers["Idempotency-Key"].FirstOrDefault();
    if (key is not { Length: >= 8 and <= 100 }) return Results.Problem("Send an Idempotency-Key header of 8 to 100 characters.", statusCode: 400);
    if (!request.HasFormContentType) return Results.Problem("Send multipart form data.", statusCode: 400);
    var form = await request.ReadFormAsync(ct);
    if (form.Files["image"] is not { Length: > 0 and <= ImageSanitizer.MaxBytes } file) return Results.Problem("Attach an image of up to 12 MB.", statusCode: 400);
    if (!Guid.TryParse(form["assetId"], out var assetId)) return Results.Problem("assetId is required.", statusCode: 400);
    if (!DateTimeOffset.TryParse(form["capturedAt"], out var capturedAt) || capturedAt > DateTimeOffset.UtcNow.AddMinutes(5))
        return Results.Problem("capturedAt must be a past ISO 8601 time.", statusCode: 400);
    if (form["source"].ToString() is not ("live" or "recorded" or "synthetic")) return Results.Problem("source must be live, recorded or synthetic.", statusCode: 400);
    if (!await db.Assets.AnyAsync(x => x.Id == assetId, ct)) return Results.Problem("Unknown asset.", statusCode: 404);

    using var buffer = new MemoryStream();
    await file.CopyToAsync(buffer, ct);
    var hash = Convert.ToHexStringLower(SHA256.HashData(buffer.ToArray()));

    async Task<IResult?> Replay()
    {
        var known = await db.Inspections.Include(x => x.Asset).AsNoTracking().FirstOrDefaultAsync(x => x.IdempotencyKey == key, ct);
        if (known is null) return null;
        return known.ImageSha256 == hash && known.AssetId == assetId
            ? Results.Ok(Views.Summary(known, media))
            : Results.Problem("This Idempotency-Key was already used for a different capture.", statusCode: 422);
    }
    if (await Replay() is { } replay) return replay;

    byte[] clean;
    try { clean = ImageSanitizer.Clean(buffer.ToArray()); }
    catch (DomainException e) { return Results.Problem(e.Message, statusCode: 400); }

    var item = new Inspection
    {
        Id = Guid.CreateVersion7(), OrganizationId = Guid.Parse(user.FindFirstValue("org")!), AssetId = assetId,
        CreatedById = Guid.Parse(user.FindFirstValue("sub")!), IdempotencyKey = key, ImageSha256 = hash,
        Source = form["source"].ToString(), CapturedAt = capturedAt.ToUniversalTime(), ReceivedAt = DateTimeOffset.UtcNow,
    };
    item.MoveTo(InspectionState.Captured, user.FindFirstValue("name")!);
    await media.SaveAsync(item.Id, "original", clean, ct);
    db.Add(item);
    try { await db.SaveChangesAsync(ct); }
    catch (DbUpdateException e) when (e.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
    {
        media.Delete(item.Id);
        db.ChangeTracker.Clear();
        return await Replay() ?? Results.Problem("Conflicting upload.", statusCode: 409);
    }
    await live.Changed(item);
    var saved = await Views.Load(db, item.Id);
    return Results.Accepted($"/api/inspections/{item.Id}", Views.Summary(saved!, media));
});

api.MapPost("/inspections/{id:guid}/retry", async (Guid id, ClaimsPrincipal user, VantaDb db, MediaStore media, Live live) =>
{
    if (await Views.Load(db, id) is not { } x) return Results.NotFound();
    x.MoveTo(InspectionState.Captured, user.FindFirstValue("name")!, "Retried");
    x.FailureReason = null;
    await db.SaveChangesAsync();
    await live.Changed(x);
    return Results.Ok(Views.Detail(x, media));
});

api.MapPost("/inspections/{id:guid}/decision", async (Guid id, ReviewDecision body, ClaimsPrincipal user, VantaDb db, MediaStore media, Live live) =>
{
    if (body.Note?.Length > 1000) return Results.Problem("Keep the note under 1000 characters.", statusCode: 400);
    if (await Views.Load(db, id) is not { } x) return Results.NotFound();
    if (x.Version != body.Version) throw new DbUpdateConcurrencyException();
    if (x.CreatedById.ToString() == user.FindFirstValue("sub")) return Results.Problem("You cannot review your own capture.", statusCode: 403);

    // Confirming a flagged anomaly leads to a work order. Confirming an unflagged image just closes the review.
    var next = !body.Confirm ? InspectionState.Rejected
        : x.Decision == "review_required" ? InspectionState.Approved : InspectionState.Reviewed;
    x.MoveTo(next, user.FindFirstValue("name")!, string.IsNullOrWhiteSpace(body.Note) ? null : body.Note.Trim());
    if (next == InspectionState.Approved)
        db.Add(new OutboxMessage { Id = Guid.CreateVersion7(), OrganizationId = x.OrganizationId, InspectionId = x.Id,
            Type = "inspection.approved", CreatedAt = DateTimeOffset.UtcNow });
    await db.SaveChangesAsync();
    await live.Changed(x);
    return Results.Ok(Views.Detail(x, media));
}).RequireAuthorization(p => p.RequireRole(Roles.Reviewers.Split(',')));

if (config.GetValue<bool>("Database:Migrate"))
{
    await using var scope = app.Services.CreateAsyncScope();
    var db = scope.ServiceProvider.GetRequiredService<VantaDb>();
    await db.Database.MigrateAsync();
    if (demo) await Seed.RunAsync(db);
}
app.Run();

public record DemoLogin(string Role);
public record ReviewDecision(bool Confirm, uint Version, string? Note);

public static class Tokens
{
    public static string Issue(User user, SecurityKey key) => new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
    {
        Issuer = "vanta", Audience = "vanta", Expires = DateTime.UtcNow.AddHours(8),
        SigningCredentials = new(key, SecurityAlgorithms.HmacSha256),
        Subject = new([new("sub", user.Id.ToString()), new("org", user.OrganizationId.ToString()), new("name", user.Name), new("role", user.Role)]),
    });
}

static class Views
{
    public static Task<Inspection?> Load(VantaDb db, Guid id) =>
        db.Inspections.Include(x => x.Asset).Include(x => x.Events).Include(x => x.WorkOrder).FirstOrDefaultAsync(x => x.Id == id);

    public static object Summary(Inspection x, MediaStore media) => new
    {
        x.Id, Code = Code(x), x.State, x.Source, x.CapturedAt, x.ReceivedAt, x.Decision, x.AnomalyScore, x.Threshold,
        x.InferenceMs, x.ModelVersion, x.ImageQuality, Asset = x.Asset!.Tag, x.Asset.Location, x.Asset.Category,
        ImageUrl = media.SignedUrl(x.Id, "original"),
    };

    public static object Detail(Inspection x, MediaStore media) => new
    {
        x.Id, Code = Code(x), x.State, x.Source, x.CapturedAt, x.ReceivedAt, x.Decision, x.AnomalyScore, x.Threshold,
        x.InferenceMs, x.ModelVersion, x.ImageQuality, Asset = x.Asset!.Tag, x.Asset.Location, x.Asset.Category,
        ImageUrl = media.SignedUrl(x.Id, "original"),
        HeatmapUrl = media.Exists(x.Id, "heatmap") ? media.SignedUrl(x.Id, "heatmap") : null,
        x.Regions, x.FailureReason, x.Version, AssetName = x.Asset.Name,
        WorkOrder = x.WorkOrder is null ? null : new { x.WorkOrder.Number, x.WorkOrder.Title, x.WorkOrder.CreatedAt, Simulated = true },
        Events = x.Events.OrderBy(e => e.At).ThenBy(e => e.Id).Select(e => new { e.From, e.To, e.Actor, e.Note, e.At }),
    };

    static string Code(Inspection x) => $"VIS-{x.ReceivedAt.Year}-{x.Number:D4}";
}

public partial class Program;
