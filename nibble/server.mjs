// Serves nibble to Home Assistant's sidebar, and keeps its recipes and photos in /data, which Home Assistant backs up.
// No packages: everything used here comes with Node.
import { createServer } from 'node:http';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { open } from './fetch.mjs';
import { fromPage, fromPhoto, fromText } from './recipe.mjs';
import { picture, readPage } from './ocr.mjs';

const env = process.env;
const WWW = join(fileURLToPath(new URL('.', import.meta.url)), 'www');
const DATA = env.DATA_DIR ?? '/data';
const HA_API = env.HA_API ?? 'http://supervisor/core/api';
// Home Assistant's proxy, which has already checked that the person is signed in
const ALLOWED = env.ALLOWED_IP ?? '172.30.32.2';
const LIST = (() => { try { return JSON.parse(readFileSync(join(DATA, 'options.json'), 'utf8')).shopping_list || 'todo.shopping_list'; } catch { return 'todo.shopping_list'; } })();
const RECIPES = join(DATA, 'recipes'), PHOTOS = join(DATA, 'photos');
const ID = /^[\w-]{1,64}$/, PHOTO = /^[\w-]{1,64}\.(?:jpg|png|webp|gif)$/;
const fail = (status, error, code) => Object.assign(new Error(error), { status, code });

/* ---------- recipes: one file each, all kept in memory ---------- */
await mkdir(RECIPES, { recursive: true });
await mkdir(PHOTOS, { recursive: true });
const recipes = new Map();
for (const f of await readdir(RECIPES)) {
  if (!f.endsWith('.json')) continue;
  try { recipes.set(f.slice(0, -5), JSON.parse(await readFile(join(RECIPES, f), 'utf8'))); } catch (e) { console.error(`Skipped ${f}: ${e.message}`); }
}
let rev = Date.now(), waiting = [], line = Promise.resolve();
const changed = () => { rev++; const all = waiting; waiting = []; all.forEach((go) => go()); };
// one change at a time, written beside the old file and then swapped in, so a power cut can't leave half a recipe
const store = (id, make) => (line = line.catch(() => {}).then(async () => {
  const next = make(recipes.get(id)), file = join(RECIPES, id + '.json');
  if (next) { await writeFile(file + '.new', JSON.stringify(next)); await rename(file + '.new', file); recipes.set(id, next); } else { await rm(file, { force: true }); recipes.delete(id); }
  changed();
}));

/* ---------- photos ---------- */
const KINDS = [['jpg', 'image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8], ['png', 'image/png', (b) => b.readUInt32BE(0) === 0x89504e47], ['webp', 'image/webp', (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'], ['gif', 'image/gif', (b) => b.toString('latin1', 0, 4) === 'GIF8']];
async function savePhoto(body) {
  const kind = body.length > 12 && KINDS.find((k) => k[2](body));
  if (!kind) throw fail(415, "That isn't a photo nibble can use.");
  const id = `${randomUUID()}.${kind[0]}`;
  await writeFile(join(PHOTOS, id), body);
  return id;
}
/** Photos no recipe uses, from imports that were never saved. Kept two days in case a draft is still open. */
async function tidy() {
  const used = new Set([...recipes.values()].flatMap((r) => [r.photo, ...(r.scans ?? [])]));
  for (const f of await readdir(PHOTOS)) {
    const at = await stat(join(PHOTOS, f)).catch(() => null);
    if (at && !used.has(f) && Date.now() - at.mtimeMs > 2 * 86_400_000) await rm(join(PHOTOS, f), { force: true });
  }
}
tidy().catch(console.error);
setInterval(() => tidy().catch(console.error), 86_400_000).unref();

/* ---------- requests ---------- */
async function bodyOf(req, max) {
  const parts = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw fail(413, 'That is too big to save.', 'invalid_argument'); parts.push(c); }
  return Buffer.concat(parts);
}
async function jsonOf(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw fail(415, 'Send JSON.');
  let v;
  try { v = JSON.parse(await bodyOf(req, 500_000)); } catch (e) { throw e.status ? e : fail(400, 'Send JSON.'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw fail(400, 'Send JSON.');
  return v;
}

async function readLink({ url }) {
  let page;
  try { page = await open(String(url)); } catch (e) { throw fail(502, e.code === 'page' ? e.message : "That doesn't look like a web address."); }
  const got = fromPage(page.body.toString('utf8'), page.url);
  if (!got) return { found: false };
  const { image, ...recipe } = got;
  if (image) {
    try { recipe.photo = await savePhoto((await open(image, { max: 10_000_000, accept: 'image/jpeg,image/png,image/webp' })).body); } catch { /* the recipe matters more than its picture */ }
  }
  return recipe;
}

async function addToList({ item }) {
  const name = typeof item === 'string' ? item.trim().slice(0, 255) : '';
  if (!name) throw fail(400, 'Nothing to add.');
  const ask = (path, more = {}) => fetch(HA_API + path, { ...more, signal: AbortSignal.timeout(10_000), headers: { authorization: `Bearer ${env.SUPERVISOR_TOKEN}`, 'content-type': 'application/json' } })
    .catch(() => { throw fail(502, "Home Assistant didn't answer. Check the list before you try again."); });
  // Home Assistant accepts an unknown list without complaint, so look first
  const there = await ask('/states/' + LIST);
  if (there.status === 404) throw fail(409, "Home Assistant doesn't have a shopping list yet. Open forage once and press Set it up for me, then try again.");
  const r = await ask('/services/todo/add_item', { method: 'POST', body: JSON.stringify({ entity_id: LIST, item: name }) });
  if (!r.ok) throw fail(502, `Home Assistant couldn't add that (${r.status}).`);
  return { ok: true };
}

const page = async () => (await readFile(join(WWW, 'index.html'), 'utf8')).replace('<script>', '<script src="home.js"></script>\n<script>');
const json = (res, code, body) => res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));

