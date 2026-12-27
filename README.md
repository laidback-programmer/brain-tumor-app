---
title: Brain Tumor Segmentation
emoji: 🧠
colorFrom: blue
colorTo: indigo
sdk: docker
app_port: 7860
python_version: "3.11"
---

# Brain Tumor Segmentation — Swin-EVDNet v2 3D

A custom Next.js + React + TypeScript research frontend for evidential 3D brain tumour
MRI segmentation using a native 3D Swin-Transformer encoder (Swin-EVDNet v2).

The website lives in [`frontend/`](frontend/README.md). The Python inference API
is [`api.py`](api.py), beside the optional Gradio `app.py`. Both use the same
model and shared [`inference.py`](inference.py) implementation. Docker serves
the built Next.js website and API together on port 7860.

Upload the four co-registered MRI modalities **(T1, T1ce, T2, FLAIR)** in
NIfTI format (`.nii` or `.nii.gz`) to receive:

- 🔴 Predicted tumour segmentation mask
- 🌡️ Per-voxel evidential uncertainty map
- 📊 Patient-level tumour-burden classification (low / medium / high)

**Research prototype. Not for medical diagnosis.**

---

## Model details

| Property | Value |
|---|---|
| Architecture | 3D SwinTransformer encoder + ASPP3D + evidential decoder |
| Input | 4 MRI channels — T1, T1ce, T2, FLAIR (96³ crop, 50 % overlap) |
| Output | Segmentation probability + uncertainty + 3-class burden |
| Training data | BraTS 2023 Adult Glioma (70 / 15 / 15 split) |
| Epochs | 25 |
| Framework | PyTorch + MONAI |

Weights: [Hugging Face model repo](https://huggingface.co/aryan09103/swin-evdnet)

---

## Run locally

Use Python 3.11 (the Docker runtime) and Node.js 22.12+. From this folder:

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
bash run_local_api.sh
```

The API runs at http://localhost:8000. Weights download lazily from the existing
Hugging Face repository on the first analysis. To use a trusted local checkpoint:

```bash
bash run_local_api.sh /absolute/path/to/best_slim.pt
```

In another terminal:

```bash
cd frontend
npm ci
cp -n .env.example .env.local
npm run dev
```

Open http://localhost:3000. `NEXT_PUBLIC_API_BASE_URL=http://localhost:8000`
connects the website to the API. Choose **Add your scans** to submit four NIfTI
files, or use **Try a sample** on the upload screen to explore synthetic results.
The first real analysis includes model download/loading; CPU inference can be slow.
`requirements.txt` constrains PyTorch below 2.16 because the supported MONAI
versions still import TorchScript APIs removed in that PyTorch release. Reinstall
requirements if an existing virtual environment has PyTorch 2.16 or later.

### NVIDIA GPUs and Apple Silicon

The backend automatically chooses CUDA, then Apple Metal through PyTorch MPS,
then CPU. Both the model and its input crops run on the selected device. The
model-load log identifies the device as `cuda`, `mps`, or `cpu`.

- **NVIDIA.** Use a CUDA-enabled PyTorch build and a compatible NVIDIA driver.
  To require CUDA, run `env SWIN_EVDNET_DEVICE=cuda bash run_local_api.sh`.
- **Apple Silicon.** Run the backend with native `arm64` Python on macOS. Use
  macOS 15 or newer with PyTorch 2.15. To require Metal, run
  `env SWIN_EVDNET_DEVICE=mps bash run_local_api.sh`. PyTorch uses CPU for
  individual operations it cannot run on MPS when supported by its fallback.
- **CPU.** Run `env SWIN_EVDNET_DEVICE=cpu bash run_local_api.sh` to force CPU.

An explicit device request fails at startup if PyTorch cannot access that device.
The optional Gradio interface uses the same device settings.

## API and data handling

`GET /health`, `POST /jobs`, `GET /jobs/:id`, `DELETE /jobs/:id`,
`GET /jobs/:id/result` and authorized artifacts implement
[`frontend/API_CONTRACT.md`](frontend/API_CONTRACT.md).

- One inference worker, at most three active/queued/uploading jobs by default.
- Jobs have separate random bearer credentials; job IDs alone grant no access.
  The browser keeps credentials in memory until the page is closed/reloaded.
- Native-grid masks, probabilities and uncertainty are downloadable NIfTIs.
  The viewer has aligned axial, coronal and sagittal layers with synchronized
  zoom and pan. Oblique acquisition slices are labeled.
- Inference shows the fraction of segmentation windows processed. The browser
  retries interrupted status and result reads for the same job.
- After analysis, use **Advanced display controls → Apply threshold** to update
  the mask, measurements and mask download from saved inference outputs.
- Validate compressed/expanded sizes, dimensions, complete numeric voxel payloads,
  finite affine geometry and explicit millimetre spatial units before inference.
  Existing resampling, channel order, normalization, Gaussian blending and
  strict probability `>` thresholding are preserved.
- Raw uploads are removed after success, cancellation or failure. Results and job
  records expire one hour after completion by default. SQLite records survive
  restarts; interrupted jobs fail explicitly and require resubmission.
- Cancellation is cooperative between model crops and result slices. A running
  model load, preprocessing operation or GPU crop finishes before cancellation.
- The model burden head is always reported. Segmentation-derived burden is only
  reported when `THRESHOLDS_PATH` supplies actual training thresholds, formatted
  as `[low, high]` or `{"thresholds_ml": [low, high]}` in mL.

See [.env.api.example](.env.api.example) for backend settings. Export overrides in
the shell; the API does not automatically load that example. Set exact
`API_ALLOWED_ORIGINS` for a separately hosted frontend. Keep `API_DATA_DIR` on a
private persistent volume if results must survive a container replacement.
Run one process per data directory; multiple uvicorn workers are rejected.

This service issues anonymous per-job capabilities, not user accounts. Keep a
public deployment behind your own authentication and upload/rate controls for
private scans or controlled compute access. Artifact URLs carry the expiring
job credential: treat them as private links. Access logging is disabled in the
provided launchers; redact query strings in upstream proxy logs too.

## Combined Docker app

```bash
docker build -t swin-evdnet .
docker run --rm -p 7860:7860 swin-evdnet
```

Open http://localhost:7860. Docker builds the Next.js frontend against the
same-origin API, so no separate Node server or CORS setting is needed.
On a Linux host with a CUDA-enabled PyTorch image and the NVIDIA Container
Toolkit configured, expose the GPU to the container:

```bash
docker run --rm --gpus all -e SWIN_EVDNET_DEVICE=cuda -p 7860:7860 swin-evdnet
```

For Metal acceleration on an Apple Silicon Mac, run the native macOS backend.
The optional legacy interface remains available with `bash run_gradio.sh`.

## Verification

```bash
.venv/bin/python -m pip install -r requirements-dev.txt
.venv/bin/python -m unittest test_api -v
cd frontend
npm test
npm run typecheck
npm run build
```

Backend integration tests use generated NIfTIs and a synthetic predictor. They
verify API orchestration, authorization, validation, cancellation, persistence,
measurements, orientation and exports; they do not validate trained model quality.
To check the actual inference path with a real checkpoint and a synthetic crop,
run this on the machine that will host the backend:

```bash
.venv/bin/python smoke_test.py /absolute/path/to/best_slim.pt
```

The command prints the selected device and checks segmentation, uncertainty, and
classification. For a full end-to-end timing check, submit four MRI modalities.

---

*Tumour-burden categories (low / medium / high) are whole-tumour volume
tertiles from the training split. They are not equivalent to clinical
HGG/LGG grading and must not be used for any clinical decision.*
