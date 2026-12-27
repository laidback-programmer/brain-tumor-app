"""Offline integration tests. Synthetic predictor tests plumbing, not model quality."""
import gzip
import asyncio
from datetime import datetime, timezone
import io
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

import httpx
import nibabel as nib
import numpy as np
from PIL import Image
from pypdf import PdfReader

from api import Settings, create_app
from inference import select_device
from job_store import JobStore


class TestClient:
    """Run ASGI in the test thread, avoiding a separate blocking portal."""
    def __init__(self, app):
        self.runner = asyncio.Runner()
        # Some sandboxes block selector wakeup sockets. A timer still lets the
        # loop observe completed worker futures without opening a server socket.
        loop = self.runner.get_loop()
        def tick():
            loop.call_later(.01, tick)
        tick()
        self.lifespan = app.router.lifespan_context(app)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver")

    def __enter__(self):
        self.runner.run(self.lifespan.__aenter__())
        return self

    def __exit__(self, *args):
        self.runner.run(self.client.aclose())
        self.runner.run(self.lifespan.__aexit__(*args))
        self.runner.close()

    def get(self, url, **kwargs):
        return self.runner.run(self.client.get(url, **kwargs))

    def post(self, url, **kwargs):
        return self.runner.run(self.client.post(url, **kwargs))

    def delete(self, url, **kwargs):
        return self.runner.run(self.client.delete(url, **kwargs))

    def options(self, url, **kwargs):
        return self.runner.run(self.client.options(url, **kwargs))


def nifti_bytes(affine=None, shape=(4, 5, 6), units="mm"):
    image = nib.Nifti1Image(np.arange(np.prod(shape), dtype=np.float32).reshape(shape),
                            np.diag([2., 3., 4., 1.]) if affine is None else affine)
    image.header.set_xyzt_units(units)
    return image.to_bytes()


