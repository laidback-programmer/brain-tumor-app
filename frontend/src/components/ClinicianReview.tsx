import { useState, type ComponentProps, type CSSProperties, type HTMLAttributes } from "react";
import { LABELS, MODALITIES, REVIEW_CHOICES, type Modality, type ReviewNotes } from "../lib/types";
import { Results } from "./Results";
import "./ClinicianReview.css";

// The parent keys this group by plane, slice and applied overlay. Reveal all
// four together so a slow image can never show a different slice from its peers.
export function ClinicianGrid({ scans, overlay, badge, viewport, stageStyle, opacity }: {
  scans: Record<Modality, string>;
  overlay?: string;
  badge: string;
  viewport: HTMLAttributes<HTMLDivElement>;
  stageStyle: CSSProperties;
  opacity: number;
}) {
  const [loaded, setLoaded] = useState(0);
  const [failed, setFailed] = useState(false);
  const ready = loaded === MODALITIES.length * (overlay ? 2 : 1);
  const imageProps = {
    draggable: false,
    onLoad: () => setLoaded(count => count + 1),
    onError: () => setFailed(true),
  };

  if (failed) {
    return <div className="notice error" role="alert">
      <p>Could not load all four scans for this slice.</p>
      <button type="button" className="button secondary" onClick={() => {
        setLoaded(0);
        setFailed(false);
      }}>Retry</button>
    </div>;
  }

  return <div className="clinician-grid" aria-busy={!ready}>
    {MODALITIES.map(key => {
      const name = LABELS[key].name;
      return <figure className="review-image" key={key}>
        <div {...viewport} aria-label={viewport.tabIndex === 0 ? name + " image. Use arrow keys to pan." : undefined}>
          <div className={stageStyle.aspectRatio ? "image-stage physical-aspect" : "image-stage"}
            style={stageStyle}>
            <img {...imageProps} src={scans[key]} alt={name + " MRI, " + badge} />
            {overlay && <img {...imageProps} src={overlay} className="image-layer"
              style={{ opacity }} alt={name + " highlighted area"} />}
          </div>
          <span className="slice-badge"><strong>{name}</strong> · {badge}</span>
        </div>
      </figure>;
    })}
    {!ready && <span role="status" className="clinician-loading">Loading scans…</span>}
  </div>;
}

// Lives inside the job-keyed viewer. Nothing is copied into the saved workspace.
// The history controls have no names or submission path. Only the two review
// fields can reach Results, and only for a clinician-mode download.
export function ReviewSummary({ clinician, ...props }: Omit<ComponentProps<typeof Results>, "review"> & {
  clinician: boolean;
}) {
  const [treatment, setTreatment] = useState("");
  const [review, setReview] = useState<ReviewNotes>({});

  return <>
    <section className="panel clinician-form" aria-label="Clinician input" hidden={!clinician}>
      <h2>Optional history</h2>
      <p className="muted">The model does not use this information. History stays on this page and is excluded from the PDF.</p>
      <p className="muted">Do not enter names or IDs in symptoms or notes.</p>
      <div className="history-fields">
        <label>Age group
          <select autoComplete="off" defaultValue="">
            <option value="">Select…</option>
            {["Under 18", "18–39", "40–59", "60–79", "80 or older"].map(age => <option key={age}>{age}</option>)}
          </select>
        </label>
        <label>Previous treatment
          <select autoComplete="off" value={treatment} onChange={event => setTreatment(event.target.value)}>
            <option value="">Select…</option>
            <option>Yes</option>
            <option>No</option>
            <option>Unknown</option>
          </select>
        </label>
      </div>
      {treatment === "Yes" && <p className="treatment-warning" role="alert">
        This model was not trained on scans taken after treatment.
      </p>}
      <label>Symptoms
        <textarea rows={2} maxLength={500} autoComplete="off" spellCheck={false} />
      </label>
      <h2>Review notes</h2>
      <p id="agreement-label">Do you agree with the highlighted area?</p>
      <div className="review-choices" role="group" aria-labelledby="agreement-label">
        {REVIEW_CHOICES.map(choice => <button type="button" key={choice}
          aria-pressed={review.agreement === choice}
          onClick={() => setReview({ ...review, agreement: review.agreement === choice ? undefined : choice })}>
          {choice}
        </button>)}
      </div>
      <label>Notes (optional, up to 300 characters)
        <textarea rows={3} maxLength={300} autoComplete="off" spellCheck={false}
          value={review.notes ?? ""} onChange={event => setReview({ ...review, notes: event.target.value })} />
      </label>
      <p className="muted">Your choice and notes are included in clinician review PDFs only. They are marked “Entered by the user, not verified”.</p>
    </section>
    <Results {...props} review={clinician ? review : undefined} />
  </>;
}
