"""Create a plain-language PDF from a completed job's retained results."""
from datetime import datetime, timedelta, timezone
from io import BytesIO
import json
from pathlib import Path
from xml.sax.saxutils import escape

import nibabel as nib
import numpy as np
from matplotlib.cm import ScalarMappable
from matplotlib.figure import Figure
from matplotlib.ticker import MaxNLocator
from PIL import Image as ScanImage
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.platypus import Image, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from artifacts import (FOREGROUND_MASK, display_orientation, display_slice, mask_overlay,
                       preferred_axial_slice, saved_prediction)

MODEL_CARD = Path(__file__).with_name("model_card.json")
UNCERTAINTY_BINS = np.linspace(0, 1, 21)
PAGE_MARGIN = 42
CONTENT_WIDTH = A4[0] - 2 * PAGE_MARGIN - 12


def read_model_card():
    try:
        card = json.loads(MODEL_CARD.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return card if isinstance(card, dict) else {}


def fraction(value):
    return value if type(value) in (int, float) and 0 <= value <= 1 else None


def saved_mask(directory, threshold, original_threshold):
    if (directory / "probability.nii.gz").is_file():
        reference, probability = saved_prediction(directory)
        return reference, probability > threshold
    if threshold == original_threshold:
        reference = nib.load(directory / "mask.nii.gz")
        return reference, np.asarray(reference.dataobj) != 0
    raise FileNotFoundError("Saved probability data is required for this threshold.")


def figure_image(figure, height):
    buffer = BytesIO()
    figure.savefig(buffer, format="png", dpi=170)
    buffer.seek(0)
    return Image(buffer, width=CONTENT_WIDTH, height=height)


def scan_crop(visible):
    rows = np.flatnonzero(visible.any(axis=1))
    if not rows.size:
        return np.s_[:, :]
    columns = np.flatnonzero(visible.any(axis=0))
    margin = max(1, round(.05 * max(rows[-1] - rows[0] + 1, columns[-1] - columns[0] + 1)))
    return np.s_[max(0, rows[0] - margin):rows[-1] + margin + 1,
                 max(0, columns[0] - margin):columns[-1] + margin + 1]


def scan_panel(directory, index, mask, uncertainty, foreground, aspect):
    path = directory / f"anatomical-{index}.png"
    if not path.is_file():
        return None
    with ScanImage.open(path) as source:
        anatomy = np.asarray(source.convert("L"))
    if foreground is None and uncertainty is not None:
        # Older jobs already have a display alpha channel for this slice.
        old_overlay = directory / f"uncertainty-{index}.png"
        if old_overlay.is_file():
            with ScanImage.open(old_overlay) as source:
                foreground = np.asarray(source.getchannel("A")) != 0
    visible = (foreground if foreground is not None else anatomy != 0) | mask
    crop = scan_crop(visible)
    figure = Figure(figsize=(7.3, 3.05), layout="constrained")
    axes = figure.subplots(1, 3 if uncertainty is not None else 2)
    titles = ("Original scan", "Highlighted area", "Uncertainty map")
    for axis, title in zip(axes, titles):
        axis.imshow(anatomy[crop], cmap="gray", vmin=0, vmax=255, aspect=aspect)
        axis.set_title(title, fontsize=11, color="#17283b")
        axis.set_axis_off()
    axes[1].imshow(mask_overlay(mask[crop]), alpha=.72, aspect=aspect, interpolation="nearest")
    if uncertainty is not None:
        heatmap = axes[2].imshow(np.ma.masked_where(~visible[crop], uncertainty[crop]),
                                 cmap="viridis", vmin=0, vmax=1, aspect=aspect, alpha=.70,
                                 interpolation="nearest")
        key = figure.colorbar(ScalarMappable(norm=heatmap.norm, cmap=heatmap.cmap),
                              ax=axes, orientation="horizontal", shrink=.56,
                              aspect=34, pad=.04, ticks=[0, .5, 1])
        key.set_label("Lower uncertainty                       Higher uncertainty", fontsize=8)
        key.ax.tick_params(labelsize=8)
    return figure_image(figure, 210)


def charts_panel(areas, groups):
    figure = Figure(figsize=(7.3, 2.55), layout="constrained")
    axes = figure.subplots(1, 2) if groups else [figure.subplots()]
    area = axes[0]
    slices = np.arange(1, len(areas) + 1)
    area.fill_between(slices, areas, color="#e7b1bc")
    area.plot(slices, areas, color="#973752", linewidth=1.6, marker="." if len(slices) == 1 else None)
    area.set(title="Highlighted area per slice", xlabel="Slice number", ylabel="Area (square mm)")
    area.set_ylim(bottom=0)
    if len(slices) == 1:
        area.set_xticks([1])
    else:
        area.set_xlim(1, len(slices))
        area.xaxis.set_major_locator(MaxNLocator(integer=True))
    if groups:
        spread = axes[1]
        for label, values, color in groups:
            counts = np.histogram(values, bins=UNCERTAINTY_BINS)[0]
            spread.stairs(100 * counts / values.size, UNCERTAINTY_BINS, label=label, color=color, linewidth=1.5)
        spread.set(title="Spread of uncertainty values", xlabel="Uncertainty (0 to 1)", ylabel="Percent of image points",
                   xlim=(0, 1))
        spread.legend(loc="best", fontsize=7, frameon=False)
    for axis in axes:
        axis.spines[["top", "right"]].set_visible(False)
        axis.grid(axis="y", alpha=.22)
        axis.tick_params(labelsize=8)
        axis.title.set_fontsize(11)
        axis.xaxis.label.set_size(9)
        axis.yaxis.label.set_size(9)
    return figure_image(figure, 180)


def build_report(directory, job_id, threshold, original_threshold, utc_offset_minutes=0, review=None):
    card = read_model_card()
    cutoff = fraction(card.get("high_uncertainty_cutoff"))
    reference, mask = saved_mask(directory, threshold, original_threshold)
    uncertainty_path = directory / "uncertainty.nii.gz"
    uncertainty = (nib.load(uncertainty_path).get_fdata(dtype=np.float32, caching="unchanged")
                   if uncertainty_path.is_file() else None)
    foreground_path = directory / FOREGROUND_MASK
    foreground = np.load(foreground_path, mmap_mode="r", allow_pickle=False) if foreground_path.is_file() else None

    orientation = display_orientation(reference.affine)
    display_mask = nib.orientations.apply_orientation(mask, orientation)
    display_affine = reference.affine @ nib.orientations.inv_ornt_aff(orientation, mask.shape)
    spacing = nib.affines.voxel_sizes(display_affine)
    oblique = not np.allclose(display_affine[:3, :3] / spacing, np.eye(3), atol=1e-3)
    counts = np.count_nonzero(display_mask, axis=(0, 1))
    area_per_point = np.linalg.norm(np.cross(display_affine[:3, 0], display_affine[:3, 1]))
    volume_ml = int(counts.sum()) * abs(float(np.linalg.det(reference.affine[:3, :3]))) / 1000
    slices_with_highlight = int(np.count_nonzero(counts))
    index = preferred_axial_slice(display_mask)

    def on_report_slice(volume):
        if volume is not None:
            return display_slice(nib.orientations.apply_orientation(volume, orientation), "axial", index)
        return None

    scans = scan_panel(directory, index, display_slice(display_mask, "axial", index),
                       on_report_slice(uncertainty), on_report_slice(foreground), spacing[1] / spacing[0])
    inside = uncertainty[mask] if uncertainty is not None and slices_with_highlight else None
    outside = uncertainty[foreground & ~mask] if uncertainty is not None and foreground is not None else None
    groups = [(label, values, color) for label, values, color in
              (("Inside the highlight", inside, "#973752"), ("Outside the highlight", outside, "#186a83"))
              if values is not None and values.size]
    averages = {label: values.mean(dtype=np.float64) for label, values, _ in groups}
    charts = charts_panel(counts * area_per_point, groups)

    styles = getSampleStyleSheet()
    styles["Title"].alignment = 0
    styles["Title"].textColor = colors.HexColor("#17283b")
    styles["Heading2"].textColor = colors.HexColor("#17283b")
    styles["BodyText"].leading = 14
    styles["BodyText"].spaceAfter = 5
    styles.add(ParagraphStyle("ReportCaption", parent=styles["BodyText"], fontSize=9, leading=12,
                              textColor=colors.HexColor("#465667")))

    def paragraph(text, style="BodyText"):
        return Paragraph(text, styles[style])

    def heading(text):
        return paragraph(text, "Heading2")

    volume = "less than 0.01" if 0 < volume_ml < .005 else f"{volume_ml:.2f}"
    warning = Table([[paragraph("<b>Research use only, not a diagnosis</b>")]], colWidths=[CONTENT_WIDTH], style=TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#fff2d5")),
        ("BOX", (0, 0), (-1, -1), .7, colors.HexColor("#b88420")),
        ("TOPPADDING", (0, 0), (-1, -1), 7), ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
    ]))
    local_date = datetime.now(timezone(timedelta(minutes=utc_offset_minutes)))
    story = [paragraph("Swin-EVDNet scan report", "Title"),
             paragraph(f"Report date {local_date:%d %b %Y, %H:%M} ({local_date.tzname()}) &nbsp;&nbsp; Job ID {escape(job_id)}",
                       "ReportCaption"), Spacer(1, 6), warning, Spacer(1, 7), heading("Summary")]
    if slices_with_highlight:
        summary = (f"The highlights appear on {slices_with_highlight} of {len(counts)} slices. "
                   f"The estimated volume is {volume} mL. These are areas the computer program picked out.")
        inside_average = averages.get("Inside the highlight")
        outside_average = averages.get("Outside the highlight")
        if inside_average is not None and outside_average is not None and inside_average != outside_average:
            confidence = "less" if inside_average > outside_average else "more"
            summary += f" On average, the program was {confidence} sure inside the highlight than outside it."
        story.append(paragraph(summary))
    else:
        story.append(paragraph("No area was highlighted at the applied threshold. Zero slices contain a highlight. "
                               "This result alone cannot tell you what is on the scan."))
    if scans is not None:
        reason = "Largest highlighted area" if slices_with_highlight else "Middle slice because no area was highlighted"
        plane = "Angled scan slice" if oblique else "Horizontal slice"
        story.extend([heading("Scan images"), paragraph(f"{plane} {index + 1} of {len(counts)}. {reason}.",
                                                      "ReportCaption"), scans])
    story.extend([heading("Measurements"),
                  paragraph(f"<b>Highlighted volume</b> {volume} mL (millilitres) &nbsp;&nbsp; "
                            f"<b>Threshold used</b> {threshold} &nbsp;&nbsp; "
                            f"<b>Slices with a highlight</b> {slices_with_highlight}"),
                  heading("Uncertainty for this scan"),
                  paragraph("Uncertainty runs from 0 to 1. Higher values mean the model had less evidence.")])
    for label, average in averages.items():
        explanation = ("all points in the highlight" if label == "Inside the highlight" else
                       "points with a signal on the original image, outside the highlight. "
                       "This is an estimate of the rest of the brain")
        story.append(paragraph(f"<b>Average {label.lower()}</b> {average:.3f}. "
                               f"This averages the scores at {explanation}."))
    if inside is not None and cutoff is not None:
        above = 100 * np.count_nonzero(inside > cutoff) / inside.size
        story.append(paragraph(f"<b>Highlighted points above the cutoff of {cutoff}</b> {above:.1f}%. "
                               "This divides the number of highlighted points above the cutoff by all highlighted points."))
    if not slices_with_highlight:
        story.append(paragraph("There are no highlighted points to average.", "ReportCaption"))
    if uncertainty is None:
        story.append(paragraph("The saved uncertainty values are unavailable for this result.", "ReportCaption"))
    elif foreground is None:
        story.append(paragraph("This analysis did not save which points had a scan signal. "
                               "The average outside the highlight is unavailable.", "ReportCaption"))
    if cutoff is None:
        story.append(paragraph("A tested cutoff for high uncertainty is unavailable.", "ReportCaption"))

    if review:
        # User text is literal content, never ReportLab markup or a model finding.
        lines = ["<b>Review notes</b> &nbsp; Entered by the user, not verified"]
        if review.get("agreement"):
            lines.append(f"Agreement with the highlight: {escape(review['agreement'])}")
        if review.get("notes"):
            lines.append(escape(review["notes"]))
        story.extend([Spacer(1, 5), paragraph("<br/>".join(lines), "ReportCaption")])

    story.extend([PageBreak(), heading("Graphs"), charts])
    captions = [paragraph("Find a slice number along the bottom and look up to see how much was highlighted.",
                          "ReportCaption")]
    if groups:
        captions.append(paragraph("A higher line means more image points had uncertainty in that range.",
                                  "ReportCaption"))
    story.append(Table([captions], colWidths=[CONTENT_WIDTH / len(captions)] * len(captions),
                       style=[("VALIGN", (0, 0), (-1, -1), "TOP")]))
    if not groups:
        story.append(paragraph("There are no saved uncertainty groups to plot.", "ReportCaption"))
    story.append(heading("How well the model did in testing"))
    dataset = card.get("dataset")
    if isinstance(dataset, str) and dataset.strip():
        story.append(paragraph(f"<b>Dataset</b> {escape(dataset.strip())}"))
    held_out = card.get("split") == "held-out test set"
    dice = fraction(card.get("dice_score")) if held_out else None
    patients = card.get("test_patients") if held_out else None
    if dice is not None:
        story.append(paragraph(f"<b>Test Dice score</b> {dice:.4f} out of 1"))
    if type(patients) is int and patients > 0:
        story.append(paragraph(f"<b>Test patients</b> {patients:,}"))
    if dice is None and not (type(patients) is int and patients > 0):
        story.append(paragraph("Verified numerical test results are unavailable."))
    story.append(paragraph("Testing measures performance on a separate group of scans. It does not measure the accuracy of this scan."))
    story.extend([heading("Glossary"),
                  paragraph("<b>MRI</b> Magnetic resonance imaging. It uses magnets and radio waves to make pictures inside the body."),
                  paragraph("<b>Slice</b> One flat picture from a stack of scan images.")])
    if dice is not None:
        story.append(paragraph("<b>Dice</b> A score from 0 to 1 that measures how much two marked areas overlap. "
                               "Higher scores mean more overlap."))
    story.extend([paragraph("<b>Uncertainty</b> A score that shows how little evidence the model had at a point in the scan."),
                  paragraph("<b>Threshold</b> The setting a point's model score must exceed to be highlighted."),
                  heading("Limitations"),
                  paragraph("The model can miss areas or mark extra areas. The scan quality and the selected threshold "
                            "can change the highlight. A doctor can explain the scan in the context of your care."),
                  paragraph("This model was trained only on adult glioma scans. Results for children or other conditions may be wrong. "
                            "Low uncertainty does not mean the result is correct."),
                  heading("Questions you can ask your doctor"),
                  paragraph("What does the original scan show? Is the highlighted area relevant? "
                            "Would any follow-up be useful?")])

    def footer(canvas, doc):
        canvas.setFont("Helvetica", 9)
        canvas.setFillColor(colors.HexColor("#465667"))
        canvas.drawString(PAGE_MARGIN, 29, "Swin-EVDNet  /  Research use only")
        canvas.drawRightString(A4[0] - PAGE_MARGIN, 29, f"Page {doc.page}")

    pdf = BytesIO()
    SimpleDocTemplate(pdf, pagesize=A4, leftMargin=PAGE_MARGIN, rightMargin=PAGE_MARGIN,
                      topMargin=36, bottomMargin=43, title="Swin-EVDNet scan report").build(
        story, onFirstPage=footer, onLaterPages=footer)
    return pdf.getvalue()
