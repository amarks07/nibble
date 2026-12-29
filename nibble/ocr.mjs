// Reads the printed words in a photo with Tesseract, an open source text reader that runs on this machine. No AI service.
import { spawn } from 'node:child_process';

const PNM = (w, h, px) => Buffer.concat([Buffer.from(`P5\n${w} ${h}\n255\n`), px]);

/** A greyscale picture as the page sends it: a short header, then one byte for each pixel. */
export function picture(body) {
  const m = body.subarray(0, 40).toString('latin1').match(/^P5\n(\d{1,5}) (\d{1,5})\n255\n/);
  const w = Number(m?.[1]), h = Number(m?.[2]);
  if (!m || w < 20 || h < 20 || w * h > 12_000_000 || body.length !== m[0].length + w * h) throw Object.assign(new Error("One of those photos couldn't be opened."), { status: 415 });
  return { w, h, px: body.subarray(m[0].length) };
}

function run(image, args, signal) {
  return new Promise((resolve, reject) => {
    // one thread: with more, Tesseract's threads fight each other and a page can take minutes
    const p = spawn('tesseract', ['stdin', 'stdout', '--dpi', '300', ...args], { env: { ...process.env, OMP_THREAD_LIMIT: '1' }, signal, timeout: 120_000 });
    const out = [];
    let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err = (err + d).slice(-500); });
    p.stdin.on('error', () => {});
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out).toString('utf8')) : reject(new Error(`tesseract stopped (${code}): ${err}`))));
    p.stdin.end(image);
  });
}

/** Evens out shadows: every pixel is compared with the paper around it. */
function flatten({ w, h, px }) {
  const r = Math.max(12, Math.round(Math.min(w, h) / 40));
  const blur = (src) => {
    const sum = new Float64Array((w + 1) * (h + 1)), out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0, row = 0; x < w; x++) { row += src[y * w + x]; sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row; }
    for (let y = 0; y < h; y++) {
      const a = Math.max(0, y - r) * (w + 1), b = Math.min(h, y + r + 1) * (w + 1), n = (b - a) / (w + 1);
      for (let x = 0; x < w; x++) { const c = Math.max(0, x - r), d = Math.min(w, x + r + 1); out[y * w + x] = (sum[b + d] - sum[b + c] - sum[a + d] + sum[a + c]) / (n * (d - c)); }
    }
    return out;
  };
  const once = blur(px), light = new Uint8Array(w * h);
  for (let i = 0; i < light.length; i++) light[i] = Math.max(px[i], once[i]);
  const paper = blur(light), out = Buffer.alloc(w * h);
  for (let i = 0; i < out.length; i++) out[i] = Math.min(255, (px[i] * 245) / Math.max(24, paper[i]));
  return { w, h, px: out };
}

