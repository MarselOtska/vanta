"""Loads exported models, refusing any file whose hash differs from its manifest."""
import json
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import onnxruntime as ort

from .dataset import MANIFESTS, ROOT, sha256
from .imaging import assess_quality, find_regions, heatmap_png, preprocess, quality_metrics


class ModelUnavailable(RuntimeError):
    pass


class UnsupportedCategory(ValueError):
    pass


@dataclass
class Model:
    manifest: dict
    session: ort.InferenceSession

    def inspect(self, rgb: np.ndarray) -> dict:
        m = self.manifest
        result = {"modelVersion": m["modelVersion"], "category": m["category"], "threshold": m["threshold"],
                  "imageQuality": assess_quality(rgb, m["quality"]), "qualityMetrics": quality_metrics(rgb)}
        if result["imageQuality"] != "acceptable":
            # A bad photograph gets no score, so it cannot be mistaken for a passed inspection.
            return result | {"decision": "retake_required", "anomalyScore": None, "regions": [],
                             "inferenceMs": None, "heatmap": None}
        x = preprocess(rgb)
        start = time.perf_counter()
        score, anomaly_map = self.session.run(None, {"image": x})
        elapsed = (time.perf_counter() - start) * 1000
        value, anomaly_map = float(score[0]), anomaly_map.squeeze()
        flagged = value > m["threshold"]
        return result | {
            "decision": "review_required" if flagged else "no_anomaly_flagged",
            "anomalyScore": value, "inferenceMs": elapsed,
            "regions": [vars(r) for r in find_regions(anomaly_map, m["pixelThreshold"])] if flagged else [],
            "heatmap": heatmap_png(anomaly_map, *m["heatmapRange"])}


class Registry:
    def __init__(self, manifests: Path = MANIFESTS, artifacts: Path = ROOT / "models" / "artifacts",
                 preset: str = "patchcore") -> None:
        self.artifacts = artifacts
        self.manifests = {}
        for path in sorted(manifests.glob(f"*-{preset}.json")):
            manifest = json.loads(path.read_text())
            self.manifests[manifest["category"]] = manifest
        self.models: dict[str, Model] = {}

    def get(self, category: str) -> Model:
        if category not in self.manifests:
            raise UnsupportedCategory(category)
        if category not in self.models:
            manifest = self.manifests[category]
            path = self.artifacts / manifest["file"]
            if not path.is_file():
                raise ModelUnavailable(f"Model file for {category} is not installed")
            if sha256(path) != manifest["sha256"]:
                raise ModelUnavailable(f"Model file for {category} failed its integrity check")
            session = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
            self.models[category] = Model(manifest, session)
        return self.models[category]
