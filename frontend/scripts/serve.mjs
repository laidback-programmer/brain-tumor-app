import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../out', import.meta.url));
const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? '').trim().replace(/\/+$/, '');
const port = Number(process.env.PORT ?? 3000);
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
try { await stat(resolve(root, 'index.html')); }
catch { console.error('No static build found. Run npm run build first.'); process.exit(1); }

createServer(async (request, response) => {
  if (!['GET', 'HEAD'].includes(request.method ?? '')) { response.writeHead(405, { Allow: 'GET, HEAD' }); response.end(); return; }
  try {
    let pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (basePath) {
      if (pathname === basePath) { response.writeHead(308, { Location: `${basePath}/` }); response.end(); return; }
      if (!pathname.startsWith(`${basePath}/`)) { response.writeHead(404); response.end('Not found'); return; }
      pathname = pathname.slice(basePath.length);
    }
    let filename = resolve(root, `.${pathname}`);
    if (filename !== root && !filename.startsWith(root + sep)) { response.writeHead(403); response.end(); return; }
    let status = 200;
    try { if ((await stat(filename)).isDirectory()) filename = resolve(filename, 'index.html'); await stat(filename); }
    catch { filename = resolve(root, '404.html'); status = 404; }
    const body = await readFile(filename);
    response.writeHead(status, { 'Content-Type': mime[extname(filename)] ?? 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Content-Length': body.length });
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch { response.writeHead(400); response.end('Bad request'); }
}).listen(port, '0.0.0.0', () => console.log(`Static preview: http://localhost:${port}${basePath}/`));
