"use client";

import { memo, useState } from "react";
import { publicAsset } from "../lib/assets";

const HERO_PHOTOS = new Set(process.env.HERO_PHOTOS?.split(","));
const SEQUENCES = ["T1", "T1ce", "T2", "FLAIR"] as const;
type Sequence = (typeof SEQUENCES)[number];

// Grey levels that roughly imitate how each sequence looks.
const TONES: Record<
  Sequence,
  {
    skull: string;
    grey: string;
    white: string;
    fluid: string;
    lesion: string;
    rim?: string;
  }
> = {
  T1: {
    skull: "#8a8a90",
    grey: "#56565c",
    white: "#85858c",
    fluid: "#141416",
    lesion: "#47474d",
  },
  T1ce: {
    skull: "#c9c9cf",
    grey: "#57575d",
    white: "#87878e",
    fluid: "#141416",
    lesion: "#3f3f45",
    rim: "#e4e4e7",
  },
  T2: {
    skull: "#55555b",
    grey: "#77777e",
    white: "#4a4a50",
    fluid: "#dcdce0",
    lesion: "#c4c4ca",
  },
  FLAIR: {
    skull: "#6b6b71",
    grey: "#6c6c73",
    white: "#4f4f55",
    fluid: "#17171a",
    lesion: "#d4d4d8",
  },
};

// A closed wavy oval, used to draw the folds of the brain.
function folds(rx: number, ry: number, depth: number, waves: number) {
  const points = Array.from({ length: 180 }, (_, index) => {
    const angle = (index / 180) * Math.PI * 2;
    const scale =
      1 + depth * Math.sin(angle * waves) + depth * 0.5 * Math.cos(angle * 7);
    return `${(100 + Math.cos(angle) * rx * scale).toFixed(1)},${(110 + Math.sin(angle) * ry * scale).toFixed(1)}`;
  });
  return `M${points.join("L")}Z`;
}

const CORTEX = folds(70, 84, 0.025, 19);
const WHITE_MATTER = folds(52, 66, 0.085, 13);
const LESION =
  "M122 76C137 68 153 80 151 95C149 108 137 107 131 117C122 127 108 116 111 103C113 92 110 82 122 76Z";
const MARGIN =
  "M119 68C139 56 164 74 161 97C158 117 142 115 135 127C121 141 97 123 101 102C104 89 101 77 119 68Z";
const VENTRICLE =
  "M96 84C86 82 80 94 86 104C90 111 85 122 80 132C90 130 98 118 97 107Z";

const Slice = memo(function Slice({
  sequence,
  highlight,
}: {
  sequence: Sequence;
  highlight?: boolean;
}) {
  const tone = TONES[sequence];
  return (
    <svg viewBox="0 0 200 220" aria-hidden="true">
      <ellipse
        cx="100"
        cy="110"
        rx="84"
        ry="99"
        fill="#0c0c0e"
        stroke={tone.skull}
        strokeWidth="5"
      />
      <path d={CORTEX} fill={tone.grey} />
      <path d={WHITE_MATTER} fill={tone.white} />
      <path d="M100 27V76M100 146V193" stroke="#141416" strokeWidth="2.5" />
      <path d={VENTRICLE} fill={tone.fluid} />
      <path
        d={VENTRICLE}
        fill={tone.fluid}
        transform="matrix(-1 0 0 1 200 0)"
      />
      <path
        d={LESION}
        fill={tone.lesion}
        stroke={tone.rim}
        strokeWidth={tone.rim ? 4 : 0}
      />
      {highlight && (
        <>
          <path
            d={LESION}
            fill="rgb(96 165 250 / 0.38)"
            stroke="#60a5fa"
            strokeWidth="1.8"
          />
          <path
            d={MARGIN}
            fill="none"
            stroke="#fbbf24"
            strokeWidth="1.4"
            strokeDasharray="4 4"
          />
        </>
      )}
    </svg>
  );
});

export function HeroPreview() {
  const [selected, setSelected] = useState<Sequence>("FLAIR");
  const [highlight, setHighlight] = useState(true);
  // Sequences that have a real image in public/hero/
  const [photos, setPhotos] = useState<Partial<Record<Sequence, boolean>>>({});

  const found = (sequence: Sequence) => (image: HTMLImageElement | null) => {
    if (image?.complete && image.naturalWidth && !photos[sequence]) {
      setPhotos((previous) => ({ ...previous, [sequence]: true }));
    }
  };
  const source = (sequence: Sequence) =>
    publicAsset(`hero/${sequence.toLowerCase()}.png`);
  const isPhoto = Boolean(photos[selected]);

  return (
    <figure className="lp-viewer">
      <div className="lp-viewer-bar">
        <span>{selected} · axial view</span>
        {!isPhoto && (
          <button
            type="button"
            aria-pressed={highlight}
            onClick={() => setHighlight((value) => !value)}
          >
            {highlight ? "Hide highlight" : "Show highlight"}
          </button>
        )}
      </div>

      <div className="lp-stage">
        {!isPhoto && <Slice sequence={selected} highlight={highlight} />}
      </div>

      {!isPhoto && (
        <div className="lp-legend">
          <span>
            <i className="lp-key-region" />
            Predicted region
          </span>
          <span>
            <i className="lp-key-doubt" />
            Less evidence
          </span>
        </div>
      )}

      <div
        className="lp-thumbs"
        role="group"
        aria-label="Choose an MRI sequence"
      >
        {SEQUENCES.map((sequence) => (
          <button
            key={sequence}
            type="button"
            aria-pressed={selected === sequence}
            onClick={() => setSelected(sequence)}
          >
            {!photos[sequence] && <Slice sequence={sequence} />}
            {HERO_PHOTOS.has(sequence.toLowerCase()) && (
              <img
                src={source(sequence)}
                alt=""
                hidden={!photos[sequence]}
                ref={found(sequence)}
                onLoad={(event) => found(sequence)(event.currentTarget)}
              />
            )}
            <span>{sequence}</span>
          </button>
        ))}
      </div>

      {isPhoto && (
        <img
          className="lp-photo"
          src={source(selected)}
          alt={`${selected} MRI slice`}
        />
      )}

      <figcaption>
        {isPhoto
          ? "Sample MRI slice"
          : "Illustration only, not a real scan or model output"}
      </figcaption>
    </figure>
  );
}
