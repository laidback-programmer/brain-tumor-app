import { MODALITIES, STAGES, type AnalysisResult, type Files, type Health, type ImageFrame, type Job, type ReviewNotes } from './types.ts';

const configuredBase = (process.env.NEXT_PUBLIC_API_BASE_URL ?? '').trim();
export const API_BASE = configuredBase === 'disabled' ? '' : configuredBase.replace(/\/+$/, '');
export const hasBackend = configuredBase !== 'disabled';
export type JobCredential = { id: string; accessToken: string };

// Keep possession credentials separate from the job status and result objects.
const jobTokens = new Map<string, string>();
export function getJobCredential(id: string): JobCredential | undefined {
  const accessToken = jobTokens.get(id);
  return accessToken ? { id, accessToken } : undefined;
}
export function restoreJobCredential({ id, accessToken }: JobCredential): void {
  jobTokens.set(id, accessToken);
}
function authorization(id: string): Record<string, string> {
  const token = jobTokens.get(id);
  if (!token) throw new Error('This analysis session is unavailable. Please submit the scans again.');
  return { Authorization: `Bearer ${token}` };
}

function endpoint(path: string): string { return `${API_BASE}${path}`; }
export class HttpError extends Error {
  constructor(readonly status: number, detail: string, readonly field?: (typeof MODALITIES)[number]) { super(detail); }
}
class TransportError extends Error {}
async function requestResponse(path: string, signal: AbortSignal, init?: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(endpoint(path), { ...init, signal, headers: { Accept: 'application/json', ...init?.headers } });
  } catch (error) {
    if (error instanceof TypeError) throw new TransportError('Could not reach the inference service.');
    throw error;
  }
  if (!response.ok) {
    let detail = `The inference service returned ${response.status}. Please try again.`;
    const body = await response.json().catch(() => null);
    if (typeof body?.detail === 'string') detail = body.detail;
    throw new HttpError(response.status, detail, MODALITIES.find(field => field === body?.field));
  }
  return response;
}
async function request(path: string, signal: AbortSignal, init?: RequestInit): Promise<unknown> {
  const response = await requestResponse(path, signal, init);
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof TypeError) throw new TransportError('The connection dropped while reading the response.');
    throw error;
  }
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid response from the inference service.');
  return value as Record<string, unknown>;
}
export function safeAssetUrl(value: unknown): string {
  if (typeof value !== 'string') throw new Error('The service returned an invalid asset URL.');
  const url = new URL(value, `${API_BASE || globalThis.location?.origin || 'http://localhost'}/`);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Unsupported asset URL protocol.');
  return url.href;
}
export async function checkHealth(signal: AbortSignal): Promise<Health> {
  const data = record(await request('/health', signal));
  if (data.status !== 'online' || typeof data.modelReady !== 'boolean') throw new Error('The inference service is not ready.');
  return { status: 'online', modelReady: data.modelReady };
}
export function parseJob(value: unknown): Job {
  const data = record(value);
  if (typeof data.id !== 'string' || ![...STAGES, 'failed', 'cancelled'].includes(data.stage as never)) throw new Error('Invalid job status from the inference service.');
  return { id: data.id, stage: data.stage as Job['stage'], message: typeof data.message === 'string' ? data.message : undefined,
    progress: typeof data.progress === 'number' && Number.isFinite(data.progress) ? Math.max(0, Math.min(1, data.progress)) : undefined,
    cancellable: data.cancellable === true };
}
export async function submitJob(files: Files, threshold: number, signal: AbortSignal): Promise<Job> {
  const form = new FormData();
  for (const key of MODALITIES) { if (!files[key]) throw new Error('Select all four modalities.'); form.append(key, files[key]!); }
  form.append('threshold', String(threshold));
  const response = record(await request('/jobs', signal, { method: 'POST', body: form }));
  const job = parseJob(response);
  if (typeof response.accessToken !== 'string' || !response.accessToken) throw new Error('Missing analysis access credential.');
  restoreJobCredential({ id: job.id, accessToken: response.accessToken });
  return job;
}
export async function getJob(id: string, signal: AbortSignal): Promise<Job> {
  return parseJob(await request(`/jobs/${encodeURIComponent(id)}`, signal, { headers: authorization(id) }));
}
export async function cancelJob(id: string, signal: AbortSignal): Promise<void> {
  await request(`/jobs/${encodeURIComponent(id)}`, signal, { method: 'DELETE', headers: authorization(id) });
}
export async function getResult(id: string, signal: AbortSignal, threshold?: number): Promise<AnalysisResult> {
  const query = threshold === undefined ? '' : `?threshold=${encodeURIComponent(threshold)}`;
  return parseResult(await request(`/jobs/${encodeURIComponent(id)}/result${query}`, signal, { headers: authorization(id) }));
}

export async function getReport(id: string, threshold: number, signal: AbortSignal, review?: ReviewNotes): Promise<Blob> {
  const query = new URLSearchParams({
    threshold: String(threshold),
    utc_offset_minutes: String(-new Date().getTimezoneOffset()),
  });
  // Explicit allowlist. Never serialize the history or add review text to a URL.
  const agreement = review?.agreement;
  const notes = review?.notes?.trim() || undefined;
  const annotated = Boolean(agreement || notes);
  const response = await requestResponse(`/jobs/${encodeURIComponent(id)}/report?${query}`, signal, {
    headers: { ...authorization(id), Accept: 'application/pdf', ...(annotated && { 'Content-Type': 'application/json' }) },
    ...(annotated && { method: 'POST', body: JSON.stringify({ agreement, notes }), redirect: 'error' }),
  });
  if (response.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/pdf') {
    throw new Error('The inference service did not return a PDF.');
  }
  const report = await response.blob();
  if (!report.size) throw new Error('The inference service returned an empty report.');
  return report;
}

