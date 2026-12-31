import io
import json
from uuid import uuid4

import cv2
import numpy as np
import onnx
import pytest
from fastapi.testclient import TestClient
from onnx import TensorProto, helper
from PIL import Image

from vanta_vision.api import create_app
from vanta_vision.dataset import MANIFESTS, make_split, sha256
from vanta_vision.imaging import InvalidImage, decode, find_regions, preprocess
from vanta_vision.metrics import calibrate, confusion
from vanta_vision.registry import Registry

LIMITS = {"minSharpness": 50.0, "maxDark": 0.5, "maxBright": 0.5}


def png(array: np.ndarray, size=None) -> bytes:
    image = Image.fromarray(array)
    out = io.BytesIO()
    (image.resize(size) if size else image).save(out, "PNG")
    return out.getvalue()


@pytest.fixture
def textured() -> np.ndarray:
    return np.random.default_rng(0).integers(60, 200, (300, 300, 3), dtype=np.uint8)


@pytest.fixture
def setup(tmp_path):
    """A tiny stand-in ONNX model with the real interface: map = channel mean, score = its maximum."""
    graph = helper.make_graph(
        [helper.make_node("ReduceMean", ["image", "axis"], ["anomaly_map"], keepdims=1),
         helper.make_node("ReduceMax", ["anomaly_map", "rest"], ["score"], keepdims=0)],
        "stub", [helper.make_tensor_value_info("image", TensorProto.FLOAT, [1, 3, 256, 256])],
        [helper.make_tensor_value_info("score", TensorProto.FLOAT, [1]),
         helper.make_tensor_value_info("anomaly_map", TensorProto.FLOAT, [1, 1, 256, 256])],
        [helper.make_tensor("axis", TensorProto.INT64, [1], [1]),
         helper.make_tensor("rest", TensorProto.INT64, [3], [1, 2, 3])])
    path = tmp_path / "stub.onnx"
    onnx.save(helper.make_model(graph, opset_imports=[helper.make_opsetid("", 18)], ir_version=10), path)
    manifest = {"category": "metal_nut", "modelVersion": "stub", "file": "stub.onnx", "sha256": sha256(path),
                "threshold": -100.0, "pixelThreshold": 0.0, "heatmapRange": [0.0, 1.0], "quality": LIMITS}
    target = tmp_path / "metal_nut-patchcore.json"
    target.write_text(json.dumps(manifest))
    return tmp_path, target, manifest


def client(path) -> TestClient:
    return TestClient(create_app(Registry(path, path), key="test-key"))


def send(c, data, category="metal_nut", key="test-key"):
    return c.post("/v1/inspect", headers={"X-Vanta-Key": key}, files={"image": ("a.png", data, "image/png")},
                  data={"category": category, "inspectionId": str(uuid4())})


def test_split_is_disjoint_stratified_and_deterministic():
    files = {"good": [f"g{i}" for i in range(22)], "bent": [f"b{i}" for i in range(25)]}
    validation, test = make_split(files)
    assert (validation, test) == make_split(files)
    assert not set(validation) & set(test)
    assert len(validation) + len(test) == 47
    assert sum(f.startswith("g") for f in validation) == 11


def test_calibration_and_confusion():
    labels, scores = np.array([0, 0, 1, 1]), np.array([1.0, 2.0, 3.0, 4.0])
    assert calibrate(labels, scores) == 2.5
    result = confusion(labels, scores, 3.5)
    assert (result["fn"], result["falseAcceptRate"], result["falseRejectRate"]) == (1, 0.5, 0)


def test_preprocess_shape_and_normalisation():
    x = preprocess(np.full((300, 400, 3), 255, np.uint8))
    assert x.shape == (1, 3, 256, 256) and x.dtype == np.float32
    assert x[0, 0, 0, 0] == pytest.approx((1 - 0.485) / 0.229)


def test_decode_rejects_junk_and_small_images():
    with pytest.raises(InvalidImage):
        decode(b"not an image")
    with pytest.raises(InvalidImage):
        decode(png(np.zeros((40, 40, 3), np.uint8)))


def test_regions_are_normalised_and_ordered():
    m = np.zeros((256, 256), np.float32)
    m[10:20, 10:20], m[100:164, 128:192] = 2, 5
    first, second = find_regions(m, 1)
    assert (first.x, first.y, first.width, first.height) == (0.5, 100 / 256, 0.25, 0.25)
    assert first.peak > second.peak


def test_inspection_returns_measured_result(setup, textured):
    body = send(client(setup[0]), png(textured)).json()
    assert body["decision"] == "review_required"
    assert body["inferenceMs"] > 0 and body["heatmapPngBase64"]


def test_blurred_photo_gets_no_score(setup, textured):
    body = send(client(setup[0]), png(cv2.GaussianBlur(textured, (0, 0), 8))).json()
    assert (body["decision"], body["imageQuality"], body["anomalyScore"]) == ("retake_required", "blurred", None)


def test_dark_photo_is_rejected(setup, textured):
    assert send(client(setup[0]), png(textured // 40)).json()["imageQuality"] == "underexposed"


def test_unsupported_category(setup, textured):
    assert send(client(setup[0]), png(textured), category="bottle").status_code == 422


def test_missing_model_is_an_error_not_a_pass(setup, textured):
    (setup[0] / "stub.onnx").unlink()
    assert send(client(setup[0]), png(textured)).status_code == 503


def test_tampered_model_is_refused(setup, textured):
    with (setup[0] / "stub.onnx").open("ab") as f:
        f.write(b"x")
    assert send(client(setup[0]), png(textured)).status_code == 503


def test_service_key_is_required(setup, textured):
    assert send(client(setup[0]), png(textured), key="wrong").status_code == 401


@pytest.mark.parametrize("path", sorted(MANIFESTS.glob("*.split.json")), ids=lambda p: p.stem)
def test_committed_splits_do_not_leak(path):
    splits = [set(v.values()) for v in json.loads(path.read_text())["splits"].values()]
    assert all(not a & b for i, a in enumerate(splits) for b in splits[i + 1:])


@pytest.mark.parametrize("path", sorted(MANIFESTS.glob("*-patchcore*.json")), ids=lambda p: p.stem)
def test_committed_metrics_match_the_published_scores(path):
    m = json.loads(path.read_text())
    rows = m["evaluation"]["testScores"]
    labels = np.array([r[1] != "good" for r in rows])
    result = confusion(labels, np.array([r[0] for r in rows]), m["threshold"])
    assert {k: result[k] for k in ("tp", "fp", "fn", "tn")} == \
           {k: m["evaluation"]["test"][k] for k in ("tp", "fp", "fn", "tn")}
