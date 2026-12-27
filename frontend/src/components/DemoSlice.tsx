import { memo, useEffect, useRef } from 'react';
import { publicAsset } from '../lib/assets';
import { demoProbability, demoUncertainty } from '../lib/demo';
import type { Plane } from '../lib/types';

const SIZE = 512;
const CORAL = [240, 112, 137];
const STOPS = [[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]];
const VIRIDIS = Array.from({ length: 256 }, (_, index) => {
  const position = index * (STOPS.length - 1) / 255;
  const start = Math.min(Math.floor(position), STOPS.length - 2);
  return STOPS[start].map((channel, i) => channel + (STOPS[start + 1][i] - channel) * (position - start));
});

type Raster = { gray: Uint8ClampedArray; probability: Float32Array; coverage: Uint8ClampedArray };
const rasters = new Map<string, Raster>();
let illustration: Uint8ClampedArray | null = null;
let loadingIllustration: Promise<void> | undefined;

function loadIllustration() {
  loadingIllustration ??= new Promise<void>(resolve => {
    const image = new Image();
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = SIZE;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(image, 0, 0, SIZE, SIZE);
        const rgba = ctx.getImageData(0, 0, SIZE, SIZE).data;
        illustration = Uint8ClampedArray.from({ length: SIZE * SIZE }, (_, i) =>
          .2126 * rgba[4 * i] + .7152 * rgba[4 * i + 1] + .0722 * rgba[4 * i + 2]);
        rasters.clear();
      } catch {
        // The built-in drawing is still available if the illustration cannot be read.
      } finally {
        resolve();
      }
    };
    image.onerror = () => resolve();
    image.src = publicAsset('mri-sample-anatomy.webp');
  });
  return loadingIllustration;
}

function smooth(low: number, high: number, value: number) {
  const t = Math.max(0, Math.min(1, (value - low) / (high - low)));
  return t * t * (3 - 2 * t);
}

function sampleIllustration(image: Uint8ClampedArray, x: number, y: number) {
  if (x < 0 || x >= 1 || y < 0 || y >= 1) return 0;
  const px = x * (SIZE - 1), py = y * (SIZE - 1);
  const left = Math.floor(px), top = Math.floor(py);
  const wx = px - left, wy = py - top;
  const first = top * SIZE + left;
  const second = first + SIZE;
  return (image[first] * (1 - wx) + image[first + 1] * wx) * (1 - wy)
    + (image[second] * (1 - wx) + image[second + 1] * wx) * wy;
}

function sampleRaster(plane: Plane, slice: number): Raster {
  const key = `${plane}-${slice}`;
  const cached = rasters.get(key);
  if (cached) return cached;

  const gray = new Uint8ClampedArray(SIZE * SIZE);
  const probability = new Float32Array(gray.length);
  const coverage = new Uint8ClampedArray(gray.length);
  for (let row = 0; row < SIZE; row++) {
    for (let column = 0; column < SIZE; column++) {
      const h = (column + .5) / SIZE, v = (row + .5) / SIZE;
      const x = plane === 'sagittal' ? slice / 95 : h;
      const y = plane === 'axial' ? v : plane === 'coronal' ? slice / 111 : 1 - h;
      const z = plane === 'axial' ? slice / 95 : 1 - v;
      const side = Math.abs(x - .5);
      const dx = side / (.36 - Math.abs(z - .5) * .12);
      const dy = (y - .5) / .42;
      const dz = (z - .5) / .44;
      const radial = Math.hypot(dx, dy, dz);
      const angle = Math.atan2(dy, dx);
      const outline = radial / (1 + .026 * Math.cos(3 * angle) + .013 * Math.cos(7 * angle + dz * 2));
      const tissue = 1 - smooth(.93, .982, outline);
      const texture = 4 * Math.sin(51 * x + 46 * y) * Math.cos(39 * y - 29 * z)
        + 2 * Math.sin(143 * x - 121 * y + 69 * z);
      const cortex = smooth(.47, .86, outline);
      const folds = Math.cos(39 * outline + 3.8 * Math.sin(8 * angle + dz * 2.4) + 1.4 * Math.sin(x * 46 - y * 27));
      const ventricle = ((side - .045 - (y - .49) * .26) / .028) ** 2 + ((y - .49) / .108) ** 2 + (dz / .38) ** 2;
      const ventricleShade = 1 - smooth(.74, 1.18, ventricle);
      const seam = (1 - smooth(.002, .009, side)) * smooth(.3, .84, outline);
      const tissueGray = (150 - 38 * cortex + 16 * cortex * folds + texture) * (1 - .77 * ventricleShade) - 38 * seam;
      const scalp = 94 * (smooth(.998, 1.023, outline) - smooth(1.055, 1.087, outline));
      const pixel = row * SIZE + column;
      let intensity = 4 + tissue * tissueGray + scalp;
      let brain = tissue;
      if (illustration) {
        // Sample one shared illustrated volume so all planes and overlays stay aligned.
        const depth = 2 * (z - .5);
        const scale = Math.sqrt(Math.max(.2, 1 - .72 * depth ** 2));
        const detail = sampleIllustration(illustration, .5 + (x - .5) / scale, .5 + (y - .5) / scale + .04 * depth);
        const weight = 1 - smooth(.22, .84, Math.abs(depth));
        intensity = intensity * (1 - weight) + detail * weight;
        // Keep the overlay inside the volume, including dark tissue on the illustration.
        brain = Math.max(tissue, weight * smooth(6, 22, detail));
      }
      gray[pixel] = intensity;
      coverage[pixel] = 255 * brain;
      probability[pixel] = demoProbability(x, y, z);
    }
  }
  const raster = { gray, probability, coverage };
  if (rasters.size >= 4) {
    const oldest = rasters.keys().next().value;
    if (oldest !== undefined) rasters.delete(oldest);
  }
  rasters.set(key, raster);
  return raster;
}

export const DemoSlice = memo(function DemoSlice({ slice, plane, kind, threshold, overlay, opacity }: {
  slice: number; plane: Plane; kind: 'anatomical' | 'segmentation' | 'uncertainty'; threshold: number; overlay: boolean; opacity: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    let disposed = false;
    function paint(context: CanvasRenderingContext2D) {
      const { gray, probability, coverage } = sampleRaster(plane, slice);
      const image = context.createImageData(SIZE, SIZE);
      for (let i = 0; i < gray.length; i++) {
        const p = probability[i];
        let weight = 0;
        let color = CORAL;
        if (overlay && kind === 'segmentation') {
          weight = opacity * (coverage[i] / 255) * smooth(threshold, threshold + .012, p);
        } else if (overlay && kind === 'uncertainty' && p > .26) {
          const uncertainty = demoUncertainty(p);
          weight = opacity * (coverage[i] / 255) * smooth(.26, .4, p) * (.34 + .66 * uncertainty);
          color = VIRIDIS[Math.round(uncertainty * 255)];
        }
        const base = gray[i] * (1 - weight);
        const offset = i * 4;
        image.data[offset] = base + color[0] * weight;
        image.data[offset + 1] = base + color[1] * weight;
        image.data[offset + 2] = base + color[2] * weight;
        image.data[offset + 3] = 255;
      }
      context.putImageData(image, 0, 0);
    }
    if (illustration) paint(ctx);
    else void loadIllustration().then(() => { if (!disposed) paint(ctx); });
    return () => { disposed = true; };
  }, [slice, plane, kind, threshold, overlay, opacity]);

  return <canvas ref={ref} width={SIZE} height={SIZE} role="img" aria-label={`Synthetic ${plane} ${kind} illustration, slice ${slice}`} />;
});
