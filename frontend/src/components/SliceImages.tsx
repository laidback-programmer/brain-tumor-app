import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { AnalysisResult } from "../lib/types";

type Frame = AnalysisResult["frames"][number];

type Slice = {
  base: string;
  overlay?: string;
  alt: string;
  overlayAlt: string;
  badge: string;
};

// One entry per image URL, so each file is loaded only once.
const cache = new Map<
  string,
  { image: HTMLImageElement; ready: Promise<void> }
>();

function load(url: string): Promise<void> {
  let entry = cache.get(url);
  if (!entry) {
    const image = new Image();
    image.src = url;
    const ready = image.decode().catch(() => {
      cache.delete(url);
    });
    entry = { image, ready };
    cache.set(url, entry);
    if (cache.size > 1500) cache.delete(cache.keys().next().value as string);
  }
  return entry.ready;
}

// Generate just the next URL when a worker is free. Scrubbing can abandon
// the iterator without building a full list for each intermediate slice.
function* nearestImages(frames: Frame[], current: number) {
  const radius = Math.max(current, frames.length - 1 - current);
  for (let step = 0; step <= radius; step++) {
    for (const index of step ? [current + step, current - step] : [current]) {
      const frame = frames[index];
      if (!frame) continue;
      yield frame.anatomical;
      if (frame.segmentation) yield frame.segmentation;
      if (frame.uncertainty) yield frame.uncertainty;
    }
  }
}

export function usePreloadSlices(frames: Frame[], current: number) {
  useEffect(() => {
    if (!frames.length) return;
    let stopped = false;
    const queue = nearestImages(frames, current);
    const worker = async () => {
      while (!stopped) {
        const next = queue.next();
        if (next.done) return;
        await load(next.value);
      }
    };
    // Three at a time leaves room for the slice you are looking at.
    void Promise.all([worker(), worker(), worker()]);
    return () => {
      stopped = true;
    };
  }, [frames, current]);
}

/** Keeps the old slice on screen until the new one is fully ready. */
export function SliceImages({
  wanted,
  stageClass,
  stageStyle,
  opacity,
}: {
  wanted: Slice;
  stageClass: string;
  stageStyle: CSSProperties;
  opacity: number;
}) {
  const [shown, setShown] = useState(wanted);
  const latest = useRef(wanted);
  const displayed = useRef(wanted);
  const busy = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    latest.current = wanted;
    if (busy.current) return;
    busy.current = true;
    void (async () => {
      // Slices passed while loading are skipped; the newest one is loaded next.
      while (
        mounted.current &&
        (displayed.current.base !== latest.current.base ||
          displayed.current.overlay !== latest.current.overlay)
      ) {
        const next = latest.current;
        await Promise.all(
          [next.base, next.overlay].map((url) => (url ? load(url) : undefined)),
        );
        if (!mounted.current) break;
        displayed.current = next;
        setShown(next);
      }
      busy.current = false;
    })();
  }, [wanted.base, wanted.overlay]);

  return (
    <>
      <div className={stageClass} style={stageStyle}>
        <img src={shown.base} alt={shown.alt} draggable={false} />
        {shown.overlay && (
          <img
            className="image-layer"
            src={shown.overlay}
            alt={shown.overlayAlt}
            draggable={false}
            style={{ opacity }}
          />
        )}
      </div>
      <span className="slice-badge">{shown.badge}</span>
    </>
  );
}
