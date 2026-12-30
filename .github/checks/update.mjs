// One phone, with made-up lectures and days saved in both apps, gets this
// update, loses its signal, and goes back to the version before.
//   node update.mjs <folder as it is live> <folder as it would be>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { chromium } from 'playwright';

import { serve } from './serve.mjs';

const [was, next] = process.argv.slice(2).map((d) => path.resolve(d));
const PORT = Number(process.env.PORT ?? 8124);
const O = `http://localhost:${PORT}`;
const ARB = `${O}/study-app/`;
const KIT = `${O}/my-tasks/kittycal/`;
const KIT2 = `${O}/kittycal/`;
const LECTURES = ['biochem', 'onfigure'].map((n) => path.join(next, '.github/checks/arborous/scripts/__fixtures__', `${n}.study.json`));

const CLASSES = LECTURES.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')).metadata.course_code.replace(/([A-Z])(\d)/, '$1 $2'));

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

/** What Arborous saved, as it was before it was made smaller: 15 bits in each character. */
const read = (text) => {
  if (text == null) return null;
  const small = /^~z1:([0-9a-z]+):/.exec(text);
  if (!small) return JSON.parse(text);
  const bits = [...text.slice(small[0].length)].map((c) => (c.charCodeAt(0) - 32).toString(2).padStart(15, '0')).join('');
  return JSON.parse(inflateRawSync(Buffer.from(bits.slice(0, parseInt(small[1], 36) * 8).match(/.{8}/g).map((b) => parseInt(b, 2)))).toString());
};
/** Everything both apps keep on the phone. */
const kept = async (page) => {
  const { arborous, ...out } = await page.evaluate(async () => {
    const ls = Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)]));
    const has = async (name) => (await indexedDB.databases()).some((d) => d.name === name);
    let large = [];
    if (await has('arborous-shelf')) {
      const db = await new Promise((a, b) => { const r = indexedDB.open('arborous-shelf'); r.onsuccess = () => a(r.result); r.onerror = () => b(r.error); });
      if (db.objectStoreNames.contains('lectures')) large = await new Promise((a) => { const r = db.transaction('lectures').objectStore('lectures').getAll(); r.onsuccess = () => a(r.result); });
      db.close();
    }
    // A lecture, its scores and its study history each sit in one of three places: all in one piece (before Dec 17,
    // 2026), by lecture, or in the browser's large storage. The app reads them in that order, and so does this.
    const ids = JSON.parse(ls['arborous:courses'] ?? '{}').ids ?? [];
    const part = (name) => {
      const whole = JSON.parse(ls[name] ?? '{}').state?.byCourse;
      return Object.fromEntries(ids.map((id) => [id, whole ? JSON.stringify(whole[id] ?? null) : (ls[`${name}/${id}`] ?? large.find((l) => l.id === id)?.parts[name] ?? null)]));
    };
    // The answers themselves, and everything small: classes put away and their order, minutes a day, name, where you were,
    // reminders, what is synced. Not the note of this opening, or the list of what the large storage holds (read above).
    const answers = {};
    for (const { name } of (await indexedDB.databases()).filter((d) => d.name.startsWith('arborous-') && d.name !== 'arborous-shelf')) {
      const db = await new Promise((a, b) => { const r = indexedDB.open(name); r.onsuccess = () => a(r.result); r.onerror = () => b(r.error); });
      const ask = (s, what) => new Promise((a) => { const r = db.transaction(s).objectStore(s)[what](); r.onsuccess = () => a(r.result); });
      for (const s of db.objectStoreNames) { const values = await ask(s, 'getAll'); (await ask(s, 'getAllKeys')).forEach((k, i) => { answers[`${name}/${s}/${k}`] = values[i]; }); }
      db.close();
    }
    const small = Object.fromEntries(Object.keys(ls).filter((k) => /^arborous:(?!launch$|shelf$|(courses|progress|study-log)\b)/.test(k)).map((k) => [k, JSON.parse(ls[k])]));
    const out = { ids, answers, small, arborous: { lectures: part('arborous:courses'), progress: part('arborous:progress'), history: part('arborous:study-log') }, logs: [], days: [], name: null };
    if (await has('kittycal')) {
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
  for (const k in arborous) out[k] = Object.fromEntries(Object.entries(arborous[k]).map(([id, text]) => [id, read(text)]));
  return out;
};
/** Is everything in a still in b? An update may add to what is saved, never take from it. */
const holds = (b, a) => (a && typeof a === 'object' ? b && typeof b === 'object' && Object.keys(a).every((k) => holds(b[k], a[k])) : a === b);

