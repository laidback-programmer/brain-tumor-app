"use client";

import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  Controls,
  Handle,
  Panel,
  Position,
  ReactFlow,
  getSmoothStepPath,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeChangeset,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import {
  Check,
  Layers,
  ListChecks,
  ScanLine,
  Upload,
  type LucideIcon,
} from "lucide-react";
import { workflowSteps } from "./workflowSteps";
import "@xyflow/react/dist/style.css";

type Status = "pending" | "running" | "done";
type FlowLayout = "wide" | "compact" | "stacked";
type StepData = {
  title: string;
  subtitle: string;
  description: string;
  chip: string;
  icon: LucideIcon;
  tint: string;
  status: Status;
  targetPosition?: Position;
  sourcePosition?: Position;
};
type StepNode = Node<StepData, "stepCard">;
type WorkflowEdge = Edge<{ active: boolean }, "flowEdge">;

const INITIAL_STATUSES: Status[] = ["pending", "pending", "pending", "pending"];
const RUN_TIME = 1400;
const HANDOFF_TIME = 400;
const REPLAY_DELAY = 3000;
const SUCCESS_GREEN = "#4ade80";

const STEPS: StepNode[] = [
  {
    id: "add",
    type: "stepCard",
    position: { x: 0, y: 90 },
    data: {
      ...workflowSteps.add,
      subtitle: "Input",
      chip: "T1 · T1ce · T2 · FLAIR",
      icon: Upload,
      tint: "#60a5fa",
      status: "pending",
    },
  },
  {
    id: "confirm",
    type: "stepCard",
    position: { x: 325, y: 0 },
    data: {
      ...workflowSteps.confirm,
      subtitle: "Validation",
      chip: "4 / 4 scans matched",
      icon: ListChecks,
      tint: "#a78bfa",
      status: "pending",
    },
  },
  {
    id: "analyze",
    type: "stepCard",
    position: { x: 650, y: 90 },
    data: {
      ...workflowSteps.analyze,
      subtitle: "Swin-EVDNet",
      chip: "Mask + uncertainty ready",
      icon: ScanLine,
      tint: "#fbbf24",
      status: "pending",
    },
  },
  {
    id: "review",
    type: "stepCard",
    position: { x: 975, y: 0 },
    data: {
      ...workflowSteps.review,
      subtitle: "Output",
      chip: "mask.nii.gz",
      icon: Layers,
      tint: SUCCESS_GREEN,
      status: "pending",
    },
  },
];

// Keep the execution order while arranging cards to fit the available canvas.
function createLayout(mode: FlowLayout): StepNode[] {
  if (mode === "wide") return STEPS;

  // Clockwise path on tablets: across the top, down, then back across.
  const positions = [
    { x: 0, y: 0 },
    { x: 325, y: 0 },
    { x: 325, y: 270 },
    { x: 0, y: 270 },
  ];
  const targets = [Position.Left, Position.Left, Position.Top, Position.Right];
  const sources = [Position.Right, Position.Bottom, Position.Left, Position.Left];

  return STEPS.map((node, index) => {
    if (mode === "stacked") {
      return {
        ...node,
        position: { x: 0, y: index * 260 },
        data: {
          ...node.data,
          targetPosition: Position.Top,
          sourcePosition: Position.Bottom,
        },
      };
    }

    return {
      ...node,
      position: positions[index],
      data: {
        ...node.data,
        targetPosition: targets[index],
        sourcePosition: sources[index],
      },
    };
  });
}

function getFitViewOptions(mode: FlowLayout) {
  return {
    padding: { x: 16, y: 72 },
    maxZoom: mode === "wide" ? 1.35 : 1.05,
  };
}

const CONNECTIONS: WorkflowEdge[] = [
  {
    id: "add-confirm",
    source: "add",
    target: "confirm",
    type: "flowEdge",
    data: { active: false },
  },
  {
    id: "confirm-analyze",
    source: "confirm",
    target: "analyze",
    type: "flowEdge",
    data: { active: false },
  },
  {
    id: "analyze-review",
    source: "analyze",
    target: "review",
    type: "flowEdge",
    data: { active: false },
  },
];

const ACTIVE_EDGES = CONNECTIONS.map(edge => ({ ...edge, data: { active: true } }));

function StepCard({ data }: NodeProps<StepNode>) {
  return <CardContent {...data} />;
}

