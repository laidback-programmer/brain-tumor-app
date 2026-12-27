import {
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import type { AnalysisResult, Plane } from "../lib/types";
import { ClinicianGrid, ReviewSummary } from "./ClinicianReview";
import { DemoSlice } from "./DemoSlice";
import { Icon } from "./Icon";
import { SliceImages, usePreloadSlices } from "./SliceImages";

const VIEWS = [
  {
    id: "anatomical",
    label: "Original scan",
    description: "The grayscale T1 image.",
  },
  {
    id: "segmentation",
    label: "Highlighted area",
    description: "The region highlighted by the model.",
  },
  {
    id: "uncertainty",
    label: "Uncertainty",
    description: "Where the model had less evidence.",
  },
] as const;
const PLANES = [
  {
    id: "axial",
    label: "Axial",
    description: "Horizontal slices",
    axes: [0, 1],
  },
  {
    id: "coronal",
    label: "Coronal",
    description: "Front-to-back slices",
    axes: [0, 2],
  },
  {
    id: "sagittal",
    label: "Sagittal",
    description: "Side-to-side slices",
    axes: [1, 2],
  },
] as const;
const CENTER = { x: 0, y: 0 };
const NO_FRAMES: AnalysisResult["frames"] = [];
type View = (typeof VIEWS)[number]["id"];
type Overlay = Exclude<View, "anatomical">;

export function Viewer({
  result,
  demo,
  threshold,
  applyingThreshold,
  children,
}: {
  result: AnalysisResult;
  demo: boolean;
  threshold: number;
  applyingThreshold: boolean;
  children: ReactNode;
}) {
  const initialView = useMemo(
    () => demo || result.frames.some((frame) => frame.segmentation)
      ? "segmentation"
      : "anatomical",
    [demo, result.frames],
  );
  const [active, setActive] = useState<View>(initialView);
  const [visible, setVisible] = useState({
    segmentation: true,
    uncertainty: true,
  });
  const [opacity, setOpacity] = useState(70);
  const [plane, setPlane] = useState<Plane>("axial");
  const [slices, setSlices] = useState<Partial<Record<Plane, number>>>({});
  const [compareLayers, setCompare] = useState(false);
  const [reviewMode, setReviewMode] = useState(false);
  const canReview = useMemo(() => !demo && !result.compositeImage && result.frames.length > 0 &&
    [result.frames, ...Object.values(result.additionalPlanes ?? {})].every(group =>
      group?.every(item => item.modalities && item.segmentation)), [demo, result]);
  const clinician = reviewMode && canReview;
  const compare = !clinician && compareLayers;
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState(CENTER);
  const drag = useRef<{ pointer: number; x: number; y: number } | null>(null);
  const id = useId();

  const available = PLANES.filter(
    (option) =>
      option.id === "axial" || result.additionalPlanes?.[option.id]?.length,
  );
  const selected = available.find((option) => option.id === plane) ?? PLANES[0];
  const frames =
    selected.id === "axial"
      ? result.frames
      : (result.additionalPlanes?.[selected.id] ?? []);
  const defaultIndex = useMemo(() => {
    const suggested = selected.id === "axial"
      ? frames.findIndex((frame) => frame.index === result.initialSlice)
      : -1;
    return suggested >= 0 ? suggested : Math.floor(frames.length / 2);
  }, [frames, result.initialSlice, selected.id]);
  const frameIndex = slices[selected.id] ?? defaultIndex;
  const frame = frames[frameIndex];
  usePreloadSlices(
    demo || clinician || result.compositeImage ? NO_FRAMES : frames,
    frameIndex,
  );
  const [horizontal, vertical] = selected.axes;
  const aspect =
    result.shapeVoxels && result.spacingMm
      ? (result.shapeVoxels[horizontal] * result.spacingMm[horizontal]) /
        (result.shapeVoxels[vertical] * result.spacingMm[vertical])
      : undefined;
  const canPan = zoom > 1 && Boolean(frame);
  const stageStyle: CSSProperties = {
    transform: `translate(${pan.x * 100}cqw, ${pan.y * 100}cqh) scale(${zoom})`,
    ...(aspect
      ? { width: `min(100cqw, calc(100cqh * ${aspect}))`, aspectRatio: aspect }
      : {}),
  };

  const resetTransform = () => {
    setZoom(1);
    setPan(CENTER);
    drag.current = null;
  };
  const reset = () => {
    setActive(initialView);
    setVisible({ segmentation: true, uncertainty: true });
    setCompare(false);
    setOpacity(70);
    setPlane("axial");
    setSlices({});
    resetTransform();
  };
  const panBy = (dx: number, dy: number) => {
    const limit = (zoom - 1) / 2;
    const clamp = (value: number) => Math.max(-limit, Math.min(limit, value));
    setPan((previous) => {
      const x = clamp(previous.x + dx);
      const y = clamp(previous.y + dy);
      return x === previous.x && y === previous.y ? previous : { x, y };
    });
  };
  const startPan = (event: PointerEvent<HTMLDivElement>) => {
    if (!canPan || event.button !== 0 || drag.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    };
  };
  const movePan = (event: PointerEvent<HTMLDivElement>) => {
    const previous = drag.current;
    if (!previous || previous.pointer !== event.pointerId) return;
    const { clientWidth, clientHeight } = event.currentTarget;
    panBy(
      (event.clientX - previous.x) / clientWidth,
      (event.clientY - previous.y) / clientHeight,
    );
    drag.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    };
  };
  const endPan = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer === event.pointerId) drag.current = null;
  };
  const panWithKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const steps = {
      ArrowLeft: [-0.05, 0],
      ArrowRight: [0.05, 0],
      ArrowUp: [0, -0.05],
      ArrowDown: [0, 0.05],
    } as const;
    const step = steps[event.key as keyof typeof steps];
    if (!canPan || !step) return;
    event.preventDefault();
    panBy(step[0], step[1]);
  };
  const hasView = (view: View) =>
    demo || view === "anatomical" || Boolean(frame?.[view]);
  const showLegend =
    !clinician && (active === "uncertainty" || compare) &&
    visible.uncertainty &&
    hasView("uncertainty");

  const toggle = (layer: Overlay) => (
    <label className="overlay-toggle">
      {layer === "segmentation" ? "Show highlight" : "Show uncertainty"}
      <input
        type="checkbox"
        checked={visible[layer]}
        onChange={(event) =>
          setVisible({ ...visible, [layer]: event.target.checked })
        }
      />
    </label>
  );

  const viewport = {
    className: `image-viewport${canPan ? " can-pan" : ""}`,
    role: canPan ? "group" : undefined,
    tabIndex: canPan ? 0 : undefined,
    onPointerDown: startPan,
    onPointerMove: movePan,
    onPointerUp: endPan,
    onPointerCancel: endPan,
    onLostPointerCapture: endPan,
    onKeyDown: panWithKeys,
  };

  const renderScan = (view: (typeof VIEWS)[number]) => {
    if (!frame) return null;
    const layer = view.id === "anatomical" ? undefined : frame[view.id];
    const shown = view.id !== "anatomical" && visible[view.id];
    return (
      <figure className="review-image" key={compare ? view.id : "scan"}>
        <div
          {...viewport}
          aria-label={canPan ? `${view.label} image. Use arrow keys to pan.` : undefined}
        >
          {demo ? (
            <>
              <div
                className={`image-stage${aspect ? " physical-aspect" : ""}`}
                style={stageStyle}
              >
                <DemoSlice
                  plane={selected.id}
                  slice={frame.index}
                  kind={view.id}
                  threshold={threshold}
                  overlay={shown}
                  opacity={opacity / 100}
                />
              </div>
              <span className="slice-badge">
                {selected.label} · Slice {frameIndex + 1} / {frames.length}
              </span>
            </>
          ) : (
            <SliceImages
              key={selected.id}
              stageClass={`image-stage${aspect ? " physical-aspect" : ""}`}
              stageStyle={stageStyle}
              opacity={opacity / 100}
              wanted={{
                base: frame.anatomical,
                overlay: shown ? layer : undefined,
                alt: `${selected.label} MRI, slice ${frameIndex + 1}`,
                overlayAlt: `${view.label} overlay`,
                badge: `${selected.label} · Slice ${frameIndex + 1} / ${frames.length}`,
              }}
            />
          )}
        </div>
        {compare && (
          <figcaption>
            {view.label}
            {view.id !== "anatomical" && !hasView(view.id)
              ? " · Unavailable"
              : ""}
          </figcaption>
        )}
      </figure>
    );
  };

  const zoomControl = (
    <label className="zoom-control">
      Zoom <output>{Math.round(zoom * 100)}%</output>
      <input
        type="range"
        min="1"
        max="4"
        step="0.25"
        value={zoom}
        onChange={(event) => {
          setZoom(Number(event.target.value));
          setPan(CENTER);
        }}
      />
    </label>
  );
  const sliceControl = frame && frames.length > 1 && (
    <label className="slice-control">
      <span>Slice</span>
      <input
        type="range"
        min="0"
        max={frames.length - 1}
        step="1"
        value={frameIndex}
        aria-valuetext={`Slice ${frameIndex + 1} of ${frames.length}`}
        onChange={(event) =>
          setSlices({
            ...slices,
            [selected.id]: Number(event.target.value),
          })
        }
      />
      <output>
        {frameIndex + 1} / {frames.length}
      </output>
    </label>
  );
  const highlight = visible.segmentation ? frame?.segmentation : undefined;

  return (
    <div className={`review-workspace${clinician ? " clinician-mode" : compare ? " comparison-mode" : ""}`}>
      <section
        className="panel review-scan"
        aria-label="MRI viewer"
        id={`${id}-image`}
      >
        {canReview && (
          <div className="review-modes" role="group" aria-label="Review mode">
            <button type="button" aria-pressed={!clinician} onClick={() => setReviewMode(false)}>Standard view</button>
            <button type="button" aria-pressed={clinician} onClick={() => setReviewMode(true)}>Clinician review</button>
          </div>
        )}
        {result.compositeImage ? (
          <figure className="review-composite">
            <img
              src={result.compositeImage}
              alt="Combined anatomical, segmentation, and uncertainty result"
            />
            <figcaption>
              Combined scan, highlight, and uncertainty image
            </figcaption>
          </figure>
        ) : (
          <div className="review-visual">
            {clinician && frame?.modalities ? (
              <>
                <div className="clinician-tools">
                  {sliceControl}
                  {zoomControl}
                  {toggle("segmentation")}
                </div>
                <ClinicianGrid key={`${selected.id}-${frame.index}-${highlight ? result.threshold : "off"}`}
                  scans={frame.modalities} overlay={highlight} viewport={viewport}
                  badge={`${selected.label} · Slice ${frameIndex + 1} / ${frames.length}`}
                  stageStyle={stageStyle} opacity={opacity / 100} />
              </>
            ) : compare ? (
              <div className="compare-grid">{VIEWS.map(renderScan)}</div>
            ) : (
              renderScan(VIEWS.find((view) => view.id === active) ?? VIEWS[0])
            )}
            {showLegend && (
              <div className="uncertainty-scale">
                <span>Lower uncertainty</span>
                <span className="heatmap-bar" aria-hidden="true" />
                <span>Higher uncertainty</span>
              </div>
            )}
            {!clinician && sliceControl}
          </div>
        )}
      </section>
      <div className="review-sidebar">
        {!clinician && !result.compositeImage && (
          <section className="panel review-controls" aria-label="Scan display">
            <div>
              <h2>{selected.label} brain view</h2>
              <p>
                {result.oblique
                  ? "Oblique acquisition slices"
                  : selected.description}
              </p>
            </div>
            {!compare && (
              <div
                className="view-options"
                role="group"
                aria-label="What to show on the scan"
              >
                {VIEWS.map((view) => (
                  <button
                    key={view.id}
                    type="button"
                    aria-pressed={active === view.id}
                    aria-controls={`${id}-image`}
                    disabled={!hasView(view.id)}
                    onClick={() => setActive(view.id)}
                  >
                    <span>
                      <strong>{view.label}</strong>
                      {view.id === "uncertainty" && (
                        <small>{view.description}</small>
                      )}
                    </span>
                    {view.id === "segmentation" && (
                      <span className="highlight-dot" aria-hidden="true" />
                    )}
                    {view.id === "uncertainty" && (
                      <span
                        className="heatmap-bar miniature"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                ))}
              </div>
            )}
            {compare ? (
              <div className="comparison-toggles">
                {hasView("segmentation") && toggle("segmentation")}
                {hasView("uncertainty") && toggle("uncertainty")}
              </div>
            ) : (
              active !== "anatomical" && hasView(active) && toggle(active)
            )}
            {!compare && !hasView(active) && (
              <p role="status">
                This overlay is unavailable on the selected slice.
              </p>
            )}
          </section>
        )}
        <ReviewSummary clinician={clinician} result={result} demo={demo} applyingThreshold={applyingThreshold} />
        <details className="panel advanced">
          <summary>
            <span>
              <strong>Advanced tools</strong>
              <small>
                Compare scan layers, adjust the view, and inspect model
                measurements.
              </small>
            </span>
            <Icon name="chevron" size={18} />
          </summary>
          <div className="advanced-content">
            {frame && !result.compositeImage && (
              <section className="advanced-section" aria-label="Image controls">
                <div className="section-heading">
                  <h3>Image controls</h3>
                  <button type="button" className="text-button" onClick={reset}>
                    Reset view
                  </button>
                </div>
                <div className="advanced-controls">
                  {available.length > 1 && (
                    <label>
                      Scan plane
                      <select
                        value={selected.id}
                        onChange={(event) => {
                          setPlane(event.target.value as Plane);
                          resetTransform();
                        }}
                      >
                        {available.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {!clinician && zoomControl}
                  <label>
                    Overlay opacity <output>{opacity}%</output>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      value={opacity}
                      onChange={(event) =>
                        setOpacity(Number(event.target.value))
                      }
                    />
                  </label>
                </div>
                {!clinician && <label className="check-confirm">
                  <input
                    type="checkbox"
                    checked={compare}
                    onChange={(event) => setCompare(event.target.checked)}
                  />{" "}
                  Compare all three views
                </label>}
                <p className="muted">
                  Zoom in, then drag the image or use the arrow keys to move
                  around.
                </p>
              </section>
            )}
            {children}
          </div>
        </details>
      </div>
    </div>
  );
}
