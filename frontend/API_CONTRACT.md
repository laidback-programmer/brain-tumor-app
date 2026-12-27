# Inference API contract

The Next.js frontend talks directly to `NEXT_PUBLIC_API_BASE_URL`, or the current origin when blank. `../api.py` implements this contract using the same inference as the optional Gradio app. Use HTTPS in production. Job state and errors use JSON. Uploads use multipart form data. Report and artifact downloads return binary data. There is no Vercel upload proxy. The optional website `NEXT_PUBLIC_BASE_PATH` affects frontend assets only, not this API origin.

## GET /health

```json
{ "status": "online", "modelReady": false }
```

HTTP 200 means the API can accept jobs. Model readiness is independent: a cold model can load in the worker after submission. An unavailable API should return a non-2xx response.

## POST /jobs

`multipart/form-data`: file fields `t1`, `t1ce`, `t2`, `flair`; numeric string `threshold` (0.10–0.90). Validate all fields on the server. Return HTTP 202 promptly after accepting the upload:

```json
{ "id": "opaque-job-id", "stage": "queued", "cancellable": true, "accessToken": "secret-job-credential" }
```

Stages: `uploading`, `queued`, `loading_model`, `preprocessing`, `inference`, `preparing_results`, `completed`, `failed`, `cancelled`. During segmentation, `progress` is the fraction of completed sliding windows and `message` includes the completed and total counts. Other work is reported by stage. Errors use a non-2xx status and `{ "detail": "Actionable message" }`.

Errors for an individual scan also include `field` (`t1`, `t1ce`, `t2` or `flair`). The upload checklist can display the message next to the affected file.

## Authorization and retention

`POST /jobs` returns an independent random `accessToken` once, distinct from the
public job ID. Send `Authorization: Bearer <accessToken>` for job polling,
cancellation, result retrieval and reports. Missing/wrong credentials return 404. The
frontend keeps the current job credential in the tab's session storage so a
refresh can resume it. Leaving the analysis clears the saved credential. This is
anonymous per-job possession authorization; access to job submission itself needs
your own account/rate policy for a private or public production service.

The server adds `?token=<accessToken>` to each browser-compatible artifact URL.
These are private capability links, valid only while that completed job exists.
Responses use `Cache-Control: no-store`; do not log artifact URL query strings.
Results expire after `API_RETENTION_SECONDS` (default 3600) following completion.
Raw inputs are removed after processing. Single-worker SQLite state persists
across restarts; interrupted jobs explicitly fail rather than silently restart.

## GET /jobs/:id

Return the same job shape without the one-time `accessToken`. The frontend polls serially every 1.5 seconds and backs off after transient failures without resubmitting scans. The same retry behavior applies when retrieving the initial result. Return `cancellable: true` only when DELETE is implemented. Job authorization must be checked on every request.

## DELETE /jobs/:id (optional)

Return a JSON acknowledgement, for example `{ "accepted": true }`. The job must eventually report `cancelled` or its actual completed state. The frontend keeps polling and does not claim that aborting an HTTP request cancels GPU computation.

## GET /jobs/:id/result[?threshold=0.65]

Return this structure only when completed. The following values illustrate the schema, not real model output:

```json
{
  "id": "opaque-job-id",
  "sampleLabel": "Research sample",
  "threshold": 0.5,
  "plane": "Axial",
  "spacingMm": [1, 1, 1],
  "metrics": {
    "volumeMl": 24.812,
    "voxelCount": 24812,
    "meanUncertainty": 0.214,
    "modelBurden": "low",
    "segmentationBurden": "low",
    "probabilities": [0.716, 0.142, 0.142]
  },
  "frames": [
    {
      "index": 78,
      "anatomical": "/artifacts/opaque-job-id/t1-78.png",
      "segmentation": "/artifacts/opaque-job-id/mask-78.png",
      "uncertainty": "/artifacts/opaque-job-id/uncertainty-78.png"
    }
  ],
  "downloads": [
    { "label": "Download mask", "url": "/artifacts/opaque-job-id/mask.nii.gz" }
  ]
}
```

