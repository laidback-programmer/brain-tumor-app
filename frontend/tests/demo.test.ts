import test from 'node:test';
import assert from 'node:assert/strict';
import { demoMetrics, demoUncertainty } from '../src/lib/demo.ts';

test('synthetic thresholds remove voxels monotonically and preserve class probabilities', () => {
  const lower = demoMetrics(.25), standard = demoMetrics(.5), higher = demoMetrics(.75);
  assert.ok(lower.voxelCount > standard.voxelCount);
  assert.ok(standard.voxelCount > higher.voxelCount);
  assert.equal(standard.volumeMl, standard.voxelCount * .008);
  assert.deepEqual(lower.probabilities, higher.probabilities);
});
test('empty synthetic mask has zero volume and null mask uncertainty', () => {
  const empty = demoMetrics(.9);
  assert.equal(empty.voxelCount, 0);
  assert.equal(empty.volumeMl, 0);
  assert.equal(empty.meanUncertainty, null);
});

test('the sample heatmap emphasizes the boundary over the core and background', () => {
  const boundary = demoUncertainty(.5);
  assert.ok(boundary > .9);
  assert.ok(demoUncertainty(.84) < .2);
  assert.ok(demoUncertainty(.1) < .2);
});
