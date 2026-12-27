"""Run the backend inference path on one synthetic crop with a local checkpoint.

Usage: python smoke_test.py <path/to/best_slim.pt>
"""
import argparse
import os
from pathlib import Path

from inference import CLASS_NAMES, DEVICE, ROI_SIZE, get_model, sliding_window_predict
import numpy as np
import torch


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("weights", type=Path, help="Trusted local PyTorch checkpoint")
    weights = parser.parse_args().weights.expanduser()
    if not weights.is_file():
        parser.error(f"Weights file not found: {weights}")

    os.environ["MODEL_WEIGHTS_PATH"] = str(weights)
    model = get_model()
    image = torch.randn(1, 4, *ROI_SIZE)
    print(f"Running one crop on {DEVICE} with input shape {tuple(image.shape)}", flush=True)
    probability, uncertainty, class_evidence = sliding_window_predict(model, image)

    checks = (
        ("probability", probability, ROI_SIZE),
        ("uncertainty", uncertainty, ROI_SIZE),
        ("class evidence", class_evidence, (len(CLASS_NAMES),)),
    )
    all_ok = True
    for label, values, shape in checks:
        finite = bool(np.isfinite(values).all())
        print(f"{label:16s} {values.shape}  finite={finite}")
        all_ok &= finite and values.shape == shape
    print("OK" if all_ok else "FAILED: unexpected shape or non-finite output")
    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
