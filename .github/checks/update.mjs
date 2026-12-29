// One phone, with made-up lectures and days saved in both apps, gets this
// update, loses its signal, and goes back to the version before.
//   node update.mjs <folder as it is live> <folder as it would be>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

import { serve } from './serve.mjs';

const [was, next] = process.argv.slice(2).map((d) => path.resolve(d));
const PORT = Number(process.env.PORT ?? 8124);
const O = `http://localhost:${PORT}`;
const ARB = `${O}/study-app/`;
const KIT = `${O}/my-tasks/kittycal/`;
const KIT2 = `${O}/kittycal/`;
const LECTURES = ['biochem', 'onfigure'].map((n) => path.join(next, '.github/checks/arborous/scripts/__fixtures__', `${n}.study.json`));

let root = was;
const missing = [];
const server = await serve(() => root, PORT, (p) => missing.push(p));
let failed = 0;
let count = 0;
const ok = (what, good, more = '') => {
  count++;
  if (!good) failed++;
  console.log(`${good ? '  ok   ' : '  FAIL '}${what}${more ? `  ${more}` : ''}`);
};

/** Everything both apps keep on the phone. */
const kept = (page) =>
  page.evaluate(async () => {
    const ls = Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)]));
    const out = { ids: JSON.parse(ls['arborous:courses'] ?? '{}').ids ?? [], progress: JSON.parse(ls['arborous:progress'] ?? '{}').state?.byCourse ?? {}, logs: [], days: [], name: null };
    if ((await indexedDB.databases()).some((d) => d.name === 'kittycal')) {
      const db = await new Promise((a, b) => { const r = indexedDB.open('kittycal'); r.onsuccess = () => a(r.result); r.onerror = () => b(r.error); });
      const all = (s) => new Promise((a) => { const r = db.transaction(s).objectStore(s).getAll(); r.onsuccess = () => a(r.result); });
      out.logs = await all('logs');
      const meta = Object.fromEntries((await all('meta')).map((m) => [m.key, m.value]));
      out.days = meta.periodDays ?? [];
      out.name = meta.settings?.name ?? null;
      db.close();
    }
    return out;
  });
/** Is everything in a still in b? An update may add to what is saved, never take from it. */
const holds = (b, a) => (a && typeof a === 'object' ? b && typeof b === 'object' && Object.keys(a).every((k) => holds(b[k], a[k])) : a === b);

const browser = await chromium.launch();
const phone = await browser.newContext({ viewport: { width: 402, height: 874 }, isMobile: true, hasTouch: true });
const page = await phone.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));

console.log('1. The phone today');
await page.goto(ARB, { waitUntil: 'networkidle' });
await page.getByText('SKIP', { exact: false }).first().click().catch(() => {});
for (const file of LECTURES) {
  await page.waitForTimeout(500);
  await page.locator('input[type=file]').first().setInputFiles(file);
  await page.waitForTimeout(1200);
  await page.goto(`${ARB}#/`);
}
await page.evaluate(() => {
  const byCourse = Object.fromEntries(JSON.parse(localStorage.getItem('arborous:courses')).ids.map((id) => [id, { q1: { got: 2, missed: 1, lastSeen: Date.now() - 864e5 } }]));
  localStorage.setItem('arborous:progress', JSON.stringify({ state: { byCourse }, version: 0 }));
});
await page.goto(KIT, { waitUntil: 'networkidle' });
await page.evaluate(async () => {
  const db = await new Promise((a) => { const r = indexedDB.open('kittycal'); r.onsuccess = () => a(r.result); });
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
  const blank = { flow: 'none', symptoms: ['cramps'], moods: [], discharge: [], activity: [], other: [], sex: [], drive: null, custom: [], severity: {}, bbt: null, weight: null, water: 0, sleep: null, steps: null, pillTaken: false, testPregnancy: null, testOvulation: null, notes: 'made-up', checkedIn: true, updated: 1 };
  const days = [0, 1, 2, 3].flatMap((k) => [0, 1, 2, 3, 4].map((i) => day(-6 - (3 - k) * 28 + i)));
  await new Promise((done) => {
    const tx = db.transaction(['meta', 'logs'], 'readwrite');
    tx.objectStore('meta').put({ key: 'settings', value: { theme: 'hellokitty', onboarded: true, disclaimerAck: true, avgCycleLength: 28, avgPeriodLength: 5, name: 'Sam', lastBackup: day(0), lastBackupAt: Date.now() } });
    tx.objectStore('meta').put({ key: 'periodDays', value: days });
    for (let i = 0; i < 30; i++) tx.objectStore('logs').put({ ...blank, date: day(-i * 3) });
    tx.oncomplete = done;
  });
  db.close();
});
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
const before = await kept(page);
ok('two made-up lectures and thirty made-up days are saved', before.ids.length === LECTURES.length && before.logs.length === 30 && before.name === 'Sam');

