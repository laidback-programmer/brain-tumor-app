"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { publicAsset } from "./lib/assets";
import { UploadPanel } from "./components/UploadPanel/UploadPanel";
import { Viewer } from "./components/Viewer";
import { ModelDetails } from "./components/Results";
import { Progress } from "./components/Progress";
import { Landing } from "./components/Landing";
import { Icon } from "./components/Icon";
import { NavigationDock, workspaceScroller } from "./components/navigation-dock/navigation-dock";
import {
  allFilesReady,
  isDuplicate,
  matchBatch,
  sameScan,
  validateFile,
} from "./lib/validation";
import {
  emptyFiles,
  type AnalysisResult,
  type Files,
  type Job,
  type Modality,
} from "./lib/types";
import {
  API_BASE,
  cancelJob,
  checkHealth,
  delay,
  getJob,
  getJobCredential,
  getResult,
  hasBackend,
  HttpError,
  restoreJobCredential,
  retryJobRead,
  submitJob,
  type JobCredential,
} from "./lib/api";
import { makeDemo } from "./lib/demo";

type Connection = "unconfigured" | "connecting" | "online" | "offline";
type SavedAnalysis = {
  page: "progress" | "review";
  credential: JobCredential;
  threshold?: number;
};
type SavedWorkspace =
  | { page: "upload" | "uploading" }
  | { page: "sample"; threshold: number }
  | SavedAnalysis;
const STEPS = ["Add scans", "Run analysis", "Review results"];
const WORKSPACE_SESSION_KEY = `swin-evdnet:${publicAsset("")}:${API_BASE}:workspace`;

function isThreshold(value: unknown): value is number {
  return typeof value === "number" && value >= 0.1 && value <= 0.9;
}

function readWorkspace(): SavedWorkspace | null {
  try {
    const raw = window.sessionStorage.getItem(WORKSPACE_SESSION_KEY);
    const saved = raw ? (JSON.parse(raw) as SavedWorkspace | null) : null;
    if (saved?.page === "upload" || saved?.page === "uploading") return saved;
    if (saved?.page === "sample" && isThreshold(saved.threshold)) return saved;
    if (
      (saved?.page === "progress" || saved?.page === "review") &&
      typeof saved.credential?.id === "string" &&
      saved.credential.id &&
      typeof saved.credential.accessToken === "string" &&
      saved.credential.accessToken &&
      (saved.threshold === undefined || isThreshold(saved.threshold))
    )
      return saved;
  } catch {
    // Storage may be unavailable, or the saved state may come from an invalid session.
  }
  return null;
}

function saveWorkspace(workspace: SavedWorkspace | null) {
  try {
    if (workspace)
      window.sessionStorage.setItem(
        WORKSPACE_SESSION_KEY,
        JSON.stringify(workspace),
      );
    else window.sessionStorage.removeItem(WORKSPACE_SESSION_KEY);
  } catch {
    // Navigation and analysis still work when the browser blocks session storage.
  }
}

function saveAnalysis(
  id: string,
  page: SavedAnalysis["page"],
  threshold?: number,
) {
  const credential = getJobCredential(id);
  if (credential) saveWorkspace({ page, credential, threshold });
}

async function switchScreen(update: () => void) {
  if (
    !document.startViewTransition ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    update();
    return;
  }
  const transition = document.startViewTransition(() => {
    flushSync(update);
    workspaceScroller().scrollTo(0, 0);
  });
  // The browser can skip the animation while still applying the screen change.
  void transition.ready.catch(() => {});
  await transition.updateCallbackDone;
}

