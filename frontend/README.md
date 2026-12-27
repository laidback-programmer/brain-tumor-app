# Swin-EVDNet Next.js frontend

Next.js App Router + React + TypeScript research workstation. The guided flow
offers a synthetic sample and leads users from scan selection to results.
Filename matching suggests scan types locally, and the Python API in
`../api.py` validates the four assigned scans on submission.

## Local development

Use Node.js 22.12+ and start the backend from the repository root:

```bash
bash run_local_api.sh
```

In a second terminal:

```bash
cd frontend
npm ci
cp -n .env.example .env.local
npm run dev
```

Open http://localhost:3000. Local frontend configuration:

```dotenv
NEXT_PUBLIC_API_BASE_URL=http://localhost:8000
NEXT_PUBLIC_MAX_FILE_MB=256
NEXT_PUBLIC_BASE_PATH=
```

- Empty API URL uses the current origin, for the combined Docker app.
- Use `NEXT_PUBLIC_API_BASE_URL=disabled` for a deliberately disconnected demo.
- `NEXT_PUBLIC_*` settings are public and fixed at build time; never store secrets
  in them. Restart development or rebuild after a change.
- An analysis returns a separate bearer credential. The adapter keeps it in
  page memory and sends it for polling, cancellation and result retrieval.
  Reloading loses access through this UI. Private result URLs expire with the
  backend's retention window. No credential is embedded in frontend source.
- Review opens with a highlighted axial view when a mask is available. Choose
  **Uncertainty** to see the heatmap and its scale directly under the scan.
  **Advanced tools** contains alternate planes, comparison, zoom, and opacity.
- **Advanced tools → Apply threshold** updates the completed result
  and mask download from its saved prediction. The demo updates locally.

## Validate and preview

```bash
npm test
npm run typecheck
npm run build
npm run preview
```

Static export is written to `out/`; the preview server runs at
http://localhost:3000. Use `PORT=4173 npm run preview` to change its port, and
include that exact origin in backend `API_ALLOWED_ORIGINS` if using real analysis.
Google Fonts load in the browser with system fallbacks; builds need no font download.

## Serving and deployment

The root Dockerfile builds this website and serves it alongside the Python API
at port 7860, using a blank API URL. Build the root image to run both services.
The optional Gradio UI can still run separately.

For a separate Vercel frontend, choose the Next.js preset, set Root Directory to
`frontend`, use `npm ci` and `npm run build`, and configure
`NEXT_PUBLIC_API_BASE_URL` to the HTTPS Python service. The Python API is not a
Vercel function. Set its `API_ALLOWED_ORIGINS` to your actual website origin.
Protect private deployments with your own access controls; anonymous per-job
capabilities do not restrict who may submit new work.

For GitHub Pages, build with `NEXT_PUBLIC_BASE_PATH=/repository-name` and publish
`out/`, including `.nojekyll`. Use an empty base path for a root domain. The
backend URL is independent of the website base path. The combined Python static
server is intended for a root-path build.

See [API_CONTRACT.md](./API_CONTRACT.md) and the root README for validation,
limits, retention, single-worker persistence and configuration. Real MRI/model
verification requires data and a checkpoint; the offline tests use synthetic
inputs and predictions.
