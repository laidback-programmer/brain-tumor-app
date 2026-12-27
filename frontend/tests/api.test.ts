import test from 'node:test';
import assert from 'node:assert/strict';
import { submitJob, getJob, getResult, getReport, cancelJob, parseJob, parseResult, restoreJobCredential, retryJobRead, safeAssetUrl } from '../src/lib/api.ts';

function fixture() {
  return { id: 'job-1', sampleLabel: 'Sample', plane: 'Axial', threshold: .5,
    metrics: { volumeMl: 1, voxelCount: 1000, meanUncertainty: .3, modelBurden: 'low', probabilities: [.7, .2, .1] },
    frames: [{ index: 12, anatomical: 'https://api.example/t1.png' }] };
}
test('job status accepts supported stages and bounds actual progress', () => {
  assert.equal(parseJob({ id: '1', stage: 'inference', progress: 1.2 }).progress, 1);
  assert.throws(() => parseJob({ id: '1', stage: 'pretend-ready' }));
});
test('asset URLs reject executable and local filesystem protocols', () => {
  assert.throws(() => safeAssetUrl('javascript:alert(1)'));
  assert.throws(() => safeAssetUrl('file:///etc/passwd'));
  assert.equal(safeAssetUrl('https://api.example/result.png'), 'https://api.example/result.png');
});
test('result parsing preserves real measurements and supports absent optional overlays', () => {
  const parsed = parseResult(fixture());
  assert.equal(parsed.metrics.voxelCount, 1000);
  assert.equal(parsed.frames[0].segmentation, undefined);
});
test('invalid probabilities, measurements and missing images are rejected', () => {
  const badProbability = fixture(); badProbability.metrics.probabilities = [.7, .7, .7];
  assert.throws(() => parseResult(badProbability));
  const badVolume = fixture(); badVolume.metrics.volumeMl = NaN;
  assert.throws(() => parseResult(badVolume));
  assert.throws(() => parseResult({ ...fixture(), frames: [] }));
});
test('composite-only result and empty threshold mask are supported honestly', () => {
  const data = fixture();
  const metrics = { ...data.metrics, volumeMl: 0, voxelCount: 0, meanUncertainty: null };
  const parsed = parseResult({ ...data, metrics, frames: [], compositeImage: 'https://api.example/composite.png' });
  assert.equal(parsed.metrics.meanUncertainty, null);
  assert.equal(parsed.frames.length, 0);
});

test('additional planes and adjustable results preserve signed layer URLs', () => {
  const layer = 'https://api.example/segmentation-coronal-3.png?token=capability&threshold=0.75';
  const parsed = parseResult({ ...fixture(), threshold: .75, adjustableThreshold: true,
    additionalPlanes: { coronal: [{ index: 3, anatomical: 'https://api.example/coronal.png', segmentation: layer }] },
    shapeVoxels: [4, 5, 6], oblique: true });
  assert.equal(parsed.additionalPlanes?.coronal?.[0].segmentation, layer);
  assert.equal(parsed.adjustableThreshold, true);
  assert.deepEqual(parsed.shapeVoxels, [4, 5, 6]);
  assert.equal(parsed.oblique, true);
});

test('adapter carries a separate per-job bearer credential through polling, result and cancellation', async () => {
  const previousFetch = globalThis.fetch;
  const seen: { url: string; headers: Headers; method: string }[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    seen.push({ url, headers: new Headers(init?.headers), method: init?.method ?? 'GET' });
    const body = init?.method === 'POST' ? { id: 'private-job', stage: 'queued', accessToken: 'separate-secret' }
      : url.includes('/result') ? { ...fixture(), id: 'private-job' }
      : init?.method === 'DELETE' ? { accepted: true } : { id: 'private-job', stage: 'completed' };
    return new Response(JSON.stringify(body), { status: init?.method === 'POST' ? 202 : 200 });
  };
  try {
    const controller = new AbortController();
    const file = new File(['synthetic'], 'scan.nii');
    const job = await submitJob({ t1: file, t1ce: file, t2: file, flair: file }, .5, controller.signal);
    assert.equal(job.id, 'private-job');
    assert.equal('accessToken' in job, false);
    await getJob(job.id, controller.signal);
    await getResult(job.id, controller.signal, .65);
    assert.ok(seen[2].url.endsWith('/private-job/result?threshold=0.65'));
    await cancelJob(job.id, controller.signal);
    assert.equal(seen[0].headers.has('Authorization'), false);
    for (const call of seen.slice(1)) assert.equal(call.headers.get('Authorization'), 'Bearer separate-secret');
    await assert.rejects(getJob('unknown-session', controller.signal), /session is unavailable/);
  } finally { globalThis.fetch = previousFetch; }
});

