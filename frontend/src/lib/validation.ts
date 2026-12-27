import { MODALITIES, type Files, type Modality } from './types.ts';

export function validateFile(file: Pick<File, 'name' | 'size'>, maxMiB = 256): string | null {
  if (!/\.nii(\.gz)?$/i.test(file.name)) return 'Choose a .nii or .nii.gz file.';
  if (file.size === 0) return 'This file is empty. Choose a valid NIfTI scan.';
  if (file.size > maxMiB * 1024 * 1024) return `File exceeds the ${maxMiB} MiB upload limit.`;
  return null;
}
export function allFilesReady(files: Files): boolean {
  return MODALITIES.every(key => files[key] !== null);
}
export function sameScan(a: Pick<File, 'name' | 'size' | 'lastModified'>, b: Pick<File, 'name' | 'size' | 'lastModified'>): boolean {
  return a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
}
export function isDuplicate(file: Pick<File, 'name' | 'size' | 'lastModified'>, files: Files, except: string): boolean {
  return MODALITIES.some(key => {
    const other = files[key];
    return key !== except && other && sameScan(file, other);
  });
}

const SUFFIXES: Record<string, Modality> = {
  t1: 't1', t1n: 't1', t1ce: 't1ce', t1c: 't1ce', t1gd: 't1ce',
  t2: 't2', t2w: 't2', flair: 'flair', t2f: 'flair',
};

export function matchBatch(files: Files, pending: File[], selected: File[], limit: number) {
  const slots = { ...files };
  const accepted: File[] = [];
  const problems: string[] = [];
  for (const file of selected) {
    const issue = validateFile(file, limit);
    if (issue) {
      problems.push(`${file.name}. ${issue}`);
      continue;
    }
    const same = (other: File) => sameScan(file, other);
    if (isDuplicate(file, files, '') || pending.some(same) || accepted.some(same)) {
      problems.push(`${file.name} is already in your selection.`);
      continue;
    }
    accepted.push(file);
  }

  // Match whole suffix tokens. Two candidates for a slot require a manual choice.
  const candidates = new Map<Modality, File[]>();
  const unmatched = [...pending];
  for (const file of accepted) {
    const token = file.name.toLowerCase().replace(/\.nii(\.gz)?$/, '').split(/[._\s-]+/).at(-1);
    const modality = token && Object.hasOwn(SUFFIXES, token) ? SUFFIXES[token] : undefined;
    if (!modality || slots[modality]) unmatched.push(file);
    else candidates.set(modality, [...(candidates.get(modality) ?? []), file]);
  }
  for (const [modality, matches] of candidates) {
    if (matches.length === 1) slots[modality] = matches[0];
    else unmatched.push(...matches);
  }
  return { slots, unmatched, problems };
}