/** What Arborous shows of it: the library as it opens, what is under Put away there, and each lecture's own page. Looks again if the app opened itself again for the update. */
const shown = (page, ids) => look(page, ids).catch(() => page.waitForTimeout(2500).then(() => look(page, ids))).catch((e) => String(e).slice(0, 80));
const look = async (page, ids) => {
  const text = () => page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').toUpperCase());
  const to = async (hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(700); return text(); };
  const has = (all) => Object.fromEntries(CLASSES.map((c) => [c, all.includes(c)]));
  const library = await to('#/');
  await page.getByRole('button', { name: /^put away \(/i }).click({ timeout: 2000 }).catch(() => {});
  const out = { library: has(library), underPutAway: has(await text()), studied: {}, unread: /COULD NOT BE OPENED|CLEARED \d+ PUT-AWAY/.test(library) };
  for (const id of ids) { const own = await to(`#/study/${id}`); out.studied[id] = [own.includes('LECTURE NOT FOUND') ? 'not found' : 'opens', /\d+% STUDIED/.exec(own)?.[0] ?? 'no share']; }
  return out;
};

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
// One card answered in the app itself, in the class that is then put away.
await page.goto(`${ARB}#/session/bioc_301/flashcards`);
for (let i = 0, done = false; i < 20 && !done; i++) {
  await page.waitForTimeout(400);
  done = await page.evaluate(() => {
    const press = (re) => [...document.querySelectorAll('main button')].find((e) => re.test(e.innerText.trim()) && !e.disabled && e.offsetParent);
    const got = press(/^got it/i);
    (got ?? press(/^(show|reveal|flip|next|continue|start|begin)/i))?.click();
    return !!got;
  });
}
await page.waitForTimeout(1500);
await page.goto(`${ARB}#/`);
await page.waitForTimeout(500);
// The rest made up, with scores and study history in one piece, as before Dec 17, 2026.
await page.evaluate((cards) => {
  const at = Date.now() - 864e5;
  const ids = JSON.parse(localStorage.getItem('arborous:courses')).ids;
  const save = (name, state) => localStorage.setItem(`arborous:${name}`, JSON.stringify({ state, version: 0 }));
  const own = (name, id) => { const text = localStorage.getItem(`arborous:${name}/${id}`); localStorage.removeItem(`arborous:${name}/${id}`); return JSON.parse(text ?? '{}'); };
  const each = (make) => ({ byCourse: Object.fromEntries(ids.map((id, i) => [id, make(id, i)])) });
  save('progress', each((id, i) => ({ ...Object.fromEntries(cards[i].map((c) => [c, { got: 2, missed: 1, lastSeen: at }])), q1: { got: 2, missed: 1, lastSeen: at }, ...own('progress', id) })));
  save('study-log', each((id) => { const { times = [], answers = [], days = {} } = own('study-log', id); return { times: [{ type: 'recall', seconds: 9 }, ...times], answers: [{ at, type: 'recall', got: true, sinceHours: null, afterMiss: false, predicted: null, item: 'q1' }, ...answers], days: { '2026-01-02': 540, ...days } }; }));
  save('library', { classOrder: ['TEST 100', 'BIOC 301'], putAway: ['BIOC 301'], at });
  save('plan', { ...each(() => ({ minutes: 25 })), total: null });
  save('profile', { name: 'Sam' });
  save('resume', each((id, i) => ({ mode: 'flashcards', sectionId: null, itemId: cards[i][0], index: 1, total: 9, updatedAt: at })));
  save('reminders', { on: false, daily: true, time: '19:15', secondLook: false, exams: true });
  save('learn', { questionsFirstIn: { [`${ids[1]}\0s1`]: at } });
  save('fallen', each(() => ({ s1: 1 })));
}, LECTURES.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')).sections.flatMap((s) => s.items.map((i) => (i.type === 'graphic' ? `${i.id}~fig-${i.id.slice(2)}` : i.id))).filter((_, i) => i % 2 === 0)));
await page.goto('about:blank');
await page.goto(ARB, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
const screen = await shown(page, ['bioc_301', 'test_100']);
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
ok('Arborous shows one class, the other under Put away, and how much of each is studied', JSON.stringify(screen.library) === '{"BIOC 301":false,"TEST 100":true}' && screen.underPutAway['BIOC 301'] && Object.values(screen.studied).every(([opens, share]) => opens === 'opens' && share !== 'no share') && !screen.unread, JSON.stringify(screen));
ok('two made-up lectures, scores and study history in both, an answer given in the app, and thirty made-up days are saved', before.ids.length === LECTURES.length && before.ids.every((id) => before.lectures[id]?.sections.length && before.progress[id]?.q1.got === 2 && before.history[id]?.answers.length >= 1) && Object.keys(before.answers).length > 0 && Object.keys(before.small).length > 8 && before.logs.length === 30 && before.name === 'Sam');

const open = async (when, urls, { offline = false } = {}) => {
  if (offline) await phone.setOffline(true);
  for (const url of urls) {
    const e = errors.length;
    await page.goto(url, { waitUntil: 'load' }).catch((x) => errors.push(`did not load: ${x.message.slice(0, 80)}`));
    await page.waitForFunction(() => document.body?.innerText.length > 50, null, { timeout: 9000 }).catch(() => errors.push('stayed empty'));
    await page.waitForTimeout(1500);
    const app = await page.evaluate(() => !/not found/i.test(document.title));
    const now = await kept(page).catch(() => null);
    const sees = url.endsWith('/study-app/') || url.endsWith('/arborous/') ? await shown(page, before.ids) : screen;
    ok(`${when}: ${new URL(url).pathname} opens with everything saved still there`, app && holds(now, before) && JSON.stringify(sees) === JSON.stringify(screen) && errors.length === e, errors.slice(e).join(' / '));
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
