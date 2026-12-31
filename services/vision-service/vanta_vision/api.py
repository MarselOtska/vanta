import base64
import hmac
import logging
import os
from typing import Annotated, Literal
from uuid import UUID

from fastapi import Depends, FastAPI, Form, Header, HTTPException, UploadFile
from pydantic import BaseModel

from .imaging import MAX_BYTES, InvalidImage, decode
from .registry import ModelUnavailable, Registry, UnsupportedCategory

log = logging.getLogger("vanta.vision")


class RegionOut(BaseModel):
    x: float
    y: float
    width: float
    height: float
    peak: float


class InspectionOut(BaseModel):
    inspectionId: UUID
    modelVersion: str
    category: str
    anomalyScore: float | None
    threshold: float
    decision: Literal["review_required", "no_anomaly_flagged", "retake_required"]
    regions: list[RegionOut]
    inferenceMs: float | None
    imageQuality: Literal["acceptable", "blurred", "underexposed", "overexposed"]
    qualityMetrics: dict[str, float]
    heatmapPngBase64: str | None


def create_app(registry: Registry | None = None, key: str | None = None) -> FastAPI:
    registry = registry or Registry()
    key = key or os.environ["VISION_SERVICE_KEY"]
    app = FastAPI(title="VANTA vision service", version="0.1.0")

    def authorize(x_vanta_key: Annotated[str, Header()] = "") -> None:
        if not hmac.compare_digest(x_vanta_key.encode(), key.encode()):
            raise HTTPException(401, "Invalid service key")

    @app.get("/health")
    def health() -> dict:
        installed = [c for c, m in registry.manifests.items() if (registry.artifacts / m["file"]).is_file()]
        return {"status": "ready" if installed else "no_models", "categories": installed}

    @app.post("/v1/inspect", dependencies=[Depends(authorize)])
    def inspect(image: UploadFile, category: Annotated[str, Form()],
                inspectionId: Annotated[UUID, Form()]) -> InspectionOut:
        try:
            result = registry.get(category).inspect(decode(image.file.read(MAX_BYTES + 1)))
        except UnsupportedCategory as error:
            raise HTTPException(422, f"Category '{category}' has no evaluated model") from error
        except InvalidImage as error:
            raise HTTPException(400, str(error)) from error
        except ModelUnavailable as error:
            log.error("model unavailable: %s", error)
            raise HTTPException(503, str(error)) from error
        heatmap = result.pop("heatmap")
        return InspectionOut(inspectionId=inspectionId, **result,
                             heatmapPngBase64=base64.b64encode(heatmap).decode() if heatmap else None)

    return app
