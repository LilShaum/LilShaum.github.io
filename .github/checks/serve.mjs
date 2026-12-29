// The site as GitHub Pages serves it: folders open their index.html, and an
// address with no file gets the one 404.html at the top. It lets a browser keep a
// page for 10 minutes, as the real host does: a check that said "never keep it"
// missed an old version opening right after a release (2026-12-29).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', webmanifest: 'application/manifest+json', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2' };

/** root() is asked on every request, so a test can swap the site under a running browser. */
export function serve(root, port, missing = () => {}) {
  return new Promise((ready) => {
    const server = http.createServer((q, r) => {
      const p = decodeURIComponent(q.url.split(/[?#]/)[0]);
      const top = path.resolve(root());
      let f = path.join(top, path.normalize(p));
      const send = (code, file) => {
        r.writeHead(code, { 'content-type': TYPES[file.split('.').pop()] ?? 'application/octet-stream', 'cache-control': 'max-age=600' });
        r.end(fs.readFileSync(file));
      };
      if (!f.startsWith(top) || p.split('/').some((s) => s.startsWith('.'))) f = '';
      if (f && fs.existsSync(f) && fs.statSync(f).isDirectory()) {
        if (!p.endsWith('/')) return r.writeHead(301, { location: `${p}/` }).end();
        f = path.join(f, 'index.html');
      }
      if (f && fs.existsSync(f)) return send(200, f);
      missing(p);
      return send(404, path.join(top, '404.html'));
    });
    server.listen(port, '127.0.0.1', () => ready(server));
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [dir, port] = process.argv.slice(2);
  await serve(() => dir, Number(port));
}
