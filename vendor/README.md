# Vendored libraries

Kept in the app so the offline map works without any CDN.

| File | Package | Version | License |
|---|---|---|---|
| pmtiles.js | [pmtiles](https://github.com/protomaps/PMTiles) | 4.5.0 | BSD-3-Clause |
| leaflet/ | [Leaflet](https://leafletjs.com) | 1.9.4 | BSD-2-Clause |
| protomaps-leaflet.js | [protomaps-leaflet](https://github.com/protomaps/protomaps-leaflet) | 5.1.0 | BSD-3-Clause |
| maplibre/maplibre-gl.mjs, maplibre-gl-worker.mjs, maplibre-gl.css | [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) | 6.23.1 | BSD-3-Clause (maplibre/LICENSE-maplibre-gl.txt) |
| maplibre/leaflet-maplibre-gl.js | [@maplibre/maplibre-gl-leaflet](https://github.com/maplibre/maplibre-gl-leaflet) | 0.1.4 | ISC (maplibre/LICENSE-maplibre-gl-leaflet.txt) |

The MapLibre files are the unmodified npm releases (checksums matched the npm registry's sha512). MapLibre is loaded
only when the low-data online map is shown; the offline map and the picture map don't need it.

Map data in a map pack: © OpenStreetMap contributors (ODbL), tiles by Protomaps.

The low-data online map: © OpenStreetMap contributors (ODbL), tiles by OpenFreeMap and OpenMapTiles.
