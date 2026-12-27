import { writeFile } from 'node:fs/promises';

// GitHub Pages must serve Next.js's _next asset directory without Jekyll filtering.
await writeFile(new URL('../out/.nojekyll', import.meta.url), '');
