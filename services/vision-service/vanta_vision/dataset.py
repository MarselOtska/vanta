"""MVTec AD acquisition checks and the leakage-free split VANTA evaluates on.

MVTec AD ships train/good and test/<defect>. It has no validation set, so the published test
images are divided once, stratified by defect type: one half calibrates the threshold, the other
half is held out and only ever scored. The split is written to a committed manifest with file hashes.
"""
import argparse
import hashlib
import json
import random
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DATA = ROOT / "data" / "mvtec"
MANIFESTS = ROOT / "models" / "manifests"
ARCHIVE_SHA256 = "cf4313b13603bec67abb49ca959488f7eedce2a9f7795ec54446c649ac98cd3d"
SEED = 42


def sha256(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def extract(archive: Path, category: str) -> None:
    if (actual := sha256(archive)) != ARCHIVE_SHA256:
        raise SystemExit(f"Archive checksum mismatch: {actual}")
    DATA.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive) as tar:
        wanted = (m for m in tar if m.name.removeprefix("./").split("/")[0] == category)
        tar.extractall(DATA, members=wanted, filter="data")


def make_split(files_by_label: dict[str, list[str]], seed: int = SEED) -> tuple[list[str], list[str]]:
    """Split each label in half, deterministically. Returns (validation, test)."""
    validation, test = [], []
    for label in sorted(files_by_label):
        files = sorted(files_by_label[label])
        random.Random(f"{seed}:{label}").shuffle(files)
        half = len(files) // 2
        validation += files[:half]
        test += files[half:]
    return sorted(validation), sorted(test)


def build_manifest(category: str) -> dict:
    base = DATA / category
    train = sorted(str(p.relative_to(base)) for p in (base / "train/good").glob("*.png"))
    by_label = {d.name: [str(p.relative_to(base)) for p in d.glob("*.png")]
                for d in (base / "test").iterdir() if d.is_dir()}
    if not train or "good" not in by_label:
        raise SystemExit(f"{category} is missing or incomplete in {base}")
    validation, test = make_split(by_label)
    splits = {"train": train, "validation": validation, "test": test}
    return {"dataset": "MVTec AD", "license": "CC BY-NC-SA 4.0", "archiveSha256": ARCHIVE_SHA256,
            "category": category, "seed": SEED,
            "splits": {k: {f: sha256(base / f) for f in v} for k, v in splits.items()}}


def load_split(category: str, verify: bool = True) -> dict[str, list[Path]]:
    manifest = json.loads((MANIFESTS / f"{category}.split.json").read_text())
    base = DATA / category
    out: dict[str, list[Path]] = {}
    for name, files in manifest["splits"].items():
        out[name] = [base / f for f in files]
        if verify:
            bad = [f for f, h in files.items() if not (base / f).is_file() or sha256(base / f) != h]
            if bad:
                raise SystemExit(f"{len(bad)} {name} files are missing or altered, first: {bad[0]}")
    return out


def mask_path(image: Path) -> Path | None:
    """Ground-truth mask for a defect image, None for a normal one."""
    label = image.parent.name
    return None if label == "good" else image.parents[2] / "ground_truth" / label / f"{image.stem}_mask.png"


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("category")
    parser.add_argument("--archive", type=Path, default=ROOT / "data" / "mvtec.tar.xz")
    args = parser.parse_args()
    if not (DATA / args.category).is_dir():
        extract(args.archive, args.category)
    MANIFESTS.mkdir(parents=True, exist_ok=True)
    result = build_manifest(args.category)
    (MANIFESTS / f"{args.category}.split.json").write_text(json.dumps(result, indent=1) + "\n")
    print({k: len(v) for k, v in result["splits"].items()})