/* ---------- fractions: Tesseract's English has no ½ or ¼ and reports things like "Y%", so those are read piece by piece ---------- */
const FRACTIONS = { '1/2': '½', '1/4': '¼', '3/4': '¾', '1/3': '⅓', '2/3': '⅔', '1/8': '⅛', '3/8': '⅜', '5/8': '⅝', '7/8': '⅞' };
const UNIT = '(?:cups?|c\\.|tsps?|tbsps?|teaspoons?|tablespoons?|pounds?|lbs?|ounces?|oz|sticks?|pints?|quarts?|inch(?:es)?|cloves?|packages?|packets?|cans?|onions?|lemons?|bunch(?:es)?|small|medium|large)';
const ODD = /^(\(?)(\d*)[^\d\s(]{0,2}[%¥&][^\s]{0,2}$|^(\(?)(\d{0,2})[Y¥V][24aeosz,.]{0,2}$|^(\(?)(\d{0,2})[’'“"‘”][234]$/;

async function fraction(pic, box, before, odd, signal) {
  const { w, h, px } = pic, x0 = Math.max(0, box.x - 2), y0 = Math.max(0, box.y - 3), bw = Math.min(w - x0, box.w + 4), bh = Math.min(h - y0, box.h + 6);
  if (bw < 6 || bh < 8 || bw > 400 || bh > 300) return null;
  // blurred digits run into the line between them, so try stricter and stricter ideas of what counts as ink
  // and only believe a reading that comes up twice as often as any other, because a wrong amount is worse than a gap
  const votes = new Map();
  for (const [ink, slash] of [[165], [145], [125], [110], [95], [80], ...(odd ? [[165, true], [140, true], [185, true]] : [])]) {
    const two = slash ? beside(ink) : parts(ink);
    const got = two && FRACTIONS[`${await digit(two[0])}/${await digit(two[1])}`];
    if (!got) continue;
    const v = votes.get(got) ?? { sign: got, lead: two[2] ?? before, n: 0 };
    v.n++;
    votes.set(got, v);
    if (v.n > 1 && votes.size === 1) return v;
  }
  const [best, next] = [...votes.values()].sort((a, b) => b.n - a.n);
  return best && best.n > 1 && best.n >= 2 * (next?.n ?? 0) ? best : null;

  function parts(ink) {
    // the separate shapes in the box
    const dark = new Uint8Array(bw * bh);
    let shapes = [];
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) dark[y * bw + x] = px[(y0 + y) * w + x0 + x] < ink ? 1 : 0;
    for (let i = 0; i < dark.length; i++) {
      if (dark[i] !== 1) continue;
      const s = { l: bw, r: 0, t: bh, b: 0, at: [] }, todo = [i];
      dark[i] = 2;
      while (todo.length) {
        const p = todo.pop(), x = p % bw, y = (p - x) / bw;
        s.at.push(p); s.l = Math.min(s.l, x); s.r = Math.max(s.r, x); s.t = Math.min(s.t, y); s.b = Math.max(s.b, y);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx, ny = y + dy, q = ny * bw + nx; if (nx >= 0 && ny >= 0 && nx < bw && ny < bh && dark[q] === 1) { dark[q] = 2; todo.push(q); } }
      }
      if (s.at.length > 6) shapes.push(s);
    }
    // a bracket or a whole number in front isn't part of it
    shapes = shapes.sort((a, b) => a.l - b.l).slice(before);
    if (shapes.length < 2) return null;
    // a fraction is a small shape high up, one low down, and a line between them
    const tall = Math.max(...shapes.map((s) => s.b)) - Math.min(...shapes.map((s) => s.t)) + 1, small = shapes.filter((s) => s.b - s.t + 1 < tall * 0.72 && s.b - s.t + 1 > tall * 0.25);
    const mid = (Math.max(...shapes.map((s) => s.b)) + Math.min(...shapes.map((s) => s.t))) / 2, cy = (s) => (s.t + s.b) / 2;
    const top = small.filter((s) => cy(s) < mid - tall * 0.1), low = small.filter((s) => cy(s) > mid + tall * 0.1 && s.r - s.l > 2);
    return top.length === 1 && low.length === 1 ? [top[0], low[0], shapes.filter((s) => s.r < top[0].l).length] : null;
  }

  /** In a blurred photo the three touch. Then take what lies on either side of a slanted line. */
  function beside(ink) {
    const all = [];
    for (let y = 2; y < bh - 2; y++) for (let x = 0; x < bw; x++) if (px[(y0 + y) * w + x0 + x] < ink) all.push([x, y]);
    // skip what comes before the fraction, up to the blank column that follows it
    const cols = new Set(all.map(([x]) => x));
    let l = Math.min(...cols);
    for (let n = 0; n < before; n++) { while (cols.has(l)) l++; while (l < bw && !cols.has(l)) l++; }
    const its = all.filter(([x]) => x >= l), r = Math.max(...its.map(([x]) => x)), t = Math.min(...its.map(([, y]) => y)), b = Math.max(...its.map(([, y]) => y));
    if (r - l < 8 || b - t < 8) return null;
    const side = ([x, y]) => (x - l) / (r - l) - (0.17 + 0.71 * ((b - y) / (b - t)));
    const shape = (at) => (at.length < 8 ? null : { l: Math.min(...at.map(([x]) => x)), r: Math.max(...at.map(([x]) => x)), t: Math.min(...at.map(([, y]) => y)), b: Math.max(...at.map(([, y]) => y)), at: at.map(([x, y]) => y * bw + x) });
    const two = [shape(its.filter((p) => side(p) < -0.1 && p[1] < t + (b - t) * 0.62)), shape(its.filter((p) => side(p) > 0.1 && p[1] > t + (b - t) * 0.38))];
    return two[0] && two[1] ? two : null;
  }

  async function digit(s) {
    const k = 40 / (s.b - s.t + 1), dw = Math.round((s.r - s.l + 1) * k), W = dw + 60, H = 100, out = Buffer.alloc(W * H, 255), own = new Set(s.at);
    for (let y = 0; y < 40; y++) for (let x = 0; x < dw; x++) {
      // smooth enlarging, from this shape's own pixels
      const fx = s.l + x / k, fy = s.t + y / k, ix = Math.floor(fx), iy = Math.floor(fy);
      const v = (a, b) => (a < bw && b < bh && own.has(b * bw + a) ? px[(y0 + b) * w + x0 + a] : 255);
      const p = fx - ix, q = fy - iy;
      out[(y + 30) * W + x + 30] = (v(ix, iy) * (1 - p) + v(ix + 1, iy) * p) * (1 - q) + (v(ix, iy + 1) * (1 - p) + v(ix + 1, iy + 1) * p) * q;
    }
    // a blurred 1 is often too plain to be recognized, but no other digit is that narrow
    return (await run(PNM(W, H, out), ['-l', 'eng', '--oem', '1', '--psm', '10', '-c', 'tessedit_char_whitelist=1234578'], signal)).trim() || (s.r - s.l < (s.b - s.t) * 0.5 ? '1' : '');
  }
}

/** A photo taken sideways or upside down, turned the right way up. */
async function upright(pic, signal) {
  // it gives up on pages with only a few words, and those are read as they are
  const turn = Number((await run(PNM(pic.w, pic.h, pic.px), ['-l', 'osd', '--psm', '0'], signal).catch((e) => { if (e.name === 'AbortError' || e.code === 'ENOENT') throw e; return ''; })).match(/Rotate: (\d+)/)?.[1] ?? 0);
  if (![90, 180, 270].includes(turn)) return pic;
  const { w, h, px } = pic, W = turn === 180 ? w : h, H = turn === 180 ? h : w, out = Buffer.alloc(w * h);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[y * W + x] = turn === 180 ? px[(h - 1 - y) * w + w - 1 - x] : turn === 90 ? px[(h - 1 - x) * w + y] : px[x * w + w - 1 - y];
  return { w: W, h: H, px: out };
}

const surety = (lines) => { let n = 0, sum = 0; for (const { words } of lines) for (const x of words) { n += x.text.length; sum += x.conf * x.text.length; } return n ? sum / n : 0; };
const gapIn = ({ words }) => { for (let i = 1; i < words.length; i++) { const a = words[i - 1].x + words[i - 1].w, d = words[i].x - a; if (d > 1.6 * Math.max(words[i].h, words[i - 1].h)) return { x: Math.round(a + d / 2), y: Math.min(words[i].y, words[i - 1].y) }; } return null; };
async function wordsIn(pic, signal) {
  const lines = new Map();
  for (const row of (await run(PNM(pic.w, pic.h, pic.px), ['-l', 'eng', '--oem', '1', '--psm', '3', 'tsv'], signal)).split('\n').slice(1)) {
    const c = row.split('\t');
    if (c[0] !== '5' || !c[11]?.trim()) continue;
    const key = c.slice(2, 5).join('.');
    if (!lines.has(key)) lines.set(key, { par: c[2] + '.' + c[3], words: [] });
    lines.get(key).words.push({ text: c[11].trim(), conf: +c[10], x: +c[6], y: +c[7], w: +c[8], h: +c[9] });
  }
  return [...lines.values()];
}

let line = Promise.resolve();
/** The lines of text in one photo, top to bottom and column by column. One photo is read at a time. */
export const readPage = (pic, signal) => (line = line.catch(() => {}).then(async () => {
  signal?.throwIfAborted();
  const flat = await upright(flatten(pic), signal);
  let lines = await wordsIn(flat, signal);
  // two columns read as one leave wide gaps inside several lines. Then read the columns one after the other
  const gaps = lines.map(gapIn).filter(Boolean);
  if (gaps.length > 1) {
    const cut = gaps.map((g) => g.x).sort((p, q) => p - q)[gaps.length >> 1], from = Math.min(...gaps.map((g) => g.y)) - 4;
    const below = lines.filter(({ words }) => words[0].y > from && words.some((x) => x.x < cut - x.h && x.x + x.w > cut + x.h)).map(({ words }) => Math.min(...words.map((x) => x.y)) - 4);
    const to = Math.min(flat.h, ...below);
    const only = (x0, x1, y0, y1) => { const px = Buffer.alloc(flat.px.length, 255); for (let y = Math.max(0, y0); y < y1; y++) flat.px.copy(px, y * flat.w + x0, y * flat.w + x0, y * flat.w + x1); return { w: flat.w, h: flat.h, px }; };
    const again = [];
    for (const [i, box] of [[0, flat.w, 0, from], [0, cut, from, to], [cut, flat.w, from, to], [0, flat.w, to, flat.h]].entries()) if (box[3] - box[2] > 20) again.push(...(await wordsIn(only(...box), signal)).map((l) => ({ ...l, par: `${i}:${l.par}` })));
    if (again.map(gapIn).filter(Boolean).length < gaps.length && surety(again) > surety(lines) - 5) lines = again;
  }
  const out = [];
  for (const { par, words } of lines) {
    if (surety([{ words }]) < 45) continue;
    for (const [i, x] of words.entries()) {
      const m = x.text.match(ODD), number = !m && /^\(?\d{1,3}(?:\D\S{0,2})?$/.test(x.text);
      if (!(m || number) || !(i === 0 || new RegExp(`^${UNIT}\\b`, 'i').test(words[i + 1]?.text ?? '') || /^\d+$/.test(words[i - 1].text))) continue;
      if (number) {
        // ⅔ can also come back as "74". Only the shapes on the page tell those apart
        const open = x.text.startsWith('(') ? 1 : 0, next = words[i + 1]?.text ?? '';
        // nobody asks for 34 cups or 23 teaspoons
        const unlikely = /^\(?(?:13|14|23|34|38|58|78)$/.test(x.text) && /^(?:cups?|t(?:ea|able)spoons?|tsps?|tbsps?)\b/i.test(next), got = await fraction(flat, x, open, unlikely, signal);
        if (got) x.text = x.text.slice(0, open + got.lead) + got.sign;
        else if (unlikely) x.text = x.text.slice(0, open) + '[?]';
        continue;
      }
      if (!/[%¥&]/.test(x.text) && !new RegExp(`^${UNIT}\\b`, 'i').test(words[i + 1]?.text ?? '')) continue;
      const front = (m[1] ?? m[3] ?? m[5] ?? '') + (m[2] ?? m[4] ?? m[6] ?? '');
      x.text = front + ((await fraction(flat, x, front.length, true, signal))?.sign ?? '[?]');
    }
    const hs = words.map((x) => x.h).sort((a, b) => a - b);
    const end = words.at(-1);
    out.push({ text: words.map((x) => x.text).join(' '), par, x: words[0].x, r: end.x + end.w, w: words[0].w, h: hs[Math.floor(hs.length * 0.7)] });
  }
  return out;
}));
