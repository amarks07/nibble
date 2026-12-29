// Finds the recipe in a web page or in pasted text. Nothing here guesses: what isn't written down stays empty.

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', frac12: '½', frac14: '¼', frac34: '¾', deg: '°', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', eacute: 'é', egrave: 'è', ntilde: 'ñ', ccedil: 'ç', hellip: '…', times: '×' };
const decode = (s) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e) => {
  if (e[0] !== '#') return ENT[e] ?? ENT[e.toLowerCase()] ?? all;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
});
// decoded twice, because many sites escape their recipe data twice
export const plain = (v) => decode(decode(String(v ?? '')).replace(/<br\s*\/?>|<\/(?:p|li|div|h\d)>/gi, '\n').replace(/<[^>]*>/g, '')).replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').trim();
const line = (v) => plain(v).replace(/\s+/g, ' ');
const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const isType = (o, t) => list(o?.['@type']).some((x) => String(x).replace(/^.*[/#:]/, '') === t);

function findRecipe(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return null;
  if (!Array.isArray(node) && isType(node, 'Recipe')) return node;
  for (const v of Array.isArray(node) ? node : [node['@graph'], node.mainEntity, node.mainEntityOfPage, node.itemListElement, node.item]) {
    const hit = findRecipe(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}
const minutes = (v) => {
  const m = String(v ?? '').match(/^P(?:([\d.]+)D)?(?:T(?:([\d.]+)H)?(?:([\d.]+)M)?(?:[\d.]+S)?)?$/i);
  return m ? Math.round((m[1] ?? 0) * 1440 + (m[2] ?? 0) * 60 + Number(m[3] ?? 0)) : 0;
};
const servings = (v) => { for (const x of list(v)) { const m = String(x).match(/\d+/); if (m) return +m[0]; } return 0; };
function steps(v) {
  return list(v).flatMap((s) => {
    if (typeof s === 'string') return plain(s).split('\n').map(line).filter(Boolean);
    if (isType(s, 'HowToSection')) { const name = line(s.name).replace(/:$/, ''); return [...(name ? [name + ':'] : []), ...steps(s.itemListElement)]; }
    if (s?.itemListElement && !s.text) return steps(s.itemListElement);
    return plain(s?.text ?? s?.name).split('\n').map((l) => line(l).replace(/^[.\s]+/, '')).filter(Boolean);
  });
}
/** One sentence per item, with a short or explaining sentence kept beside the one before it. */
function sentences(text) {
  const out = [];
  let open = 0, joined = false;
  for (const s of text.replace(/(?<=\p{Ll}{2}[.!?])(?=\p{Lu}\p{Ll})/gu, ' ').split(/(?<=[.!?][)"”’']?)\s+(?=[\p{Lu}"“‘(])/u)) {
    const follows = open > 0 || joined || s.length < 26 || /^(?:\(|(?:This|These|That|It|It's|They|You|You'll|There|Note|Don't|Do not|Be careful|Be sure|Make sure|If)\b)/.test(s);
    if (out.length && follows && (open > 0 || joined || out.at(-1).length + s.length < 260)) out[out.length - 1] += ' ' + s; else out.push(s);
    open = Math.max(0, open + s.split('(').length - s.split(')').length);
    joined = /\b(?:Mr|Mrs|Ms|Dr|St|No|approx)\.$/i.test(s);
  }
  return out;
}
/** Some sites publish the whole method as one paragraph. Break that up, and leave steps the author already separated. */
export function breakUp(all) {
  const real = all.filter((s) => !s.endsWith(':')).length;
  return all.flatMap((s) => {
    const marks = [...s.matchAll(/(?:^|\s)(\d{1,2})[.)]\s*(?=\p{Lu})/gu)];
    if (marks.length > 1 && marks.every((m, i) => +m[1] === i + 1)) {
      const parts = marks.map((m, i) => s.slice(m.index + m[0].length, marks[i + 1]?.index).trim());
      return [s.slice(0, marks[0].index).trim(), ...parts].filter(Boolean);
    }
    const parts = sentences(s);
    return parts.length > 1 && ((real < 4 && s.length > 160) || s.length > 600) ? parts : [s];
  });
}
const imageOf = (v) => { const i = list(v)[0]; return typeof i === 'string' ? i : i?.url ?? i?.contentUrl ?? ''; };

const meta = (html, name) => line(html.match(new RegExp(`<meta[^>]+property=["']${name}["'][^>]*>`, 'i'))?.[0].match(/content=(["'])(.*?)\1/i)?.[2]);

/** For pages that describe nothing: the visible text, sorted by its headings. */
function fromHeadings(html, url) {
  const got = fromText(plain(html.replace(/<(script|style|noscript|svg|head|nav|footer)\b[\s\S]*?<\/\1>/gi, '\n').replace(/<h(\d)\b[^>]*>/gi, '\n\u0001$1').replace(/<\/?(?:h\d|p|div|li|ul|ol|section|article|tr|td|dt|dd|label|button)\b[^>]*>/gi, '\n')));
  if (!got.found) return null;
  const title = meta(html, 'og:title') || line(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]);
  return title ? { ...got, title, description: meta(html, 'og:description').slice(0, 600), sourceName: meta(html, 'og:site_name') || new URL(url).hostname.replace(/^www\./, ''), pageUrl: url, image: meta(html, 'og:image') } : null;
}

/** The recipe a page describes for search engines (schema.org), which nearly every recipe site includes. */
export function fromPage(html, url) {
  let hit = null;
  for (const [, body] of html.matchAll(/<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    const src = body.replace(/^\s*<!--|-->\s*$/g, '').trim();
    for (const tryThis of [src, src.replace(/[\u0000-\u001f]+/g, ' ')]) {
      try { hit = findRecipe(JSON.parse(tryThis)); break; } catch { /* the next form, or the next block */ }
    }
    if (hit) break;
  }
  if (!hit) return fromHeadings(html, url);
  const ingredients = list(hit.recipeIngredient ?? hit.ingredients).flatMap((x) => plain(x).split('\n')).map(line).filter(Boolean);
  const method = breakUp(steps(hit.recipeInstructions));
  if (!line(hit.name) || !(ingredients.length || method.length)) return null;
  const site = meta(html, 'og:site_name');
  const words = [...list(hit.recipeCategory), ...list(hit.recipeCuisine)].flatMap((x) => line(x).toLowerCase().split(',')).map((x) => x.trim()).filter((x) => x && x.length < 25);
  let image = '';
  try { image = new URL(imageOf(hit.image), url).href; } catch { /* no usable picture */ }
  return {
    found: true, title: line(hit.name), description: line(hit.description).slice(0, 600), servings: servings(hit.recipeYield),
    prep: minutes(hit.prepTime), cook: minutes(hit.cookTime) || Math.max(0, minutes(hit.totalTime) - minutes(hit.prepTime)),
    tags: [...new Set(words)].slice(0, 5), ingredients, steps: method, notes: '', sourceName: site ? line(site) : new URL(url).hostname.replace(/^www\./, ''), pageUrl: url, image,
  };
}

const ING = /^(?:the )?ingredients?(?: list)?\s*:?$/i, HOW = /^(?:the )?(?:instructions?|directions?|method|steps|preparation|how to make(?: it| .{1,50})?)\s*:?$/i;
const END = /^(?:notes?|recipe notes|nutrition(?:al)?(?: facts| information)?|video|equipment|tips|did you make this.*|leave a (?:comment|reply)|comments?|reviews?|related.*|(?:more|similar|other) .*recipes|\d+ comments?|(?:sign up|subscribe).*|you may also like.*|share this.*|print|tags?|keywords?.*)\s*:?$/i;
const time = (text, word) => { const m = text.match(new RegExp(`${word}(?: time)?\\s*:?\\s*(?:(\\d+)\\s*(?:hours?|hrs?|h)\\b)?\\s*(?:(\\d+)\\s*(?:minutes?|mins?|m)\\b)?`, 'i')); return m ? (m[1] ?? 0) * 60 + Number(m[2] ?? 0) : 0; };

/** Sorts pasted text by its own "Ingredients" and "Instructions" headings. */
export function fromText(text) {
  // a page's own headings arrive marked with their level, and one at the method's level or above ends the method
  const level = [], all = [];
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const [, n, rest] = raw.trim().match(/^(?:\u0001(\d))?([\s\S]*)$/), l = rest.replace(/\s+/g, ' ').trim();
    if (l) { level.push(Number(n ?? 9)); all.push(l); }
  }
  // a page often lists its headings in a menu first, so take the "Ingredients" with the most lines before the method
  let best = null;
  all.forEach((l, i) => {
    if (!ING.test(l)) return;
    const how = all.findIndex((x, j) => j > i && HOW.test(x));
    if (how < 0) return;
    const again = all.findIndex((x, j) => j > i && ING.test(x));
    if (again > 0 && again < how) return;
    let end = all.findIndex((x, j) => j > how && (END.test(x) || ING.test(x) || (level[j] < 9 && level[j] <= level[how])));
    if (end < 0) end = all.length;
    const score = Math.min(how - i, 40) + Math.min(end - how, 40);
    if (how - i > 1 && end - how > 1 && (!best || score > best.score)) best = { i, how, end, score };
  });
  if (!best) return { found: false };
  const tidy = (l) => l.replace(/^(?:[-*•▢☐□◦·]\s*)+/, '').trim();
  const skip = /^(?:\d(?:\.\d)?x(?: ?\d(?:\.\d)?x)*|us customary.*|metric|cook mode.*|prevent your screen.*)$/i;
  const before = all.slice(0, best.i), facts = all.slice(Math.max(0, best.i - 40), best.i).join('\n');
  const title = before.find((l) => l.length > 3 && l.length < 120 && ![ING, HOW, END].some((x) => x.test(l)) && !/^(?:home|menu|search|skip to|jump to|print|save|pin|share|recipes?$|https?:)/i.test(l)) ?? '';
  return {
    found: true, title: title || 'Pasted recipe', description: '', servings: +(facts.match(/(?:serves|servings?|yields?|makes)\s*:?\s*(\d+)/i)?.[1] ?? facts.match(/(\d+)\s+servings?/i)?.[1] ?? 0),
    prep: time(facts, 'prep(?:aration)?'), cook: time(facts, 'cook(?:ing)?'), tags: [], notes: '', sourceName: '',
    ingredients: all.slice(best.i + 1, best.how).map(tidy).filter((l) => l && !skip.test(l)),
    steps: breakUp(all.slice(best.how + 1, best.end).map((l) => tidy(l).replace(/^(?:step\s*)?\d+[.):]?\s+(?=[A-Z])/i, '')).filter((l) => l && !/^(?:step )?\d+\.?$/i.test(l))),
  };
}
