import { lazy, memo, Suspense, useEffect, useRef, useState, type Ref } from "react";
import { Brain, Eye, FlaskConical, Gauge, TriangleAlert, WandSparkles } from "lucide-react";
import { HeroPreview } from "./HeroPreview";
import { Icon } from "./Icon";
import { workflowSteps } from "./workflowSteps";
import "./Landing.css";

const WELCOME_FEATURES = [
  {
    title: "Automatic matching",
    description: "Confirm or adjust matched scan types in a simple checklist.",
    icon: WandSparkles,
    tone: "blue",
  },
  {
    title: "Clear visual highlight",
    description: "See the predicted region on one large axial slice first.",
    icon: Eye,
    tone: "green",
  },
  {
    title: "Get a Report PDF",
    description:
      "Save your results in an organized PDF Report",
    icon: FlaskConical,
    tone: "amber",
  },
];

const OUTPUTS = [
  {
    title: "Tumour mask",
    text: "Shows the region highlighted by the model.",
    icon: Eye,
    tone: "green",
  },
  {
    title: "Uncertainty map",
    text: "Shows where the model had less evidence.",
    icon: Gauge,
    tone: "amber",
  },
];

const HowItWorksFlow = lazy(() => import("./HowItWorksFlow"));

function Workflow() {
  const section = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!section.current || typeof IntersectionObserver === "undefined") {
      setReady(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        observer.disconnect();
        setReady(true);
      }
    }, { rootMargin: "400px 0px" });
    observer.observe(section.current);
    return () => observer.disconnect();
  }, []);

  const placeholder = (
    <div className="how-it-works-flow" aria-busy="true">
      <h2>How it works</h2>
      <ol className="how-it-works-flow__canvas workflow-preview">
        {Object.values(workflowSteps).map(({ title, description }) => (
          <li key={title}>
            <h3>{title}</h3>
            <p>{description}</p>
          </li>
        ))}
      </ol>
    </div>
  );
  return (
    <div id="how-it-works" ref={section}>
      <Suspense fallback={placeholder}>
        {ready ? <HowItWorksFlow /> : placeholder}
      </Suspense>
    </div>
  );
}

export const Landing = memo(function Landing({
  headingRef,
  onStart,
}: {
  headingRef: Ref<HTMLHeadingElement>;
  onStart: () => void;
}) {
  return (
    <>
      <section className="lp-hero" aria-labelledby="welcome-title">
        <div>
          <p className="lp-eyebrow">Brain MRI research tool</p>
          <h1 ref={headingRef} id="welcome-title" tabIndex={-1}>
            Explore your <span>MRI scans</span>
          </h1>
          <p className="lp-lead">
            Upload four brain MRI files from one person to highlight predicted
            regions and see where the model had less evidence. No prior MRI
            software experience is needed.
          </p>
          <div className="lp-actions">
            <button type="button" className="button primary" onClick={onStart}>
              <Icon name="upload" size={17} />
              Add your scans
            </button>
          </div>
          <ul className="lp-facts">
            <li>4 MRI sequences</li>
            <li>Uncertainty map</li>
            <li>Research use only</li>
          </ul>
        </div>

        <HeroPreview />
      </section>

      <div className="lp-highlights">
        <ul className="lp-features" role="list" aria-label="What to expect">
          {WELCOME_FEATURES.map(
            ({ title, description, icon: FeatureIcon, tone }) => (
              <li className="lp-info-card" key={title} data-tone={tone}>
                <span className="lp-icon">
                  <FeatureIcon size={22} aria-hidden="true" />
                </span>
                <div>
                  <strong>{title}</strong>
                  <p>{description}</p>
                </div>
              </li>
            ),
          )}
        </ul>

        <aside
          className="lp-limitations"
          aria-labelledby="landing-limitations-title"
        >
          <div className="lp-limitations-heading">
            <span className="lp-limitations-icon">
              <TriangleAlert size={21} aria-hidden="true" />
            </span>
            <h2 id="landing-limitations-title">Before you rely on a result</h2>
          </div>
          <ul className="lp-limitations-list" role="list">
            <li>
              <Brain size={18} aria-hidden="true" />
              <div>
                <h3>Trained only on adult glioma scans</h3>
                <p>
                  Results for children or other conditions such as pediatric
                  patients may be wrong.
                </p>
              </div>
            </li>
            <li>
              <Gauge size={18} aria-hidden="true" />
              <div>
                <h3>Uncertainty is a helpful guide</h3>
                <p>
                  Even areas with low uncertainty should be checked by a
                  clinician.
                </p>
              </div>
            </li>
          </ul>
        </aside>
      </div>

      <Workflow />

      <section className="lp-model" aria-labelledby="model-title">
        <div className="lp-model-intro">
          <h2 id="model-title">About Swin-EVDNet</h2>
          <p>
            Swin-EVDNet is a research model trained on BraTS 2023 Adult Glioma
            scans. It uses a 3D Swin Transformer to combine information from
            four MRI sequences and estimate the whole tumour region.
          </p>
        </div>
        <dl>
          {OUTPUTS.map(({ title, text, icon: OutputIcon, tone }) => (
            <div className="lp-info-card" key={title} data-tone={tone}>
              <dt>
                <span className="lp-icon" aria-hidden="true">
                  <OutputIcon size={22} />
                </span>
                {title}
              </dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      </section>

      <footer className="author-footer">
        <div className="app-footer">
          <span>Swin-EVDNet</span>
          <span>Built for research use</span>
        </div>
      </footer>
    </>
  );
});
