// Use a direct environment reference so Next.js replaces it in browser bundles.
// Keep normalization aligned with next.config.mjs.
export function publicAsset(filename: string): string {
  const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? '').trim().replace(/\/+$/, '');
  return `${basePath}/${filename.replace(/^\/+/, '')}`;
}
