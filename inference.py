"""Shared training-matched inference for the API and optional Gradio UI."""
from __future__ import annotations

import itertools
import os
import sys
import threading

# PyTorch reads this when it initializes MPS. Keep unsupported operations on CPU.
if sys.platform == "darwin":
    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

import numpy as np
import torch
from huggingface_hub import hf_hub_download

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from model import SwinEVDNet3D

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------
HF_MODEL_REPO        = "aryan09103/swin-evdnet"
WEIGHTS_FILE         = "best.pt"
SEG_THRESHOLD        = 0.5
ROI_SIZE             = (96, 96, 96)
SW_OVERLAP           = 0.5
SW_BATCH             = 1
BURDEN_THRESHOLDS_ML = [64.90, 121.13]
CLASS_NAMES          = ["low", "medium", "high"]


def select_device(preference: str = "auto") -> torch.device:
    preference = preference.strip().lower()
    if preference not in {"auto", "cuda", "mps", "cpu"}:
        raise ValueError("SWIN_EVDNET_DEVICE must be auto, cuda, mps, or cpu.")
    if preference in ("auto", "cuda") and torch.cuda.is_available():
        return torch.device("cuda")
    if preference in ("auto", "mps") and torch.backends.mps.is_available():
        return torch.device("mps")
    if preference in ("auto", "cpu"):
        return torch.device("cpu")
    raise RuntimeError(f"SWIN_EVDNET_DEVICE={preference} was requested, but PyTorch cannot access it. "
                       "Check your PyTorch installation and GPU runtime, or use auto or cpu.")


DEVICE = select_device(os.environ.get("SWIN_EVDNET_DEVICE", "auto"))

# ---------------------------------------------------------------------------
# Model loader (loaded once at startup)
# ---------------------------------------------------------------------------
_MODEL = None
_MODEL_LOCK = threading.Lock()

def model_ready() -> bool:
    return _MODEL is not None

def get_model() -> SwinEVDNet3D:
    with _MODEL_LOCK:
        return _load_model()

def _load_model() -> SwinEVDNet3D:
    global _MODEL
    if _MODEL is not None:
        return _MODEL

    if not hasattr(torch.jit, "interface"):
        raise RuntimeError(
            "Installed PyTorch is incompatible with MONAI <1.7. "
            "Install requirements.txt (torch<2.16), preferably using Python 3.11."
        )
    from model import SwinEVDNet3D

    local_path = os.environ.get("MODEL_WEIGHTS_PATH")
    if local_path and not os.path.isfile(local_path):
        raise FileNotFoundError("MODEL_WEIGHTS_PATH does not point to a file.")
    if local_path:
        path = local_path
        print(f"[model] Using local weights: {path}")
    else:
        print(f"[model] Downloading from HF: {HF_MODEL_REPO}/{WEIGHTS_FILE}")
        path = hf_hub_download(
            repo_id=HF_MODEL_REPO,
            filename=WEIGHTS_FILE,
            token=os.environ.get("HF_TOKEN"),
        )

    model = SwinEVDNet3D(num_classes=3, encoder="swin")
    ckpt  = torch.load(path, map_location="cpu", weights_only=False)
    if isinstance(ckpt, dict) and "model" in ckpt and isinstance(ckpt["model"], dict):
        state = ckpt["model"]
    elif isinstance(ckpt, dict) and all(isinstance(k, str) for k in list(ckpt.keys())[:5]):
        state = ckpt
    else:
        raise RuntimeError("Unrecognised checkpoint format.")
    state = {k.removeprefix("module."): v for k, v in state.items()}
    model.load_state_dict(state, strict=True)
    model.eval().to(DEVICE)
    print(f"[model] Loaded ({sum(p.numel() for p in model.parameters())/1e6:.2f}M params) on {DEVICE}")
    _MODEL = model
    return model


# ---------------------------------------------------------------------------
# Sliding-window helpers
# ---------------------------------------------------------------------------
def _window_starts(size: int, roi: int) -> list[int]:
    step = max(1, int(roi * (1.0 - SW_OVERLAP)))
    starts = list(range(0, size - roi + 1, step))
    if not starts or starts[-1] != size - roi:
        starts.append(max(0, size - roi))
    return sorted(set(starts))


