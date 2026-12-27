export const MODALITIES = ['t1', 't1ce', 't2', 'flair'] as const;
export type Modality = (typeof MODALITIES)[number];
export type Files = Record<Modality, File | null>;
export const emptyFiles = (): Files => ({ t1: null, t1ce: null, t2: null, flair: null });
export const LABELS: Record<Modality, { name: string; description: string }> = {
  t1: { name: 'T1', description: 'Native anatomical' },
  t1ce: { name: 'T1ce', description: 'Contrast enhanced' },
  t2: { name: 'T2', description: 'T2 weighted' },
  flair: { name: 'FLAIR', description: 'Fluid attenuated' },
};
export const STAGES = ['uploading', 'queued', 'loading_model', 'preprocessing', 'inference', 'preparing_results', 'completed'] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABELS: Record<Stage, string> = {
  uploading: 'Uploading scans', queued: 'Queued', loading_model: 'Loading model',
  preprocessing: 'Preprocessing', inference: 'Running inference',
  preparing_results: 'Preparing results', completed: 'Analysis complete',
};
export type Burden = 'low' | 'medium' | 'high';
export interface Metrics {
  volumeMl: number;
  voxelCount: number;
  meanUncertainty: number | null;
  modelBurden: Burden;
  segmentationBurden?: Burden;
  probabilities: [number, number, number];
}
export interface ImageFrame {
  anatomical: string;
  modalities?: Record<Modality, string>;
  segmentation?: string;
  uncertainty?: string;
  index: number;
}
export const REVIEW_CHOICES = ['Agree', 'Disagree', 'Unsure'] as const;
export type ReviewNotes = { agreement?: (typeof REVIEW_CHOICES)[number]; notes?: string };
export type Plane = 'axial' | 'coronal' | 'sagittal';
export interface AnalysisResult {
  id: string;
  sampleLabel: string;
  threshold: number;
  metrics: Metrics;
  frames: ImageFrame[];
  plane: string;
  additionalPlanes?: Partial<Record<Exclude<Plane, 'axial'>, ImageFrame[]>>;
  oblique?: boolean;
  spacingMm?: [number, number, number];
  shapeVoxels?: [number, number, number];
  initialSlice?: number;
  adjustableThreshold?: boolean;
  compositeImage?: string;
  downloads?: { label: string; url: string }[];
}
export interface Job {
  id: string;
  stage: Stage | 'failed' | 'cancelled';
  progress?: number;
  message?: string;
  cancellable?: boolean;
}
export interface Health { status: 'online'; modelReady: boolean }