test('job reads resume after failed transport or a transient HTTP error', async () => {
  const previousFetch = globalThis.fetch;
  const attempts: number[] = [], delays: number[] = [];
  globalThis.fetch = async (_url, init) => {
    if (init?.method === 'POST') return Response.json({ id: 'retry-job', stage: 'queued', accessToken: 'secret' });
    if (delays.length === 0) throw new TypeError('Disconnected');
    if (delays.length === 1) return new Response(null, { status: 503 });
    return Response.json({ id: 'retry-job', stage: 'inference', progress: .5 });
  };
  try {
    const controller = new AbortController();
    const file = new File(['synthetic'], 'scan.nii');
    const job = await submitJob({ t1: file, t1ce: file, t2: file, flair: file }, .5, controller.signal);
    const value = await retryJobRead(signal => getJob(job.id, signal), controller.signal,
      attempt => attempts.push(attempt), async ms => { delays.push(ms); });
    assert.deepEqual(delays, [1500, 3000]);
    assert.deepEqual(attempts, [1, 2, 0]);
    assert.equal(value.progress, .5);
    globalThis.fetch = async () => Response.json({ detail: 'Job expired' }, { status: 404 });
    await assert.rejects(retryJobRead(signal => getJob(job.id, signal), controller.signal, () => {},
      async () => assert.fail('Permanent errors should not retry')), /Job expired/);
  } finally { globalThis.fetch = previousFetch; }
});

test('report downloads use a bearer credential, the applied threshold and the local UTC offset', async () => {
  const previousFetch = globalThis.fetch;
  restoreJobCredential({ id: 'report-job', accessToken: 'report-secret' });
  const signal = new AbortController().signal;
  globalThis.fetch = async (url, init) => {
    const requestUrl = new URL(String(url), 'http://localhost');
    assert.ok(requestUrl.pathname.endsWith('/jobs/report-job/report'));
    assert.equal(requestUrl.searchParams.get('threshold'), '0.65');
    assert.equal(requestUrl.searchParams.get('utc_offset_minutes'), String(-new Date().getTimezoneOffset()));
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('Authorization'), 'Bearer report-secret');
    assert.equal(headers.get('Accept'), 'application/pdf');
    assert.equal(init?.signal, signal);
    return new Response('%PDF-test', { headers: { 'Content-Type': 'application/pdf' } });
  };
  try {
    assert.equal(await (await getReport('report-job', .65, signal)).text(), '%PDF-test');
    globalThis.fetch = async () => Response.json({ detail: 'Job expired' }, { status: 404 });
    await assert.rejects(getReport('report-job', .65, signal), /Job expired/);
    globalThis.fetch = async () => new Response('Not a PDF');
    await assert.rejects(getReport('report-job', .65, signal), /did not return a PDF/);
  } finally { globalThis.fetch = previousFetch; }
});

test('clinician frames keep the four signed URLs and reject incomplete or unsafe sets', () => {
  const modalities = { t1: '/t1.png?token=a', t1ce: '/t1ce.png?token=a', t2: '/t2.png?token=a', flair: '/flair.png?token=a' };
  const parse = (scans: unknown) => {
    const frame = { ...fixture().frames[0], modalities: scans };
    return parseResult({ ...fixture(), frames: [frame], additionalPlanes: { sagittal: [frame] } });
  };
  const result = parse(modalities);
  for (const frame of [result.frames[0], result.additionalPlanes!.sagittal![0]]) {
    assert.deepEqual(frame.modalities, Object.fromEntries(Object.entries(modalities).map(([name, url]) => [name, safeAssetUrl(url)])));
  }
  assert.equal(parse({ ...modalities, t2: undefined }).frames[0].modalities, undefined);
  assert.throws(() => parse({ ...modalities, flair: 'javascript:alert(1)' }));
});

test('only nonempty review fields go in the authenticated PDF body and never in the URL', async () => {
  const previousFetch = globalThis.fetch;
  restoreJobCredential({ id: 'review-job', accessToken: 'review-token' });
  const signal = new AbortController().signal;
  const sent: unknown[] = [];
  globalThis.fetch = async (url, init) => {
    assert.doesNotMatch(String(url), /Unsure|private|history|note/i);
    assert.match(String(url), /threshold=0.7/);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('Authorization'), 'Bearer review-token');
    if (init?.body) {
      assert.equal(init.method, 'POST');
      assert.equal(headers.get('content-type'), 'application/json');
      assert.equal(init.redirect, 'error');
      sent.push(JSON.parse(String(init.body)));
    } else {
      assert.equal(init?.method ?? 'GET', 'GET');
      sent.push(null);
    }
    return new Response('%PDF-test', { headers: { 'Content-Type': 'application/pdf' } });
  };
  try {
    const fields = { notes: ' private ', symptoms: 'history', treatment: 'Yes', age: '40–59' };
    await getReport('review-job', .7, signal, fields);
    await getReport('review-job', .7, signal, { agreement: 'Unsure' });
    await getReport('review-job', .7, signal, { notes: '   ' });
    assert.deepEqual(sent, [{ notes: 'private' }, { agreement: 'Unsure' }, null]);
  } finally { globalThis.fetch = previousFetch; }
});
