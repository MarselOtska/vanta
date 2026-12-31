"""Image validation, preprocessing, quality gate and region extraction. No torch: shared with serving."""
import io
from dataclasses import dataclass

import cv2
import numpy as np
from PIL import Image, ImageOps

SIZE = 256
MAX_BYTES = 12 * 1024 * 1024
MAX_PIXELS = 40_000_000
MIN_SIDE = 256
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


class InvalidImage(ValueError):
    pass


def decode(data: bytes) -> np.ndarray:
    """Decode untrusted bytes to RGB. Size is checked from the header before pixels are decoded."""
    if len(data) > MAX_BYTES:
        raise InvalidImage("Image is larger than 12 MB")
    try:
        with Image.open(io.BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as image:
            if image.width * image.height > MAX_PIXELS:
                raise InvalidImage("Image has more than 40 megapixels")
            if min(image.size) < MIN_SIDE:
                raise InvalidImage(f"Shortest side must be at least {MIN_SIDE}px")
            return np.asarray(ImageOps.exif_transpose(image).convert("RGB"))
    except InvalidImage:
        raise
    except Exception as error:
        raise InvalidImage("File is not a readable JPEG, PNG or WebP image") from error


def resize(rgb: np.ndarray) -> np.ndarray:
    return cv2.resize(rgb, (SIZE, SIZE), interpolation=cv2.INTER_AREA)


def preprocess(rgb: np.ndarray) -> np.ndarray:
    """RGB uint8 HWC to normalised float32 1CHW."""
    x = (resize(rgb).astype(np.float32) / 255 - MEAN) / STD
    return x.transpose(2, 0, 1)[None]


def quality_metrics(rgb: np.ndarray) -> dict[str, float]:
    gray = cv2.cvtColor(resize(rgb), cv2.COLOR_RGB2GRAY)
    return {"sharpness": float(cv2.Laplacian(gray, cv2.CV_64F).var()),
            "dark": float((gray < 10).mean()), "bright": float((gray > 245).mean())}


def assess_quality(rgb: np.ndarray, limits: dict[str, float]) -> str:
    """'acceptable' or the reason for a retake. Limits come from calibration, not from guesses."""
    m = quality_metrics(rgb)
    if m["dark"] > limits["maxDark"]:
        return "underexposed"
    if m["bright"] > limits["maxBright"]:
        return "overexposed"
    if m["sharpness"] < limits["minSharpness"]:
        return "blurred"
    return "acceptable"


@dataclass(frozen=True)
class Region:
    x: float
    y: float
    width: float
    height: float
    peak: float


def find_regions(anomaly_map: np.ndarray, threshold: float, limit: int = 5) -> list[Region]:
    """Connected areas above the pixel threshold, in 0..1 image coordinates, strongest first."""
    height, width = anomaly_map.shape
    _count, labels, stats, _ = cv2.connectedComponentsWithStats((anomaly_map > threshold).astype(np.uint8))
    regions = [Region(x / width, y / height, w / width, h / height, float(anomaly_map[labels == i].max()))
               for i, (x, y, w, h, area) in enumerate(stats) if i > 0 and area >= 16]
    return sorted(regions, key=lambda r: -r.peak)[:limit]


def heatmap_png(anomaly_map: np.ndarray, low: float, high: float) -> bytes:
    """Transparent-to-opaque RGBA overlay on a fixed scale, so two inspections are comparable."""
    t = np.clip((anomaly_map - low) / max(high - low, 1e-6), 0, 1)
    # Skip the near-black end of the colour map and lift the alpha, or weak regions vanish on dark metal.
    colour = cv2.applyColorMap((90 + t * 165).astype(np.uint8), cv2.COLORMAP_INFERNO)
    ok, png = cv2.imencode(".png", np.dstack([colour, (np.sqrt(t) * 255).astype(np.uint8)]))
    assert ok
    return png.tobytes()
