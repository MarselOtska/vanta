# Model card: metal_nut-patchcore

| | |
|---|---|
| Version | `metal_nut-patchcore-153065c9` |
| Method | PatchCore (Anomalib), `wide_resnet50_2`, layers 2 and 3, 10% coreset, 9 neighbours, seed 42 |
| Input | 256 x 256 RGB |
| Data | MVTec AD `metal_nut`, CC BY-NC-SA 4.0 |
| Manifest | [`metal_nut-patchcore.json`](../../models/manifests/metal_nut-patchcore.json) |

## Use

It flags areas of a metal nut photo that differ from normal examples, so that a person can look at them. It does not name
the defect, estimate a probability, or decide whether a part is safe.

Photos should look like the training data: one nut, seen from above, filling the frame, on a dark background. Other parts are
unsupported.

## Evaluation

MVTec AD has no validation set, so its published test images were split in half by defect type with a fixed seed. The file
hashes are in [`metal_nut.split.json`](../../models/manifests/metal_nut.split.json).

| Split | Normal | Anomalous | Purpose |
|---|---|---|---|
| Train | 220 | 0 | Build the memory bank |
| Validation | 11 | 45 | Set the threshold (best F1) |
| Test | 11 | 48 | Report results |

At threshold 40.15 on the test split: 46 of 48 anomalies found, 0 of 11 false alarms, precision 1.0, recall 0.958,
F1 0.979, image AUROC 0.994, pixel AUROC 0.988. The two misses are `bent/007` and `color/004`.

The exported ONNX model matches the PyTorch model: the largest score difference is 0.00013.

## Limits

- These results use half of the usual test set and are not directly comparable with published MVTec AD figures.
- With 11 normal test images, one more false alarm would move the rate by 9 points.
- The highest-scoring normal test image sits just below the threshold, so expect false alarms on new parts.
- Real factory photos, other cameras and other lighting have not been tested.
- The manifest has no source commit, because this model was trained before the first commit.
