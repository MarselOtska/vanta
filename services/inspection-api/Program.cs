using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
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
builder.Services.AddSingleton<TelemetryIngest>();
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
    builder.Services.AddHostedService(s => ActivatorUtilities.CreateInstance<OutboxWorker>(s));
    builder.Services.AddHostedService<RetentionWorker>();
    if (config["Mqtt:Host"] is { Length: > 0 }) builder.Services.AddHostedService<MqttWorker>();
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
    o.Events = new()
    {
        OnMessageReceived = c =>
        {
            if (c.Request.Path.StartsWithSegments("/hubs")) c.Token = c.Request.Query["access_token"];
            return Task.CompletedTask;
        },
        // One lookup per request, so deactivating someone or changing their role takes effect at once.
        OnTokenValidated = async c =>
        {
            var db = c.HttpContext.RequestServices.GetRequiredService<VantaDb>();
            var id = c.Principal!.Id();
            var version = await db.Users.Where(x => x.Id == id && x.Active).Select(x => (int?)x.TokenVersion).FirstOrDefaultAsync();
            if (version is null || c.Principal!.FindFirstValue("ver") != version.ToString()) c.Fail("This session has ended.");
        },
    };
});
builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    o.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(c => RateLimitPartition.GetFixedWindowLimiter(
        c.User.FindFirstValue("sub") ?? c.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new() { PermitLimit = 600, Window = TimeSpan.FromMinutes(1) }));
    o.AddPolicy("login", c => RateLimitPartition.GetFixedWindowLimiter(c.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new() { PermitLimit = config.GetValue("Auth:LoginsPerMinute", 10), Window = TimeSpan.FromMinutes(1) }));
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

app.MapGet("/media/{id:guid}/{kind}", (Guid id, string kind, long expires, string signature, MediaStore media, HttpContext http) =>
{
    if (kind is not ("original" or "heatmap") || !media.Verify(id, kind, expires, signature)) return Results.NotFound();
    if (!media.Exists(id, kind)) return Results.NotFound();
    http.Response.Headers.CacheControl = "private, max-age=300";
    http.Response.Headers.XContentTypeOptions = "nosniff";
    return Results.Stream(async s => await s.WriteAsync(await media.ReadAsync(id, kind, http.RequestAborted)), "image/png");
});

var api = app.MapGroup("/api").RequireAuthorization();
app.MapAccounts(api, signingKey, demo);
app.MapWorkflows(api, config["Workflow:Key"] is { Length: >= 16 } key ? key : null);
api.MapTelemetry();
api.MapEdge(config);

api.MapGet("/assets", async (VantaDb db) => await db.Assets.OrderBy(x => x.Tag)
    .Select(x => new { x.Id, x.Tag, x.Name, x.Location, x.Category }).ToListAsync());

api.MapGet("/assets/{id:guid}", async (Guid id, VantaDb db) =>
{
    if (await db.Assets.AsNoTracking().FirstOrDefaultAsync(x => x.Id == id) is not { } a) return Results.NotFound();
    var history = await db.Inspections.Where(x => x.AssetId == id).OrderByDescending(x => x.CapturedAt).Take(100).Include(x => x.WorkOrder).AsNoTracking().ToListAsync();
    return Results.Ok(new
    {
        a.Id, a.Tag, a.Name, a.Location, a.Category, Components.All,
        History = history.Select(x => new { x.Id, Code = Views.Code(x), x.State, x.Decision, x.AnomalyScore, x.Threshold, x.ModelVersion, x.CapturedAt, x.Source, x.Component, WorkOrder = x.WorkOrder?.Number }),
    });
});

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

