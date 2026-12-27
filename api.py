"""Inference service for frontend/. Run with: python -m uvicorn api:app --workers 1."""
from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from dataclasses import dataclass
import fcntl
import gzip
import json
import logging
import math
import os
from pathlib import Path
import re
import shutil
import threading
import zlib
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
import nibabel as nib
import numpy as np
from starlette.datastructures import UploadFile

from artifacts import (modality_slice, save_display_volume, save_results,
                       threshold_mask_download, threshold_metrics, threshold_overlay)
import inference
from job_store import JobStore, TERMINAL
from preprocess import MODALITIES, load_patient_from_paths
from report import build_report

LOG = logging.getLogger(__name__)
LAYER_NAME = re.compile(r"(anatomical|segmentation|uncertainty)-(?:(coronal|sagittal)-)?([0-9]{1,4})\.png")
MODALITY_NAME = re.compile(r"(t1ce|t2|flair)-(axial|coronal|sagittal)-([0-9]{1,4})\.png")
DOWNLOAD_NAMES = {"mask.nii.gz", "probability.nii.gz", "uncertainty.nii.gz"}


@dataclass(frozen=True)
class Settings:
    data_dir: Path = Path(os.environ.get("API_DATA_DIR", "outputs/api"))
    max_file_bytes: int = int(os.environ.get("API_MAX_FILE_MB", "256")) * 1024**2
    max_expanded_bytes: int = int(os.environ.get("API_MAX_EXPANDED_MB", "256")) * 1024**2
    max_voxels: int = int(os.environ.get("API_MAX_VOXELS", "24000000"))
    capacity: int = int(os.environ.get("API_QUEUE_CAPACITY", "3"))
    ttl: int = int(os.environ.get("API_RETENTION_SECONDS", "3600"))
    origins: tuple[str, ...] = tuple(s.strip() for s in os.environ.get(
        "API_ALLOWED_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000").split(",") if s.strip())
    thresholds_path: str | None = os.environ.get("THRESHOLDS_PATH")

    def __post_init__(self):
        if min(self.max_file_bytes, self.max_expanded_bytes, self.max_voxels, self.capacity, self.ttl) <= 0:
            raise ValueError("API resource limits must be positive.")
        if not self.origins or "*" in self.origins:
            raise ValueError("Set API_ALLOWED_ORIGINS to exact frontend origins.")


class RequestLimits:
    """Bound streamed multipart bodies before the form parser spools them to disk."""
    def __init__(self, app, limit, origins):
        self.app, self.limit, self.origins = app, limit, origins

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = dict(scope["headers"])
        if scope["method"] == "POST":
            origin = headers.get(b"origin", b"").decode("latin1")
            url = Request(scope).url
            if origin and origin != f"{url.scheme}://{url.netloc}" and origin not in self.origins:
                return await JSONResponse({"detail": "Frontend origin is not allowed."}, 403)(scope, receive, send)
            length = headers.get(b"content-length")
            try:
                if length and (int(length) < 0 or int(length) > self.limit):
                    return await JSONResponse({"detail": "Upload exceeds the total request limit."}, 413)(scope, receive, send)
            except ValueError:
                return await JSONResponse({"detail": "Invalid Content-Length."}, 400)(scope, receive, send)
        size = 0

        async def limited_receive():
            nonlocal size
            message = await receive()
            size += len(message.get("body", b""))
            if size > self.limit:
                raise HTTPException(413, "Upload exceeds the total request limit.")
            return message

        async def private_send(message):
            if message["type"] == "http.response.start":
                message["headers"] = [*message.get("headers", []),
                    (b"cache-control", b"no-store"), (b"referrer-policy", b"no-referrer"),
                    (b"x-content-type-options", b"nosniff")]
            await send(message)

        await self.app(scope, limited_receive, private_send)