export async function retryJobRead<T>(read: (signal: AbortSignal) => Promise<T>, signal: AbortSignal,
  onRetry: (attempt: number) => void, wait = delay): Promise<T> {
  let backoff = 1500;
  let retries = 0;
  while (true) {
    signal.throwIfAborted();
    const attempt = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
    try {
      const value = await read(attempt);
      signal.throwIfAborted();
      if (retries) onRetry(0);
      return value;
    } catch (error) {
      signal.throwIfAborted();
      const temporary = attempt.aborted || error instanceof TransportError ||
        (error instanceof HttpError && (error.status >= 500 || [408, 429].includes(error.status)));
      if (!temporary) throw error;
      onRetry(++retries);
      await wait(backoff, signal);
      backoff = Math.min(backoff * 2, 12000);
    }
  }
}

function parseFrames(values: unknown): ImageFrame[] {
  if (!Array.isArray(values)) throw new Error('Invalid slice list.');
  return values.map(value => {
    const frame = record(value);
    if (typeof frame.index !== 'number' || !Number.isSafeInteger(frame.index) || frame.index < 0) throw new Error('Invalid slice index.');
    const scans = frame.modalities === undefined ? undefined : record(frame.modalities);
    const modalities = scans && MODALITIES.every(key => scans[key])
      ? { t1: safeAssetUrl(scans.t1), t1ce: safeAssetUrl(scans.t1ce), t2: safeAssetUrl(scans.t2), flair: safeAssetUrl(scans.flair) }
      : undefined;
    return { index: frame.index, anatomical: safeAssetUrl(frame.anatomical), modalities,
      segmentation: frame.segmentation ? safeAssetUrl(frame.segmentation) : undefined,
      uncertainty: frame.uncertainty ? safeAssetUrl(frame.uncertainty) : undefined };
  });
}
export function parseResult(value: unknown): AnalysisResult {
  const data = record(value);
  const metrics = record(data.metrics);
  const probabilities = metrics.probabilities;
  const burdens = ['low', 'medium', 'high'];
  if (typeof data.id !== 'string' || typeof data.sampleLabel !== 'string' || typeof data.plane !== 'string' ||
      typeof data.threshold !== 'number' || !Number.isFinite(data.threshold) || data.threshold < .1 || data.threshold > .9 ||
      typeof metrics.volumeMl !== 'number' || !Number.isFinite(metrics.volumeMl) || metrics.volumeMl < 0 ||
      typeof metrics.voxelCount !== 'number' || !Number.isSafeInteger(metrics.voxelCount) || metrics.voxelCount < 0 ||
      !(metrics.meanUncertainty === null || (typeof metrics.meanUncertainty === 'number' && Number.isFinite(metrics.meanUncertainty) && metrics.meanUncertainty >= 0 && metrics.meanUncertainty <= 1)) ||
      !burdens.includes(String(metrics.modelBurden)) ||
      (metrics.segmentationBurden !== undefined && !burdens.includes(String(metrics.segmentationBurden))) ||
      !Array.isArray(probabilities) || probabilities.length !== 3 ||
      !probabilities.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) ||
      Math.abs(probabilities.reduce((a: number, b: number) => a + b, 0) - 1) > .01 || !Array.isArray(data.frames)) {
    throw new Error('The inference service returned incomplete or invalid result measurements.');
  }
  const frames = parseFrames(data.frames);
  const planes = data.additionalPlanes === undefined ? undefined : record(data.additionalPlanes);
  const additionalPlanes = planes ? {
    coronal: planes.coronal === undefined ? undefined : parseFrames(planes.coronal),
    sagittal: planes.sagittal === undefined ? undefined : parseFrames(planes.sagittal),
  } : undefined;
  if (!frames.length && !data.compositeImage) throw new Error('No result images were returned.');
  const spacing = data.spacingMm;
  if (spacing !== undefined && (!Array.isArray(spacing) || spacing.length !== 3 || !spacing.every(v => typeof v === 'number' && Number.isFinite(v) && v > 0))) throw new Error('Invalid voxel spacing.');
  const shape = data.shapeVoxels;
  if (shape !== undefined && (!Array.isArray(shape) || shape.length !== 3 || !shape.every(v => Number.isSafeInteger(v) && v > 0))) throw new Error('Invalid volume dimensions.');
  return { id: data.id, sampleLabel: data.sampleLabel, plane: data.plane, threshold: data.threshold,
    metrics: metrics as unknown as AnalysisResult['metrics'], frames, spacingMm: spacing as AnalysisResult['spacingMm'],
    additionalPlanes, oblique: data.oblique === true, shapeVoxels: shape as AnalysisResult['shapeVoxels'],
    initialSlice: typeof data.initialSlice === 'number' && Number.isSafeInteger(data.initialSlice) && data.initialSlice >= 0 ? data.initialSlice : undefined,
    adjustableThreshold: data.adjustableThreshold === true,
    compositeImage: data.compositeImage ? safeAssetUrl(data.compositeImage) : undefined,
    downloads: Array.isArray(data.downloads) ? data.downloads.map(value => { const item = record(value); return { label: String(item.label), url: safeAssetUrl(item.url) }; }) : undefined };
}
export function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const cancel = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, ms);
    signal.addEventListener('abort', cancel, { once: true });
  });
}
