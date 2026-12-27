"""Aligned display layers and original-grid research downloads."""
from __future__ import annotations

import gzip
import io
import json
from pathlib import Path

import nibabel as nib
import numpy as np
from matplotlib import colormaps
from PIL import Image
from scipy.ndimage import distance_transform_edt

CLASS_NAMES = ("low", "medium", "high")
PLANE_AXES = {"axial": 2, "coronal": 1, "sagittal": 0}
FOCUS_MARGIN_MM = 8.0
FOREGROUND_MASK = "foreground.npy"


def mask_metrics(mask, uncertainty, affine, burden_thresholds):
    count = int(mask.sum())
    volume_ml = count * abs(float(np.linalg.det(affine[:3, :3]))) / 1000
    metrics = {
        "volumeMl": volume_ml,
        "voxelCount": count,
        "meanUncertainty": float(uncertainty[mask].mean(dtype=np.float64)) if count else None,
    }
    if burden_thresholds is not None:
        metrics["segmentationBurden"] = CLASS_NAMES[int(np.digitize(volume_ml, burden_thresholds, right=False))]
    return metrics


def native_image(reference, array, dtype):
    header = reference.header.copy()
    header.set_data_dtype(dtype)
    image = reference.__class__(array.astype(dtype, copy=False), reference.affine, header)
    image.set_qform(*reference.get_qform(coded=True))
    image.set_sform(*reference.get_sform(coded=True))
    image.header.set_slope_inter(1, 0)
    image.header.set_intent("none")
    return image


def display_orientation(affine):
    return nib.orientations.ornt_transform(
        nib.io_orientation(affine), nib.orientations.axcodes2ornt(("R", "A", "S"))
    )


def display_slice(volume, plane, index):
    key = [slice(None)] * 3
    key[PLANE_AXES[plane]] = index
    return np.rot90(volume[tuple(key)])


def preferred_axial_slice(display_mask):
    counts = np.count_nonzero(display_mask, axis=(0, 1))
    middle = len(counts) // 2
    if not counts.any():
        return middle
    candidates = np.flatnonzero(counts == counts.max())
    return int(candidates[np.argmin(np.abs(candidates - middle))])


def mask_overlay(mask):
    rgba = np.zeros((*mask.shape, 4), dtype=np.uint8)
    rgba[mask] = (240, 112, 137, 255)
    return rgba


def saved_prediction(directory):
    reference = nib.load(directory / "probability.nii.gz")
    exact = directory / "probability.npy"
    # Older jobs retain only the public float32 NIfTI.
    probability = np.load(exact, mmap_mode="r") if exact.is_file() else reference.get_fdata()
    return reference, probability


def threshold_metrics(directory, threshold, burden_thresholds):
    reference, probability = saved_prediction(directory)
    uncertainty = nib.load(directory / "uncertainty.nii.gz").get_fdata(dtype=np.float32, caching="unchanged")
    mask = probability > threshold
    display_mask = nib.orientations.apply_orientation(mask, display_orientation(reference.affine))
    presence = {
        plane: display_mask.any(axis=tuple(other for other in range(3) if other != axis))
        for plane, axis in PLANE_AXES.items()
    }
    return mask_metrics(mask, uncertainty, reference.affine, burden_thresholds), preferred_axial_slice(display_mask), presence


def threshold_mask_download(directory, threshold):
    reference, probability = saved_prediction(directory)
    mask = native_image(reference, probability > threshold, np.uint8)
    return gzip.compress(mask.to_bytes(), compresslevel=3)


def threshold_mask_slice(directory, threshold, plane, index):
    reference, probability = saved_prediction(directory)
    display = nib.orientations.apply_orientation(probability, display_orientation(reference.affine))
    if not 0 <= index < display.shape[PLANE_AXES[plane]]:
        raise IndexError("Slice is out of range.")
    return display_slice(display, plane, index) > threshold


def png_bytes(layer):
    buffer = io.BytesIO()
    Image.fromarray(layer).save(buffer, format="PNG", compress_level=1)
    return buffer.getvalue()


def display_window(volume, foreground):
    values = volume[foreground]
    lo, hi = np.percentile(values, [1, 99]) if values.size else (0., 1.)
    return lo, max(float(hi - lo), 1e-6)


def save_display_volume(directory, modality, volume, affine):
    """One private 8-bit volume per extra sequence, shared by all three planes."""
    visible = np.isfinite(volume) & (volume != 0)
    lo, scale = display_window(volume, visible)
    gray = np.zeros(volume.shape, dtype=np.uint8)
    gray[visible] = (np.clip((volume[visible] - lo) / scale, 0, 1) * 255).astype(np.uint8)
    canonical = nib.orientations.apply_orientation(gray, display_orientation(affine))
    np.save(directory / f"{modality}.npy", canonical, allow_pickle=False)


def modality_slice(directory, modality, plane, index):
    volume = np.load(directory / f"{modality}.npy", mmap_mode="r", allow_pickle=False)
    return png_bytes(display_slice(volume, plane, index))


def threshold_overlay(directory, threshold, plane, index):
    return png_bytes(mask_overlay(threshold_mask_slice(directory, threshold, plane, index)))