api.MapGet("/inspections", async (VantaDb db, MediaStore media, InspectionState? state, Guid? assetId, int page = 1, int pageSize = 25) =>
{
    page = Math.Max(page, 1);
    pageSize = Math.Clamp(pageSize, 1, 100);
    var query = db.Inspections.Include(x => x.Asset).Where(x => (state == null || x.State == state) && (assetId == null || x.AssetId == assetId));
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
    var component = form["component"].ToString() is { Length: > 0 } part ? part : null;
    if (component is not null && !Components.All.Contains(component)) return Results.Problem("Unknown component.", statusCode: 400);
    EdgeResult? edge = null;
    if (form["edge"].ToString() is { Length: > 0 and <= 1000 } raw)
    {
        try { edge = JsonSerializer.Deserialize<EdgeResult>(raw, JsonSerializerOptions.Web); } catch (JsonException) { }
        if (edge is not { ModelVersion.Length: > 0 and <= 100, Decision: "review_required" or "no_anomaly_flagged" or "retake_required" })
            return Results.Problem("The on-device result is invalid.", statusCode: 400);
    }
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
        Id = Guid.CreateVersion7(), OrganizationId = user.Org(), AssetId = assetId, Component = component, Edge = edge,
        CreatedById = user.Id(), IdempotencyKey = key, ImageSha256 = hash,
        Source = form["source"].ToString(), CapturedAt = capturedAt.ToUniversalTime(), ReceivedAt = DateTimeOffset.UtcNow,
    };
    item.MoveTo(InspectionState.Captured, user.Name());
    await media.SaveAsync(item.Id, "original", clean, ct);
    db.Add(item);
    await Workflows.EnqueueAsync(db, item.OrganizationId, "inspection.received", item.Id.ToString(), item.Id, ct);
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
}).RequireAuthorization(p => p.RequireRole(Roles.Capturers));

api.MapPost("/inspections/{id:guid}/retry", async (Guid id, ClaimsPrincipal user, VantaDb db, MediaStore media, Live live) =>
{
    if (await Views.Load(db, id) is not { } x) return Results.NotFound();
    if (x.ImagesDeletedAt is not null) throw new DomainException("The images were deleted, so it cannot be scored again.");
    x.MoveTo(InspectionState.Captured, user.Name(), "Retried");
    x.FailureReason = null;
    await db.SaveChangesAsync();
    await live.Changed(x);
    return Results.Ok(Views.Detail(x, media));
}).RequireAuthorization(p => p.RequireRole(Roles.Capturers));

api.MapPut("/inspections/{id:guid}/component", async (Guid id, ComponentLink body, ClaimsPrincipal user, VantaDb db, MediaStore media, Live live) =>
{
    if (body.Component is not null && !Components.All.Contains(body.Component)) return Results.Problem("Unknown component.", statusCode: 400);
    if (await Views.Load(db, id) is not { } x) return Results.NotFound();
    x.Component = body.Component;
    db.Add(user.Audit("component.linked", x.Id.ToString(), body.Component ?? "none"));
    await db.SaveChangesAsync();
    await live.Changed(x);
    return Results.Ok(Views.Detail(x, media));
}).RequireAuthorization(p => p.RequireRole(Roles.Capturers));

api.MapPost("/inspections/{id:guid}/delete-images", async (Guid id, Deletion body, ClaimsPrincipal user, VantaDb db, MediaStore media, Live live, CancellationToken ct) =>
{
    if (body.Reason?.Trim() is not { Length: >= 3 and <= 500 } reason) return Results.Problem("Give a reason of 3 to 500 characters.", statusCode: 400);
    if (await Views.Load(db, id) is not { } x) return Results.NotFound();
    if (x.ImagesDeletedAt is not null) return Results.Ok(Views.Detail(x, media));
    if (!RetentionWorker.Closed.Contains(x.State)) throw new DomainException("Images can be deleted once the inspection is closed.");
    await RetentionWorker.DeleteImagesAsync(db, media, x, user.Audit("images.deleted", x.Id.ToString(), reason), ct);
    await live.Changed(x);
    return Results.Ok(Views.Detail(x, media));
}).RequireAuthorization(p => p.RequireRole(Roles.Administrator));

