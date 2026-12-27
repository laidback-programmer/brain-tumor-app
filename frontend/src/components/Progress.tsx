import type { Ref } from "react";
import { Icon } from "./Icon";
import { STAGE_LABELS, type Job } from "../lib/types";

const HEADINGS: Record<Job["stage"], string> = {
  uploading: "Checking your scans",
  queued: "Waiting to start",
  loading_model: "Getting the model ready",
  preprocessing: "Checking your scans",
  inference: "Analyzing images",
  preparing_results: "Preparing your results",
  completed: "Opening your results",
  failed: "Analysis stopped",
  cancelled: "Analysis cancelled",
};

// Short line shown next to the pulsing dot when there is no measured progress
const ACTIVITY: Record<Job["stage"], string> = {
  uploading: "Uploading your scans…",
  queued: "Waiting for a free slot…",
  loading_model: "Loading the model…",
  preprocessing: "Checking scan headers and alignment…",
  inference: "Analyzing your scans…",
  preparing_results: "Finalizing overlay and uncertainty map…",
  completed: "Opening your results…",
  failed: "Analysis stopped.",
  cancelled: "Analysis cancelled.",
};

const PHASES = [
  "Checking your scans",
  "Analyzing images",
  "Preparing your results",
];

const STYLES = `
  .pg-root {
    --pg-panel: #101010; --pg-elevated: #171717; --pg-hover: #202020;
    --pg-text: #f2f2f2; --pg-text-2: #b0b0b0; --pg-muted: #858585;
    --pg-accent: #e8e8e8; --pg-accent-container: #202020;
    --pg-border: #292929; --pg-border-strong: #3d3d3d;
    --pg-success: #34d399; --pg-warning: #eb9853; --pg-warning-bg: #4e2600; --pg-on-warning: #ffdcc4;
    display: flex; flex-direction: column; gap: 24px;
    width: 100%; max-width: 680px; margin-inline: auto; color: var(--pg-text);
  }
  .pg-mono { font-family: 'Spline Sans Mono', ui-monospace, monospace; font-variant-numeric: tabular-nums; }

  .pg-card {
    display: flex; flex-direction: column; gap: 24px; padding: 32px;
    border: 1px solid var(--pg-border); border-radius: 14px; background: var(--pg-panel);
  }
  .pg-head { display: flex; flex-direction: column; gap: 8px; }
  .pg-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .pg-heading h1 { margin: 0; font-size: 18px; font-weight: 600; line-height: 24px; letter-spacing: -0.15px; }
  .pg-percent { color: var(--pg-accent); font-size: 32px; flex: none; font-weight: 600; line-height: 28px; letter-spacing: -0.2px; }
  .pg-desc { margin: 0; color: var(--pg-text-2); font-size: 15px; line-height: 21px; }

  .pg-bar {
    width: 100%; height: 12px; overflow: hidden;
    border: 1px solid var(--pg-border); border-radius: 999px; background: var(--pg-elevated);
  }
  .pg-bar-fill { height: 100%; border-radius: 999px; background: linear-gradient(90deg, #60a5fa, #6ee7b7); transition: width 400ms ease-out; }

  .pg-activity {
    display: flex; align-items: center; gap: 12px; padding: 12px;
    border: 1px solid var(--pg-border); border-radius: 12px; background: var(--pg-elevated);
    color: var(--pg-text-2); font-size: 14px; line-height: 21px;
  }
  .pg-dot {
    flex: none; width: 12px; height: 12px; border-radius: 50%; background: var(--pg-accent);
    animation: pg-pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite;
  }
  @keyframes pg-pulse { 50% { opacity: 0.5; } }

  .pg-actions {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px;
    padding-top: 8px; border-top: 1px solid var(--pg-border);
  }
  .pg-phases { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); width: 100%; gap: 8px; margin: 0; padding: 0; list-style: none; }
  .pg-phases li {
    display: inline-flex; align-items: center; justify-content: center; text-align: center; gap: 6px; min-height: 36px; padding: 0 12px;
    border: 1px solid var(--pg-border); border-radius: 999px; background: var(--pg-elevated);
    color: var(--pg-text-2); font-size: 13px; font-weight: 700; line-height: 14px; letter-spacing: 0.4px;
  }
  .pg-phases li.done svg { color: var(--pg-success); }
  .pg-phases li.current { border-color: #60a5fa; background: var(--pg-accent-container); color: var(--pg-text); }

  .pg-btn {
    min-height: 44px; padding: 0 16px; border: 1px solid var(--pg-border-strong); border-radius: 6px;
    background: var(--pg-elevated); color: var(--pg-text); cursor: pointer;
    margin-left: auto; font-size: 13px; font-weight: 700; letter-spacing: 0.2px;
    transition: background-color 120ms ease-out;
  }
  .pg-btn:hover:not(:disabled) { background: var(--pg-hover); }
  .pg-btn:disabled { opacity: 0.6; cursor: not-allowed; }
  .pg-btn:focus-visible, .pg-details summary:focus-visible { outline: 2px solid var(--pg-accent); outline-offset: 2px; }

  .pg-details { padding: 0 12px; border: 1px solid var(--pg-border); border-radius: 12px; background: var(--pg-elevated); }
  .pg-details summary {
    display: flex; align-items: center; justify-content: space-between; list-style: none; min-height: 44px;
    border-radius: 6px; color: var(--pg-text-2); font-size: 12px; font-weight: 700; line-height: 16px; letter-spacing: 0.2px;
  }
  .pg-details summary::-webkit-details-marker { display: none; }
  .pg-details summary svg { transition: transform 120ms ease-out; }
  .pg-details[open] summary svg { transform: rotate(180deg); }
  .pg-details dl {
    display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px;
    margin: 0; padding-block: 12px; border-top: 1px solid var(--pg-border);
  }
  .pg-details dt { color: var(--pg-muted); font-size: 12px; line-height: 18px; }
  .pg-details dd { margin: 2px 0 0; color: var(--pg-text); font-size: 12px; line-height: 16px; overflow-wrap: anywhere; }
  .pg-details .pg-wide { grid-column: 1 / -1; }

  .pg-banner {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 16px;
    border: 1px solid var(--pg-border); border-radius: 14px; background: var(--pg-warning-bg); color: var(--pg-on-warning);
  }
  .pg-banner-main { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }
  .pg-banner-main > svg { flex: none; margin-top: 2px; color: var(--pg-warning); }
  .pg-banner-title { display: block; font-size: 14px; font-weight: 700; line-height: 20px; }
  .pg-banner p { margin: 4px 0 0; font-size: 12px; line-height: 18px; }
  .pg-banner-attempt { font-size: 12px; line-height: 16px; }

  @media (max-width: 640px) {
    .pg-card { padding: 20px; }
    .pg-phases, .pg-details dl { grid-template-columns: minmax(0, 1fr); }
  }
  @media (prefers-reduced-motion: reduce) {
    .pg-dot { animation: none; }
    .pg-bar-fill, .pg-btn, .pg-details summary svg { transition: none; }
  }
`;