def focused_uncertainty(path, directory, plane, index, threshold=None):
    with Image.open(path) as image:
        layer = np.array(image.convert("RGBA"))
    if threshold is None:
        mask_path = directory / path.name.replace("uncertainty-", "segmentation-", 1)
        with Image.open(mask_path) as image:
            mask = np.asarray(image.getchannel("A")) != 0
    else:
        mask = threshold_mask_slice(directory, threshold, plane, index)

    if mask.any():
        reference = nib.load(directory / "probability.nii.gz")
        orientation = display_orientation(reference.affine)
        affine = reference.affine @ nib.orientations.inv_ornt_aff(orientation, reference.shape)
        spacing = nib.affines.voxel_sizes(affine)
        # display_slice rotates each plane, so image rows use the second volume axis.
        sampling = tuple(spacing[axis] for axis in reversed(range(3)) if axis != PLANE_AXES[plane])
        distance = distance_transform_edt(~mask, sampling=sampling)
        visibility = np.clip(2 * (1 - distance / FOCUS_MARGIN_MM), 0, 1)
        layer[:, :, 3] = np.rint(layer[:, :, 3] * visibility).astype(np.uint8)
    else:
        layer[:, :, 3] = 0
    return png_bytes(layer)


def save_results(output: Path, job_id, threshold, reference, prob, unc, cls_alpha,
                 burden_thresholds=None, checkpoint=lambda: None):
    output.mkdir(mode=0o700, exist_ok=True)
    prob, unc, cls_alpha = np.asarray(prob), np.asarray(unc), np.asarray(cls_alpha)
    if prob.shape != reference.shape[:3] or unc.shape != prob.shape or cls_alpha.shape != (3,):
        raise ValueError("Inference returned unexpected output shapes.")
    if (not all(np.isfinite(a).all() for a in (prob, unc, cls_alpha))
            or np.any((prob < 0) | (prob > 1)) or np.any((unc < 0) | (unc > 1))
            or np.any(cls_alpha <= 0)):
        raise ValueError("Inference returned invalid evidence values.")

    mask = prob > threshold
    # Keep the precision used for thresholding and allow direct access to a single slice.
    np.save(output / "probability.npy", prob, allow_pickle=False)
    metrics = mask_metrics(mask, unc, reference.affine, burden_thresholds)
    metrics.update(modelBurden=CLASS_NAMES[int(cls_alpha.argmax())], probabilities=(cls_alpha / cls_alpha.sum()).tolist())

    for name, array, dtype in (("mask", mask, np.uint8), ("probability", prob, np.float32),
                               ("uncertainty", unc, np.float32)):
        checkpoint()
        nib.save(native_image(reference, array, dtype), output / f"{name}.nii.gz")

    anatomy = reference.get_fdata(dtype=np.float32, caching="unchanged")
    foreground = np.isfinite(anatomy) & (anatomy != 0)
    np.save(output / FOREGROUND_MASK, foreground, allow_pickle=False)
    orientation = display_orientation(reference.affine)
    anatomy, display_foreground, display_mask, display_unc = [
        nib.orientations.apply_orientation(a, orientation)
        for a in (anatomy, foreground, mask, unc)
    ]
    canonical_affine = reference.affine @ nib.orientations.inv_ornt_aff(orientation, prob.shape)
    spacing = nib.affines.voxel_sizes(canonical_affine).tolist()
    lo, scale = display_window(anatomy, display_foreground)
    planes = {}
    for plane, axis in PLANE_AXES.items():
        frames = []
        for index in range(anatomy.shape[axis]):
            checkpoint()
            base = display_slice(anatomy, plane, index)
            visible_anatomy = display_slice(display_foreground, plane, index)
            gray = np.zeros(base.shape, dtype=np.uint8)
            gray[visible_anatomy] = (np.clip((base[visible_anatomy] - lo) / scale, 0, 1) * 255).astype(np.uint8)
            section = display_slice(display_mask, plane, index)
            segmentation = mask_overlay(section)
            uncertainty = colormaps["viridis"](display_slice(display_unc, plane, index), bytes=True).copy()
            uncertainty[:, :, 3] = np.where(visible_anatomy | section, 255, 0)
            frame = {"index": index, "hasHighlight": bool(section.any())}
            suffix = str(index) if plane == "axial" else f"{plane}-{index}"
            layers = {"anatomical": gray, "segmentation": segmentation, "uncertainty": uncertainty}
            for key, array in layers.items():
                name = f"{key}-{suffix}.png"
                Image.fromarray(array).save(output / name, compress_level=1)
                frame[key] = f"/artifacts/{job_id}/{name}"
            frames.append(frame)
        planes[plane] = frames

    directions = canonical_affine[:3, :3] / np.asarray(spacing)
    oblique = not np.allclose(directions, np.eye(3), atol=1e-3)
    result = {
        "id": job_id, "sampleLabel": "Uploaded research sample", "threshold": threshold,
        "plane": "Axial (oblique acquisition)" if oblique else "Axial",
        "oblique": oblique, "spacingMm": spacing, "shapeVoxels": anatomy.shape, "metrics": metrics,
        "initialSlice": preferred_axial_slice(display_mask),
        "frames": planes["axial"], "additionalPlanes": {p: planes[p] for p in ("coronal", "sagittal")},
        "downloads": [{"label": f"Download {label}", "url": f"/artifacts/{job_id}/{name}.nii.gz"}
                      for name, label in (("mask", "mask"), ("probability", "probability"), ("uncertainty", "uncertainty"))],
        "burdenThresholdsMl": burden_thresholds,
    }
    (output / "result.json").write_text(json.dumps(result, allow_nan=False))
    return result