const CardContent = memo(function CardContent(data: StepData) {
  const Icon = data.icon;
  return (
    <article
      className="how-it-works-flow__card"
      data-status={data.status}
      style={{ "--tint": data.tint } as CSSProperties}
    >
      <Handle
        type="target"
        position={data.targetPosition ?? Position.Left}
        isConnectable={false}
        className="how-it-works-flow__handle"
      />
      <div className="how-it-works-flow__header">
        <span
          className="how-it-works-flow__icon"
          style={{ color: data.tint, backgroundColor: `${data.tint}22` }}
        >
          <Icon size={20} aria-hidden="true" />
        </span>
        <div>
          <h3>{data.title}</h3>
          <p className="how-it-works-flow__subtitle">
            {data.status === "running" ? "Running…" : data.subtitle}
          </p>
        </div>
        <span
          className="how-it-works-flow__status"
          role="img"
          aria-label={data.status === "done" ? "Completed" : data.status}
        >
          {data.status === "done" && (
            <Check size={15} strokeWidth={3} aria-hidden="true" />
          )}
        </span>
      </div>
      <p className="how-it-works-flow__description">{data.description}</p>
      {/* Always rendered so the card height never changes (keeps edge endpoints stable) */}
      <div
        className="how-it-works-flow__result"
        data-visible={data.status === "done"}
      >
        <code>{data.chip}</code>
      </div>
      {data.status === "running" && (
        <span className="how-it-works-flow__bar" aria-hidden="true" />
      )}
      <Handle
        type="source"
        position={data.sourcePosition ?? Position.Right}
        isConnectable={false}
        className="how-it-works-flow__handle"
      />
    </article>
  );
});

function FlowEdge({
  id,
  data,
  sourceX,
  sourceY,
  sourcePosition,
  targetX,
  targetY,
  targetPosition,
}: EdgeProps<WorkflowEdge>) {
  const active = data?.active === true;
  const [edgePath] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 12,
  });

  return (
    <BaseEdge
      id={id}
      path={edgePath}
      pathLength={active ? 1 : undefined}
      className={active ? "how-it-works-flow__edge-active" : undefined}
      interactionWidth={0}
      style={{
        stroke: active ? SUCCESS_GREEN : "#3f3f46",
        strokeWidth: active ? 2.5 : 2,
        strokeDasharray: active ? "1 1" : "4 4",
        transition: "stroke 300ms ease",
      }}
    />
  );
}

const nodeTypes = { stepCard: StepCard };
const edgeTypes = { flowEdge: FlowEdge };

