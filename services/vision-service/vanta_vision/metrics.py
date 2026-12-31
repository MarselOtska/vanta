"""Threshold calibration and image-level metrics."""
import numpy as np


def confusion(labels: np.ndarray, scores: np.ndarray, threshold: float) -> dict[str, float]:
    flagged, defect = scores > threshold, labels.astype(bool)
    tp, fp = int((flagged & defect).sum()), int((flagged & ~defect).sum())
    fn, tn = int((~flagged & defect).sum()), int((~flagged & ~defect).sum())
    precision, recall = tp / max(tp + fp, 1), tp / max(tp + fn, 1)
    return {"tp": tp, "fp": fp, "fn": fn, "tn": tn, "precision": precision, "recall": recall,
            "f1": 2 * precision * recall / max(precision + recall, 1e-12),
            "falseAcceptRate": fn / max(tp + fn, 1), "falseRejectRate": fp / max(fp + tn, 1)}


def calibrate(labels: np.ndarray, scores: np.ndarray) -> float:
    """Threshold with the best F1. Ties go to the lowest cut: a missed defect costs more than a review."""
    ordered = np.unique(scores)
    cuts = np.concatenate([[ordered[0] - 1e-6], (ordered[:-1] + ordered[1:]) / 2])
    f1 = [confusion(labels, scores, c)["f1"] for c in cuts]
    return float(cuts[int(np.argmax(f1))])
