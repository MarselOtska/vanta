"""Writes fixtures.json: what the Python service and OpenCV answer for generated images. No dataset images.

Run in services/vision-service: PYTHONPATH=. uv run python ../../packages/edge/test/fixtures.py
"""
import base64
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
from vanta_vision.imaging import assess_quality, find_regions, preprocess, quality_metrics, resize

here = Path(__file__).parent
root = here.parents[2]
manifest = json.loads((root / "models/manifests/metal_nut-patchcore-lite.json").read_text())


def picture(kind: str, width: int, height: int) -> np.ndarray:
    """Whole-number arithmetic only, repeated in parity.test.ts, so the images need not be stored."""
    x, y = np.meshgrid(np.arange(width, dtype=np.int64), np.arange(height, dtype=np.int64))
    ring = ((x - width // 2) ** 2 + (y - height // 2) ** 2) // 400
    rgb = np.stack([(x * 7 + y * 3 + ring * 11) % 256, (x * y // 16 + ring * 5) % 256, (x * 2 + y * 5) % 256], -1)
    if kind == "dark":
        rgb = rgb // 40
    if kind == "bright":
        rgb = 255 - rgb // 40
    if kind == "flat":
        rgb = np.stack([x * 100 // width + 60] * 3, -1)
    return rgb.astype(np.uint8)


model = root / "models/artifacts" / manifest["file"]
session = ort.InferenceSession(str(model), providers=["CPUExecutionProvider"]) if model.exists() else None
images = []
for kind, w, h in [("pattern", 256, 256), ("pattern", 700, 700), ("pattern", 1021, 611), ("dark", 640, 480), ("bright", 640, 480), ("flat", 512, 512)]:
    rgb = picture(kind, w, h)
    small = resize(rgb)
    case = {"kind": kind, "width": w, "height": h, "sha256": hashlib.sha256(rgb.tobytes()).hexdigest(), "resized": base64.b64encode(small[::16, ::16].tobytes()).decode(),
            "metrics": quality_metrics(rgb), "quality": assess_quality(rgb, manifest["quality"])}
    if session:
        score, amap = session.run(None, {"image": preprocess(rgb)})
        amap = amap.reshape(256, 256)
        case["score"] = float(np.ravel(score)[0])
        case["regions"] = [vars(r) for r in find_regions(amap, manifest["pixelThreshold"])]
    images.append(case)

rng = np.random.default_rng(7)
noise = cv2.GaussianBlur(rng.random((64, 80)), (0, 0), 3)
noise = np.round((noise - noise.min()) / (noise.max() - noise.min()), 4)
camera = np.array([[1000, 0, 640], [0, 1000, 360], [0, 0, 1]], float)
size = 0.05
corners = np.array([[-size / 2, size / 2, 0], [size / 2, size / 2, 0], [size / 2, -size / 2, 0], [-size / 2, -size / 2, 0]])
poses = []
for tilt, turn, spin, t in [(180, 0, 0, (0, 0, .4)), (150, 20, 10, (.05, -.02, .5)), (215, -25, 80, (-.1, .06, .7)), (140, 35, 200, (.02, .03, .3)), (190, 5, 300, (.1, .05, 1.0))]:
    ex, ey, ez = np.radians([tilt, turn, spin])
    r = cv2.Rodrigues(np.array([0, 0, ez]))[0] @ cv2.Rodrigues(np.array([0, ey, 0]))[0] @ cv2.Rodrigues(np.array([ex, 0, 0]))[0]
    pixels = cv2.projectPoints(corners, cv2.Rodrigues(r)[0], np.array(t), camera, None)[0].reshape(-1, 2)
    noisy = pixels + rng.normal(0, .3, pixels.shape)
    _, rvec, tvec = cv2.solvePnP(corners, noisy, camera, None, flags=cv2.SOLVEPNP_IPPE_SQUARE)
    rvec, tvec = cv2.solvePnPRefineLM(corners, noisy, camera, None, rvec, tvec)
    probe = np.array([[.02, -.01, .03]])
    poses.append({"corners": noisy.tolist(), "t": tvec.ravel().tolist(), "truth": list(t), "probe": probe[0].tolist(),
                  "probeAt": cv2.projectPoints(probe, rvec, tvec, camera, None)[0].ravel().tolist()})

out = {"model": manifest["modelVersion"], "images": images, "poses": poses,
       "map": {"width": 80, "height": 64, "threshold": .6, "values": noise.ravel().tolist(), "regions": [vars(r) for r in find_regions(noise, .6)]}}
(here / "fixtures.json").write_text(json.dumps(out))
print({c["kind"] + str(c["width"]): (c["quality"], c.get("score"), len(c.get("regions", []))) for c in images}, len(out["map"]["regions"]))
