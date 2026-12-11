# Synapse — Map Implementation Report

## 1. Files Created and Modified
- **Created:**
  - `map/cities.js` — Location-agnostic city profiles (`nyc`, `nagar`) with bounds, timezone, department categories, and supported layers.
  - `map/nyc-boroughs.js` — Genuine WGS84 GeoJSON polygons for NYC's five boroughs (`Manhattan`, `Bronx`, `Queens`, `Brooklyn`, `Staten Island`).
  - `map/zones.js` — Pure geospatial utilities (`computeBounds`, `polygonCentroid`, `classifyPriority`, `buildNagarEstimatedZones`, `buildZoneFeatures`).
  - `map/intelligence.js` — Verified coordinate extraction (`extractComplaintFeatures`), precision classification (`classifyPrecision`), department facility layer (`buildDepartmentFeatures`), and department recommendation (`recommendDepartment`).
  - `map/geospatial.js` — MapLibre GL JS controller with light/dark OSM-derived basemaps, hover tooltips, concentration choropleth, zoom-dependent clustering, cinematic `fitBounds` drill-down (`prefers-reduced-motion` aware), and automatic fallback to SVG `renderMap()` if WebGL/MapLibre is unavailable.
  - `tests/map.test.mjs` — 6 unit tests covering GeoJSON validity, zone-count reconciliation, coordinate non-fabrication, priority colors, department intelligence, and multi-city portability.
- **Modified:**
  - `index.html` — Added MapLibre GL JS assets, `#theme-toggle`, `#geo-crumb`, `#geo-back`, `#geo-metric`, `#geo-layers`, and `#geo-legend`.
  - `style.css` — Added `:root[data-theme="light"]` tokens and `.geo-*` map/tooltip styles.
  - `board.js` — Wired `createGeoMap`, city profile switching (NYC / Nagar), theme switching, layer toggles, metric switching, and breadcrumb `Back to city` navigation.

## 2. Map Rendering, Data Sources, and Licensing
- **Engine:** MapLibre GL JS `4.7.1` (with SVG `renderMap()` fallback in `visuals.js`).
- **Basemap Tiles:** OpenStreetMap standard tiles (`https://tile.openstreetmap.org/{z}/{x}/{y}.png`, `© OpenStreetMap contributors`) styled in MapLibre for dark and light modes (no API key required).
- **Zone Geometry:**
  - NYC: Simplified WGS84 borough polygons (`official: true`, `zoneType: "administrative-borough"`).
  - Nagar (India sample): Estimated radial ward sectors (`official: false`, `zoneType: "estimated-ward"`), explicitly labelled as estimated.

## 3. Geographic Limitations & Integrity
- Both `data/requests.csv` (8,000 NYC rows) and `data/requests-india.csv` (400 Nagar rows) contain administrative-area fields (`Borough` / `Ward`) without street addresses or `lat`/`lon` coordinates.
- No coordinates are fabricated for area-only rows (`extractComplaintFeatures` reports `0` exact coordinates and `8,000` area-level rows on the NYC sample).
- Priority colors (`#EF4444` Critical, `#F97316` High, `#EAB308` Medium, `#22C55E` Low, `#71717A` Resolved) reuse existing `isOpen`, `pastDue`, and `AGE_BANDS` logic.

## 4. Verification Results
- `npm test` (`node --test tests/*.test.js tests/*.test.mjs`): **47/48 passed** (`tests/api.test.js` 11/11, `tests/india.test.js` 3/3, `tests/map.test.mjs` 6/6, `tests/p0.test.mjs` 5/5, `tests/p1-charts.test.mjs` 5/5, `tests/p1-csv-ui.test.mjs` 5/5, `tests/screens.test.js` 12/12).
- `tests/db.test.js` failed with `ERR_MODULE_NOT_FOUND: Cannot find package '@embedded-postgres/darwin-arm64'` in `node_modules`.
- `git diff --check`: clean.
