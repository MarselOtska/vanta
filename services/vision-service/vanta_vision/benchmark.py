"""Measure latency and memory of an exported model in a fresh process and store them in its manifest.

    uv run python -m vanta_vision.benchmark metal_nut-patchcore
"""
import argparse
import json
import resource
import sys
import time

import numpy as np
import onnxruntime as ort

from .dataset import MANIFESTS, ROOT
from .imaging import SIZE


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("model_id")
    parser.add_argument("--runs", type=int, default=100)
    args = parser.parse_args()
    path = MANIFESTS / f"{args.model_id}.json"
    manifest = json.loads(path.read_text())
    x = np.random.default_rng(0).standard_normal((1, 3, SIZE, SIZE), dtype=np.float32)

    start = time.perf_counter()
    session = ort.InferenceSession(str(ROOT / "models" / "artifacts" / manifest["file"]),
                                   providers=["CPUExecutionProvider"])
    load_ms = (time.perf_counter() - start) * 1000
    for _ in range(5):
        session.run(None, {"image": x})
    times = []
    for _ in range(args.runs):
        start = time.perf_counter()
        session.run(None, {"image": x})
        times.append((time.perf_counter() - start) * 1000)
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1e6 if sys.platform == "darwin" else 1e3)
    manifest["performance"] |= {"loadMs": load_ms, "runs": args.runs, "peakMemoryMb": peak,
                                "inferenceMsP50": float(np.percentile(times, 50)),
                                "inferenceMsP95": float(np.percentile(times, 95))}
    path.write_text(json.dumps(manifest, indent=1) + "\n")
    print(args.model_id, json.dumps(manifest["performance"]))


if __name__ == "__main__":
    main()
