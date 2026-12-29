// This repository is public and holds finished apps only. Fails if anything
// else got in: a note, a source file, a comment in the code, a map back to
// the source, an address.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const KINDS = /\.(html|js|css|json|webmanifest|png|svg|jpg|webp|woff2?|ttf|mp3|ogg|ico|txt)$/;
const HERE = /^(\.nojekyll|404\.html|README\.md|\.github\/workflows\/checks\.yml|\.github\/checks\/(files|serve|strip|update)\.mjs|\.github\/checks\/(arborous\/scripts|kittycal)\/[\w./-]+)$/;
const APP = /^(study-app|arborous|kittycal|my-tasks|MindFlow|Hoard|grand-line|soap-note-generator)\//;
const wrong = [];
for (const f of files) {
  if (!(HERE.test(f) || (APP.test(f) && KINDS.test(f)))) wrong.push(`${f}: not a finished app file`);
  if (!/\.(html|js|mjs|css|json|webmanifest|svg|txt|md|yml)$/.test(f)) continue;
  const text = fs.readFileSync(f, 'utf8');
  if (/\/\/[#@] sourceMappingURL=(?!data:,)/.test(text)) wrong.push(`${f}: carries a map back to the source`);
  // Our own code comes without comments (strip.mjs). Licences stay: /*! or @license.
  const ours = !HERE.test(f) || /^\.github\/checks\/(arborous|kittycal)\//.test(f);
  const note = /\.(html|svg)$/.test(f) ? /<!--/ : /\.(m?js|css)$/.test(f) ? /^[ \t]*(\/\/(?!!)|\/\*(?!!|[^*]*\*?[^*]*@licen[sc]e|[\s*]*Copyright))/m : null;
  if (ours && note?.test(text)) wrong.push(`${f}: still has a comment in it (node .github/checks/strip.mjs ${f})`);
  for (const m of text.matchAll(/[\w.+-]+@[\w-]+\.(?:com|ca|org|net|edu|io)\b/g)) {
    if (!/@(example|email|users\.noreply\.github)\./.test(m[0])) wrong.push(`${f}: holds an email address`);
  }
  if (f !== '.github/checks/files.mjs' && (/claude\.(ai|com)\/(code|chat|project|artifact|share)\b/i.test(text) || /\b(session|cse|chan|cmsg|trig|user)_[0-9][0-9A-Za-z]{17,}\b/.test(text))) wrong.push(`${f}: holds a link to a chat, or the id of one`);
  if (f !== '.github/checks/files.mjs' && /\b(sk-ant-|ghp_|github_pat_|AKIA[0-9A-Z]{16}|service_role|-----BEGIN [A-Z ]*PRIVATE KEY)/.test(text)) wrong.push(`${f}: holds something shaped like a key`);
}
for (const f of ['404.html', '.nojekyll', 'study-app/index.html', 'study-app/sw.js', 'arborous/index.html', 'arborous/sw.js', 'my-tasks/index.html', 'my-tasks/kittycal/index.html', 'my-tasks/kittycal/sw.js', 'kittycal/index.html', 'kittycal/sw.js']) {
  // --part: the very first build, put together one app at a time.
  if (!files.includes(f) && !process.argv.includes('--part')) wrong.push(`${f}: missing`);
}
const kit = path.resolve('.github/checks/kittycal/site.mjs');
if (fs.existsSync(kit)) {
  try { execFileSync('node', [kit, '--check', 'my-tasks'], { stdio: ['ignore', 'inherit', 'inherit'] }); } catch { wrong.push('my-tasks: Kittycal\'s own list of files does not match (above)'); }
}
// Kittycal answers at two addresses, with the same files.
const at = (d) => files.filter((f) => f.startsWith(d)).map((f) => f.slice(d.length));
const [own, first] = [at('kittycal/'), at('my-tasks/kittycal/')];
for (const f of new Set([...own, ...first])) {
  if (!own.includes(f) || !first.includes(f) || !fs.readFileSync(`kittycal/${f}`).equals(fs.readFileSync(`my-tasks/kittycal/${f}`))) wrong.push(`kittycal/${f}: not the same as my-tasks/kittycal/${f}`);
}
if (wrong.length) { console.error(`Not only finished app files:\n- ${[...new Set(wrong)].join('\n- ')}`); process.exit(1); }
console.log(`${files.length} files, all of them finished app files or the checks themselves.`);
