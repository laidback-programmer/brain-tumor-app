import { memo, useId, useRef, useState } from 'react';
import { FolderOpen, Plus } from 'lucide-react';
import { Icon } from '../Icon';
import { LABELS, MODALITIES, type Files, type Modality } from '../../lib/types';
import './uploadpanel.css';

type Props = {
  files: Files;
  pending: File[];
  problems: string[];
  errors: Partial<Record<Modality, string>>;
  confirmed: boolean;
  canRun: boolean;
  onBatch: (files: File[]) => void;
  onFile: (key: Modality, file: File | null) => void;
  onAssign: (key: Modality, file: File) => void;
  onRemovePending: (file: File) => void;
  onConfirm: (confirmed: boolean) => void;
  onRun: () => void;
};

function formatSize(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const ScanRow = memo(function ScanRow({ modality, file, error, onFile }: {
  modality: Modality; file: File | null; error?: string; onFile: Props['onFile'];
}) {
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  const { name, description } = LABELS[modality];
  const state = error ? 'error' : file ? 'ready' : 'empty';
  const status = state === 'error' ? 'Check file' : state === 'ready' ? 'Added' : 'Missing';

  return <li className="up-row" data-state={state}>
    <div className="up-modality">
      <span className="up-row-icon" aria-hidden="true">
        <Icon name="scan" size={18} />
      </span>
      <div>
        <strong>{name}</strong>
        <span className="up-row-desc">{description}</span>
      </div>
    </div>

    <div className="up-row-details">
      <span className="up-row-status">
        {state === 'empty' ? <span className="up-status-dot" aria-hidden="true" />
          : <Icon name={state === 'error' ? 'alert' : 'check'} size={14} />}
        {status}
      </span>
      {file && <div className="up-file">
        <span className="up-filename" title={file.name}>{file.name}</span>
        <span className="up-file-size">{formatSize(file.size)}</span>
      </div>}
      {error && <p className="up-error" id={errorId} role="alert">{error}</p>}
    </div>

    <input ref={input} type="file" className="sr-only" tabIndex={-1} accept=".nii,.nii.gz"
      aria-label={`Choose ${name} scan`} onChange={event => {
        const picked = event.currentTarget.files?.[0];
        if (picked) onFile(modality, picked);
        event.currentTarget.value = '';
      }} />
    <div className="up-row-actions">
      <button type="button" className="button secondary up-file-button"
        aria-label={file ? `Replace ${name} scan` : `Add file for ${name} scan`}
        aria-describedby={error ? errorId : undefined}
        onClick={() => input.current?.click()}>
        {file ? <Icon name="reset" size={15} /> : <Plus size={15} strokeWidth={1.5} aria-hidden="true" />}
        {file ? 'Replace' : 'Add file'}
      </button>
      {file && <button type="button" className="icon-button up-remove" aria-label={`Remove ${name} scan`} onClick={() => onFile(modality, null)}>
        <Icon name="close" size={16} />
      </button>}
    </div>
  </li>;
});

export function UploadPanel({ files, pending, problems, errors, confirmed, canRun, onBatch, onFile,
  onAssign, onRemovePending, onConfirm, onRun }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const missing = MODALITIES.filter(key => !files[key]);
  const count = MODALITIES.length - missing.length;
  const hasErrors = Object.values(errors).some(Boolean);
  const needsReview = hasErrors || pending.length > 0;
  const ready = missing.length === 0 && !needsReview;
  const note = hasErrors ? 'Check the files marked below.'
    : pending.length > 0 ? 'Assign a scan type to each unmatched file.'
    : ready ? (confirmed ? 'Scan types confirmed.' : 'Confirm the scan types below.')
    : `Still needed: ${missing.map(key => LABELS[key].name).join(', ')}.`;

  return <section className="up-root" aria-label="Add MRI scans">
    <div className={`up-drop${dragging ? ' is-dragging' : ''}`} onDragOver={event => {
      event.preventDefault();
      setDragging(true);
    }} onDragLeave={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
    }} onDrop={event => {
      event.preventDefault();
      setDragging(false);
      onBatch(Array.from(event.dataTransfer.files));
    }}>
      <span className="up-drop-icon" aria-hidden="true"><Icon name="upload" size={22} /></span>
      <div className="up-drop-copy">
        <h2>Drag and drop your scans</h2>
        <p>Use .nii or .nii.gz files from the same person.</p>
      </div>
      <input ref={input} type="file" multiple accept=".nii,.nii.gz" className="sr-only" tabIndex={-1}
        aria-label="Choose MRI scans" onChange={event => {
          onBatch(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = '';
        }} />
      <button type="button" className="button primary up-choose" onClick={() => input.current?.click()}>
        <FolderOpen size={17} strokeWidth={1.5} aria-hidden="true" /> Choose files
      </button>
    </div>

    {problems.length > 0 && <ul className="up-problems" role="alert">
      {problems.map((problem, index) => <li key={index}>{problem}</li>)}
    </ul>}

    <div className="up-progress" data-tone={ready ? 'success' : needsReview ? 'attention' : 'neutral'}>
      <div className="up-progress-meter">
        <div className="up-progress-label">
          <strong>{count} of {MODALITIES.length} scans added</strong>
          <span className="mono" aria-hidden="true">{Math.round(count / MODALITIES.length * 100)}%</span>
        </div>
        <div className="up-progress-track" role="progressbar" aria-label="MRI scans added"
          aria-valuenow={count} aria-valuemin={0} aria-valuemax={MODALITIES.length}>
          {MODALITIES.map((key, index) => <span key={key} data-filled={index < count} />)}
        </div>
      </div>
      <p className="up-progress-note" role="status">
        <Icon name={ready ? 'check' : needsReview ? 'alert' : 'info'} size={16} />{note}
      </p>
    </div>

    <ul className="up-checklist" aria-label="Scan checklist">
      {MODALITIES.map(key => <ScanRow key={key} modality={key} file={files[key]} error={errors[key]} onFile={onFile} />)}
    </ul>

    {pending.length > 0 && <div className="up-assign">
      <div className="up-assign-head">
        <Icon name="info" size={18} />
        <div>
          <h3>Choose a scan type for these files</h3>
          <p>Assign each file below, or remove it if you selected it by mistake.</p>
        </div>
      </div>
      {pending.map((file, index) => <div className="up-assign-row" key={`${file.name}-${file.size}-${file.lastModified}-${index}`}>
        <div className="up-file">
          <span className="up-filename" title={file.name}>{file.name}</span>
          <span className="up-file-size">{formatSize(file.size)}</span>
        </div>
        <div className="up-row-actions">
          <select className="up-select" value="" aria-label={`Scan type for ${file.name}`} onChange={event => {
            if (event.target.value) onAssign(event.target.value as Modality, file);
          }}>
            <option value="" disabled>Choose type</option>
            {MODALITIES.map(key => <option key={key} value={key}>{LABELS[key].name}{files[key] ? ' (replace)' : ''}</option>)}
          </select>
          <button type="button" className="icon-button up-remove" aria-label={`Remove ${file.name}`} onClick={() => onRemovePending(file)}>
            <Icon name="close" size={16} />
          </button>
        </div>
      </div>)}
    </div>}

    <div className="up-actions">
      {ready
        ? <label className="up-confirm">
          <input type="checkbox" checked={confirmed} onChange={event => onConfirm(event.target.checked)} />
          <span>I’ve checked the scan types and all four files are from the same person.</span>
        </label>
        : <p className="up-hint"><Icon name="info" size={16} />Add and confirm all four scans to run analysis.</p>}
      <button type="button" className="button primary up-run" disabled={!canRun} onClick={onRun}>
        Run analysis <Icon name="arrow" size={16} />
      </button>
    </div>
  </section>;
}
