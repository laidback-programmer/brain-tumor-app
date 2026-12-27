---
title: Brain Tumor Segmentation
emoji: 🧠
colorFrom: blue
colorTo: indigo
sdk: docker
app_port: 7860
python_version: "3.11"
---

# Swin-EVDNet v2 · Brain MRI segmentation

Swin-EVDNet is a research web app for exploring brain MRI scans. Upload **T1,
T1ce, T2, and FLAIR** from the same person to review a predicted segmentation,
see where the model had less evidence, and export the results.

**Research use only. Clinical diagnosis requires a clinician.**

## Features

| Feature | What you can do |
| --- | --- |
| Guided upload | Drop four NIfTI files (`.nii` or `.nii.gz`), confirm the suggested scan types, and start an analysis. |
| Live analysis | Follow preprocessing, inference progress, and result preparation. Cancel a running job or reconnect after a temporary connection drop. |
| MRI viewer | Browse axial, coronal, and sagittal slices. Switch between the original scan, highlighted area, and uncertainty map. Compare layers, zoom, pan, and adjust overlay opacity. |
| Clinician review | Inspect aligned T1, T1ce, T2, and FLAIR scans with a shared slice slider, zoom, pan, and highlight toggle. The 2×2 grid stacks into a single column on narrow screens. |
| Threshold and measurements | Apply a new threshold in **Advanced tools** to update the highlight, volume, and mask download from the saved prediction. |
| Downloads | Export the mask, probability volume, and uncertainty volume as NIfTI files. Download a plain-language PDF with scan images, measurements, uncertainty graphs, and limitations. |
| Responsive interface | Use the dark workspace on a phone, tablet, or desktop. The landing page includes an animated walkthrough of the analysis workflow. |

### Clinician review and PDF reports

After a new analysis completes, open **Clinician review** from **Review
results**. The optional history fields cover age group, previous treatment, and
symptoms. Selecting **Yes** for previous treatment displays “This model was not
trained on scans taken after treatment.” History stays on the current page,
outside the model inputs and the PDF.

Choose **Agree**, **Disagree**, or **Unsure** about the highlight and optionally
add a note. **Download Report** in clinician mode includes filled review entries
under “Entered by the user, not verified”. The API receives these entries only
to generate that PDF in memory. Empty entries are omitted. Enter history and
notes without names or IDs. Older results with a single saved scan sequence
open in **Standard view**.

The PDF uses the applied threshold and the browser's local time offset. Verified
held-out test figures and the optional high-uncertainty cutoff come from
[`model_card.json`](model_card.json). Those values are currently unset.

## Tech stack

| Layer | Technology |
| --- | --- |
| Web app | Next.js App Router, React, TypeScript, CSS, React Flow, Lucide |
| API and job tracking | FastAPI, Uvicorn, SQLite |
| Scan processing | NiBabel, NumPy, SciPy, Pillow |
| Model and inference | PyTorch, MONAI, 3D Swin Transformer encoder, ASPP3D, evidential decoder |
| Reports | ReportLab and Matplotlib |
| Tests and packaging | Node.js test runner, Playwright, Python `unittest`, Docker |

