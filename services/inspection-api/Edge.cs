using System.Text.Json;
using System.Text.Json.Nodes;

namespace Vanta.Api;

record EdgeModel(string Version, string File, JsonObject Manifest);

/// <summary>Models a phone may download. The list is configured: a new manifest on disk is not offered by itself.</summary>
public static class Edge
{
    static readonly string[] Shown = ["modelId", "modelVersion", "category", "status", "sha256", "sizeBytes", "inputSize", "threshold", "pixelThreshold", "heatmapRange", "quality"];

    public static void MapEdge(this RouteGroupBuilder api, IConfiguration config)
    {
        var root = Path.GetFullPath(config["Edge:Root"] ?? "../../models");
        // Read once, and the file path never comes from the request.
        var offered = (config.GetSection("Edge:Models").Get<string[]>() ?? []).Select(name =>
        {
            var manifest = Path.Combine(root, "manifests", name + ".json");
            if (!File.Exists(manifest)) return null;
            var json = JsonNode.Parse(File.ReadAllText(manifest))!.AsObject();
            var file = Path.Combine(root, "artifacts", Path.GetFileName((string)json["file"]!));
            return new EdgeModel((string)json["modelVersion"]!, file, new JsonObject(Shown.Select(k => KeyValuePair.Create(k, json[k]?.DeepClone()))));
        }).OfType<EdgeModel>().ToArray();

        // A model that was never built on this machine is left out, so the app says there is none instead of failing a download.
        api.MapGet("/edge/models", () => Results.Json(offered.Where(x => File.Exists(x.File)).Select(x => x.Manifest), JsonSerializerOptions.Web));
        api.MapGet("/edge/models/{version}/file", (string version) =>
            offered.FirstOrDefault(x => x.Version == version) is { } model && File.Exists(model.File)
                ? Results.File(model.File, "application/octet-stream", enableRangeProcessing: true) : Results.NotFound());
    }
}