def _gaussian_weights(roi) -> np.ndarray:
    axes = [np.exp(-0.5 * ((np.arange(s) - (s-1)/2) / (0.125*s))**2) for s in roi]
    w = axes[0][:, None, None] * axes[1][None, :, None] * axes[2][None, None, :]
    return np.maximum(w / w.max(), 1e-3).astype(np.float32)


@torch.inference_mode()
def sliding_window_predict(model, image: torch.Tensor, checkpoint=lambda: None, on_windows=None):
    """image: (1, 4, D, H, W) float32 tensor. Returns (prob, unc, cls_alpha)."""
    vol   = image[0].cpu().numpy()                  # (4, D, H, W)
    D, H, W = vol.shape[1:]
    roi = ROI_SIZE

    pads = [(max(0, r-s)//2, max(0, r-s) - max(0, r-s)//2)
            for s, r in zip((D, H, W), roi)]
    padded = np.pad(vol, [(0, 0), *pads], mode="constant")
    pD, pH, pW = padded.shape[1:]

    alpha_sum  = np.zeros((2, pD, pH, pW), dtype=np.float64)
    weight_sum = np.zeros((pD, pH, pW),    dtype=np.float64)
    gw = _gaussian_weights(roi)

    all_starts = list(itertools.product(
        _window_starts(pD, roi[0]),
        _window_starts(pH, roi[1]),
        _window_starts(pW, roi[2]),
    ))
    if on_windows:
        on_windows(0, len(all_starts))
    for offset in range(0, len(all_starts), SW_BATCH):
        checkpoint()
        batch_s = all_starts[offset: offset + SW_BATCH]
        crops   = np.stack([padded[:, d:d+roi[0], h:h+roi[1], w:w+roi[2]]
                            for d, h, w in batch_s])
        out = model(torch.from_numpy(crops).to(DEVICE))["seg_alpha"].float().cpu().numpy()
        for idx, (d, h, w) in enumerate(batch_s):
            sl = (slice(None), slice(d,d+roi[0]), slice(h,h+roi[1]), slice(w,w+roi[2]))
            alpha_sum[sl]                           += out[idx] * gw
            weight_sum[d:d+roi[0], h:h+roi[1], w:w+roi[2]] += gw
        if on_windows:
            on_windows(offset + len(batch_s), len(all_starts))

    alpha = alpha_sum / np.maximum(weight_sum, 1e-8)
    crop  = tuple(slice(b, psize - a if a else None)
                  for (b, a), psize in zip(pads, (pD, pH, pW)))
    alpha = alpha[(slice(None),) + crop]
    prob  = alpha[1] / alpha.sum(0)
    unc   = 2.0 / alpha.sum(0)

    # Classification crops from brain bounding box
    brain  = np.any(padded != 0, axis=0)
    coords = np.argwhere(brain)
    lo = coords.min(0) if len(coords) else np.zeros(3, int)
    hi = coords.max(0)+1 if len(coords) else np.array([pD, pH, pW])
    pooled_feats = []
    axes_list = []
    for ax in range(3):
        length = int(hi[ax] - lo[ax])
        if length <= roi[ax]:
            axes_list.append([int(np.clip(lo[ax] + (length-roi[ax])//2,
                                          0, padded.shape[1+ax]-roi[ax]))])
        else:
            axes_list.append(sorted({int(np.clip(round(v), 0,
                                                  padded.shape[1+ax]-roi[ax]))
                                      for v in np.linspace(lo[ax], hi[ax]-roi[ax], 2)}))
    for d, h, w in itertools.product(*axes_list):
        checkpoint()
        ci = padded[:, d:d+roi[0], h:h+roi[1], w:w+roi[2]]
        f  = model.encode(torch.from_numpy(ci[None]).to(DEVICE))[-1].float().mean((2,3,4))
        pooled_feats.append(f)
    cls_alpha = model.classify(torch.cat(pooled_feats, 0))[0][0].cpu().numpy()
    return prob, unc, cls_alpha


