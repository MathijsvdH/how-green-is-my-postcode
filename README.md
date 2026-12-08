# How green is my postcode?

A scrolling data story about the balance between trees, bushes and grass in every 4-digit postcode of the Netherlands. The map is printed like a risograph: three translucent inks overprinted on paper.

Live: https://mathijsvdh.github.io/how-green-is-my-postcode/

Built with Vite, vanilla JS, D3 and WebGL.

## Data

- `data/PC4_TreesBushesGrass.csv`: the course dataset.
- Postcode shapes: the `nl_postcode4` object from the R package [spatialrisk](https://github.com/MHaringa/spatialrisk) (CBS/Kadaster, CC BY 4.0).
- `data/build_data.py` merges the two. 4,045 of 4,070 postcodes are matched; the other 25 are newer postcodes without a shape.
