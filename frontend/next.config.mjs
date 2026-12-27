import { existsSync } from 'node:fs';

// Only request optional hero images that are actually present in this export.
const heroPhotos = ['t1', 't1ce', 't2', 'flair'].filter(name =>
  existsSync(new URL(`./public/hero/${name}.png`, import.meta.url)),
);

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? '').trim().replace(/\/+$/, '');
if (basePath && (!basePath.startsWith('/') || basePath.startsWith('//') || /[?#\\]/.test(basePath))) {
  throw new Error('NEXT_PUBLIC_BASE_PATH must be empty or a path such as /brain-tumor-app.');
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'export',
  env: { HERO_PHOTOS: heroPhotos.join(',') },
  trailingSlash: true,
  basePath,
  images: { unoptimized: true },
  // Use the installed TypeScript 5 compiler API and keep builds within a
  // modest memory/process budget on development machines and CI.
  experimental: {
    useTypeScriptCli: false,
    workerThreads: true,
    webpackBuildWorker: false,
    cpus: 2,
  },
};

export default nextConfig;