async function route(req, res) {
  const url = new URL(req.url, 'http://x'), [, a, b, c] = url.pathname.split('/').map(decodeURIComponent), is = (m, p) => req.method === m && url.pathname === p;
  if (is('GET', '/')) return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }).end(await page());
  if (is('GET', '/home.js')) return res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-cache' }).end(await readFile(join(WWW, 'home.js')));
  if (req.method === 'GET' && a === 'photos' && PHOTO.test(b ?? '') && c === undefined) {
    const data = await readFile(join(PHOTOS, b)).catch(() => null);
    if (!data) throw fail(404, 'Not found');
    return res.writeHead(200, { 'content-type': KINDS.find((k) => b.endsWith('.' + k[0]))[1], 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' }).end(data);
  }
  if (is('GET', '/api/recipes')) {
    // answers when something changes, or after 25 seconds, so every screen stays live through any proxy
    if (Number(url.searchParams.get('rev')) === rev) {
      await new Promise((go) => {
        const done = () => { clearTimeout(t); waiting = waiting.filter((w) => w !== done); go(); }, t = setTimeout(done, 25_000);
        waiting.push(done);
        res.on('close', done);
      });
    }
    return json(res, 200, { rev, docs: Number(url.searchParams.get('rev')) === rev ? [] : [...recipes].map(([id, data]) => ({ id, data })) });
  }
  if (a === 'api' && b === 'recipes' && ID.test(c ?? '')) {
    if (req.method === 'PUT') { const v = await jsonOf(req); await store(c, () => v); return json(res, 200, {}); }
    if (req.method === 'PATCH') {
      const v = await jsonOf(req);
      if (!recipes.has(c)) throw fail(404, 'That recipe was deleted.');
      await store(c, (old) => old && { ...old, ...v });
      return json(res, 200, {});
    }
    if (req.method === 'DELETE') { await store(c, () => null); return json(res, 200, {}); }
  }
  if (is('POST', '/api/photos')) return json(res, 200, { id: await savePhoto(await bodyOf(req, 15_000_000)) });
  if (is('POST', '/api/link')) return json(res, 200, await readLink(await jsonOf(req)));
  if (is('POST', '/api/text')) return json(res, 200, fromText(String((await jsonOf(req)).text ?? '').slice(0, 200_000)));
  if (is('POST', '/api/page')) {
    const pic = picture(await bodyOf(req, 13_000_000)), stop = new AbortController();
    res.on('close', () => stop.abort());
    return json(res, 200, await readPage(pic, stop.signal));
  }
  if (is('POST', '/api/photo')) {
    const { pages } = await jsonOf(req);
    if (!Array.isArray(pages) || pages.length > 10 || !pages.every((p) => Array.isArray(p) && p.length < 1000 && p.every((l) => typeof l?.text === 'string' && l.text.length < 2000))) throw fail(400, 'Send the lines of each page.');
    return json(res, 200, fromPhoto(pages));
  }
  if (is('POST', '/api/shopping')) return json(res, 200, await addToList(await jsonOf(req)));
  throw fail(404, 'Not found');
}

const server = createServer((req, res) => {
  if (req.socket.remoteAddress?.replace('::ffff:', '') !== ALLOWED) return json(res, 403, { error: 'Open nibble from Home Assistant.' });
  route(req, res).catch((e) => {
    if (e instanceof URIError) e = fail(400, 'Bad address');
    if (e.name === 'AbortError') return res.destroy();
    if (!e.status) console.error(e);
    if (!res.headersSent) json(res, e.status ?? 500, { error: e.status ? e.message : 'Something went wrong in nibble. Try again.', code: e.code });
  });
});
server.listen(Number(env.PORT ?? 8099), () => console.log(`nibble has ${recipes.size} recipes`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { line.finally(() => process.exit(0)); });