export function Progress({
  job,
  retryAttempt,
  headingRef,
  cancelling,
  onCancel,
}: {
  job: Job;
  retryAttempt: number;
  headingRef: Ref<HTMLHeadingElement>;
  cancelling: boolean;
  onCancel?: () => void;
}) {
  const progress =
    job.progress === undefined ? undefined : Math.round(job.progress * 100);
  const active =
    job.stage === "inference"
      ? 1
      : ["preparing_results", "completed"].includes(job.stage)
        ? 2
        : 0;
  const heading = HEADINGS[job.stage];
  const description =
    active === 1
      ? "Highlighting predicted regions and estimating model uncertainty across your four MRI scans."
      : active === 2
        ? "Getting your scan overlays, measurements, and downloads ready."
        : "Keep this tab open while the app reads your MRI files and gets the model ready.";
  const stageLabel =
    STAGE_LABELS[job.stage as keyof typeof STAGE_LABELS] ?? job.stage;

  return (
    <div className="pg-root">
      <style>{STYLES}</style>

      <section className="pg-card" aria-label="Analysis progress">
        <div className="pg-head">
          <div className="pg-heading">
            <h1 ref={headingRef} tabIndex={-1}>
              <span role="status">{heading}</span>
            </h1>
            {progress !== undefined && (
              <span className="pg-percent pg-mono" aria-hidden="true">
                {progress}%
              </span>
            )}
          </div>
          <p className="pg-desc">{description}</p>
        </div>

        {progress !== undefined ? (
          <div
            className="pg-bar"
            role="progressbar"
            aria-label="Segmentation windows analyzed"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
          >
            <div className="pg-bar-fill" style={{ width: `${progress}%` }} />
          </div>
        ) : (
          <div className="pg-activity" role="status">
            <span className="pg-dot" aria-hidden="true" />
            <span>{ACTIVITY[job.stage]}</span>
          </div>
        )}

        <div className="pg-actions">
          <ol className="pg-phases" aria-label="Analysis stages">
            {PHASES.map((phase, index) => (
              <li
                key={phase}
                className={
                  index === active ? "current" : index < active ? "done" : ""
                }
                aria-current={index === active ? "step" : undefined}
              >
                {index < active && <Icon name="check" size={12} />}
                {phase}
              </li>
            ))}
          </ol>
          {(onCancel || cancelling) && (
            <button
              type="button"
              className="pg-btn"
              onClick={onCancel}
              disabled={cancelling}
            >
              {cancelling ? "Cancelling…" : "Cancel analysis"}
            </button>
          )}
        </div>

        <details className="pg-details">
          <summary>
            Technical details <Icon name="chevron" size={15} />
          </summary>
          <dl>
            <div>
              <dt>Stage</dt>
              <dd>{stageLabel}</dd>
            </div>
            {job.id !== "submitting" && (
              <div>
                <dt>Job ID</dt>
                <dd className="pg-mono">{job.id}</dd>
              </div>
            )}
            {job.message && (
              <div className="pg-wide">
                <dt>Details</dt>
                <dd>{job.message}</dd>
              </div>
            )}
          </dl>
        </details>
      </section>

      {retryAttempt > 0 && (
        <div className="pg-banner" role="status">
          <div className="pg-banner-main">
            <Icon name="disconnected" size={17} />
            <div>
              <strong className="pg-banner-title">
                Connection interrupted. Reconnecting to your analysis…
              </strong>
              <p>
                Last known status:{" "}
                <strong className="pg-mono">
                  {heading}
                  {progress === undefined ? "" : ` (${progress}%)`}
                </strong>
                . Your place is preserved.
              </p>
            </div>
          </div>
          <span className="pg-banner-attempt pg-mono">
            Attempt {retryAttempt}
          </span>
        </div>
      )}
    </div>
  );
}
