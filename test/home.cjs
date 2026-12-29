// Runs the real home server and page against stand-ins for Home Assistant and a recipe site.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib');
const { spawn } = require('child_process');
const app = path.join(__dirname, '..', 'nibble');
let bad = 0;
const ok = (name, pass, x = '') => { if (!pass) bad++; console.log(pass ? 'ok  ' : 'FAIL', name, pass ? '' : x); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const jpg = fs.readFileSync(path.join(__dirname, 'dish.jpg'));

(async () => {
  const shots = path.join(__dirname, 'shots'); fs.mkdirSync(shots, { recursive: true });
  let list = false, added = [];
  const ha = http.createServer(async (q, r) => {
    let b = ''; for await (const c of q) b += c;
    if (q.headers.authorization !== 'Bearer secret') return r.writeHead(401).end();
    if (q.url === '/api/states/todo.shopping_list') return r.writeHead(list ? 200 : 404).end('{}');
    if (q.url === '/api/services/todo/add_item') { added.push(JSON.parse(b)); return r.end('[]'); }
    r.writeHead(500).end();
  });
  const recipe = { '@context': 'https://schema.org', '@graph': [{ '@type': 'WebPage' }, { '@type': ['Recipe'], name: 'Mac &amp;amp; cheese', description: 'Baked <b>slowly</b>.', image: ['/dish.jpg'], recipeYield: ['8', '8 servings'], prepTime: 'PT15M', cookTime: 'PT1H5M', recipeCategory: 'Side Dish',
    recipeIngredient: ['2 cups elbow macaroni', '&frac12; cup sour cream'], recipeInstructions: [{ '@type': 'HowToSection', name: 'Sauce', itemListElement: [{ '@type': 'HowToStep', text: 'Melt the butter.' }, { '@type': 'HowToStep', text: 'Whisk in the milk.' }] }] }] };
  const site = http.createServer((q, r) => {
    if (q.url === '/short') return r.writeHead(302, { location: '/recipe' }).end();
    if (q.url === '/recipe') return r.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }).end(zlib.gzipSync(`<html><meta property="og:site_name" content="Test Kitchen"><script type="application/ld+json">${JSON.stringify(recipe)}</script></html>`));
    if (q.url === '/dish.jpg') return r.end(jpg);
    if (q.url === '/blocked') return r.writeHead(403).end();
    if (q.url === '/loop') return r.writeHead(302, { location: '/loop' }).end();
    r.end('<h1>About us</h1>');
  });
  const [haPort, sitePort] = [await listen(ha), await listen(site)], at = `http://127.0.0.1:${sitePort}`;
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'nibble-'));
  // the stand-in site is on this machine, which the real server refuses to open, so the test alone lifts that rule
  const kids = []; process.on('exit', () => kids.forEach((k) => k.kill()));
  const start = (port, args = ['--import', 'data:text/javascript,globalThis.NIBBLE_TEST=true'], more = {}) => { const k = spawn(process.execPath, [...args, path.join(app, 'server.mjs')], { stdio: 'inherit', env: { ...process.env, PORT: port, DATA_DIR: data, HA_API: `http://127.0.0.1:${haPort}/api`, SUPERVISOR_TOKEN: 'secret', ALLOWED_IP: '127.0.0.1', ...more } }); kids.push(k); return k; };
  let server = start(8481);
  const strict = start(8482, [], { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'nibble-')) }), shut = start(8483, [], { ALLOWED_IP: '172.30.32.2', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'nibble-')) });
  await wait(900);
  const post = (port, p, body) => fetch(`http://127.0.0.1:${port}/${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  ok('other addresses are refused', (await fetch('http://127.0.0.1:8483/')).status === 403);
  const inside = ['http://127.0.0.1:' + haPort, 'http://localhost:' + haPort, 'http://2130706433:' + haPort, 'http://[::1]/', 'http://[::ffff:127.0.0.1]:' + haPort, 'http://192.168.1.1/', 'http://172.30.32.1/', 'http://169.254.169.254/'];
  const said = await Promise.all(inside.map(async (url) => (await (await post(8482, 'api/link', { url })).json()).error));
  ok('links into the home network are refused', said.every((s) => /inside your home network/.test(s)), JSON.stringify(said));
  ok('only web addresses', (await post(8482, 'api/link', { url: 'file:///etc/passwd' })).status === 502);
  strict.kill(); shut.kill();
  const codes = await Promise.all(['..%2fserver.mjs', 'photos/..%2f..%2foptions.json', 'server.mjs', '%'].map(async (p) => (await fetch('http://127.0.0.1:8481/' + p)).status));
  ok('nothing outside its folders', codes.every((c) => c >= 400), codes.join());
  ok('odd ids are refused', (await fetch('http://127.0.0.1:8481/api/recipes/..%2fx', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' })).status === 404);
  ok('only photos are stored as photos', (await fetch('http://127.0.0.1:8481/api/photos', { method: 'POST', body: '<script>alert(1)</script>' })).status === 415);

  const { breakUp } = await import(path.join(app, 'recipe.mjs'));
  const wall = 'Preheat the oven to 350 °F. Melt the butter in a large skillet. Sauté the onions and mushrooms in the butter. Boil the beans for 10 minutes and drain. Add the beans, soup and seasoning to taste. Stir well. Pour into a greased 1 1/2-quart dish (a glass one. Not metal). Bake for 20 minutes, then top with the cheese and bake for 10 minutes longer.';
  const cut = breakUp([wall]);
  ok('one long paragraph becomes steps', cut.length === 7 && cut[4].endsWith('Stir well.') && cut[5].endsWith('Not metal).') && cut.join(' ') === wall, JSON.stringify(cut));
  ok('numbers inside a paragraph become steps', breakUp(['1.Heat the oven. 2. Mix it all. 3) Bake.']).join('|') === 'Heat the oven.|Mix it all.|Bake.');
  const own = ['Mix the flour, salt and butter. Rub it in until it looks like crumbs. Add the water.', 'Chill. Roll out.', 'Fill it.', 'Bake.'];
  ok("an author's own steps are kept", breakUp(own).join('|') === own.join('|'));

  // served under a long prefix, the way Home Assistant does it
  const prefix = '/api/hassio_ingress/token';
  http.createServer((q, r) => {
    if (!q.url.startsWith(prefix)) return r.writeHead(404).end();
    const on = http.request({ port: 8481, host: '127.0.0.1', path: q.url.slice(prefix.length), method: q.method, headers: q.headers }, (a) => { r.writeHead(a.statusCode, a.headers); a.pipe(r); });
    on.on('error', () => r.writeHead(502).end()); q.pipe(on);
  }).listen(8484);
  const url = `http://127.0.0.1:8484${prefix}/`;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const open = async (more = {}) => {
    const p = await browser.newPage({ viewport: { width: 412, height: 860 }, ...more });
    p.setDefaultTimeout(9000);
    p.on('pageerror', (e) => ok('page error: ' + e.message, false));
    await p.route(/fonts\.g/, (r) => r.abort());
    await p.goto(url);
    return p;
  };
  const page = await open(), two = await open();
  const link = async (to) => { await page.goto(url + '#add'); await page.getByRole('button', { name: 'From a link' }).click(); if (await page.locator('#text').count()) await page.getByRole('button', { name: 'Use a link instead' }).click(); await page.locator('#link').fill(to); await page.getByRole('button', { name: 'Get the recipe' }).click(); };

  await link(at + '/short');
  await page.locator('#form').waitFor();
  const form = await page.evaluate(() => [...document.querySelectorAll('#form input,#form textarea')].map((x) => x.value).join('|'));
  ok('a link becomes a recipe', ['Mac & cheese', '2 cups|elbow macaroni', '½ cup|sour cream', 'Sauce:\nMelt', 'Whisk in the milk.', '|8|', '|15|', '|65|'].every((x) => form.includes(x)), form);
  ok('with the photo of the dish', await page.getByAltText('Dish photo').evaluate(async (i) => { await i.decode(); return i.naturalWidth > 0; }));
  await page.screenshot({ path: shots + '/home-draft.png' });
  await page.getByRole('button', { name: 'Save recipe' }).click();
  await page.getByText('Recipe saved.').waitFor();
  await two.getByText('Mac & cheese').first().waitFor();
  ok('another screen shows it by itself', true);
  await page.screenshot({ path: shots + '/home-recipe.png' });
  ok('recipe heading is not underlined', await page.locator('.hero .txt').evaluate((e) => getComputedStyle(e).textDecorationLine === 'none'));
  const files = fs.readdirSync(path.join(data, 'recipes'));
  const kept = JSON.parse(fs.readFileSync(path.join(data, 'recipes', files[0])));
  ok('kept as one file, photo beside it', files.length === 1 && kept.sourceName === 'Test Kitchen' && fs.existsSync(path.join(data, 'photos', kept.photo)), JSON.stringify([files, kept]));

  await page.getByRole('button', { name: /shopping list/i }).first().click();
  const addAll = page.locator('.shop, #shop').getByRole('button', { name: /^Add/ }).last();
  await addAll.click();
  await page.getByText(/Open forage once/).waitFor();
  ok('says what to do without a list', added.length === 0);
  list = true;
  await addAll.click();
  await page.getByText('2 items are on the household shopping list.').waitFor();
  ok('ingredients go to the shopping list', added.map((a) => a.item).join('|') === '2 cups elbow macaroni|½ cup sour cream' && added.every((a) => a.entity_id === 'todo.shopping_list'), JSON.stringify(added));

  await link(at + '/blocked');
  await page.getByText(/doesn't let apps open its pages/).waitFor();
  await page.locator('#text').fill('Home\nIngredients\nMenu\n\nGran\'s flapjacks\nServes 12\nPrep time: 10 mins\nCook time: 1 hr 5 mins\nIngredients\n▢ 250g oats\n• 125g butter\n\nMethod\nStep 1\nMelt the butter.\n2. Bake it.\nNotes\nKeeps a week.');
  await page.getByRole('button', { name: 'Turn into a recipe' }).click();
  await page.locator('#form').waitFor();
  const text = await page.evaluate(() => [...document.querySelectorAll('#form input,#form textarea')].map((x) => x.value).join('|'));
  ok('a blocked page can be pasted', ["Gran's flapjacks", '250g|oats', '125g|butter', 'Melt the butter.', 'Bake it.', '|12|', '|10|', '|65|'].every((x) => text.includes(x)) && !/Keeps|Step 1|▢/.test(text), text);
  await page.getByRole('button', { name: 'Save recipe' }).click();
  await page.getByText('Recipe saved.').waitFor();
  await link(at + '/loop'); await page.getByText(/keeps sending nibble somewhere else/).waitFor();
  await link(at + '/about'); await page.getByText(/couldn't be read from the link/).waitFor();
  ok('says so when a page has no recipe', true);
  const photo = async (name) => {
    await page.goto(url + '#add'); await page.getByRole('button', { name: 'From a photo' }).click();
    await page.locator('#shots').setInputFiles(name);
    await page.getByRole('button', { name: 'Read this photo' }).click();
  };
  const values = () => page.evaluate(() => [...document.querySelectorAll('#form input,#form textarea')].map((x) => x.value).join('|'));
  await photo(path.join(__dirname, 'photos', 'sideways.jpg'));
  await page.locator('#form').waitFor({ timeout: 30000 });
  const side = await values();
  ok('a sideways photo becomes a recipe', ['Skillet Cornbread|', '|8|10|25|', '1 1/2 cups|yellow cornmeal', '½ cup|all-purpose flour', '1¼ cups|buttermilk', '¼ cup|(½ stick) unsalted butter, melted and cooled slightly', 'Honey, for serving', 'Heat the oven to 425°F', '\nCool for 10 minutes.'].every((x) => side.includes(x)) && !/BREADS/.test(side), side);
  await page.screenshot({ path: shots + '/home-photo.png' });
  await page.getByRole('button', { name: 'Save recipe' }).click();
  await page.getByText('Recipe saved.').waitFor();
  ok('the photo is kept with it', await page.getByAltText('Photo of the original recipe').evaluate(async (i) => { i.loading = 'eager'; await i.decode(); return i.naturalWidth > 0; }));
  await photo(path.join(__dirname, 'photos', 'shadow-columns.jpg'));
  await page.locator('#form').waitFor({ timeout: 30000 });
  const dim = await values();
  ok('two columns in shadow are read apart', ['cup all-purpose flour', '1¼ cups|buttermilk', 'melted and cooled slightly', 'cast iron skillet in the oven while it heats.\nIn a large bowl', 'serve warm with honey.'].every((x) => dim.replace('½ cup|', '½ cup ').includes(x)), dim);
  await page.getByRole('button', { name: 'Discard' }).click();
  await photo(path.join(__dirname, 'dish.jpg'));
  await page.getByText(/No printed text could be read/).waitFor({ timeout: 30000 });
  ok('says so when a photo has no text', true);
  ok('only real pictures reach the reader', (await fetch('http://127.0.0.1:8481/api/page', { method: 'POST', body: 'P5\n9999 9999\n255\nabc' })).status === 415);

  server.kill('SIGTERM'); await wait(500); server = start(8481);
  await wait(4500);
  const three = await open({ viewport: { width: 1200, height: 800 } });
  await three.getByText("Gran's flapjacks").first().waitFor();
  ok('recipes are still there after a restart', await three.getByText('Mac & cheese').first().isVisible());
  await three.screenshot({ path: shots + '/home-wall.png' });
  await fetch(`http://127.0.0.1:8481/api/recipes/${files[0].slice(0, -5)}`, { method: 'DELETE' });
  await two.goto(url + '#home');
  await two.getByText('Mac & cheese').first().waitFor({ state: 'detached' });
  await two.getByText("Gran's flapjacks").first().waitFor();
  ok('an open screen catches up after a restart', fs.readdirSync(path.join(data, 'recipes')).length === 2);

  await browser.close(); server.kill();
  console.log(bad ? bad + ' failed' : 'all passed');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