const STYLES = `
  .how-it-works-flow__canvas .react-flow__pane { touch-action: pan-y; cursor: default !important; }
  .how-it-works-flow__canvas .react-flow { background: transparent; }
  .how-it-works-flow__canvas .react-flow__background { background-color: transparent !important; }
  .how-it-works-flow__canvas .react-flow__controls {
    overflow: hidden; border: 1px solid #090909; border-radius: 8px;
    --xy-controls-button-background-color: #090909;
    --xy-controls-button-background-color-hover: #2e2e33;
    --xy-controls-button-border-color: #2e2e33;
    --xy-controls-button-color: #fff;
    --xy-controls-button-color-hover: #fff;
  }
  .how-it-works-flow__canvas .react-flow__controls-button { width: 44px; height: 44px; }
  .how-it-works-flow__counter, .how-it-works-flow__reset {
    padding: 4px 10px; border: 1px solid #2e2e33; border-radius: 999px;
    background: #1c1c1f; color: #a1a1aa; font: 13px ui-monospace, monospace;
  }
  .how-it-works-flow__reset { min-height: 44px; }
  .how-it-works-flow__reset:hover { background: #2e2e33; color: #fff; }
  .how-it-works-flow__canvas .react-flow__node.dragging { z-index: 1000 !important; }
  .react-flow__node.dragging .how-it-works-flow__card { box-shadow: 0 8px 24px #00000080; }
  .how-it-works-flow__card {
    position: relative; box-sizing: border-box; width: 250px; padding: 14px 16px; overflow: hidden;
    user-select: none;
    border: 1px solid #2e2e33; border-radius: 12px; background: #1c1c1f;
    transition: opacity 180ms ease, border-color 250ms ease, box-shadow 180ms ease;
  }
  .how-it-works-flow__card[data-status='pending'] { opacity: .55; }
  .how-it-works-flow__card[data-status='running'] {
    border-color: #3b82f6; box-shadow: 0 0 16px #3b82f638;
  }
  .how-it-works-flow__card[data-status='done'] {
    border-color: color-mix(in srgb, var(--tint) 45%, #2e2e33);
  }
  .how-it-works-flow__header { display: grid; grid-template-columns: 40px minmax(0, 1fr) 22px; align-items: center; gap: 12px; }
  .how-it-works-flow__icon { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 10px; }
  .how-it-works-flow__card h3 { margin: 0; color: #fff; font-size: 16px; font-weight: 600; line-height: 1.3; }
  .how-it-works-flow__subtitle { margin: 3px 0 0; color: #a1a1aa; font-size: 12.5px; line-height: 1.3; }
  .how-it-works-flow__description { margin: 12px 0 0; color: #c4c4cc; font-size: 13.5px; line-height: 1.5; }
  .how-it-works-flow__status {
    box-sizing: border-box; display: grid; place-items: center; justify-self: center;
    width: 20px; height: 20px; border: 2px solid #52525b; border-radius: 50%;
  }
  .how-it-works-flow__card[data-status='running'] .how-it-works-flow__status {
    border-color: #60a5fa; border-top-color: transparent; animation: how-it-works-spin .7s linear infinite;
  }
  .how-it-works-flow__card[data-status='done'] .how-it-works-flow__status {
    width: 24px; height: 24px; border: 0; color: #102218; background: #4ade80;
    animation: how-it-works-tick 200ms ease-out both;
  }
  .how-it-works-flow__result {
    margin-top: 12px; padding-top: 10px; border-top: 1px solid #2e2e33;
    opacity: 0; transition: opacity 250ms ease;
  }
  .how-it-works-flow__result[data-visible='true'] { opacity: 1; }
  .how-it-works-flow__result code {
    display: inline-block; max-width: 100%; padding: 4px 8px; overflow-wrap: anywhere;
    border-radius: 6px; background: #141416; color: #a7f3d0;
    font: 13px/1.3 ui-monospace, monospace;
  }
  .how-it-works-flow__bar {
    position: absolute; left: 0; right: 0; bottom: 0; height: 3px;
    overflow: hidden; background: #3b82f622;
  }
  .how-it-works-flow__bar::after {
    content: ''; position: absolute; inset: 0; width: 40%; background: #3b82f6;
    animation: how-it-works-slide 1s ease-in-out infinite;
  }
  .how-it-works-flow .how-it-works-flow__handle {
    box-sizing: border-box; width: 8px; height: 8px; min-width: 0; min-height: 0;
    border: 0; border-radius: 1px; background: #52525b; pointer-events: none;
  }
  .how-it-works-flow .how-it-works-flow__edge-active {
    animation: how-it-works-draw .5s ease-out both; filter: drop-shadow(0 0 3px #4ade8080);
  }

  @keyframes how-it-works-spin { to { transform: rotate(360deg); } }
  @keyframes how-it-works-tick { from { transform: scale(0); } to { transform: scale(1); } }
  @keyframes how-it-works-draw { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
  @keyframes how-it-works-slide { from { transform: translateX(-100%); } to { transform: translateX(250%); } }

  @media (prefers-reduced-motion: reduce) {
    .how-it-works-flow__card, .how-it-works-flow__result { transition: none; }
    .how-it-works-flow__bar::after { animation: none; width: 100%; }
    .how-it-works-flow .how-it-works-flow__status,
    .how-it-works-flow .how-it-works-flow__edge-active { animation: none; }
  }
`;