function ThresholdInput({
  threshold,
  onChange,
  disabled,
}: {
  threshold: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  return (
    <label className="threshold-control">
      <span>
        Highlight threshold <output>{threshold.toFixed(2)}</output>
      </span>
      <input
        type="range"
        min="0.1"
        max="0.9"
        step="0.05"
        value={threshold}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

export default function App() {
  const [files, setFiles] = useState<Files>(emptyFiles);
  const [pending, setPending] = useState<File[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [errors, setErrors] = useState<Partial<Record<Modality, string>>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [connection, setConnection] = useState<Connection>(
    hasBackend ? "connecting" : "unconfigured",
  );
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [demo, setDemo] = useState(false);
  const [demoThreshold, setDemoThreshold] = useState(0.5);
  const [threshold, setThreshold] = useState(0.5);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState("");
  const [thresholdError, setThresholdError] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [applyingThreshold, setApplyingThreshold] = useState(false);

  const request = useRef<AbortController | null>(null);
  const cancelRequest = useRef<AbortController | null>(null);
  const thresholdRequest = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const previousPage = useRef("welcome");
  const displayResult = useMemo(
    () => (demo ? makeDemo(demoThreshold) : result),
    [demo, demoThreshold, result],
  );
  const page = job
    ? "progress"
    : displayResult
      ? "review"
      : uploadOpen
        ? "upload"
        : "welcome";
  const activeStep = page === "review" ? 2 : page === "progress" ? 1 : 0;
  const configuredLimit = Number(process.env.NEXT_PUBLIC_MAX_FILE_MB ?? 256);
  const fileLimit =
    Number.isFinite(configuredLimit) && configuredLimit > 0
      ? configuredLimit
      : 256;
  const canRun =
    confirmed &&
    !pending.length &&
    allFilesReady(files) &&
    !Object.values(errors).some(Boolean) &&
    connection === "online";

  useEffect(() => {
    if (!hasBackend) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    let disposed = false;
    setConnection("connecting");
    checkHealth(controller.signal)
      .then(() => {
        if (!disposed) setConnection("online");
      })
      .catch(() => {
        if (!disposed) setConnection("offline");
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timeout);
    };
  }, [refresh]);

  useEffect(() => {
    if (previousPage.current === page) return;
    previousPage.current = page;
    heading.current?.focus({ preventScroll: true });
    workspaceScroller().scrollTo(0, 0);
  }, [page]);

  const leaveResult = () => {
    thresholdRequest.current?.abort();
    thresholdRequest.current = null;
    setApplyingThreshold(false);
    setThresholdError("");
    setResult(null);
    setDemo(false);
  };

  const goHome = () => {
    if (request.current || page === "welcome") return;
    void switchScreen(() => {
      saveWorkspace(null);
      leaveResult();
      setUploadOpen(false);
      setError("");
    });
  };

  const startUpload = useCallback(() => {
    void switchScreen(() => {
      saveWorkspace({ page: "upload" });
      setUploadOpen(true);
    });
  }, []);

  const updateSampleThreshold = (value: number) => {
    saveWorkspace({ page: "sample", threshold: value });
    setDemoThreshold(value);
  };

  const newAnalysis = () => {
    void switchScreen(() => {
      saveWorkspace({ page: "upload" });
      leaveResult();
      setFiles(emptyFiles());
      setPending([]);
      setProblems([]);
      setErrors({});
      setConfirmed(false);
      setThreshold(0.5);
      setError("");
      setUploadOpen(true);
    });
  };

  const scrollBehavior = (): ScrollBehavior =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "auto"
      : "smooth";

  const canLeaveResult = () =>
    page !== "review" ||
    demo ||
    window.confirm(
      "Close this result? You will need to run the analysis again.",
    );

  const dockHome = () => {
    if (page === "welcome")
      workspaceScroller().scrollTo({ top: 0, behavior: scrollBehavior() });
    else if (canLeaveResult()) goHome();
  };

  const dockUpload = () => {
    if (request.current || page === "upload" || !canLeaveResult()) return;
    if (page === "review" && !demo) {
      newAnalysis();
      return;
    }
    void switchScreen(() => {
      saveWorkspace({ page: "upload" });
      leaveResult();
      setUploadOpen(true);
    });
  };

  const dockSection = async (id: string) => {
    const scroll = () =>
      document
        .getElementById(id)
        ?.scrollIntoView({ behavior: scrollBehavior() });
    if (page === "welcome") {
      scroll();
      return;
    }
    if (request.current || !canLeaveResult()) return;
    await switchScreen(() => {
      saveWorkspace(null);
      leaveResult();
      setUploadOpen(false);
      setError("");
    });
    requestAnimationFrame(scroll);
  };

  const onFile = useCallback((key: Modality, file: File | null) => {
    if (request.current) return;
    const issue =
      file &&
      (validateFile(file, fileLimit) ||
        (isDuplicate(file, files, key)
          ? "This file is already assigned to another scan type."
          : null));
    setErrors((previous) => ({ ...previous, [key]: issue || undefined }));
    setFiles((previous) => ({
      ...previous,
      [key]: issue ? previous[key] : file,
    }));
    if (file && !issue)
      setPending((previous) =>
        previous.filter((item) => !sameScan(file, item)),
      );
    setConfirmed(false);
    setError("");
  }, [fileLimit, files]);

  const onBatch = (selected: File[]) => {
    if (!selected.length || request.current) return;
    const batch = matchBatch(files, pending, selected, fileLimit);
    setFiles(batch.slots);
    setPending(batch.unmatched);
    setProblems(batch.problems);
    setErrors((previous) =>
      Object.fromEntries(
        Object.entries(previous).filter(
          ([modality]) =>
            batch.slots[modality as Modality] === files[modality as Modality],
        ),
      ),
    );
    setConfirmed(false);
    setError("");
  };

  const removePending = (file: File) =>
    setPending((previous) => previous.filter((item) => item !== file));

  const assign = (modality: Modality, file: File) => {
    if (isDuplicate(file, files, modality)) {
      setProblems([`${file.name} is already assigned to another scan type.`]);
      return;
    }
    onFile(modality, file);
  };

  const followAnalysis = useCallback(
    async (
      controller: AbortController,
      start: () => Promise<Job>,
      saved?: SavedAnalysis,
    ) => {
      let succeeded = false;
      try {
        let current = await start();
        controller.signal.throwIfAborted();
        setJob(current);
        const id = current.id;
        while (!["completed", "failed", "cancelled"].includes(current.stage)) {
          await delay(1500, controller.signal);
          current = await retryJobRead(
            (signal) => getJob(id, signal),
            controller.signal,
            setRetryAttempt,
          );
          setJob(current);
        }
        if (current.stage === "failed")
          throw new Error(
            current.message ||
              "Analysis stopped. Check your scans and try again.",
          );
        if (current.stage === "cancelled") {
          setError(
            saved
              ? "Analysis cancelled. Select your scans to start again."
              : "Analysis cancelled. Your scans are still selected.",
          );
          return;
        }
        const completed = await retryJobRead(
          (signal) => getResult(id, signal, saved?.threshold),
          controller.signal,
          setRetryAttempt,
        );
        saveAnalysis(id, "review", saved?.threshold);
        succeeded = true;
        setResult(completed);
        setThreshold(completed.threshold);
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (saved && failure instanceof HttpError && failure.status === 404) {
          setError(
            "This analysis has expired or is unavailable. Select your scans to start again.",
          );
        } else if (failure instanceof HttpError && failure.field) {
          const field = failure.field;
          setErrors((previous) => ({ ...previous, [field]: failure.message }));
          setConfirmed(false);
          setError(
            "Check the scan marked below. Your other files are still selected.",
          );
        } else {
          setError(
            failure instanceof Error
              ? failure.message
              : "Analysis could not finish. Please try again.",
          );
        }
      } finally {
        if (request.current === controller && !controller.signal.aborted) {
          if (!succeeded) saveWorkspace({ page: "upload" });
          cancelRequest.current?.abort();
          cancelRequest.current = null;
          request.current = null;
          await switchScreen(() => {
            setJob(null);
            setRetryAttempt(0);
            setCancelling(false);
          });
        }
      }
    },
    [],
  );

  useEffect(() => {
    const saved = readWorkspace();
    if (saved?.page === "sample") {
      setDemoThreshold(saved.threshold);
      setDemo(true);
    } else if (saved) {
      setUploadOpen(true);
      if (saved.page === "uploading") {
        setError("The upload was interrupted. Select your scans to try again.");
        saveWorkspace({ page: "upload" });
      } else if (
        (saved.page === "progress" || saved.page === "review") &&
        hasBackend
      ) {
        const { id } = saved.credential;
        const controller = new AbortController();
        restoreJobCredential(saved.credential);
        request.current = controller;
        setJob({ id, stage: saved.page === "review" ? "completed" : "queued" });
        void followAnalysis(
          controller,
          () =>
            retryJobRead(
              (signal) => getJob(id, signal),
              controller.signal,
              setRetryAttempt,
            ),
          saved,
        );
      }
    }

    return () => {
      request.current?.abort();
      cancelRequest.current?.abort();
      thresholdRequest.current?.abort();
    };
  }, [followAnalysis]);

  const run = () => {
    if (request.current || !canRun) return;
    const controller = new AbortController();
    request.current = controller;
    void followAnalysis(controller, async () => {
      await switchScreen(() => {
        saveWorkspace({ page: "uploading" });
        setError("");
        setJob({ id: "submitting", stage: "uploading" });
      });
      controller.signal.throwIfAborted();
      const current = await submitJob(files, threshold, controller.signal);
      controller.signal.throwIfAborted();
      saveAnalysis(current.id, "progress");
      return current;
    });
  };

  const cancel = async () => {
    if (!job?.cancellable || cancelRequest.current || cancelling) return;
    const controller = new AbortController();
    cancelRequest.current = controller;
    setCancelling(true);
    setError("");
    try {
      await cancelJob(
        job.id,
        AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
      );
    } catch {
      if (!controller.signal.aborted) {
        setError(
          "Could not send the cancellation request. Try again when the connection returns.",
        );
        setCancelling(false);
      }
    } finally {
      if (cancelRequest.current === controller) cancelRequest.current = null;
    }
  };

  const applyThreshold = async () => {
    if (
      !result?.adjustableThreshold ||
      threshold === result.threshold ||
      thresholdRequest.current
    )
      return;
    const controller = new AbortController();
    thresholdRequest.current = controller;
    setApplyingThreshold(true);
    setThresholdError("");
    try {
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(30000),
      ]);
      const updated = await getResult(result.id, signal, threshold);
      signal.throwIfAborted();
      saveAnalysis(result.id, "review", updated.threshold);
      setResult(updated);
      setThreshold(updated.threshold);
    } catch (failure) {
      if (!controller.signal.aborted)
        setThresholdError(
          failure instanceof Error
            ? failure.message
            : "Could not update the threshold.",
        );
    } finally {
      if (thresholdRequest.current === controller) {
        thresholdRequest.current = null;
        setApplyingThreshold(false);
      }
    }
  };

  return (
    <div className="app-shell">
      <a className="skip-link" href="#workspace">
        Skip to workspace
      </a>
      <NavigationDock
        page={page}
        disabled={Boolean(job)}
        onHome={dockHome}
        onUpload={dockUpload}
        onSection={(id) => void dockSection(id)}
      />

      <div id="app-scroll">
        <header
          className={`app-header${page === "welcome" ? " app-header--welcome" : ""}`}
        >
          <div className="header-inner">
            <div className="header-brand">
              <button
                type="button"
                className="brand"
                onClick={goHome}
                disabled={Boolean(job)}
              >
                <img
                  src={publicAsset("icon.svg")}
                  width="31"
                  height="31"
                  alt=""
                />
                <strong>Swin-EVDNet</strong>
              </button>
              <span className="badge research">Research use only</span>
              {demo && <span className="badge sample">Sample data</span>}
            </div>
            <ol className="journey" aria-label="Analysis steps">
              {STEPS.map((label, index) => (
                <li
                  key={label}
                  className={
                    index === activeStep
                      ? "current"
                      : index < activeStep
                        ? "done"
                        : ""
                  }
                  aria-current={index === activeStep ? "step" : undefined}
                >
                  <span className="step-marker">
                    {index < activeStep ? (
                      <Icon name="check" size={12} />
                    ) : (
                      index + 1
                    )}
                  </span>
                  {label}
                </li>
              ))}
            </ol>
          </div>
        </header>

        <main id="workspace" key={page} className={`workspace page-${page}`}>
          {page === "welcome" && (
            <Landing headingRef={heading} onStart={startUpload} />
          )}

          {page === "upload" && (
            <>
              <div className="page-heading">
                <div>
                  <h1 ref={heading} tabIndex={-1}>
                    Add your scans
                  </h1>
                  <p>
                    Choose four files, then check that each one is in the right
                    slot.
                  </p>
                </div>
              </div>
              {connection !== "online" && (
                <div className="notice" role="status">
                  <Icon name="info" size={18} />
                  <p>
                    {connection === "connecting"
                      ? "Connecting to the analysis service…"
                      : connection === "offline"
                        ? "The analysis service is unavailable. You can still choose your files."
                        : "Analysis is unavailable in this setup."}
                  </p>
                  {connection === "offline" && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => setRefresh((value) => value + 1)}
                    >
                      Check connection
                    </button>
                  )}
                </div>
              )}
              {error && (
                <p className="notice error" role="alert">
                  {error}
                </p>
              )}
              <UploadPanel
                files={files}
                pending={pending}
                problems={problems}
                errors={errors}
                confirmed={confirmed}
                canRun={canRun}
                onBatch={onBatch}
                onFile={onFile}
                onAssign={assign}
                onRemovePending={removePending}
                onConfirm={setConfirmed}
                onRun={() => void run()}
              />
              <details className="panel advanced">
                <summary>
                  <span>
                    <strong>Analysis settings</strong>
                    <small>Choose a starting threshold for the highlight.</small>
                  </span>
                  <Icon name="chevron" />
                </summary>
                <div className="advanced-content">
                  <ThresholdInput threshold={threshold} onChange={setThreshold} />
                </div>
              </details>
            </>
          )}

          {job && (
            <div className="analysis-shell">
              {error && (
                <p className="notice error" role="alert">
                  {error}
                </p>
              )}
              <Progress
                job={job}
                retryAttempt={retryAttempt}
                headingRef={heading}
                cancelling={cancelling}
                onCancel={job.cancellable ? () => void cancel() : undefined}
              />
            </div>
          )}

          {displayResult && !job && (
            <>
              <div className="page-heading review-heading">
                <h1 ref={heading} tabIndex={-1}>
                  Review results
                </h1>
                <button
                  type="button"
                  className="text-button"
                  onClick={demo ? goHome : newAnalysis}
                >
                  {demo ? "Exit sample" : "Analyze another case"}{" "}
                  <Icon name={demo ? "close" : "arrow"} size={16} />
                </button>
              </div>
              <Viewer
                key={displayResult.id}
                result={displayResult}
                demo={demo}
                threshold={demo ? demoThreshold : threshold}
                applyingThreshold={applyingThreshold}
              >
                <section
                  className="advanced-section"
                  aria-label="Highlight threshold"
                >
                  <h3>Adjust the highlighted area</h3>
                  <ThresholdInput
                    threshold={demo ? demoThreshold : threshold}
                    onChange={demo ? updateSampleThreshold : setThreshold}
                    disabled={
                      applyingThreshold ||
                      Boolean(result && !result.adjustableThreshold)
                    }
                  />
                  {result?.adjustableThreshold ? (
                    <div className="threshold-actions">
                      <button
                        type="button"
                        className="button secondary"
                        disabled={
                          applyingThreshold || threshold === result.threshold
                        }
                        onClick={() => void applyThreshold()}
                      >
                        {applyingThreshold ? "Updating mask…" : "Apply threshold"}
                      </button>
                      <p role="status">
                        Applied threshold {result.threshold.toFixed(2)}. Updates
                        use the saved prediction.
                      </p>
                    </div>
                  ) : (
                    <p className="muted">
                      {demo
                        ? "The sample highlight and measurements update as you move the slider."
                        : "Threshold adjustment requires saved prediction files."}
                    </p>
                  )}
                  {thresholdError && (
                    <p className="notice error" role="alert">
                      {thresholdError}
                    </p>
                  )}
                </section>
                <ModelDetails result={displayResult} />
              </Viewer>
            </>
          )}
          {page !== "welcome" && (
            <footer className="app-footer">
              <span>Swin-EVDNet</span>
              <span>Built for research use</span>
            </footer>
          )}
        </main>
      </div>
    </div>
  );
}
