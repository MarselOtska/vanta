using System.Security.Cryptography;
using System.Text;
using SkiaSharp;

namespace Vanta.Api;

public class MediaStore(IConfiguration config)
{
    readonly string root = Path.GetFullPath(config["Media:Root"] ?? "media");
    readonly byte[] key = Encoding.UTF8.GetBytes(config["Media:SigningKey"] ?? throw new InvalidOperationException("Media:SigningKey is required"));

    string PathOf(Guid id, string kind) => Path.Combine(root, id.ToString("N"), kind + ".png");

    public async Task SaveAsync(Guid id, string kind, byte[] data, CancellationToken ct)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(PathOf(id, kind))!);
        await File.WriteAllBytesAsync(PathOf(id, kind), data, ct);
    }

    public Task<byte[]> ReadAsync(Guid id, string kind, CancellationToken ct) => File.ReadAllBytesAsync(PathOf(id, kind), ct);
    public bool Exists(Guid id, string kind) => File.Exists(PathOf(id, kind));

    public void Delete(Guid id)
    {
        var folder = Path.GetDirectoryName(PathOf(id, "original"))!;
        if (Directory.Exists(folder)) Directory.Delete(folder, true);
    }

    string Sign(Guid id, string kind, long expires) =>
        Convert.ToHexStringLower(HMACSHA256.HashData(key, Encoding.UTF8.GetBytes($"{id:N}/{kind}/{expires}")));

    /// <summary>Expiry is rounded up to a 5 minute step, so refetches reuse the browser cache. Valid 5 to 10 minutes.</summary>
    public string SignedUrl(Guid id, string kind)
    {
        var expires = (DateTimeOffset.UtcNow.ToUnixTimeSeconds() / 300 + 2) * 300;
        return $"/media/{id}/{kind}?expires={expires}&signature={Sign(id, kind, expires)}";
    }

    public bool Verify(Guid id, string kind, long expires, string signature) =>
        expires > DateTimeOffset.UtcNow.ToUnixTimeSeconds() &&
        CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(Sign(id, kind, expires)), Encoding.UTF8.GetBytes(signature));
}

public static class ImageSanitizer
{
    public const long MaxBytes = 12 * 1024 * 1024;
    const int MaxSide = 2048, MinSide = 256;
    const long MaxPixels = 40_000_000;

    /// <summary>Re-encodes pixels only: metadata such as GPS is dropped. PNG, so no new compression artefacts are scored.</summary>
    public static byte[] Clean(byte[] input)
    {
        using var stream = new SKMemoryStream(input);
        using var codec = SKCodec.Create(stream);
        if (codec is null || codec.EncodedFormat is not (SKEncodedImageFormat.Jpeg or SKEncodedImageFormat.Png or SKEncodedImageFormat.Webp))
            throw new DomainException("Upload a JPEG, PNG or WebP image.");
        var info = codec.Info;
        if ((long)info.Width * info.Height > MaxPixels) throw new DomainException("The image has more than 40 megapixels.");
        if (Math.Min(info.Width, info.Height) < MinSide) throw new DomainException($"The shortest side must be at least {MinSide}px.");
        using var bitmap = SKBitmap.Decode(codec) ?? throw new DomainException("The image could not be decoded.");

        var origin = codec.EncodedOrigin;
        var swap = origin >= SKEncodedOrigin.LeftTop;
        int w = swap ? bitmap.Height : bitmap.Width, h = swap ? bitmap.Width : bitmap.Height;
        var scale = Math.Min(1f, (float)MaxSide / Math.Max(w, h));
        if (scale == 1f && origin == SKEncodedOrigin.TopLeft) return Encode(bitmap);

        using var target = new SKBitmap(new SKImageInfo((int)(w * scale), (int)(h * scale), SKColorType.Rgba8888, SKAlphaType.Opaque));
        using (var canvas = new SKCanvas(target))
        using (var image = SKImage.FromBitmap(bitmap))
        {
            canvas.Scale(scale);
            var (bw, bh) = ((float)bitmap.Width, (float)bitmap.Height);
            canvas.Concat(origin switch
            {
                SKEncodedOrigin.TopRight => new SKMatrix(-1, 0, bw, 0, 1, 0, 0, 0, 1),
                SKEncodedOrigin.BottomRight => new SKMatrix(-1, 0, bw, 0, -1, bh, 0, 0, 1),
                SKEncodedOrigin.BottomLeft => new SKMatrix(1, 0, 0, 0, -1, bh, 0, 0, 1),
                SKEncodedOrigin.LeftTop => new SKMatrix(0, 1, 0, 1, 0, 0, 0, 0, 1),
                SKEncodedOrigin.RightTop => new SKMatrix(0, -1, bh, 1, 0, 0, 0, 0, 1),
                SKEncodedOrigin.RightBottom => new SKMatrix(0, -1, bh, -1, 0, bw, 0, 0, 1),
                SKEncodedOrigin.LeftBottom => new SKMatrix(0, 1, 0, -1, 0, bw, 0, 0, 1),
                _ => SKMatrix.Identity,
            });
            canvas.DrawImage(image, 0, 0, new SKSamplingOptions(SKFilterMode.Linear, SKMipmapMode.Linear));
        }
        return Encode(target);
    }

    static byte[] Encode(SKBitmap bitmap)
    {
        using var data = bitmap.Encode(SKEncodedImageFormat.Png, 100);
        return data.ToArray();
    }
}