def prediction(model, x, checkpoint, on_windows):
    checkpoint()
    on_windows(1, 1)
    shape = tuple(x.shape[2:])
    prob = np.zeros(shape, dtype=np.float32)
    prob[1, 2, 3] = .75
    return prob, np.full(shape, .25), np.array([3., 2., 1.])


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.settings = Settings(data_dir=Path(self.temp.name), capacity=2, ttl=60,
                                 thresholds_path=None, max_expanded_bytes=1024**2)
        self.predictor = Mock(side_effect=prediction)
        self.app = create_app(self.settings, model_loader=lambda: object(), predictor=self.predictor)
        self.client = TestClient(self.app).__enter__()

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.temp.cleanup()

    def submit(self, content=None, threshold="0.5", suffix=".nii", **kwargs):
        raw = nifti_bytes() if content is None else content
        return self.client.post("/jobs", files={k: (k + suffix, raw) for k in ("t1", "t1ce", "t2", "flair")},
                                data={"threshold": threshold}, **kwargs)

    def accepted(self, response):
        self.assertEqual(response.status_code, 202, response.text)
        job = response.json()
        auth = {"Authorization": "Bearer " + job["accessToken"]}
        return job, auth

    def wait(self, job, auth):
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            response = self.client.get("/jobs/" + job["id"], headers=auth)
            self.assertEqual(response.status_code, 200, response.text)
            status = response.json()
            if status["stage"] in ("completed", "failed", "cancelled"):
                return status
            time.sleep(.02)
        self.fail("Worker did not finish")

    def completed_result(self, response):
        job, auth = self.accepted(response)
        self.assertEqual(self.wait(job, auth)["stage"], "completed")
        response = self.client.get(f'/jobs/{job["id"]}/result', headers=auth)
        self.assertEqual(response.status_code, 200, response.text)
        return job, auth, response.json()

    def test_pipeline_authorization_metrics_downloads_and_native_header(self):
        job, auth, result = self.completed_result(self.submit())
        self.assertAlmostEqual(result["metrics"]["volumeMl"], .024)
        self.assertEqual(result["metrics"]["voxelCount"], 1)
        self.assertAlmostEqual(result["metrics"]["meanUncertainty"], .25)
        self.assertEqual(result["metrics"]["modelBurden"], "low")
        self.assertNotIn("segmentationBurden", result["metrics"])
        self.assertEqual(len(result["frames"]), 6)
        self.assertEqual(result["spacingMm"], [2, 3, 4])
        self.assertEqual(result["plane"], "Axial")
        self.assertEqual(self.client.get(f'/jobs/{job["id"]}').status_code, 404)
        self.assertEqual(self.client.get(f'/jobs/{job["id"]}/result').status_code, 404)
        self.assertEqual(self.client.delete(f'/jobs/{job["id"]}').status_code, 404)
        self.assertEqual(self.client.get(result["frames"][0]["anatomical"].split("?")[0]).status_code, 404)
        image_response = self.client.get(result["frames"][3]["segmentation"])
        image = np.asarray(Image.open(io.BytesIO(image_response.content)))
        self.assertEqual(image[2, 1, 3], 255)
        self.assertEqual(np.count_nonzero(image[:, :, 3]), 1)
        download = self.client.get(result["downloads"][0]["url"])
        mask = nib.Nifti1Image.from_bytes(gzip.decompress(download.content))
        np.testing.assert_array_equal(mask.affine, np.diag([2, 3, 4, 1]))
        self.assertEqual(mask.shape, (4, 5, 6))
        self.assertEqual(mask.get_fdata()[1, 2, 3], 1)
        self.assertEqual(mask.header.get_data_dtype(), np.dtype("uint8"))
        self.assertIn("no-store", download.headers["cache-control"])
        self.assertFalse((self.settings.data_dir / job["id"] / "inputs").exists())
        self.assertNotIn("accessToken", self.client.get(f'/jobs/{job["id"]}', headers=auth).json())

    def test_clinician_slices_are_distinct_aligned_and_protected(self):
        files = {}
        for i, name in enumerate(("t1", "t1ce", "t2", "flair")):
            # Each scan has a bright point at the same world location, plus
            # a unique marker. T2 starts one voxel to the left of T1.
            array = np.ones((5, 5, 6), dtype=np.float32)
            shift = int(name == "t2")
            array[1 + shift, 2, 3] = 100
            array[2 + shift, i, 3] = 60
            affine = np.diag([2., 3., 4., 1.])
            affine[0, 3] = -2 * shift
            image = nib.Nifti1Image(array, affine)
            image.header.set_xyzt_units("mm")
            files[name] = (name + ".nii", image.to_bytes())
        job, auth, result = self.completed_result(self.client.post("/jobs", files=files, data={"threshold": ".5"}))
        for frame in (result["frames"][3], result["additionalPlanes"]["coronal"][2],
                      result["additionalPlanes"]["sagittal"][1]):
            self.assertEqual(set(frame["modalities"]), set(files))
            self.assertEqual(frame["modalities"]["t1"], frame["anatomical"])
            mask = np.asarray(Image.open(io.BytesIO(self.client.get(frame["segmentation"]).content)))[:, :, 3]
            for url in frame["modalities"].values():
                response = self.client.get(url)
                self.assertEqual(response.status_code, 200)
                self.assertIn("no-store", response.headers["cache-control"])
                gray = np.asarray(Image.open(io.BytesIO(response.content)))
                self.assertEqual(gray.shape, mask.shape)
                self.assertEqual(gray[mask > 0].item(), 255)
        urls = result["frames"][3]["modalities"]
        self.assertEqual(len({self.client.get(url).content for url in urls.values()}), 4)
        path = urls["t2"].split("?")[0]
        self.assertEqual(self.client.get(path + "?token=wrong").status_code, 404)
        self.assertEqual(self.client.get(urls["t2"].replace("t2-axial-3.png", "t2.npy")).status_code, 404)
        self.assertEqual(self.client.get(urls["t2"].replace("-3.png", "-999.png")).status_code, 404)
        changed = self.client.get(f'/jobs/{job["id"]}/result?threshold=.8', headers=auth).json()
        self.assertEqual(changed["frames"][3]["modalities"], urls)
        self.assertIn("threshold=0.8", changed["frames"][3]["segmentation"])
        self.predictor.assert_called_once()
        (self.settings.data_dir / job["id"] / "results" / "t2.npy").unlink()
        legacy = self.client.get(f'/jobs/{job["id"]}/result', headers=auth).json()
        self.assertNotIn("modalities", legacy["frames"][3])

    def test_review_pdf_is_optional_literal_and_transient(self):
        job, auth, _ = self.completed_result(self.submit())
        path = f'/jobs/{job["id"]}/report?threshold=.8'
        marker = "Check <b>edge</b> & compare again"
        review = {"agreement": "Unsure", "notes": marker}
        with self.assertNoLogs(level="WARNING"):
            response = self.client.post(path, headers=auth, json=review)
        self.assertEqual(response.status_code, 200)
        self.assertIn("no-store", response.headers["cache-control"])
        pdf = PdfReader(io.BytesIO(response.content))
        self.assertEqual(len(pdf.pages), 2)
        text = " ".join(" ".join(page.extract_text().split()) for page in pdf.pages)
        for part in ("Entered by the user, not verified", "Unsure", marker, "Threshold used 0.8",
                     "No area was highlighted"):
            self.assertIn(part, text)
        for file in self.settings.data_dir.rglob("*"):
            if file.is_file():
                self.assertNotIn(marker.encode(), file.read_bytes())
        for response in (self.client.get(path, headers=auth),
                         self.client.post(path, headers=auth, json={"notes": "  "})):
            pdf = PdfReader(io.BytesIO(response.content))
            self.assertNotIn("Entered by the user", "".join(page.extract_text() for page in pdf.pages))
        response = self.client.post(path, headers=auth, json={"agreement": "Agree", "notes": "W" * 300})
        pdf = PdfReader(io.BytesIO(response.content))
        self.assertEqual(len(pdf.pages), 2)
        self.assertGreaterEqual("".join(p.extract_text() for p in pdf.pages).count("W"), 300)
        self.predictor.assert_called_once()

    def test_review_rejects_unexpected_fields_and_invalid_credentials(self):
        job, auth, result = self.completed_result(self.submit())
        path = f'/jobs/{job["id"]}/report'
        for data in ({"symptoms": "private"}, {"name": "private"}, {"id": "private"},
                     {"notes": "private" * 50}, {"agreement": "private"}, {"notes": ["private"]}):
            response = self.client.post(path, headers=auth, json=data)
            self.assertEqual(response.status_code, 422)
            self.assertNotIn("private", response.text)
        self.assertEqual(self.client.post(path, headers=auth, json={"notes": "x" * 4200}).status_code, 413)
        self.assertEqual(self.client.post(path, headers={"Authorization": "Bearer wrong"}, json={}).status_code, 404)
        with self.app.state.store.connect() as db:
            db.execute("UPDATE jobs SET updated=0")
        self.assertEqual(self.client.post(path, headers=auth, json={"notes": "private"}).status_code, 404)
        self.assertEqual(self.client.get(result["frames"][0]["modalities"]["flair"]).status_code, 404)

    def test_review_renderer_failure_does_not_expose_notes(self):
        job, auth, _ = self.completed_result(self.submit())
        note = "Sensitive synthetic text"
        with patch("api.build_report", side_effect=RuntimeError(note)), self.assertNoLogs(level="WARNING"):
            response = self.client.post(f'/jobs/{job["id"]}/report', headers=auth, json={"notes": note})
        self.assertEqual(response.status_code, 500)
        self.assertNotIn(note, response.text)

    def test_affine_drives_true_axial_display(self):
        affine = np.array([[0, -2, 0, 10], [0, 0, 3, 20], [4, 0, 0, 30], [0, 0, 0, 1.]])
        _, _, result = self.completed_result(self.submit(nifti_bytes(affine)))
        self.assertEqual(len(result["frames"]), 4)
        image = np.asarray(Image.open(io.BytesIO(self.client.get(result["frames"][1]["segmentation"]).content)))
        self.assertEqual(image.shape[:2], (6, 5))
        self.assertEqual(image[2, 2, 3], 255)
        coronal = result["additionalPlanes"]["coronal"]
        sagittal = result["additionalPlanes"]["sagittal"]
        self.assertEqual(result["shapeVoxels"], [5, 6, 4])
        self.assertEqual(result["initialSlice"], 1)
        self.assertEqual((len(coronal), len(sagittal)), (6, 5))
        for url, expected_shape, pixel in ((coronal[3]["segmentation"], (4, 5), (2, 2)),
                                           (sagittal[2]["segmentation"], (4, 6), (2, 3))):
            overlay = np.asarray(Image.open(io.BytesIO(self.client.get(url).content)))
            self.assertEqual(overlay.shape[:2], expected_shape)
            self.assertEqual(overlay[*pixel, 3], 255)

    def test_report_uses_saved_prediction_and_applied_threshold(self):
        def report_prediction(*args, **kwargs):
            prob, unc, cls = prediction(*args, **kwargs)
            prob[1, 2, 4] = .62  # Highlighted only at the original threshold.
            unc.fill(.1)
            unc[0, 0, 0] = .99  # No original scan signal here.
            unc[1, 2, 3] = .3
            return prob, unc, cls

        self.predictor.side_effect = report_prediction
        scans = {key: ("private-patient-name.nii", nifti_bytes()) for key in ("t1", "t1ce", "t2", "flair")}
        job, auth, original = self.completed_result(self.client.post("/jobs", files=scans, data={"threshold": ".5"}))
        self.assertEqual(original["metrics"]["voxelCount"], 2)
        path = f'/jobs/{job["id"]}'
        directory = self.settings.data_dir / job["id"] / "results"
        before = set(directory.iterdir())
        variant = self.client.get(path + "/result?threshold=.65", headers=auth).json()
        self.assertEqual(variant["metrics"]["voxelCount"], 1)

        card = Path(self.temp.name) / "synthetic-card.json"
        card.write_text(json.dumps({"dataset": "Synthetic test fixture", "split": "held-out test set",
                                    "dice_score": .8125, "test_patients": 123, "high_uncertainty_cutoff": .2}))
        with patch("report.MODEL_CARD", card), patch("report.datetime") as clock:
            instant = datetime(2026, 12, 24, 21, 0, tzinfo=timezone.utc)
            clock.now.side_effect = instant.astimezone
            response = self.client.get(path + "/report?threshold=.65&utc_offset_minutes=330", headers=auth)
        self.assertEqual(response.status_code, 200, response.text[:500])
        self.assertEqual(response.headers["content-type"], "application/pdf")
        self.assertIn('attachment; filename="swin-evdnet-report.pdf"', response.headers["content-disposition"])
        self.assertIn("no-store", response.headers["cache-control"])
        pdf = PdfReader(io.BytesIO(response.content))
        self.assertEqual(len(pdf.pages), 2)
        text = " ".join(" ".join(page.extract_text().split()) for page in pdf.pages)
        for phrase in ("Research use only, not a diagnosis", job["id"], "Threshold used 0.65",
                       "Slices with a highlight 1", "Horizontal slice 4 of 6", "Average inside the highlight 0.300",
                       "Average outside the highlight 0.100", "above the cutoff of 0.2 100.0%",
                       "25 Dec 2026, 02:30 (UTC+05:30)", "These are areas the computer program picked out.",
                       "the program was less sure inside the highlight than outside it.",
                       "Synthetic test fixture", "Test Dice score 0.8125", "Test patients 123", "Dice A score from 0 to 1",
                       "Results for children or other conditions may be wrong.",
                       "Low uncertainty does not mean the result is correct.",
                       "It does not measure the accuracy of this scan", "Questions you can ask your doctor"):
            self.assertIn(phrase, text)
        self.assertTrue(pdf.pages[0].images)
        self.assertTrue(pdf.pages[1].images)
        self.assertNotIn("private-patient-name", text)
        self.assertNotIn(job["accessToken"], text)
        self.assertEqual(set(directory.iterdir()), before)
        self.assertEqual(self.client.get(path + "/result", headers=auth).json(), original)
        self.predictor.assert_called_once()

    def test_report_for_nothing_highlighted_omits_missing_figures(self):
        job, auth, _ = self.completed_result(self.submit(threshold=".9"))
        card = Path(self.temp.name) / "synthetic-card.json"
        card.write_text(json.dumps({"dataset": "Synthetic test fixture", "split": "held-out test set",
                                    "dice_score": None, "test_patients": None, "high_uncertainty_cutoff": None}))
        with patch("report.MODEL_CARD", card):
            response = self.client.get(f'/jobs/{job["id"]}/report', headers=auth)
        self.assertEqual(response.status_code, 200, response.text[:500])
        pdf = PdfReader(io.BytesIO(response.content))
        self.assertEqual(len(pdf.pages), 2)
        text = " ".join(" ".join(page.extract_text().split()) for page in pdf.pages)
        self.assertIn("No area was highlighted", text)
        self.assertIn("Slices with a highlight 0", text)
        self.assertIn("Middle slice", text)
        self.assertIn("Average outside the highlight 0.250", text)
        for phrase in ("Average inside the highlight", "points above the cutoff", "Test Dice score", "Test patients",
                       "Dice A score from 0 to 1", "the program was less sure", "the program was more sure"):
            self.assertNotIn(phrase, text)

    def test_report_says_more_sure_when_inside_uncertainty_is_lower(self):
        def lower_inside(*args, **kwargs):
            prob, unc, cls = prediction(*args, **kwargs)
            unc[1, 2, 3] = .1
            return prob, unc, cls

        self.predictor.side_effect = lower_inside
        job, auth, _ = self.completed_result(self.submit())
        response = self.client.get(f'/jobs/{job["id"]}/report', headers=auth)
        self.assertEqual(response.status_code, 200)
        pdf = PdfReader(io.BytesIO(response.content))
        text = " ".join(pdf.pages[0].extract_text().split())
        self.assertIn("the program was more sure inside the highlight than outside it.", text)

    def test_report_remains_available_for_older_results_without_foreground(self):
        job, auth, _ = self.completed_result(self.submit())
        directory = self.settings.data_dir / job["id"] / "results"
        (directory / "foreground.npy").unlink()
        (directory / "probability.npy").unlink()
        response = self.client.get(f'/jobs/{job["id"]}/report?threshold=.65', headers=auth)
        self.assertEqual(response.status_code, 200, response.text[:500])
        pdf = PdfReader(io.BytesIO(response.content))
        text = " ".join(pdf.pages[0].extract_text().split())
        self.assertIn("Average inside the highlight 0.250", text)
        self.assertNotIn("Average outside the highlight", text)

    def test_report_rejects_wrong_token(self):
        job, auth, _ = self.completed_result(self.submit())
        path = f'/jobs/{job["id"]}/report'
        for headers in (None, {"Authorization": "Bearer wrong"}):
            self.assertEqual(self.client.get(path, headers=headers).status_code, 404)
        self.assertEqual(self.client.get(path + "?token=" + job["accessToken"]).status_code, 404)
        self.assertEqual(self.client.get(path + "?threshold=nan", headers=auth).status_code, 422)
        self.assertEqual(self.client.get(path + "?utc_offset_minutes=841", headers=auth).status_code, 422)

    def test_report_rejects_expired_job(self):
        job, auth, _ = self.completed_result(self.submit())
        with self.app.state.store.connect() as db:
            db.execute("UPDATE jobs SET updated=? WHERE id=?", (time.time() - self.settings.ttl - 1, job["id"]))
        self.assertEqual(self.client.get(f'/jobs/{job["id"]}/report', headers=auth).status_code, 404)

    def test_threshold_updates_metrics_all_planes_and_download_without_replacing_original(self):
        job, auth, original = self.completed_result(self.submit())
        path = f'/jobs/{job["id"]}/result'
        self.assertTrue(original["adjustableThreshold"])
        self.assertEqual(self.client.get(path + "?threshold=.75").status_code, 404)
        self.assertEqual(self.client.get(path + "?threshold=nan", headers=auth).status_code, 422)
        variant = self.client.get(path + "?threshold=.75", headers=auth).json()
        self.assertEqual(variant["threshold"], .75)
        self.assertEqual(variant["metrics"]["voxelCount"], 0)
        self.assertEqual(variant["metrics"]["volumeMl"], 0)
        self.assertEqual(variant["initialSlice"], 3)
        self.assertIsNone(variant["metrics"]["meanUncertainty"])
        self.assertEqual(variant["metrics"]["probabilities"], original["metrics"]["probabilities"])
        self.assertEqual(variant["frames"][3]["uncertainty"], original["frames"][3]["uncertainty"])
        for frames, index in ((variant["frames"], 3), (variant["additionalPlanes"]["coronal"], 2),
                              (variant["additionalPlanes"]["sagittal"], 1)):
            self.assertFalse(frames[index]["hasHighlight"])
            overlay = np.asarray(Image.open(io.BytesIO(self.client.get(frames[index]["segmentation"]).content)))
            self.assertFalse(overlay[:, :, 3].any())
        download = self.client.get(variant["downloads"][0]["url"])
        mask = nib.Nifti1Image.from_bytes(gzip.decompress(download.content))
        self.assertEqual(mask.get_fdata().sum(), 0)
        np.testing.assert_array_equal(mask.affine, np.diag([2, 3, 4, 1]))
        self.assertEqual(self.client.get(path, headers=auth).json(), original)
        private = original["downloads"][0]["url"].replace("mask.nii.gz", "probability.npy")
        self.assertEqual(self.client.get(private).status_code, 404)

    def test_job_status_reports_completed_windows_during_inference(self):
        self.client.__exit__(None, None, None)
        entered, release = threading.Event(), threading.Event()

        def paused(model, x, checkpoint, on_windows):
            on_windows(2, 8)
            entered.set()
            release.wait(5)
            return prediction(model, x, checkpoint, on_windows)

        self.app = create_app(self.settings, model_loader=lambda: object(), predictor=paused)
        self.client = TestClient(self.app).__enter__()
        try:
            job, auth = self.accepted(self.submit())
            self.assertTrue(entered.wait(2))
            status = self.client.get(f'/jobs/{job["id"]}', headers=auth).json()
            self.assertEqual(status["stage"], "inference")
            self.assertEqual(status["progress"], .25)
            self.assertIn("2 of 8", status["message"])
        finally:
            release.set()
        status = self.wait(job, auth)
        self.assertEqual(status["stage"], "completed")
        self.assertIsNone(status["progress"])

    def test_empty_mask_and_gzip(self):
        _, _, result = self.completed_result(self.submit(gzip.compress(nifti_bytes()), threshold=".9", suffix=".nii.gz"))
        self.assertEqual(result["metrics"]["volumeMl"], 0)
        self.assertIsNone(result["metrics"]["meanUncertainty"])

    def test_rejects_invalid_thresholds_and_cleans_uploads(self):
        for value in ("nan", "inf", "0.09", "0.91", "text"):
            self.assertEqual(self.submit(threshold=value).status_code, 422)
        self.assertFalse(any(p.is_dir() for p in self.settings.data_dir.iterdir()))

    def test_rejects_bad_or_truncated_volumes(self):
        for content in (b"not nifti", nifti_bytes()[:-10], nifti_bytes(shape=(4, 5, 6, 2)),
                        nifti_bytes(units="unknown")):
            self.assertEqual(self.submit(content).status_code, 422)
        self.assertEqual(self.submit(b"not gzip", suffix=".nii.gz").status_code, 422)
        self.assertEqual(self.submit(suffix=".exe").status_code, 422)

    def test_upload_error_identifies_the_failed_scan_and_cleans_up(self):
        files = {key: (f"{key}.nii", nifti_bytes()) for key in ("t1", "t1ce", "t2", "flair")}
        files["flair"] = ("flair.nii", b"incomplete")
        response = self.client.post("/jobs", files=files, data={"threshold": ".5"})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["field"], "flair")
        self.assertIsInstance(response.json()["detail"], str)
        self.assertFalse(any(path.is_dir() for path in self.settings.data_dir.iterdir()))

    def test_expansion_limit(self):
        self.assertEqual(self.submit(gzip.compress(b"\0" * (1024**2 + 1)), suffix=".nii.gz").status_code, 413)

    def test_missing_and_duplicate_fields(self):
        self.assertEqual(self.client.post("/jobs", files={"t1": ("a.nii", nifti_bytes())}).status_code, 422)
        files = [(key, ("a.nii", nifti_bytes())) for key in ("t1", "t1", "t2", "flair")]
        self.assertEqual(self.client.post("/jobs", files=files, data={"threshold": ".5"}).status_code, 422)

    def test_origin_and_cors(self):
        self.assertEqual(self.submit(headers={"Origin": "https://untrusted.example"}).status_code, 403)
        self.assertEqual(self.submit(headers={"Origin": "http://testserver"}).status_code, 202)
        response = self.client.options("/jobs", headers={"Origin": "http://localhost:3000",
            "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["access-control-allow-origin"], "http://localhost:3000")
        self.assertNotIn("access-control-allow-origin", self.client.get("/health", headers={"Origin": "https://bad.example"}).headers)

    def test_total_body_limit_without_content_length(self):
        # Small settings avoids allocating a production-sized request in a test.
        small = Settings(data_dir=Path(self.temp.name) / "small", max_file_bytes=128, thresholds_path=None)
        async def oversized():
            yield b"x" * (1024**2 + 1024)
        with TestClient(create_app(small, model_loader=lambda: object(), predictor=prediction)) as client:
            response = client.post("/jobs", content=oversized(),
                                   headers={"Content-Type": "multipart/form-data; boundary=abc"})
            self.assertEqual(response.status_code, 413, response.text)

    def test_queue_cancellation_and_capacity(self):
        self.client.__exit__(None, None, None)
        entered, release = threading.Event(), threading.Event()
        def blocked_loader():
            entered.set()
            release.wait(5)
            return object()
        self.app = create_app(self.settings, model_loader=blocked_loader, predictor=prediction)
        self.client = TestClient(self.app).__enter__()
        try:
            first, auth1 = self.accepted(self.submit())
            self.assertTrue(entered.wait(2))
            second, auth2 = self.accepted(self.submit())
            self.assertEqual(self.submit().status_code, 429)
            self.assertEqual(self.client.get(f'/jobs/{first["id"]}/result', headers=auth1).status_code, 409)
            self.assertEqual(self.client.delete(f'/jobs/{second["id"]}', headers=auth2).status_code, 200)
            self.client.delete(f'/jobs/{first["id"]}', headers=auth1)
        finally:
            release.set()
        self.assertEqual(self.wait(first, auth1)["stage"], "cancelled")
        self.assertEqual(self.wait(second, auth2)["stage"], "cancelled")

    def test_failed_predictor_reports_safe_error(self):
        self.client.__exit__(None, None, None)
        def broken(*args, **kwargs):
            raise RuntimeError("private path and details")
        self.app = create_app(self.settings, model_loader=lambda: object(), predictor=broken)
        self.client = TestClient(self.app).__enter__()
        job, auth = self.accepted(self.submit())
        with self.assertLogs("api", level="ERROR"):
            status = self.wait(job, auth)
        self.assertEqual(status["stage"], "failed")
        self.assertNotIn("private path", status["message"])


class DeviceSelectionTests(unittest.TestCase):
    def test_auto_prefers_cuda_then_mps_then_cpu(self):
        with patch("torch.cuda.is_available", return_value=True) as cuda, \
             patch("torch.backends.mps.is_available", return_value=True) as mps:
            self.assertEqual(select_device().type, "cuda")
            cuda.return_value = False
            self.assertEqual(select_device().type, "mps")
            mps.return_value = False
            self.assertEqual(select_device().type, "cpu")

    def test_explicit_device_never_silently_switches_backends(self):
        with patch("torch.cuda.is_available", return_value=True), \
             patch("torch.backends.mps.is_available", return_value=True):
            self.assertEqual(select_device("mps").type, "mps")
            self.assertEqual(select_device("cpu").type, "cpu")
        with patch("torch.cuda.is_available", return_value=False), \
             patch("torch.backends.mps.is_available", return_value=False):
            for device in ("cuda", "mps"):
                with self.subTest(device=device), self.assertRaisesRegex(RuntimeError, device):
                    select_device(device)
        with self.assertRaisesRegex(ValueError, "SWIN_EVDNET_DEVICE"):
            select_device("unknown")


class StoreTests(unittest.TestCase):
    def test_restart_and_expiry(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            store = JobStore(root, capacity=2, ttl=10)
            job_id, token = store.admit()
            self.assertIsNotNone(store.authorize(job_id, token))
            self.assertIsNone(store.authorize(job_id, "wrong"))
            store.update(job_id, "inference")
            restored = JobStore(root, capacity=2, ttl=10)
            restored.recover()
            self.assertEqual(restored.get(job_id)["stage"], "failed")
            with restored.connect() as db:
                db.execute("UPDATE jobs SET updated=? WHERE id=?", (time.time() - 11, job_id))
            self.assertIsNone(restored.get(job_id))
            restored.cleanup()
            self.assertFalse((root / job_id).exists())


if __name__ == "__main__":
    unittest.main()
