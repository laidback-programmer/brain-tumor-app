import test from 'node:test';
import assert from 'node:assert/strict';
import { allFilesReady, isDuplicate, matchBatch, validateFile } from '../src/lib/validation.ts';
import { emptyFiles } from '../src/lib/types.ts';

test('accepts both NIfTI extensions, case-insensitively', () => {
  for (const name of ['t1.nii', 'scan.nii.gz', 'SCAN.NII.GZ']) assert.equal(validateFile({ name, size: 1024 }), null);
});
test('rejects generic gzip, wrong extensions, empty and oversized files', () => {
  for (const file of [{ name: 'x.gz', size: 20 }, { name: 'x.dcm', size: 20 }, { name: 'x.nii', size: 0 }, { name: 'x.nii', size: 257 * 1024 ** 2 }]) assert.ok(validateFile(file));
});
test('requires four separately assigned modalities and detects duplicates', () => {
  const files = emptyFiles(); assert.equal(allFilesReady(files), false);
  for (const key of ['t1', 't1ce', 't2', 'flair'] as const) files[key] = new File(['nifti'], `${key}.nii`, { lastModified: 1 });
  assert.equal(allFilesReady(files), true);
  assert.equal(isDuplicate(files.t1!, files, 't1ce'), true);
  assert.equal(isDuplicate(files.t1!, files, 't1'), false);
});

test('a BraTS batch fills the four scan slots regardless of selection order', () => {
  const scans = ['case-t2f.nii.gz', 'case-t1n.nii.gz', 'case-t2w.nii.gz', 'case-t1c.nii.gz']
    .map(name => new File(['scan'], name));
  const batch = matchBatch(emptyFiles(), [], scans, 256);
  assert.deepEqual([batch.slots.flair, batch.slots.t1, batch.slots.t2, batch.slots.t1ce], scans);
  assert.equal(batch.unmatched.length, 0);
});

test('ambiguous candidates need manual assignment and filled slots survive a second batch', () => {
  const names = ['first-t1.nii', 'second-t1n.nii', 'third-flair.nii', 'unknown.nii', 'report.pdf'];
  const scans = names.map(name => new File(['scan'], name, { lastModified: 1 }));
  const files = { ...emptyFiles(), flair: new File(['scan'], 'old-flair.nii') };
  const batch = matchBatch(files, [], [...scans, scans[0]], 256);
  assert.equal(batch.slots.t1, null);
  assert.equal(batch.slots.flair, files.flair);
  assert.deepEqual(batch.unmatched.map(file => file.name).sort(), names.slice(0, -1).sort());
  assert.equal(batch.problems.length, 2);
});
