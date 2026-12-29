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

/* ---------- photos: lines of text as printed, so they still need joining up and sorting ---------- */
const UNITS = 'cups?|c\\.|tsps?|tbsps?|teaspoons?|tablespoons?|pounds?|lbs?|ounces?|oz|sticks?|pints?|quarts?|cloves?|cans?|g|kg|ml|l';
const AMOUNT = new RegExp(`^(?:about |approx\\.? |scant |heaping )?(?:\\(?(?:\\d|[½¼¾⅓⅔⅛⅜⅝⅞]|\\[\\?\\])|(?:an?|one|two|three|four|six|half an?) (?:${UNITS}|pinch|dash|handful|few|splash|drizzle|knob|bunch|large|small|medium)\\b|(?:pinch|dash|handful|splash|juice|zest) of\\b)`, 'i');
const NUMBERED = /^(?:(?:step|STEP)\s*)?\d{1,2}(?:\s*[.):]\s*| [-–] )(?=[A-Z])/;
const VERB = /^(?:(?:first|next|then|now|meanwhile|finally),? )?(?:to (?:make|serve|assemble|prepare)|in an?|in the|on an?|using|while|when|once|with an?|with the|for the [\w ]+[,:]? (?:in|mix|whisk|combine|heat)|pre-?heat|heat|mix|whisk|combine|place|put|melt|bring|cook|add|stir|beat|cream|sift|line|grease|pour|make|cut|slice|season|roast|toss|soak|drain|rinse|boil|simmer|bake|warm|wash|peel|chop|blend|process|pulse|spread|sprinkle|arrange|remove|transfer|set|let|leave|roll|knead|fold|brush|turn|reduce|cover|chill|cool|serve|fry|sauté|saute|brown|grill|broil|marinate|rub|prepare|dissolve|divide|spoon|layer|top|crack|dice|grate|mash|squeeze|gently|carefully|immediately|begin|start|check|pat|dip|coat|reserve|discard|gather|shape|form|scoop|press|thread|trim|halve|core|open|take|allow|continue|increase|lower|garnish|store|enjoy|repeat|return|working|position|butter (?:the|an?)|flour (?:the|an?)|oil (?:the|an?)|dust|drizzle|scrape|strain|toast|steam)\b/i;
const FOOTER = /^(?:\d{1,3}(?:\s*[|•·-]?\s*[A-Z][A-Z &']+)?|[A-Z][A-Z &']+\s*[|•·-]?\s*\d{1,3})$/;
const SERVES = /^(?:serves|servings?|yields?|makes|prep|cook|total|time|ready in|active)\b/i;
const partName = (l) => l.length < 45 && !/[.,!?]$/.test(l) && !AMOUNT.test(l) && (/:$/.test(l) || /^for the [\w' -]+$/i.test(l) || (/[A-Z]{3}/.test(l) && l === l.toUpperCase()));

/** Joins a printed line to the one before it, undoing a word split over two lines. */
const glue = (a, b) => (/[a-z]-$/.test(a) && /^[a-z]/.test(b) ? a.slice(0, -1) + b : `${a} ${b}`);

export function fromPhoto(pages) {
  const lines = pages.flatMap((page, p) => {
    const typical = page.map((l) => l.h).sort((a, b) => a - b)[page.length >> 1] ?? 1;
    return page.map((l, i) => ({ par: `${p}/${l.par}`, page: p, x: l.x, r: l.r, w: l.w, size: l.h / typical, last: i > page.length - 3, text: l.text.replace(/^[|_~=«»•*●■◦\s-]+(?=\S)/, '').replace(/[|_~\s]+$/, '').replace(new RegExp(`^[lI|](?= (?:${UNITS})\\b)`), '1').replace(/^(ingredients)\s+(?:method|directions|instructions|preparation)\s*:?$/i, '$1').replace(/^Ina (?=[a-z])/, 'In a ').replace(/(\d) ?[0O]z\b/g, '$1 oz').replace(/(^|[\s(])[%¥]\d?(?=[\s-])/g, '$1[?]') }))
      .filter((l) => !(l.last && FOOTER.test(l.text)) && (l.text.length > 2 || /^\d$/.test(l.text)) && /[A-Za-z]{2}|\d/.test(l.text));
  });
  const words = lines.map((l) => l.text).join('\n');
  if (words.replace(/[^A-Za-z]/g, '').length < 25) return { found: false };

  const has = (re, from = 0) => lines.findIndex((l, i) => i >= from && re.test(l.text));
  const ing = has(ING), how = has(HOW, ing + 1);
  // the title is the largest print before the ingredients, often over two lines
  const first = ing >= 0 ? ing : lines.findIndex((l) => AMOUNT.test(l.text) && !NUMBERED.test(l.text));
  const top = lines.slice(0, first > 0 ? first : Math.min(6, lines.length)).filter((l) => l.page === 0 && !SERVES.test(l.text) && !ING.test(l.text));
  const big = Math.max(0, ...top.map((l) => l.size)), at = top.findIndex((l) => l.size === big);
  const names = at < 0 ? [] : [top[at]];
  if (big > 1.25) {
    const large = (l) => l && l.size > Math.max(1.2, big * 0.62);
    for (let i = at - 1; large(top[i]) && names.length < 3; i--) names.unshift(top[i]);
    for (let i = at + 1; large(top[i]) && names.length < 3; i++) names.push(top[i]);
  }
  let title = names.map((l) => l.text).join(' ').replace(/[,:]$/, '');
  if (title.length > 3 && title === title.toUpperCase()) title = title[0] + title.slice(1).toLowerCase();

  const kinds = lines.map(() => '');
  let part = '', sure = true;
  lines.forEach((l, i) => {
    if (names.includes(l)) { kinds[i] = 'title'; return; }
    if (ING.test(l.text)) { part = 'ing'; kinds[i] = 'head'; return; }
    if (HOW.test(l.text)) { part = 'how'; kinds[i] = 'head'; return; }
    if (END.test(l.text)) { part = 'end'; kinds[i] = 'head'; return; }
    if (part) { kinds[i] = how < 0 && (part === 'ing' ? NUMBERED.test(l.text) || VERB.test(l.text) : part === 'end' && NUMBERED.test(l.text)) ? (part = 'how') : part; return; }
    if (SERVES.test(l.text) && l.text.length < 90) { kinds[i] = 'fact'; return; }
    if (ing >= 0) kinds[i] = 'intro';
  });
  if (ing < 0) {
    const long = new Map();
    for (const l of lines) long.set(l.par, (long.get(l.par) ?? '') + ' ' + l.text);
    const prose = (l) => { const all = long.get(l.par); return all.length > 110 && /[a-z]{3}\.(?: [A-Z]|$)/.test(all) && all.startsWith(' ' + l.text); };
    // no heading: a run of amounts is the ingredients, and what reads like an instruction is the method
    let now = '';
    lines.forEach((l, i) => {
      if (['title', 'head', 'fact', 'end'].includes(kinds[i]) || (kinds[i] === 'how' && how >= 0 && i > how)) { if (kinds[i] === 'head') now = ''; return; }
      const fresh = l.par !== lines[i - 1]?.par || /[.!?:)]$/.test(lines[i - 1]?.text ?? '') || now !== 'how';
      if (fresh && !NUMBERED.test(l.text) && AMOUNT.test(l.text) && !/[.]$/.test(l.text)) now = 'ing';
      else if (NUMBERED.test(l.text) || (now !== 'how' && VERB.test(l.text) && (l.text.length > 24 || /[.]$/.test(l.text))) || (now === 'ing' && prose(l))) now = 'how';
      else if (partName(l.text) && lines[i + 1]) now = AMOUNT.test(lines[i + 1].text) ? 'ing' : now;
      kinds[i] = now || 'intro';
    });
  }
  const take = (k) => lines.filter((_, i) => kinds[i] === k);

  const ingredients = [];
  let above = null;
  // a line runs on from the one above only if its first word had no room up there
  const column = (l) => Math.max(...take('ing').filter((o) => o.page === l.page && Math.abs(o.x - l.x) < (l.r - l.x) + 200 && o.x < l.r).map((o) => o.r));
  for (const l of take('ing')) {
    const { text } = l, prev = ingredients.at(-1), full = above && above.page === l.page && above.r + l.w * 1.02 > column(above);
    above = l;
    if (partName(text)) ingredients.push(text.replace(/:?$/, ':'));
    else if (full && prev && !prev.endsWith(':') && ((!AMOUNT.test(text) && (/^[a-z(]/.test(text) || /(?:,|\b(?:and|or|plus|with|of|in|the|into))$/.test(prev))) || /\b(?:plus|or|and)$/.test(prev) || prev.split('(').length > prev.split(')').length)) ingredients[ingredients.length - 1] = glue(prev, text);
    else ingredients.push(text);
  }
  const steps = [];
  let par = '';
  const numbered = take('how').filter((l) => NUMBERED.test(l.text)).length > 1;
  for (const l of take('how')) {
    const prev = steps.at(-1), text = l.text.replace(NUMBERED, '').replace(/^[.)]\s*(?=[A-Z])/, ''), mark = NUMBERED.test(l.text) || text !== l.text;
    const ended = !prev || /[.!?:]["”)]?$/.test(prev);
    if (partName(text) && ended) steps.push(text.replace(/:?$/, ':'));
    else if (!prev || prev.endsWith(':') || mark || (!numbered && l.par !== par && ended && /^[A-Z]/.test(text))) steps.push(text);
    else steps[steps.length - 1] = glue(prev, text);
    par = l.par;
  }
  if (!ingredients.length || !steps.length) sure = false;
  // nothing is thrown away when the page can't be sorted: every line goes into the steps to be moved by hand
  if (!ingredients.length && !steps.length) steps.push(...lines.filter((l) => !names.includes(l)).map((l) => l.text));
  const intro = take('intro').map((l) => l.text).reduce((a, b) => (a ? glue(a, b) : b), ''), facts = words;
  const num = (re) => +(facts.match(re)?.[1] ?? 0);
  return {
    found: true, sure, title: title || 'Recipe from a photo', description: intro.length <= 300 ? intro : (intro.slice(0, 300).match(/^.*[.!?](?=\s)/)?.[0] ?? ''),
    servings: num(/\b(?:serves|servings?|yields?|makes)\s*:?\s*(?:about\s*)?(\d+)/i) || num(/\b(\d+)\s+servings?/i), prep: time(facts, 'prep(?:aration)?'), cook: time(facts, 'cook(?:ing)?'),
    tags: [], ingredients, steps: breakUp(steps), notes: take('end').map((l) => l.text).reduce((a, b) => (a ? glue(a, b) : b), ''), sourceName: '',
  };
}