const open = async (when, urls, { offline = false } = {}) => {
  if (offline) await phone.setOffline(true);
  for (const url of urls) {
    const e = errors.length;
    await page.goto(url, { waitUntil: 'load' }).catch((x) => errors.push(`did not load: ${x.message.slice(0, 80)}`));
    await page.waitForFunction(() => document.body?.innerText.length > 50, null, { timeout: 9000 }).catch(() => errors.push('stayed empty'));
    await page.waitForTimeout(1500);
    const app = await page.evaluate(() => !/not found/i.test(document.title));
    const now = await kept(page).catch(() => null);
    ok(`${when}: ${new URL(url).pathname} opens with everything saved still there`, app && holds(now, before) && errors.length === e, errors.slice(e).join(' / '));
  }
  if (offline) await phone.setOffline(false);
};

console.log('2. The update');
missing.length = 0;
root = next;
const text = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');
const front = (dir) => text(dir, 'study-app/index.html').match(/<script[^>]+src="([^"]+)"/)[1];
if (front(was) !== front(next)) {
  await page.goto(ARB, { waitUntil: 'load' });
  const got = await page.evaluate(() => document.querySelector('script[src]').getAttribute('src'));
  ok('the new Arborous shows on the very next load', got === front(next), got);
}
await open('updated', [ARB, KIT, `${O}/arborous/`, KIT2]);
await open('second open', [ARB, KIT, `${O}/arborous/`, KIT2]);
const copy = text(next, 'my-tasks/kittycal/sw.js').match(/CACHE_VERSION\s*=\s*['"]([^'"]+)/)[1];
ok('the new Kittycal is the copy on the phone', await page.evaluate((c) => caches.keys().then((k) => k.includes(c)), copy));
ok('no file the apps ask for is missing', missing.length === 0, missing.slice(0, 6).join(', '));
await open('no signal', [ARB, KIT, `${O}/arborous/`, KIT2], { offline: true });

// Every app at this address shares one store of saved copies. Two of the
// smaller ones used to empty all of it on their first visit (2026-12-29).
const OTHERS = ['Hoard', 'grand-line', 'soap-note-generator'].filter((n) => fs.existsSync(path.join(next, n)));
for (const n of OTHERS) {
  missing.length = 0;
  await page.goto(`${O}/${n}/`, { waitUntil: 'load' });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForTimeout(1500);
  ok(`/${n}/ opens with nothing missing`, !missing.length && (await page.evaluate(() => document.body.innerText.length)) > 40, missing.join(', '));
}
if (OTHERS.length) await open('after the smaller apps, no signal', [ARB, KIT, ...OTHERS.map((n) => `${O}/${n}/`)], { offline: true });

console.log('3. A phone that never opened them');
for (const u of ['/study-app/', '/arborous/', '/kittycal/', '/kittycal/install.html', '/my-tasks/', '/my-tasks/kittycal/', '/my-tasks/kittycal/install.html']) {
  const fresh = await browser.newContext({ viewport: { width: 402, height: 874 }, isMobile: true, hasTouch: true });
  const p = await fresh.newPage();
  missing.length = 0;
  const r = await p.goto(O + u, { waitUntil: 'networkidle' });
  ok(`${u} opens`, r.status() === 200 && !missing.length && (await p.evaluate(() => document.body.innerText.length)) > 40, missing.join(', '));
  await fresh.close();
}

console.log('4. Two addresses in one browser, only one of them updated');
{
  // The next release, as far as a phone can tell: new bytes in both workers.
  const later = fs.mkdtempSync(path.join(os.tmpdir(), 'later-'));
  fs.cpSync(next, later, { recursive: true, filter: (f) => !/[\\/](\.git|node_modules|\.before)$/.test(f) });
  for (const d of ['kittycal', 'my-tasks/kittycal']) {
    const f = path.join(later, d, 'sw.js');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/(CACHE_VERSION\s*=\s*['"])kittycal-[^'"]+/, '$1kittycal-later'));
  }
  for (const [first, other] of [[KIT2, KIT], [KIT, KIT2]]) {
    root = next;
    await page.evaluate(async () => { for (const r of await navigator.serviceWorker.getRegistrations()) if (r.scope.endsWith('/kittycal/')) await r.unregister(); for (const k of await caches.keys()) if (/^kittycal/.test(k)) await caches.delete(k); });
    await open('both addresses', [KIT, KIT2]);
    root = later;
    await page.goto(first, { waitUntil: 'load' });
    const got = await page.waitForFunction(() => caches.keys().then((k) => k.some((n) => /later$/.test(n))), null, { timeout: 9000 }).then(() => true, () => false);
    await page.waitForTimeout(1500);
    ok(`${new URL(first).pathname} took the next update`, got, (await page.evaluate(() => caches.keys())).filter((k) => /^kittycal/.test(k)).join(', '));
    await open(`only ${new URL(first).pathname} updated, no signal`, [other, first], { offline: true });
  }
  root = next;
  fs.rmSync(later, { recursive: true, force: true });
}

console.log('5. Back to the version before');
root = was;
await open('undone', [ARB, KIT]);

console.log(`\n${count - failed} of ${count} passed.`);
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
