"""Fit, calibrate, evaluate and export one anomaly detector.

    uv run python -m vanta_vision.train metal_nut --preset patchcore
"""
import argparse
import json
import platform
import random
import subprocess
import time
from datetime import UTC, datetime

import cv2
import numpy as np
import onnxruntime as ort
import torch
from anomalib.models.image.patchcore.torch_model import PatchcoreModel
from sklearn.metrics import precision_recall_curve, roc_auc_score, roc_curve

from .dataset import MANIFESTS, ROOT, SEED, load_split, mask_path, sha256
from .imaging import SIZE, preprocess, quality_metrics
from .metrics import calibrate, confusion

PRESETS = {
    "patchcore": {"backbone": "wide_resnet50_2", "layers": ["layer2", "layer3"], "coreset": 0.1},
    "patchcore-lite": {"backbone": "resnet18", "layers": ["layer2", "layer3"], "coreset": 0.02},
}
ARTIFACTS = ROOT / "models" / "artifacts"


def read(path) -> np.ndarray:
    return cv2.cvtColor(cv2.imread(str(path)), cv2.COLOR_BGR2RGB)


class Exportable(torch.nn.Module):
    def __init__(self, model: PatchcoreModel) -> None:
        super().__init__()
        self.model = model

    def forward(self, image: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        out = self.model(image)
        return out.pred_score.reshape(-1), out.anomaly_map


def fit(paths, preset: dict, device: str) -> PatchcoreModel:
    model = PatchcoreModel(layers=preset["layers"], backbone=preset["backbone"], num_neighbors=9).to(device)
    model.train()
    model.feature_extractor.eval()
    with torch.no_grad():
        for path in paths:
            model(torch.from_numpy(preprocess(read(path))).to(device))
    model.subsample_embedding(preset["coreset"])
    return model.eval()


def score(session: ort.InferenceSession, paths) -> tuple[np.ndarray, np.ndarray, list[float]]:
    scores, maps, times = [], [], []
    for path in paths:
        x = preprocess(read(path))
        start = time.perf_counter()
        s, m = session.run(None, {"image": x})
        times.append((time.perf_counter() - start) * 1000)
        scores.append(float(s[0]))
        maps.append(m.squeeze())
    return np.array(scores), np.stack(maps), times


def masks(paths) -> np.ndarray:
    out = []
    for path in paths:
        m = mask_path(path)
        out.append(np.zeros((SIZE, SIZE), bool) if m is None else
                   cv2.resize(cv2.imread(str(m), 0), (SIZE, SIZE), interpolation=cv2.INTER_NEAREST) > 0)
    return np.stack(out)


def quality_limits(normal_paths) -> dict:
    """Place each limit between good captures and the same captures deliberately degraded."""
    images = [read(p) for p in normal_paths]
    good = [quality_metrics(i) for i in images]
    blurred = [quality_metrics(cv2.GaussianBlur(i, (0, 0), i.shape[1] / 100))["sharpness"] for i in images]
    dark = [quality_metrics((i * 0.08).astype(np.uint8))["dark"] for i in images]
    bright = [quality_metrics(np.clip(i * 4.0 + 60, 0, 255).astype(np.uint8))["bright"] for i in images]
    sharp = [g["sharpness"] for g in good]
    return {"minSharpness": float(np.sqrt(min(sharp) * max(blurred))),
            "maxDark": float((max(g["dark"] for g in good) + min(dark)) / 2),
            "maxBright": float((max(g["bright"] for g in good) + min(bright)) / 2),
            "separable": {"blur": min(sharp) > max(blurred),
                          "dark": max(g["dark"] for g in good) < min(dark),
                          "bright": max(g["bright"] for g in good) < min(bright)}}


def curve(x, y, points: int = 60) -> list[list[float]]:
    index = np.unique(np.linspace(0, len(x) - 1, points).astype(int))
    return [[round(float(x[i]), 4), round(float(y[i]), 4)] for i in index]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("category")
    parser.add_argument("--preset", choices=PRESETS, default="patchcore")
    args = parser.parse_args()
    preset = PRESETS[args.preset]
    random.seed(SEED)
    np.random.seed(SEED)
    torch.manual_seed(SEED)

    split = load_split(args.category)
    device = "mps" if torch.backends.mps.is_available() else "cuda" if torch.cuda.is_available() else "cpu"
    start = time.perf_counter()
    model = fit(split["train"], preset, device).cpu()
    fit_seconds = time.perf_counter() - start

    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    model_id = f"{args.category}-{args.preset}"
    path = ARTIFACTS / f"{model_id}.onnx"
    example = torch.from_numpy(preprocess(read(split["validation"][0])))
    torch.onnx.export(Exportable(model), (example,), str(path), input_names=["image"],
                      output_names=["score", "anomaly_map"], external_data=False, dynamo=True)

    start = time.perf_counter()
    session = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    load_ms = (time.perf_counter() - start) * 1000
    session.run(None, {"image": example.numpy()})  # warm-up

    # The exported model is what ships, so it is what gets calibrated and evaluated.
    labels = {k: np.array([p.parent.name != "good" for p in split[k]]) for k in ("validation", "test")}
    val_scores, val_maps, _ = score(session, split["validation"])
    test_scores, test_maps, times = score(session, split["test"])
    threshold = calibrate(labels["validation"], val_scores)
    normal_maps = val_maps[~labels["validation"]]
    pixel_threshold = float(np.quantile(normal_maps, 0.995))

    with torch.no_grad():
        reference = [Exportable(model)(torch.from_numpy(preprocess(read(p)))) for p in split["test"]]
    parity = {"maxScoreDelta": float(max(abs(float(r[0][0]) - s) for r, s in zip(reference, test_scores))),
              "maxMapDelta": float(max(np.abs(r[1].squeeze().numpy() - m).max()
                                       for r, m in zip(reference, test_maps)))}

    test_masks = masks(split["test"])
    fpr, tpr, _ = roc_curve(labels["test"], test_scores)
    precision, recall, _ = precision_recall_curve(labels["test"], test_scores)
    limits = quality_limits([p for p, bad in zip(split["validation"], labels["validation"]) if not bad])
    commit = subprocess.run(["git", "rev-parse", "--short", "HEAD"], check=False, capture_output=True,
                            text=True, cwd=ROOT)
    digest = sha256(path)
    manifest = {
        "modelId": model_id, "modelVersion": f"{model_id}-{digest[:8]}", "category": args.category,
        "status": "supported" if args.preset == "patchcore" else "experimental",
        "createdAt": datetime.now(UTC).isoformat(timespec="seconds"), "trainedFromCommit": commit.stdout.strip() or None,
        "file": path.name, "sha256": digest, "sizeBytes": path.stat().st_size, "inputSize": SIZE,
        "config": {**preset, "seed": SEED, "neighbors": 9, "memoryBank": list(model.memory_bank.shape)},
        "threshold": threshold, "pixelThreshold": pixel_threshold,
        "heatmapRange": [pixel_threshold, float(np.quantile(val_maps, 0.9995))],
        "quality": limits,
        "evaluation": {
            "split": f"models/manifests/{args.category}.split.json",
            "counts": {k: {"normal": int((~labels[k]).sum()) if k in labels else len(split[k]),
                           "anomalous": int(labels[k].sum()) if k in labels else 0} for k in split},
            "imageAuroc": float(roc_auc_score(labels["test"], test_scores)),
            "pixelAuroc": float(roc_auc_score(test_masks.ravel(), test_maps.ravel())),
            "test": confusion(labels["test"], test_scores, threshold),
            "validation": confusion(labels["validation"], val_scores, threshold),
            "roc": curve(fpr, tpr), "precisionRecall": curve(recall, precision),
            "validationScores": [[round(float(s), 4), int(l)] for s, l in zip(val_scores, labels["validation"])],
            "testScores": [[round(float(s), 4), p.parent.name, p.name]
                           for s, p in zip(test_scores, split["test"])],
        },
        "performance": {"hardware": f"{platform.system()} {platform.machine()}", "device": "CPU",
                        "runtime": f"onnxruntime {ort.__version__}", "loadMs": load_ms,
                        "inferenceMsP50": float(np.percentile(times, 50)),
                        "inferenceMsP95": float(np.percentile(times, 95)),
                        "peakMemoryMb": None, "mobileInferenceMs": None,
                        "fitSeconds": fit_seconds, "fitDevice": device},
        "exportParity": parity,
    }
    (MANIFESTS / f"{model_id}.json").write_text(json.dumps(manifest, indent=1) + "\n")
    e = manifest["evaluation"]
    print(json.dumps({"model": manifest["modelVersion"], "threshold": threshold, "imageAuroc": e["imageAuroc"],
                      "pixelAuroc": e["pixelAuroc"], "test": e["test"], "parity": parity,
                      "performance": manifest["performance"], "sizeMb": path.stat().st_size / 1e6,
                      "quality": limits}, indent=1))


if __name__ == "__main__":
    main()
