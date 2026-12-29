# nibble

Save recipes from a link, from photos or by hand, and read them in one clear layout with scaled servings and a
cooking view. Ingredients can go to the household shopping list.

`index.html` is the whole app. It runs as a claude.ai artifact.

It uses what claude.ai gives an artifact, so it won't work opened as a plain file:

- **db:** the recipes, one document each in `recipes`. Saved recipes depend on the field names, so keep them.
- **assets:** photos.
- **sample:** Claude reads links (through web search) and photos.
- **mcp:** the "Home Assistant" connector, used to add to the shopping list.

Changing this repo doesn't change the live app. Update the artifact from `index.html` afterwards.

## Colors

Every color is a fruit or vegetable token at the top of `index.html` (`--tomato`, `--pea`, `--blueberry` and so on). The green
and the lettering come from the nibble logo. Parts of the app use role tokens such as `--band` and `--act`, which point at the
produce tokens, so to recolor something, point its role at a different one.

## Shopping list

**Add to shopping list** writes to Home Assistant's `todo.shopping_list` through a Claude connector named exactly
**Home Assistant**. The list app, forage, and the setup steps are in the [forage](https://github.com/amarks07/forage) repo.

## Test

`npm install`, `npx playwright install chromium`, then `npm test`. Claude, storage and Home Assistant are stand-ins.
