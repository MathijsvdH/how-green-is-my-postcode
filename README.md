# How green is my postcode?

A scrolling data story about the balance between trees, bushes and grass in every 4-digit postcode of the Netherlands. The map is printed like a risograph: three translucent inks overprinted on paper.

Live: https://mathijsvdh.github.io/how-green-is-my-postcode/

Stack: Vite + vanilla JS, D3 (projection, scales, zoom) and WebGL2, with a Canvas 2D fallback. No map library.

## Run

```bash
npm install
npm run dev            # dev server
npm run build          # normal build in dist/
npm run build:single   # everything inlined into one dist/index.html
```

## Design choices (for the report)

### Colour

Each type of green has its own ink, drawn with multiply blending. Ink gets darker as it stacks, so more ink means more green and bare paper means none. Trees are teal, bushes fluorescent pink and grass sunflower yellow. Where trees and grass overlap they print olive green.

### Halftone

Each ink is a dot screen at its own angle (15°, 75° and 45°), with dot area proportional to the share. Every pass is shifted by about a pixel, because real riso prints never line up exactly.

### Scales

There are two. "Same scale" draws all inks on 0 to 70% of surface, which makes it obvious how little bush there is. "Per ink" stretches each ink between its own 5th and 98th percentile, so you can see where each type is *relatively* common.

### Planted map

At street level, each point on a fixed grid becomes a tree, a bush, a tuft of grass or nothing, with probabilities equal to the postcode's shares. Bare paper is the part that has no green. The grid is hashed, so the plants stay put while you pan. When the planted view appears, the plants grow in: grass first, then bushes, then trees. In the explore map this happens on its own when you zoom in on a town, and they shrink back into ink when you zoom out.

### Smoothness

Which postcode sits under each point is worked out once at load, from a raster of the whole country. That raster and the numbers per postcode go to the GPU, and every frame is drawn from scratch there: the paper, the grey country, the borders, the halftone and the plants. A frame takes a few milliseconds, so nothing has to be prepared or cached and nothing pops in late while you zoom. Steps in the story blend into each other in both directions. Browsers without WebGL2 get the older canvas version, which draws the halftone into cached tiles.

### Seed packet

Each postcode gets a generated flower, with outer teal petals for trees, inner pink petals for bushes and sunflower leaves for grass. The packet also shows the postcode's percentile, which type leads and which type is furthest below the Dutch median.

### Story

The scroll steps go: three inks, bushes barely show up, grass west and trees east, cities print pale, then a zoom into Eindhoven in the planted view. After that you can explore freely.

## Data

- `data/PC4_TreesBushesGrass.csv`: the course dataset.
- Postcode shapes: the `nl_postcode4` object from the R package [spatialrisk](https://github.com/MHaringa/spatialrisk) (CBS/Kadaster, CC BY 4.0).
- `data/build_data.py` merges the two into `src/data/pc4.json` (`pip install rdata`). 4,045 of 4,070 postcodes are matched. The other 25 are newer postcodes that have no shape.