The model uses four input channels and runs inference in overlapping 96³-voxel
windows. It produces a segmentation probability map, a per-voxel uncertainty
map, and a model-predicted burden category. The training dataset listed in the
model card is **BraTS 2023 Adult Glioma**. Higher uncertainty reflects less model
evidence at that location. The checkpoint is available on [Hugging Face](https://huggingface.co/aryan09103/swin-evdnet).

## Project structure

| Path | Contents |
| --- | --- |
| [`frontend/src/app/`](frontend/src/app/) and [`frontend/src/App.tsx`](frontend/src/App.tsx) | Next.js routes and the guided analysis workspace |
| [`frontend/src/components/`](frontend/src/components/) | Landing page, upload checklist, analysis progress, scan viewers, and download controls |
| [`frontend/src/lib/`](frontend/src/lib/) | API client, result types, and file validation |
| [`frontend/public/`](frontend/public/) and [`frontend/tests/`](frontend/tests/) | Web assets, frontend tests, and screenshot checks |
| [`api.py`](api.py) and [`job_store.py`](job_store.py) | Job routes, worker, access credentials, and expiry |
| [`preprocess.py`](preprocess.py), [`model.py`](model.py), and [`inference.py`](inference.py) | Scan alignment, model architecture, and sliding-window inference |
| [`artifacts.py`](artifacts.py), [`report.py`](report.py), and [`model_card.json`](model_card.json) | Display slices and overlays, native-grid downloads, PDF generation, and model metadata |
| [`app.py`](app.py) and [`Dockerfile`](Dockerfile) | Optional Gradio interface and combined web app image |

## Installation and local development

Use **Python 3.11** for the documented backend setup, **Node.js 22.12+** with
npm for the frontend, and Bash for the backend launcher. The following commands
run from Fish without activating the virtual environment.

### 1. Start the backend

From the repository root, with `python3` pointing to your chosen Python:

```fish
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
bash run_local_api.sh
```

The API listens on [localhost:8000](http://localhost:8000/health). The first
analysis downloads and loads the checkpoint if needed. To use a trusted local
checkpoint, start the backend with its path.

```fish
bash run_local_api.sh /absolute/path/to/best_slim.pt
```

### 2. Start the frontend

In a second terminal, from the repository root:

```fish
cd frontend
npm ci
if not test -e .env.local
    printf '%s\n' 'NEXT_PUBLIC_API_BASE_URL=http://localhost:8000' > .env.local
end
npm run dev
```

If you already have `frontend/.env.local`, set
`NEXT_PUBLIC_API_BASE_URL=http://localhost:8000` there and restart the dev
server. Open [localhost:3000](http://localhost:3000), select **Add your scans**,
and confirm the four scan types before running the analysis. Use scans from one
person with matching anatomy and valid NIfTI spatial information in millimetres.

### Hardware acceleration

The backend selects CUDA, then Apple Metal (MPS), then CPU. The model-load
message shows the device in use. Use one of these commands to require a device.

| Device | Command | Requirements |
| --- | --- | --- |
| NVIDIA GPU | `env SWIN_EVDNET_DEVICE=cuda bash run_local_api.sh` | CUDA-enabled PyTorch and a compatible NVIDIA driver |
| Apple Silicon | `env SWIN_EVDNET_DEVICE=mps bash run_local_api.sh` | Native macOS with arm64 Python and MPS-enabled PyTorch |
| CPU | `env SWIN_EVDNET_DEVICE=cpu bash run_local_api.sh` | Supported Python and PyTorch installation |

The first analysis includes model loading. CPU inference can take longer.
[`requirements.txt`](requirements.txt) keeps PyTorch below 2.16 for compatibility
with the supported MONAI versions.

## Deployment and data handling

Build and run the combined app from the repository root.

```fish
docker build -t swin-evdnet .
docker run --rm -p 7860:7860 swin-evdnet
```

Open [localhost:7860](http://localhost:7860). The image builds the Next.js site
and serves it from the same origin as FastAPI. On a Linux host with the NVIDIA
Container Toolkit and a CUDA-enabled PyTorch image, pass `--gpus all -e
SWIN_EVDNET_DEVICE=cuda` to `docker run`. Use the native macOS backend for
Apple Metal. To run the optional Gradio interface locally, use `bash run_gradio.sh`.

For separate hosting, build the frontend with `NEXT_PUBLIC_API_BASE_URL` set to
the backend URL and set the backend's `API_ALLOWED_ORIGINS` to the exact frontend
origin. A blank API URL selects the current origin. See the
[frontend deployment guide](frontend/README.md#serving-and-deployment) for
Vercel and GitHub Pages.

The API runs one inference worker with a queue capacity of three by default.
It removes uploaded originals after processing and expires saved job results
after one hour by default. The frontend can restore the current job after a
refresh using the credential kept in the tab's session storage. Each job
requires its own access token. Treat result links as private and keep their
query strings and report request bodies out of proxy logs. For a hosted
deployment that handles private scans, restrict access to job submission.

Set backend overrides in the shell using [`.env.api.example`](.env.api.example) as
a reference. See the [API contract](frontend/API_CONTRACT.md) for request formats,
upload limits, retention, and authorization. The [original architecture
guide](WORKFLOW.md) covers model design and the earlier Gradio workflow.

## Tests and build

Run the backend integration tests from the repository root. The suite uses
synthetic NIfTI scans and predictions to exercise the API, slice alignment,
authorization, and report exports.

```fish
.venv/bin/python -m pip install -r requirements-dev.txt
.venv/bin/python -m unittest test_api -v
```

Run the frontend checks from `frontend/`.

```fish
npm test
npm run typecheck
npm run build
```

The static export is written to `frontend/out/`. Use `npm run preview` from
`frontend/` to serve it locally. To capture responsive screenshots from the
build using synthetic fixtures, install Playwright and its browser locally.

```fish
npm install --no-save --package-lock=false playwright
npx playwright install chromium
npm run test:responsive -- .test-build/screenshots
```

For an inference smoke test with a trusted checkpoint, run
`.venv/bin/python smoke_test.py /absolute/path/to/best_slim.pt` from the
repository root.
