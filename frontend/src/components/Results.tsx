import { useEffect, useRef, useState } from 'react';
import { getReport } from '../lib/api';
import type { AnalysisResult, ReviewNotes } from '../lib/types';
import { Icon } from './Icon';

function maskDownload(result: AnalysisResult) {
  return result.downloads?.find(file => new URL(file.url).pathname.endsWith('/mask.nii.gz') || /^download mask$/i.test(file.label));
}

export function Results({ result, demo, applyingThreshold, review }: {
  result: AnalysisResult; demo: boolean; applyingThreshold: boolean; review?: ReviewNotes;
}) {
  const mask = maskDownload(result);
  const [creatingReport, setCreatingReport] = useState(false);
  const [reportError, setReportError] = useState('');
  const reportRequest = useRef<AbortController | null>(null);

  useEffect(() => () => {
    reportRequest.current?.abort();
    reportRequest.current = null;
  }, []);

  const downloadReport = async () => {
    if (demo || applyingThreshold || reportRequest.current) return;
    const controller = new AbortController();
    const timeout = AbortSignal.timeout(60000);
    const signal = AbortSignal.any([controller.signal, timeout]);
    reportRequest.current = controller;
    setCreatingReport(true);
    setReportError('');
    try {
      const report = await getReport(result.id, result.threshold, signal, review);
      signal.throwIfAborted();
      const url = URL.createObjectURL(report);
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = 'swin-evdnet-report.pdf';
        link.click();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setReportError(timeout.aborted ? 'The report took too long to create.' :
          error instanceof Error ? error.message : 'The report could not be created.');
      }
    } finally {
      if (reportRequest.current === controller) {
        reportRequest.current = null;
        setCreatingReport(false);
      }
    }
  };

  return <section className="panel results-summary" aria-label="Results at a glance">
    <div>
      <h2>Results at a glance</h2>
      <p>{result.metrics.voxelCount === 0 ? 'No area was highlighted at this setting.' :
        <>Estimated highlighted volume <strong>{result.metrics.volumeMl.toFixed(2)} mL</strong></>}</p>
    </div>
    <div className="results-summary-actions">
      {mask ? <a className="button primary" href={mask.url} target="_blank" rel="noopener noreferrer">
        <Icon name="download" size={17} />Download mask
      </a> : demo ? <p className="muted">Sample measurements</p> : null}
      <button type="button" className="button secondary" onClick={() => void downloadReport()}
        disabled={demo || applyingThreshold || creatingReport}>
        <Icon name="download" size={17} />
        {creatingReport ? 'Creating report…' : reportError ? 'Retry report' : 'Download Report'}
      </button>
      {creatingReport && <span className="sr-only" role="status">Creating report…</span>}
      {demo && <small className="muted">Reports are available for uploaded scans.</small>}
      {reportError && <p className="results-report-error" role="alert">{reportError}</p>}
    </div>
  </section>;
}

export function ModelDetails({ result }: { result: AnalysisResult }) {
  const { metrics } = result;
  const mask = maskDownload(result);
  const otherDownloads = result.downloads?.filter(file => file !== mask);
  return <section className="advanced-section" aria-label="Model measurements">
    <h3>Model measurements</h3>
    <dl className="metric-list">
      <div><dt>Voxels in the highlighted area</dt><dd>{metrics.voxelCount.toLocaleString()}</dd></div>
      <div><dt>Mean uncertainty in the highlighted area</dt><dd>{metrics.meanUncertainty?.toFixed(3) ?? 'No highlighted area'}</dd></div>
      <div><dt>Model-predicted burden category</dt><dd className="capitalize">{metrics.modelBurden}</dd></div>
      {metrics.segmentationBurden && <div><dt>Volume-derived burden category</dt><dd className="capitalize">{metrics.segmentationBurden}</dd></div>}
      {result.spacingMm && <div><dt>Voxel spacing</dt><dd>{result.spacingMm.map(value => value.toFixed(1)).join(' × ')} mm</dd></div>}
    </dl>
    <p className="muted">Burden categories summarize model predictions for research. The uncertainty value reflects the amount of model evidence.</p>
    <h4>Burden-category probabilities</h4>
    {(['Low', 'Medium', 'High'] as const).map((label, index) => <div className="probability-row" key={label}>
      <span>{label}</span><meter min="0" max="1" value={metrics.probabilities[index]} aria-label={`${label} burden probability`} />
      <span>{(metrics.probabilities[index] * 100).toFixed(1)}%</span>
    </div>)}
    {otherDownloads?.length ? <div className="downloads">{otherDownloads.map(file => <a className="button secondary"
      key={file.url} href={file.url} target="_blank" rel="noopener noreferrer"><Icon name="download" size={16} />{file.label}</a>)}</div> : null}
  </section>;
}
