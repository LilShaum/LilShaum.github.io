// Takes every comment out of the files of a folder, so only what a browser
// needs is public. Licence notices stay: other people's work asks for that.
//
//   node strip.mjs <folder or file>...
//
// Names and behaviour stay as they are; esbuild only drops comments and spare
// spaces. Files a build already squeezed are left alone.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const walk = (p) => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).filter((f) => f !== '.git').flatMap((f) => walk(path.join(p, f))) : [p]);
const FLAGS = ['--minify-whitespace', '--legal-comments=inline', '--charset=utf8', '--target=esnext', '--log-level=error'];
const esbuild = (args, input) => execFileSync('npx', ['-y', 'esbuild@0.25.12', ...FLAGS, ...args], { input, encoding: 'utf8', maxBuffer: 64e6, stdio: ['pipe', 'pipe', 'inherit'] });
const squeezed = (t) => t.split('\n').some((l) => l.length > 3000);
const read = (f) => fs.readFileSync(f, 'utf8');
const markup = (t) => t.replace(/<!--[\s\S]*?-->/g, '').replace(/^[ \t]+$/gm, '').replace(/\n{2,}/g, '\n');

const files = process.argv.slice(2).flatMap(walk);
const code = files.filter((f) => /\.(m?js|css)$/.test(f) && !squeezed(read(f)));
// Each kind of file keeps its own ending, and every file its own place.
for (const kind of ['.js', '.mjs', '.css']) {
  const some = code.filter((f) => f.endsWith(kind)).map((f) => path.resolve(f));
  if (some.length) esbuild([...some, '--outbase=/', '--outdir=/', '--allow-overwrite', ...(kind === '.mjs' ? ['--out-extension:.js=.mjs'] : [])]);
}
for (const f of files.filter((x) => x.endsWith('.html'))) {
  let head = '';
  const parts = read(f).split(/(<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>)/);
  let html = parts.map((p, i) => {
    if (!(i % 2)) return markup(p);
    const [, open, body, close] = p.match(/^(<[^>]*>)([\s\S]*)(<\/\w+>)$/);
    if (!body.trim() || /type="(?!module|text\/javascript)/.test(open)) return p;
    const out = esbuild([`--loader=${open.startsWith('<style') ? 'css' : 'js'}`], body).trim();
    // A page that names its inline script by fingerprint has to name the new one.
    head += `${print(body)} ${print(out)}\n`;
    return open + out + close;
  }).join('');
  for (const pair of head.trim().split('\n').filter(Boolean)) html = html.replaceAll(...pair.split(' '));
  fs.writeFileSync(f, html);
}
for (const f of files.filter((x) => x.endsWith('.svg'))) fs.writeFileSync(f, markup(read(f)));
console.log(`${files.length} files, no comments left but licences.`);

function print(s) { return `sha256-${createHash('sha256').update(s).digest('base64')}`; }
