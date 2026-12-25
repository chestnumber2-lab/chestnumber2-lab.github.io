# Hawa: India weather map

- Page: `public/map/` (plain HTML and JavaScript, no build step). Address: `/map/`
- Data: `tools/map/build_data.py` turns ECMWF open data into small files in `public/map/data` (not stored in git)
- Schedule: runs inside `.github/workflows/fetch-wind.yml`, four times a day. It rebuilds only when a new 00Z or 12Z run is complete.
- If a download fails, the last good data stays online. The page warns when its run is more than 36 hours old.
- To change the name, edit "Hawa" in `public/map/index.html`.
- `isobars.src.js` is the source of `public/map/isobars.js`: `npm i d3-contour esbuild && npx esbuild isobars.src.js --bundle --format=esm --minify --outfile=../../public/map/isobars.js`

Credits to keep: ECMWF open data (CC BY 4.0), Natural Earth, DataMeet and GeoNames (CC BY), MapLibre GL JS (BSD), Mukta font (OFL), d3-contour (ISC).