def save_upload(upload: UploadFile, destination: Path, settings: Settings):
    filename = (upload.filename or "").lower()
    if not filename.endswith((".nii", ".nii.gz")):
        raise HTTPException(422, "Choose a scan ending in .nii or .nii.gz.")
    upload.file.seek(0, os.SEEK_END)
    size = upload.file.tell()
    upload.file.seek(0)
    if size == 0:
        raise HTTPException(422, "This file is empty. Choose another copy of the scan.")
    if size > settings.max_file_bytes:
        raise HTTPException(413, f"This file exceeds the {settings.max_file_bytes / 1024**2:g} MB upload limit.")
    # Expand gzip incrementally before nibabel: headers alone cannot bound a bomb.
    stream = gzip.GzipFile(fileobj=upload.file, mode="rb") if filename.endswith(".gz") else upload.file
    try:
        expanded = 0
        with destination.open("wb") as target:
            while chunk := stream.read(1024 * 1024):
                expanded += len(chunk)
                if expanded > settings.max_expanded_bytes:
                    raise HTTPException(413, "This scan is too large after opening the compressed file.")
                target.write(chunk)
    except (OSError, EOFError, zlib.error) as exc:
        raise HTTPException(422, "This compressed file could not be opened. Choose another copy of the scan.") from exc
    finally:
        if stream is not upload.file:
            stream.close()
    try:
        image = nib.load(destination)
        if not isinstance(image, (nib.Nifti1Image, nib.Nifti2Image)):
            raise ValueError("Unsupported image type.")
        shape = image.shape
        if len(shape) < 3 or any(s != 1 for s in shape[3:]) or min(shape) <= 0:
            raise ValueError("Each scan must be 3D, with only singleton trailing dimensions.")
        if math.prod(shape) > settings.max_voxels or max(shape) > 1024:
            raise ValueError("The scan dimensions exceed the supported size for analysis.")
        affine = image.affine
        if (not np.isfinite(affine).all() or abs(np.linalg.det(affine[:3, :3])) < 1e-12
                or not np.allclose(affine[3], [0, 0, 0, 1])):
            raise ValueError("NIfTI affine must be finite and nonsingular.")
        if image.header.get_xyzt_units()[0] != "mm":
            raise ValueError("Set NIfTI spatial units to millimetres before submitting scans.")
        if image.get_data_dtype().kind not in "iuf":
            raise ValueError("NIfTI data must be real numeric intensities.")
        expected = int(image.dataobj.offset) + math.prod(shape) * image.get_data_dtype().itemsize
        if expected > expanded:
            raise ValueError("NIfTI voxel data is truncated.")
    except HTTPException:
        raise
    except Exception as exc:
        detail = str(exc) if isinstance(exc, ValueError) else "This file could not be read as an MRI scan. Choose another copy."
        raise HTTPException(422, detail) from exc


def read_thresholds(path):
    if not path:
        return None
    # Use actual training metadata; never promote the UI's historical constants.
    data = json.loads(Path(path).read_text())
    values = data.get("thresholds_ml") if isinstance(data, dict) else data
    if (not isinstance(values, list) or len(values) != 2
            or not all(isinstance(v, (float, int)) and math.isfinite(v) for v in values)
            or not 0 < values[0] < values[1]):
        raise ValueError('THRESHOLDS_PATH must contain [low, high] or {"thresholds_ml": [low, high]} in mL.')
    return values


def parse_threshold(value):
    try:
        threshold = float(value)
        if math.isfinite(threshold) and .1 <= threshold <= .9:
            return threshold
    except (ValueError, TypeError):
        pass
    raise HTTPException(422, "Threshold must be between 0.10 and 0.90.")


class Cancelled(Exception):
    pass


async def read_review(request):
    """Accept only the two PDF fields. Never echo rejected input in an error."""
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise HTTPException(415, "Review data must be JSON.")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 4096:
            raise HTTPException(413, "Review data is too large.")
        body.extend(chunk)
    try:
        data = json.loads(body)
    except (ValueError, RecursionError):
        raise HTTPException(422, "Invalid review data.") from None
    if not isinstance(data, dict) or data.keys() - {"agreement", "notes"}:
        raise HTTPException(422, "Invalid review fields.")
    agreement, notes = data.get("agreement", ""), data.get("notes", "")
    if agreement not in ("", "Agree", "Disagree", "Unsure"):
        raise HTTPException(422, "Invalid review choice.")
    if not isinstance(notes, str) or len(notes) > 300:
        raise HTTPException(422, "Use up to 300 characters for review notes.")
    notes = " ".join(notes.split())
    if not notes.isprintable():
        raise HTTPException(422, "Remove unsupported characters from review notes.")
    return {key: value for key, value in (("agreement", agreement), ("notes", notes)) if value}


