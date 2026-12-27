import test from 'node:test';
import assert from 'node:assert/strict';
import { publicAsset } from '../src/lib/assets.ts';

test('public assets use the root path on Vercel', () => {
  const previous = process.env.NEXT_PUBLIC_BASE_PATH;
  try {
    delete process.env.NEXT_PUBLIC_BASE_PATH;
    assert.equal(publicAsset('icon.svg'), '/icon.svg');
    assert.equal(publicAsset(''), '/');
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_PATH;
    else process.env.NEXT_PUBLIC_BASE_PATH = previous;
  }
});
test('public assets preserve a GitHub Pages repository prefix', () => {
  const previous = process.env.NEXT_PUBLIC_BASE_PATH;
  try {
    process.env.NEXT_PUBLIC_BASE_PATH = '/brain-tumor-app/';
    assert.equal(publicAsset('icon.svg'), '/brain-tumor-app/icon.svg');
    assert.equal(publicAsset('/icon.svg'), '/brain-tumor-app/icon.svg');
    assert.equal(publicAsset(''), '/brain-tumor-app/');
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_PATH;
    else process.env.NEXT_PUBLIC_BASE_PATH = previous;
  }
});
