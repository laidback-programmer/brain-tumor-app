import type { AnalysisResult, Metrics } from './types.ts';

// Synthetic teaching fixture with a localized band of uncertainty near the example boundary.
export const DEMO_SLICES = [32, 40, 48, 56, 64];
export function demoProbability(x: number, y: number, z: number): number {
  const r = ((x - .65) / .12) ** 2 + ((y - .445) / .15) ** 2 + ((z - .5) / .2) ** 2;
  return .84 * Math.exp(-r * .65);
}
export function demoUncertainty(probability: number): number {
  return .13 + .83 * Math.exp(-((probability - .49) ** 2) / .012);
}
let samples: { p: Float32Array; u: Float32Array } | null = null;
export function demoMetrics(threshold: number): Metrics {
  if (!samples) {
    const p: number[] = [], u: number[] = [];
    for (let z = 0; z < 96; z++) for (let y = 0; y < 112; y++) for (let x = 0; x < 96; x++) {
      const probability = demoProbability(x / 95, y / 111, z / 95);
      if (probability > .09) { p.push(probability); u.push(demoUncertainty(probability)); }
    }
    samples = { p: Float32Array.from(p), u: Float32Array.from(u) };
  }
  let count = 0, uncertainty = 0;
  for (let i = 0; i < samples.p.length; i++) if (samples.p[i] > threshold) { count++; uncertainty += samples.u[i]; }
  const volumeMl = count * .008; // Illustrative 2 mm isotropic synthetic voxel.
  return { volumeMl, voxelCount: count, meanUncertainty: count ? uncertainty / count : null,
    modelBurden: 'medium', segmentationBurden: volumeMl < 64.9 ? 'low' : volumeMl < 121.13 ? 'medium' : 'high',
    probabilities: [.142, .716, .142] };
}
const frames = (slices: number[]) => slices.map(index => ({ index, anatomical: '', segmentation: '', uncertainty: '' }));
const axial = frames(DEMO_SLICES);
const additionalPlanes = { coronal: frames([39, 47, 55, 63, 71]), sagittal: frames(DEMO_SLICES) };

export function makeDemo(threshold = .5): AnalysisResult {
  return { id: 'synthetic-demo', sampleLabel: 'Synthetic sample · DEMO-001', threshold,
    metrics: demoMetrics(threshold), plane: 'Axial illustration', spacingMm: [2, 2, 2],
    frames: axial, additionalPlanes };
}