export default function HowItWorksFlow() {
  const headingId = useId();
  const canvasRef = useRef<HTMLDivElement>(null);
  const [statuses, setStatuses] = useState<Status[]>(INITIAL_STATUSES);
  const [flowLayout, setFlowLayout] = useState<FlowLayout>("wide");
  const layoutModeRef = useRef<FlowLayout>("wide");
  const flowInstanceRef = useRef<ReactFlowInstance<StepNode, WorkflowEdge> | null>(null);
  // Layout (positions) lives in its own state so dragging survives status updates
  const [layout, setLayout] = useState<StepNode[]>(STEPS);

  // React Flow 13: onNodesChange receives a NodeChangeset, applied with .applyTo()
  const onNodesChange = useCallback(
    (changes: NodeChangeset<StepNode>) =>
      setLayout((current) => changes.applyTo(current)),
    [],
  );
  const resetLayout = useCallback(() => setLayout(createLayout(flowLayout)), [flowLayout]);
  const onInit = useCallback((instance: ReactFlowInstance<StepNode, WorkflowEdge>) => {
    flowInstanceRef.current = instance;
  }, []);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let lastWidth = 0;
    let frame = 0;
    const updateLayout = () => {
      const width = canvas.clientWidth;
      if (width === 0 || width === lastWidth) return;
      lastWidth = width;
      window.cancelAnimationFrame(frame);
      const next: FlowLayout = width >= 1100 ? "wide" : width >= 600 ? "compact" : "stacked";
      // Don't reset dragged cards or restart animations on ordinary resizes.
      if (layoutModeRef.current === next) {
        frame = window.requestAnimationFrame(() => {
          void flowInstanceRef.current?.fitView(getFitViewOptions(next));
        });
        return;
      }
      layoutModeRef.current = next;
      flowInstanceRef.current = null;
      setFlowLayout(next);
      setLayout(createLayout(next));
    };

    updateLayout();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", updateLayout);
      return () => {
        window.removeEventListener("resize", updateLayout);
        window.cancelAnimationFrame(frame);
      };
    }
    const observer = new ResizeObserver(updateLayout);
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let timeout: number | undefined;
    let observer: IntersectionObserver | undefined;
    let started = false;
    let disposed = false;

    // Each callback schedules only the next action, so a single timeout is outstanding.
    const schedule = (action: () => void, delay: number) => {
      timeout = window.setTimeout(() => {
        if (!disposed) action();
      }, delay);
    };

    const updateStep = (index: number, status: Status) => {
      setStatuses((previous) =>
        previous.map((value, stepIndex) =>
          stepIndex === index ? status : value,
        ),
      );
    };

    const execute = (index: number) => {
      updateStep(index, "running");
      schedule(() => {
        updateStep(index, "done");
        if (index < STEPS.length - 1) {
          schedule(() => execute(index + 1), HANDOFF_TIME);
        } else {
          schedule(() => {
            setStatuses([...INITIAL_STATUSES]);
            schedule(() => execute(0), HANDOFF_TIME);
          }, REPLAY_DELAY);
        }
      }, RUN_TIME);
    };

    const start = () => {
      if (started || disposed) return;
      started = true;
      observer?.disconnect();
      execute(0);
    };

    if (typeof IntersectionObserver === "undefined") {
      start();
    } else {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) start();
        },
        { threshold: 0.15 },
      );
      observer.observe(canvas);
    }

    return () => {
      disposed = true;
      observer?.disconnect();
      window.clearTimeout(timeout);
    };
  }, []);

  const nodes = useMemo<StepNode[]>(
    () =>
      layout.map((node, index) => ({
        ...node,
        data: { ...node.data, status: statuses[index] },
      })),
    [layout, statuses],
  );

  const doneCount = statuses.filter((status) => status === "done").length;
  const edges = useMemo(
    () => CONNECTIONS.map((edge, index) => index < doneCount ? ACTIVE_EDGES[index] : edge),
    [doneCount],
  );
  const fitOptions = useMemo(() => getFitViewOptions(flowLayout), [flowLayout]);

  return (
    <section className="how-it-works-flow" aria-labelledby={headingId}>
      <style>{STYLES}</style>
      <h2 id={headingId}>How it works</h2>
      <div
        ref={canvasRef}
        className="how-it-works-flow__canvas"
        role="region"
        aria-label="Illustrated workflow run"
      >
        <ReactFlow<StepNode, WorkflowEdge>
          key={flowLayout}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onInit={onInit}
          onNodesChange={onNodesChange}
          nodesDraggable={flowLayout !== "stacked"}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          panOnDrag={flowLayout === "stacked" ? false : [1, 2]}
          zoomOnPinch={flowLayout !== "stacked"}
          zoomOnScroll={false}
          preventScrolling={false}
          fitView
          fitViewOptions={fitOptions}
          attributionPosition="bottom-left"
        >
          <Background
            variant={BackgroundVariant.Dots}
            gap={16}
            size={1}
            color="#2a2a2e"
          />
          <Controls
            position="bottom-right"
            orientation={flowLayout === "wide" ? "vertical" : "horizontal"}
            fitViewOptions={fitOptions}
            showInteractive={false}
          />
          <Panel position="top-left">
            <button
              type="button"
              className="how-it-works-flow__reset"
              onClick={resetLayout}
            >
              Reset layout
            </button>
          </Panel>
          <Panel position="top-right" className="how-it-works-flow__counter">
            {doneCount === STEPS.length
              ? "✓ Complete"
              : `Step ${doneCount + 1} / ${STEPS.length}`}
          </Panel>
        </ReactFlow>
      </div>
    </section>
  );
}