api.MapPost("/inspections/{id:guid}/decision", async (Guid id, ReviewDecision body, ClaimsPrincipal user, VantaDb db, MediaStore media, Live live) =>
{
    if (body.Note?.Length > 1000) return Results.Problem("Keep the note under 1000 characters.", statusCode: 400);
    if (await Views.Load(db, id) is not { } x) return Results.NotFound();
    if (x.Version != body.Version) throw new DbUpdateConcurrencyException();
    if (x.CreatedById == user.Id()) return Results.Problem("You cannot review your own capture.", statusCode: 403);

    // Confirming a flagged anomaly leads to a work order. Confirming an unflagged image just closes the review.
    var next = !body.Confirm ? InspectionState.Rejected
        : x.Decision == "review_required" ? InspectionState.Approved : InspectionState.Reviewed;
    x.MoveTo(next, user.Name(), string.IsNullOrWhiteSpace(body.Note) ? null : body.Note.Trim());
    x.ReviewedById = user.Id();
    if (next == InspectionState.Approved) await Workflows.EnqueueAsync(db, x.OrganizationId, "inspection.approved", x.Id.ToString(), x.Id, default);
    await db.SaveChangesAsync();
    await live.Changed(x);
    return Results.Ok(Views.Detail(x, media));
}).RequireAuthorization(p => p.RequireRole(Roles.Reviewers));

if (config.GetValue<bool>("Database:Migrate"))
{
    await using var scope = app.Services.CreateAsyncScope();
    var db = scope.ServiceProvider.GetRequiredService<VantaDb>();
    await db.Database.MigrateAsync();
    if (demo) await Seed.RunAsync(db);
    await Accounts.BootstrapAsync(db, config);
}
app.Run();

public record DemoLogin(string Role);
public record ComponentLink(string? Component);
public record Deletion(string? Reason);
public record ReviewDecision(bool Confirm, uint Version, string? Note);

public static class Tokens
{
    public static string Issue(User user, SecurityKey key) => new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
    {
        Issuer = "vanta", Audience = "vanta", Expires = DateTime.UtcNow.AddHours(8),
        SigningCredentials = new(key, SecurityAlgorithms.HmacSha256),
        Subject = new([new("sub", user.Id.ToString()), new("org", user.OrganizationId.ToString()), new("name", user.Name), new("role", user.Role), new("ver", user.TokenVersion.ToString())]),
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
        ImageUrl = x.ImagesDeletedAt is null ? media.SignedUrl(x.Id, "original") : null, x.ImagesDeletedAt, x.AssetId, x.Component,
    };

    public static object Detail(Inspection x, MediaStore media) => new
    {
        x.Id, Code = Code(x), x.State, x.Source, x.CapturedAt, x.ReceivedAt, x.Decision, x.AnomalyScore, x.Threshold,
        x.InferenceMs, x.ModelVersion, x.ImageQuality, Asset = x.Asset!.Tag, x.Asset.Location, x.Asset.Category,
        ImageUrl = x.ImagesDeletedAt is null ? media.SignedUrl(x.Id, "original") : null, x.ImagesDeletedAt, x.AssetId, x.Component,
        HeatmapUrl = media.Exists(x.Id, "heatmap") ? media.SignedUrl(x.Id, "heatmap") : null,
        x.Regions, x.Edge, x.FailureReason, x.Version, AssetName = x.Asset.Name,
        WorkOrder = x.WorkOrder is null ? null : new { x.WorkOrder.Number, x.WorkOrder.Title, x.WorkOrder.CreatedAt, Simulated = true },
        Events = x.Events.OrderBy(e => e.At).ThenBy(e => e.Id).Select(e => new { e.From, e.To, e.Actor, e.Note, e.At }),
    };

    public static string Code(Inspection x) => $"VIS-{x.ReceivedAt.Year}-{x.Number:D4}";
}

public partial class Program;