- Class probabilities are fractions ordered low, medium, high and sum to 1.
- `meanUncertainty` is null for an empty threshold mask. The mask rule remains probability > threshold.
- `modelBurden` and optional `segmentationBurden` are separate values. Exact volume thresholds must come from the checkpoint's training metadata, not this documentation or demo fixtures.
- `plane`, `index` and spacing must reflect the actual reference affine and chosen display orientation. No assumption that axis 0 is axial.
- The top-level `frames` remain axial. New jobs also return `additionalPlanes.coronal` and `additionalPlanes.sagittal` with the same frame shape. `shapeVoxels` and `spacingMm` use canonical RAS axis order. `oblique` identifies acquisition slices that have not been resampled onto orthogonal world planes.
- Each new frame has a `modalities` object with authorized PNG URLs for `t1`, `t1ce`, `t2` and `flair`. T1 uses the existing `anatomical` URL. The other images are rendered on demand from temporary 8-bit display volumes aligned to T1 before normalization. All four share the frame's segmentation URL. Older jobs can omit this object.
- `initialSlice` recommends the axial frame with the most highlighted voxels. An empty mask defaults to the middle frame. Clients use the middle frame if the field is missing.
- When `adjustableThreshold` is true, pass an optional finite threshold in [0.10, 0.90]. The response updates mask-derived measurements, and the segmentation overlays and mask download carry the same threshold as a URL query parameter. The result uses the saved probability and uncertainty volumes. It leaves the original result and model burden probabilities available. Older retained jobs can use their saved float32 maps and keep the original axial frame set.
- Segmentation and uncertainty images are optional **transparent overlays**, spatially aligned with the anatomical image. If the backend provides only a composite image, return `frames: []` and `compositeImage: "..."`. The frontend disables layer controls in that case.
- All frames share the same display orientation. They represent the provided slice indices; the frontend never pretends a missing slice exists.
- Asset URLs may be absolute HTTPS URLs or backend-relative paths. Use short-lived signed URLs for private assets, or another browser-image-compatible authorization mechanism. The image renderer cannot attach a secret Authorization header.
- `downloads` and `spacingMm` are optional. Only return downloads for existing authorized artifacts.
- Return finite, nonnegative measurements. The client rejects malformed results rather than showing fake values.

## GET /jobs/:id/report[?threshold=0.65&utc_offset_minutes=330]

Send the job bearer token and the threshold returned by the currently displayed
result. Without a threshold parameter, the backend uses the original job
threshold. The client sends the browser's current offset east of UTC in
minutes for the report date. Omit the offset to use UTC. For a completed job,
the endpoint returns an `application/pdf`
attachment with `Cache-Control: no-store`. It reads saved predictions and
images, without loading or running the model. Unavailable, unauthorized or
expired jobs return 404, incomplete jobs return 409, and invalid thresholds
return 422. The endpoint can return 429 while another result operation is running.

Report testing figures and the optional validation cutoff come from
`../model_card.json`. Null values are omitted. The cutoff uses the raw 0-to-1
segmentation uncertainty scale. New jobs retain a private foreground mask to
exclude empty background from the outside-highlight measurements. Older jobs
without this mask can still export their other report measurements.

## POST /jobs/:id/report[?threshold=0.65&utc_offset_minutes=330]

Clinician review uses the same authentication, applied threshold, date offset
and response as GET. Send only filled fields in a JSON body of at most 4096 bytes.

```json
{"agreement":"Unsure","notes":"Check the edge of the highlight again."}
```

Both fields are optional. The allowed choices are `Agree`, `Disagree` and
`Unsure`. Notes are plain text up to 300 characters. The report labels these
entries “Entered by the user, not verified”. With no entries, use GET.
The server rejects extra fields. History stays in the browser's current review
and never enters either request. Keep request bodies out of proxy and application
logs. The server renders the PDF in memory and saves no review data.

## Backend responsibilities

Load verified weights once per worker, preserve preprocessing and model architecture, enforce upload/expanded-volume limits, control GPU concurrency, securely store jobs, and expire patient data/results. Configure CORS for the exact frontend origin. Per-job bearer credentials are included by this adapter; restrict submission separately for a private backend. Implement durable job handling for restarts/multiple workers.


## Implementation limits

The supplied service bounds streamed request bodies before multipart parsing,
checks each file and its expanded NIfTI size, validates positive bounded dimensions,
real numeric payload length, finite nonsingular affine, and explicit mm spatial
units. It accepts only the four expected files and one finite threshold field.
The defaults are 256 MiB per uploaded/expanded modality, 24 million voxels and
1024 voxels per axis. See `../.env.api.example` for overrides.

One worker serializes model inference and a bounded queue defaults to three jobs
including uploads/active processing. Full queues return 429. Cancellation is
cooperative between inference crops and rendering slices. Downloads retain the
native reference affine; axial, coronal and sagittal display layers follow canonical RAS,
with acquisition obliquity identified. Optional segmentation burden requires
actual training metadata via `THRESHOLDS_PATH`; historical UI constants are not
silently treated as verified metadata.