def create_app(settings: Settings | None = None, *, model_loader=None, predictor=None):
    settings = settings or Settings()
    loader = model_loader or inference.get_model
    predict = predictor or inference.sliding_window_predict
    stop = threading.Event()
    threshold_work = threading.BoundedSemaphore(1)

    def derive_result(operation, *args):
        if not threshold_work.acquire(blocking=False):
            raise HTTPException(429, "Another threshold update or result download is in progress. Try again shortly.")
        try:
            return operation(*args)
        finally:
            threshold_work.release()

    @asynccontextmanager
    async def lifespan(application):
        settings.data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        # One process per data directory / GPU. Fail loudly instead of racing jobs.
        lock_file = (settings.data_dir / ".worker.lock").open("a")
        try:
            fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            lock_file.close()
            raise RuntimeError("Another worker owns API_DATA_DIR; run uvicorn with --workers 1.") from None
        executor = None
        task = None
        try:
            store = JobStore(settings.data_dir, settings.capacity, settings.ttl)
            store.recover()
            store.cleanup()
            application.state.store = store
            application.state.thresholds = read_thresholds(settings.thresholds_path)
            executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="inference")
            application.state.executor = executor
            stop.clear()

            async def reap():
                while True:
                    await asyncio.sleep(min(settings.ttl, 60))
                    await asyncio.to_thread(store.cleanup)

            task = asyncio.create_task(reap())
            yield
        finally:
            stop.set()
            if task:
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
            if executor:
                await asyncio.to_thread(executor.shutdown, wait=True)
            fcntl.flock(lock_file, fcntl.LOCK_UN)
            lock_file.close()

    application = FastAPI(title="Swin-EVDNet inference", lifespan=lifespan)
    application.add_middleware(RequestLimits, limit=4 * settings.max_file_bytes + 1024**2,
                               origins=settings.origins)
    application.add_middleware(CORSMiddleware, allow_origins=list(settings.origins),
                               allow_methods=["GET", "POST", "DELETE"],
                               allow_headers=["Authorization", "Content-Type", "Accept"])

    def worker(job_id, paths, threshold):
        store = application.state.store
        root = settings.data_dir / job_id
        terminal, message = "completed", None

        def checkpoint():
            row = store.get(job_id)
            if stop.is_set() or row is None or row["cancel_requested"]:
                raise Cancelled()

        def on_windows(done, total):
            store.update(job_id, "inference", f"{done} of {total} segmentation windows processed.",
                         progress=done / total)

        try:
            checkpoint()
            store.update(job_id, "loading_model")
            model = loader()
            checkpoint()
            store.update(job_id, "preprocessing")
            directory = root / "results"
            directory.mkdir(mode=0o700)

            def save_sequence(modality, volume, affine):
                checkpoint()
                if modality != "t1":  # Existing anatomical PNGs already cover T1.
                    save_display_volume(directory, modality, volume, affine)

            x, reference = load_patient_from_paths(paths, on_aligned=save_sequence)
            checkpoint()
            store.update(job_id, "inference")
            prob, unc, cls = predict(model, x, checkpoint=checkpoint, on_windows=on_windows)
            checkpoint()
            store.update(job_id, "preparing_results")
            save_results(directory, job_id, threshold, reference, prob, unc, cls,
                         burden_thresholds=application.state.thresholds, checkpoint=checkpoint)
            checkpoint()
        except Cancelled:
            shutil.rmtree(root / "results", ignore_errors=True)
            terminal, message = "cancelled", "Analysis cancelled."
        except Exception:
            LOG.exception("Inference failed for job %s", job_id)
            shutil.rmtree(root / "results", ignore_errors=True)
            terminal, message = "failed", "Analysis failed. Check the scans or ask the service operator to inspect the logs."
        finally:
            shutil.rmtree(root / "inputs", ignore_errors=True)
            store.update(job_id, terminal, message)

    def authorize(request, job_id, token=None):
        auth = request.headers.get("authorization", "")
        token = token if token is not None else (auth[7:] if auth.lower().startswith("bearer ") else "")
        row = application.state.store.authorize(job_id, token)
        if row is None:
            raise HTTPException(404, "Job not found, expired, or unauthorized.")
        return row

    def public_job(row):
        return {"id": row["id"], "stage": row["stage"], "message": row["message"],
                "progress": row["progress"] if row["stage"] == "inference" else None,
                "cancellable": row["stage"] not in TERMINAL and not row["cancel_requested"]}

    @application.get("/health")
    def health():
        return {"status": "online", "modelReady": inference.model_ready()}

    @application.post("/jobs", status_code=202)
    async def submit(request: Request):
        store = application.state.store
        admitted = store.admit()
        if admitted is None:
            raise HTTPException(429, "The inference queue is full. Retry after an active analysis completes.",
                                headers={"Retry-After": "30"})
        job_id, token = admitted
        accepted = False
        try:
            async with request.form(max_files=4, max_fields=1, max_part_size=1024) as form:
                if sorted(form.keys()) != sorted([*MODALITIES, "threshold"]) or len(form.multi_items()) != 5:
                    raise HTTPException(422, "Supply exactly t1, t1ce, t2, flair and threshold.")
                threshold = parse_threshold(form["threshold"])
                paths = {}
                for name in MODALITIES:
                    upload = form[name]
                    if not isinstance(upload, UploadFile):
                        return JSONResponse({"detail": "Choose a .nii or .nii.gz scan file.", "field": name}, status_code=422)
                    paths[name] = settings.data_dir / job_id / "inputs" / f"{name}.nii"
                    validation = asyncio.create_task(asyncio.to_thread(save_upload, upload, paths[name], settings))
                    try:
                        await asyncio.shield(validation)
                    except HTTPException as exc:
                        return JSONResponse({"detail": exc.detail, "field": name}, status_code=exc.status_code)
                    except asyncio.CancelledError:
                        # Do not close/unlink a file while the validation thread
                        # is still reading/writing it after an HTTP disconnect.
                        await validation
                        raise
            store.update(job_id, "queued", threshold=threshold)
            response = public_job(store.get(job_id))
            response["accessToken"] = token
            application.state.executor.submit(worker, job_id, paths, threshold)
            accepted = True
            return response
        finally:
            if not accepted:
                store.discard(job_id)

    @application.get("/jobs/{job_id}")
    def status(job_id: str, request: Request):
        return public_job(authorize(request, job_id))

    @application.delete("/jobs/{job_id}")
    def cancel(job_id: str, request: Request):
        authorize(request, job_id)
        application.state.store.cancel(job_id)
        return {"accepted": True}

    @application.get("/jobs/{job_id}/result")
    def result(job_id: str, request: Request, threshold: str | None = None):
        row = authorize(request, job_id)
        if row["stage"] != "completed":
            raise HTTPException(409, "Results are available only after analysis completes.")
        directory = settings.data_dir / job_id / "results"
        requested = parse_threshold(threshold) if threshold is not None else None
        try:
            data = json.loads((directory / "result.json").read_text())
            data["adjustableThreshold"] = all((directory / name).is_file() for name in
                                              ("probability.nii.gz", "uncertainty.nii.gz"))
            legacy_thresholds = application.state.thresholds if "segmentationBurden" in data["metrics"] else None
            burden_thresholds = data.pop("burdenThresholdsMl", legacy_thresholds)
            changed = requested is not None and requested != data["threshold"]
            if changed:
                if not data["adjustableThreshold"]:
                    raise HTTPException(409, "Saved probability and uncertainty volumes are unavailable.")
                data["metrics"].pop("segmentationBurden", None)
                metrics, initial_slice, presence = derive_result(
                    threshold_metrics, directory, requested, burden_thresholds)
                data["metrics"].update(metrics)
                data["initialSlice"] = initial_slice
                data["threshold"] = requested
                for plane, frames in (("axial", data["frames"]), *data.get("additionalPlanes", {}).items()):
                    for frame in frames:
                        frame["hasHighlight"] = bool(presence[plane][frame["index"]])
        except FileNotFoundError:
            raise HTTPException(404, "Results have expired or are unavailable.") from None
        # Browser image/download requests cannot set Authorization headers.
        token = quote(request.headers["authorization"][7:], safe="")
        query = f"?token={token}"
        variant = f"&threshold={requested}" if changed else ""
        multi_scan = all((directory / f"{mod}.npy").is_file() for mod in MODALITIES[1:])
        for plane, frames in (("axial", data["frames"]), *data.get("additionalPlanes", {}).items()):
            for frame in frames:
                for key in ("anatomical", "segmentation", "uncertainty"):
                    if key in frame:
                        frame[key] += query + (variant if key == "segmentation" else "")
                if multi_scan:
                    frame["modalities"] = {"t1": frame["anatomical"]}
                    for mod in MODALITIES[1:]:
                        frame["modalities"][mod] = f"/artifacts/{job_id}/{mod}-{plane}-{frame['index']}.png{query}"
        for download in data["downloads"]:
            is_mask = download["url"].endswith("/mask.nii.gz")
            download["url"] += query + (variant if is_mask else "")
        return data

    @application.post("/jobs/{job_id}/report", response_class=Response, responses={
        200: {"content": {"application/pdf": {"schema": {"type": "string", "format": "binary"}}}},
    })
    @application.get("/jobs/{job_id}/report", response_class=Response, responses={
        200: {"content": {"application/pdf": {"schema": {"type": "string", "format": "binary"}}}},
    })
    async def report(job_id: str, request: Request, threshold: str | None = None,
                     utc_offset_minutes: int = Query(default=0, ge=-840, le=840)):
        row = authorize(request, job_id)
        if row["stage"] != "completed":
            raise HTTPException(409, "The report is available only after analysis completes.")
        requested = parse_threshold(threshold) if threshold is not None else row["threshold"]
        review = await read_review(request) if request.method == "POST" else None
        directory = settings.data_dir / job_id / "results"
        try:
            pdf = await asyncio.to_thread(derive_result, build_report, directory, job_id, requested,
                                          row["threshold"], utc_offset_minutes, review)
        except FileNotFoundError:
            authorize(request, job_id)
            raise HTTPException(409, "Saved prediction files needed for this report are unavailable.") from None
        except HTTPException:
            raise
        except Exception:
            if not review:
                raise
            # A renderer exception can contain the full paragraph, including
            # user text. Do not let the server log the exception or its cause.
            raise HTTPException(500, "Could not create the annotated report. Please try again.") from None
        authorize(request, job_id)
        return Response(pdf, media_type="application/pdf", headers={
            "Content-Disposition": 'attachment; filename="swin-evdnet-report.pdf"',
        })

    @application.get("/artifacts/{job_id}/{filename}")
    def artifact(job_id: str, filename: str, request: Request, threshold: str | None = None):
        row = authorize(request, job_id, request.query_params.get("token", ""))
        if row["stage"] != "completed":
            raise HTTPException(404, "Artifact is unavailable.")
        directory = (settings.data_dir / job_id / "results").resolve()
        sequence = MODALITY_NAME.fullmatch(filename)
        if sequence:
            if threshold is not None:
                raise HTTPException(422, "Only mask artifacts support a threshold.")
            try:
                image = modality_slice(directory, sequence[1], sequence[2], int(sequence[3]))
            except (FileNotFoundError, IndexError):
                raise HTTPException(404, "Artifact is unavailable.") from None
            return Response(image, media_type="image/png")
        path = (directory / filename).resolve()
        layer = LAYER_NAME.fullmatch(filename)
        if path.parent != directory or not (layer or filename in DOWNLOAD_NAMES) or not path.is_file():
            raise HTTPException(404, "Artifact is unavailable.")
        if threshold is not None:
            requested = parse_threshold(threshold)
            try:
                if filename == "mask.nii.gz":
                    mask = derive_result(threshold_mask_download, directory, requested)
                    return Response(mask, media_type="application/gzip",
                                    headers={"Content-Disposition": 'attachment; filename="mask.nii.gz"'})
                if layer and layer[1] == "segmentation":
                    overlay = threshold_overlay(directory, requested, layer[2] or "axial", int(layer[3]))
                    return Response(overlay, media_type="image/png")
            except (FileNotFoundError, IndexError):
                raise HTTPException(404, "Artifact is unavailable.") from None
            raise HTTPException(422, "Only mask artifacts support a threshold.")
        return FileResponse(path, media_type="image/png" if filename.endswith(".png") else "application/gzip",
                            filename=filename if filename.endswith(".nii.gz") else None)

    frontend = Path(os.environ.get("FRONTEND_DIST", "frontend/out"))
    if (frontend / "index.html").is_file():
        # Registered last so /health, /jobs and artifacts always reach the API.
        application.mount("/", StaticFiles(directory=frontend, html=True), name="frontend")
    return application


app = create_app()
