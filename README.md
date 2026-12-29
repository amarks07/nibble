# nibble

Save recipes from a link, a photo or by hand, and read them in one clear layout with scaled servings and a cooking view. nibble runs on
your own Home Assistant machine, keeps the recipes there, and adds ingredients to the household shopping list.

## Install

You need Home Assistant OS, because nibble is a Home Assistant app (these used to be called add-ons).

[![Add this repository to Home Assistant](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Famarks07%2Fnibble)

1. Press the button above. Or in Home Assistant, open Settings → Apps → Install app, then the menu → Repositories, and add
   `https://github.com/amarks07/nibble`.
2. Find **nibble** in the list and press **Install**, then **Start**. Turn on **Show in sidebar**.

In [Haus Marks](https://github.com/amarks07/GlassHouseApp), pin it under Settings → Apps → Home Assistant panels.

**Add to shopping list** writes to Home Assistant's Shopping list. [forage](https://github.com/amarks07/forage) shows that
list and can turn it on for you.

## Update

Turn on **Auto update** in nibble's Info tab, or press Update when Home Assistant offers it. Home Assistant only offers an
update when `version` in `nibble/config.yaml` goes up, so raise it with every change.

## How it works

Nothing is sent to an AI service, and photos are read on the machine itself.

- `nibble/www/index.html` is the whole page. It also runs as a claude.ai artifact, where Claude reads links and photos.
- `nibble/www/home.js` gives the page at home the same storage and reading that claude.ai gives it there.
- `nibble/server.mjs` keeps one file per recipe in `/data`, which is in Home Assistant's backups. It only answers Home
  Assistant's own proxy, which checks that people are signed in.
- `nibble/fetch.mjs` opens recipe links. It refuses addresses inside the home network.
- `nibble/recipe.mjs` finds the recipe: first in the description most recipe sites publish for search engines, then by the
  "Ingredients" and "Instructions" headings.

- `nibble/ocr.mjs` reads the print in photos with [Tesseract](https://github.com/tesseract-ocr/tesseract), which the Dockerfile
  installs. It evens out shadows, turns sideways photos, separates columns, and works out fractions such as ½ from their
  shapes, because Tesseract's English doesn't know them.

Saved recipes depend on the field names, so keep them.

## Colors

Every color is a fruit or vegetable token at the top of `index.html` (`--tomato`, `--pea`, `--blueberry` and so on). The green
and the lettering come from the nibble logo. Parts of the app use role tokens such as `--band` and `--act`, which point at the
produce tokens, so to recolor something, point its role at a different one.

## Test

`npm install`, `npx playwright install chromium`, then `npm test`. Install Tesseract with its orientation data too (on Debian or
Ubuntu, `tesseract-ocr` and `tesseract-ocr-osd`). Claude, Home Assistant and the recipe sites are stand-ins.
