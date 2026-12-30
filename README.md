# Clearway Truck GPS

**Clearway Truck GPS** (Clearway for short) plans truck routes and warns about **low clearances, weight limits, axle limits and truck bans**. It also plans **hours-of-service breaks** with truck stops to take them at. It runs in the browser and uses free data. There's no backend and no build step.

## Quick start

```bash
cd clearway
python3 tools/serve.py      # or: npm start
# open http://localhost:8000
```

Serve it from `localhost` instead of opening the file directly. Browsers only allow GPS, "Start from my location" and offline mode on `localhost` or `https`.

Then do two things once. They make a big difference:

1. **Add a truck-routing key** in *Settings and data*. Use **HERE** (recommended, from https://platform.here.com → Access Manager → REST API key) or OpenRouteService (https://openrouteservice.org). Without a key Clearway uses car routing, which can send you onto parkways, and it can only *warn* about restrictions.
2. **Build offline map data** for the states you drive (see below). Long trips are then checked in under a second, without the public Overpass server, which was failing every request during testing on Dec 21–22, 2026.

## What it does

| Feature | How |
|---|---|
| Truck profile: height, weight, axle weight, length, width, hazmat, safety buffer, top speed | Saved in the browser. Changing it re-checks the current route instantly |
| Address search with suggestions while you type, recent places | Photon (typeahead), Nominatim (with alternate spellings like "Route 27" → "Highway 27"), or HERE search when you have a key |
| Multi-stop trips (up to 8 stops), reverse, start from your location | All three routing engines take stops |
| Truck-legal routing | HERE truck → OpenRouteService truck → OSRM car (fallback) |
| Warnings for heights, weights, axle limits and truck bans on the route | Offline OSM data, then live Overpass only for stretches outside your offline states, plus HERE's "violated restriction" notices |
| Federal bridge records: low, narrow, weight-posted and closed bridges, rail bridges over roads | National Bridge Inventory + FRA, built by `tools/build_clearances.py` |
| Route around warnings | HERE `avoid[areas]` / ORS `avoid_polygons` |
| Hours-of-service plan | 11-hour driving, 14-hour window, 30-minute break after 8 hours, 70 hours in 8 days. Enter hours already used and a departure time, and get the arrival time with required stops |
| Truck stops for each break or rest | Truck stops, service plazas, rest areas and truck parking in the 60 miles before each required stop (offline data first, then Overpass) |
| Drive mode with spoken warnings and next-break countdown | GPS, or a 15× simulation for testing |
| Export | GPX (track and waypoints for stops, warnings and truck stops) and a plain-text trip summary to copy |
| Works offline once opened | Service worker caches the app and map tiles you've viewed. Routing and search always stay live |
| Install as an app | Web app manifest and icons ("Install" in Chrome/Edge, "Add to Home Screen" on phones) |

## Offline map data (recommended)

```bash
pip3 install osmium
python3 tools/build_osm_data.py NJ NY PA        # the states you drive
python3 tools/build_osm_data.py --all --clean    # everything (≈11 GB of downloads, deleted as it goes)
```

This downloads each state's free OpenStreetMap extract from Geofabrik. It keeps only height, weight and axle limits, truck bans, truck stops, rest areas and truck parking, plus the state outline, and writes `data/osm/XX.json` plus `index.json`. Re-run monthly to pick up map edits. The app uses these files for every stretch of a route inside your states. It queries live Overpass only for the rest, and with a HERE key only if you turn that on in Settings.

## US bridge data (vertical heights, opening widths, weight postings)

```bash
python3 tools/build_clearances.py --download     # once a year; the NBI updates each spring
```

If the automatic download fails, download these two files yourself and pass their paths with `--nbi` and `--fra`:

1. **NBI:** https://www.fhwa.dot.gov/bridge/nbi/ascii.cfm → 2025 Data → *Delimited* → "all records. Includes non-highway and **routes under bridges**." The "route under" records are required, because they hold the horizontal openings.
2. **FRA rail bridges:** https://data.transportation.gov/d/sqhc-f96h → Export → CSV.

| Source | What it has | Gap |
|---|---|---|
| **FHWA National Bridge Inventory** (~624k highway bridges) | Clearance under each bridge (Item 54B), clearance for the route under it (Item 10), horizontal opening (Item 47), lane edge to piers (55B/56), overhead limits on truss bridges (53), deck width (51), posted/closed status (41), capacity (64, 70) | Almost no **railroad** bridges over roads, where most underpass strikes happen. The 2025 file doesn't have the number on the sign |
| **FRA Railroad Bridges** (~18,600 over roads) | Every rail bridge over a road | **No heights.** Shown as "height unknown, check the sign" |
| **OpenStreetMap** | Posted heights, weights and truck bans mapped by volunteers, including many rail underpasses | Coverage depends on local mappers |

Federal records show as **dashed** signs in an "Also check" list. Each one is a single point per bridge, so a record near your route can be a bridge you drive *over* rather than *under*.

**2026 format change:** 2025 is the last NBI year in the old Coding Guide format. The 2026 data uses SNBI. Add a reader for it to `build_clearances.py` once FHWA publishes downloads: B.H.13 min vertical clearance, B.H.14/15 horizontal clearance, B.EP.04 posting value. The `wt` column is already waiting for the posting value.

## Project layout

```
index.html, styles.css            the page
js/app.js                         page wiring: map, form, lists, trip plan, drive mode, export
js/units.js                       units, formatting, truck spec
js/geo.js                         distances, simplification, spatial index, snapping to the route
js/restrictions.js                parsing OSM limits, matching them to the route, judging them for a truck
js/services.js                    address search, HERE / ORS / OSRM routing, Overpass with retries
js/federal.js                     NBI + FRA records
js/osmdata.js                     offline OSM data and which parts of a route it covers
js/hos.js                         hours-of-service plan and truck-stop picking
js/reroute.js                     rerouting around spots the truck can't pass; off-route detection; real-road check
js/choices.js                     route choices, toll prices, avoid-tolls / cheapest-toll ranking
js/closures.js                    live road closures and the "road reopened" offer
js/offline.js                     save-for-offline: trip snapshot and map tiles along the route
js/guidance.js                    maneuver names and arrows, speed limits, speeding warning
js/carbridge.js                   link to CarPlay / Android Auto and background GPS in the native app
js/along.js                       find diesel, truck parking, rest areas and food along the route
sw.js, manifest.webmanifest       offline support and install
vendor/                           Leaflet, pmtiles, protomaps-leaflet (bundled, no CDN)
native/                           the iPhone/Android app with CarPlay and Android Auto (see native/README.md)
tools/serve.py                    local server with range requests, --lan and --tunnel for phone testing
tools/build_osm_data.py           offline OSM data builder (pyosmium)
tools/build_map_pack.py           offline map pack builder (pmtiles)
tools/build_clearances.py         federal bridge data builder
.github/workflows/pages.yml       publish to GitHub Pages
tests/                            unit tests (node:test + unittest) and an end-to-end browser test
```

## Tests

```bash
npm test                                              # 71 JavaScript unit tests (no dependencies)
python3 -m unittest discover -s tests -p 'test_*.py'  # 16 tests: data builders, map pack, native setup, local server
python3 tests/e2e/e2e.py                              # real page in headless Chromium, every service mocked
python3 tests/e2e/phone.py                            # the same on 5 phone profiles, by touch
```

The end-to-end test needs `pip install playwright && playwright install chromium` and Leaflet unpacked into `tests/e2e/vendor/` (`npm pack leaflet@1.9.4 && tar xzf leaflet-1.9.4.tgz -C tests/e2e/vendor`). It runs 10 scenarios: tolls and route choices, the native car-screen feed (with a fake native app), offline, closures, rerouting, off-route, plus a 3-stop trip with suggestions, warnings, popups, GPX, the copied summary and the drive simulation. It also covers a cross-country trip with offline data, federal records, live checks outside the offline states, the hours-of-service plan and truck stops, and a dead map server.

## API keys and services

Clearway runs with **no keys at all**, but some of what it uses is a free public service meant for testing, not for an app with many drivers.

| What | Key? | Free tier | Before many drivers use it |
|---|---|---|---|
| **HERE** (truck routing, live closures, address search) | On the Clearway server (or your own, in Settings) | A free allowance each month per service, then pay per use: truck routing 5,000 free then $2.75 per 1,000; address search 30,000 free; autosuggest and traffic 5,000 free (developers.here.com/plans, checked Dec 2026; it changes) | The one key that matters: real truck routing around height, weight and hazmat limits. Put it on the Clearway server and every driver gets it without a key. Without it the app falls back to car routing plus its own checks. |
| OpenRouteService (truck routing, backup) | Optional, in Settings | 2,000 routes a day, 40 a minute | Fine as a backup. |
| OSRM demo server (car routing when there's no key) | No | Demo only, no guarantees | Don't rely on it: get a HERE key, or run your own OSRM. |
| OpenStreetMap map tiles (tile.openstreetmap.org) | No | Light use only (their tile policy) | Heavy use isn't allowed. Use the offline map pack (`tools/build_map_pack.py`, hosted with the app) or a tile provider with a key (MapTiler, Stadia, Protomaps). |
| Overpass (bridge heights, weight limits, truck bans, grades, rest areas) | No | Shared public servers | Build the offline state data (`tools/build_osm_data.py`) so most checks never call Overpass; run your own Overpass for many users. |
| Photon / Nominatim (address search without HERE) | No | Light use only | With a HERE key, search uses HERE instead. |
| Open-Meteo, National Weather Service (weather along the route) | No | Free; Open-Meteo is free for non-commercial use | Open-Meteo has a paid plan for commercial apps. |
| **Clearway server** (this repo's `server/`: HERE key server + parking reports) | Holds the HERE key | You host it | GitHub Pages can't run it: see below. |

Keys are typed into the app's Settings and stay in that browser; they're never in the code or the repo.

## Clearway server (HERE truck routing for every driver + parking reports)

The app on GitHub Pages is static: it can't hold a secret. So the HERE key lives on a small server, and the app asks the server for routes; the server adds the key, asks HERE, and passes the answer back. Drivers get HERE truck routing without a key, and nobody can read yours: it is never in the app, the page, the share link or GitHub.

- `server/app.py` serves both `/api/here/*` (the key server, `server/here_proxy.py`) and `/api/parking/*`. Python standard library only, plus SQLite.
- Only the five HERE services Clearway uses are passed on, read-only, with limits so someone copying the address can't run up a bill: 60 requests a minute and 600 a day per address, 900 a day for the whole server, and **each HERE price line stops at 95% of its free monthly allowance**, so by default the HERE bill is $0. When a limit is reached the app plans with free routing and says so. Raise the caps with `HERE_MONTHLY_LIMITS=truck=20000` once you want to pay HERE for more. `/api/here/status` shows this month's usage.
- Address searches are cached for a day, so repeated searches cost one HERE request.
- If a driver types their own HERE key in Settings, the app uses that key instead and talks to HERE directly.

**Deploying on Fly.io** (about $2 a month, less while it sleeps): install `flyctl`, then from `server/` run the four commands at the top of `server/fly.toml`. The key goes in with `fly secrets set HERE_API_KEY=…` typed into your own terminal. Then set `DEFAULT_SERVER` in `js/config.js` to the server's address (e.g. `https://clearway-truck-gps-server.fly.dev`) and push, so every copy of the app uses it. Any host that runs Docker or Python works the same way (`server/Dockerfile`); it needs a disk that survives restarts, or parking reports and the usage counts reset.

Settings → Clearway server shows whether truck routing is coming from the server.

## Parking reports

Drivers check in at rest areas, truck parking and truck stops ("I'm parked here") and rate how busy it is from 1 (plenty of room) to 5 (packed). Everyone sees, for each place, how many Clearway drivers are parked there now and the recent busy rating (newer reports count more; reports older than 3 hours don't count). No accounts or names: each phone gets a random id. You have to be within about a mile of a place to check in; a check-in ends when you tap Leaving, when you drive more than 2 miles away, or after 14 hours.

- **Testing:** `python3 tools/serve.py` already includes it at `/api/parking` (kept in memory; add `--parking-db parking.db` to keep reports).
- **For real:** it runs on the Clearway server above. A different server can be typed in Settings → Clearway server.
- It's one Python file with no dependencies, SQLite for storage, and rate limits per phone and per address.

## Known limits (read these before trusting it on the road)

- **Map data is incomplete and can be wrong.** Posted signs always win. Treat every warning list as one input.
- **The public Overpass servers are unreliable.** In live tests on Dec 21–22, 2026, the main server took 53 s to 3 min per query or timed out. Three mirrors returned "200 OK" with an error page, or never answered. Clearway retries, rejects fake answers, says plainly when a check didn't finish, and never reports "nothing found" for a check that failed. Offline data is the real fix.
- **Free services' usage policies** (Nominatim, Photon, OSRM demo, Overpass, OSM tiles) allow development and light personal use. They don't allow a public app. For real users, self-host or move to a paid provider such as HERE.
- **Hours-of-service planning is a planning aid.** It uses the property-carrying rules and assumes a 30-minute break was taken at hour 8 when you enter more than 8 hours driven. It doesn't model the sleeper-berth split or the 34-hour restart's two-night rules. Your ELD is the record.
- **Drive time without a truck key** is OSRM's car time capped at your top speed. Grades and traffic make real truck times longer.
- **HERE routing** was built from HERE's documentation and tested against sample responses. It hasn't been run against HERE's live servers yet.

## Low-data map (vector tiles)

Drivers download nothing and nobody needs an account: the map streams small vector tiles as you drive and the phone
draws them, the way Google Maps works.

| Map | Data per hour of driving | Notes |
|---|---|---|
| **OpenFreeMap vector map (the default)** | **about 3–4 MB** (measured on a 114-mile Edison–Atlantic City route: 391 tiles, 17.5 KB each compressed, 3.4 MB/hour at 55 mph) | Free, no key, no account, no usage limits, commercial use allowed. Drawn with MapLibre (BSD license). Zooming and turning the map cost nothing extra. |
| Picture map (OpenStreetMap tiles) | about 10–16 MB (measured) | Used if the phone can't draw vector maps (no WebGL), if OpenFreeMap is unreachable, or if chosen in Settings. |
| Google Maps, for comparison | about 2–5 MB (published figures) | |

One-time cost: the map engine (about 1.5 MB) and the map's fonts load once and are kept on the phone.

OpenFreeMap's public service is run by one developer on donations and comes as-is. If it's ever down, Clearway falls
back to the picture map by itself. If Clearway grows, consider [sponsoring OpenFreeMap](https://github.com/sponsors/hyperknot)
or running your own copy of its tiles.

**Your own map source (optional)**, for whole-state downloads and the offline map: a `.pmtiles` file hosted anywhere that
serves byte ranges (Cloudflare R2: free up to 10 GB stored and 10 million reads a month, no download charges), or a tile
URL with `{z}/{x}/{y}` (the Protomaps API: free for non-commercial use, $14/month GitHub sponsorship for commercial use).
Put it in `js/config.js` (`DEFAULT_MAP_SOURCE`) or in Settings. When one is set, it's used instead of OpenFreeMap, and
Settings → Map and data use offers whole-state downloads. To build the file: install the pmtiles tool (`brew install pmtiles`),
then `pmtiles extract https://build.protomaps.com/<latest>.pmtiles us.pmtiles --bbox=-125,24,-66.5,49.5 --maxzoom=14 --dry-run`
shows the size first; drop `--dry-run` to build it, upload it, and allow GET and HEAD with the Range header from your
site's address (CORS). GitHub Pages can't host it (100 MB per file, 1 GB per site).

## Offline map pack

1. Download the `pmtiles` tool (one file) from https://github.com/protomaps/go-pmtiles/releases. On a Mac, pick the
   Darwin zip for your chip (arm64 for Apple Silicon), unzip it, and move `pmtiles` somewhere on your PATH.
2. From the project folder, cut out the states you drive from the free Protomaps OpenStreetMap build:
   ```
   python3 tools/build_map_pack.py NJ PA NY --dry-run   # shows the size first
   python3 tools/build_map_pack.py NJ PA NY             # writes data/map/clearway.pmtiles
   ```
   Use `--maxzoom 14` for many states (smaller, and that is the most detail the offline map uses anyway).
3. Run the app with `python3 tools/serve.py` (range requests) or host it anywhere that supports them
   (GitHub Pages, Netlify, S3 and most web servers do). If the pack lives elsewhere, set its URL in Settings.
4. Plan a trip, tap **Save for offline**, read the warning, tick the box, Download.

Map data © OpenStreetMap contributors (ODbL), tiles by Protomaps.

## Test on your phone

Phones only allow GPS on **https://** pages, so `http://your-computer:8000` shows the map but can't navigate.
Three ways, quickest first:

1. **Instant link (any network, even cellular).** Install cloudflared once (`brew install cloudflared`), then
   `python3 tools/serve.py --tunnel`. It prints an `https://….trycloudflare.com` link (and a QR code if you
   `pip3 install qrcode`). Open it on the phone. The link works while the command runs; anyone with it can open it.
2. **Permanent link: GitHub Pages (free).** Push the project to a GitHub repo, then Settings → Pages → Source:
   *GitHub Actions*. `.github/workflows/pages.yml` publishes it on every push to `https://<you>.github.io/<repo>/`.
3. **Same Wi-Fi, no GPS:** `python3 tools/serve.py --lan` prints a `http://192.168.…:8000` link: good for checking
   layout and the simulated drive, not real GPS.

On the phone: tap Share → *Add to Home Screen* (iPhone) or ⋮ → *Install app* (Android) so it opens full-screen,
works offline and keeps the screen on while navigating. Try **Simulate drive** first; it needs no movement.
Send yourself a planned trip with **Copy trip link**.

For CarPlay and Android Auto, build the native app: see `native/README.md`.

## Compared with Google Maps

What Clearway now does that a car GPS does: address search with suggestions, multi-stop trips, a few route
choices, toll prices and toll avoidance, traffic-aware ETAs and live closures (HERE), automatic rerouting when you
miss a turn, spoken directions, offline trips, sharing. Plus the truck part Google doesn't do: height, weight,
width and hazmat routing, bridge records, weigh stations, hours-of-service breaks with truck stops.

Done since: speed limits with a speeding warning, turn arrows, screen kept on while navigating, and the native
app (`native/`) with screen-off GPS, CarPlay and Android Auto.

Not there yet, roughly in order of value:
1. **Lane guidance** ("use the right 2 lanes") from HERE's turn-by-turn actions, on the phone and car screens.
2. **ETA that updates while driving** from live traffic, and traffic colors on the route.
3. **Diesel prices and live truck-parking availability** (both need a paid data feed).
4. A better voice than the browser's built-in one (the native app could use the phone's navigation voice).
6. Truck extras: weigh-station open/closed (needs a PrePass/Drivewyze-type feed), seasonal frost-law weight limits,
   state truck networks (STAA), hazmat tunnel categories, IFTA miles-by-state report.

## Changelog

### 0.20 — lane strip like Google Maps
- Under the directions, a strip shows **every lane**, left to right: the lanes to use in bold white, the others dimmed, with dashed lines between lanes. In a lane with two arrows (say "straight or exit right"), only the arrow you follow is bold.
- The strip stays on screen when a warning or road note takes over the card, so you still see which lane to be in.
- Lanes come from free routing's lane data, or for HERE routes from OpenStreetMap lane tags on the road before the turn; where the map has no lane data, no strip is shown.


### 0.19 — low data like Google Maps, with nothing to download
- **The map now uses about 3–4 MB an hour of driving instead of 10–16**, close to Google Maps: it streams small vector tiles from OpenFreeMap (free, no key, no account, commercial use allowed) and draws them on the phone with MapLibre. Measured on a real 114-mile route.
- Drivers don't download anything or set anything up. If a phone can't draw vector maps or OpenFreeMap can't be reached, Clearway goes back to the picture map by itself.
- Settings → Map and data use says which map is in use; the picture map can still be chosen there.
- Warning signs on the map and links in map pop-ups have more contrast.


### 0.18 — low-data map, whole-state downloads
- **Low-data map**: with a vector map source set up (see "Low-data map"), the map is drawn on the phone from small vector tiles online too, not only offline: an estimated 3–6 MB an hour instead of 10–16. Settings → Map and data use shows which map is in use and lets you pick the picture map instead.
- **Download whole states** to the phone (Settings → Map and data use), with the size shown first; states too big for a phone (Texas, California…) are refused with a reason. Saved states and the saved trip share tiles, and the map uses saved tiles first, online or off.
- **Steadier zoom while driving**: three zoom levels instead of four, and the zoom only changes once the new level has been wanted for 4 seconds (except zooming in right before a turn). On the picture map every zoom change reloads the whole view, so this cuts data use too.


### 0.17 — freehand map, closure fixes
- **Freehand map while driving**: drag and pinch the map without it snapping back, and it stays turned the way you're driving while you look around. Tap ◎ Recenter to go back to following the truck.
- **Fixed: closed roads that cross the route blocked the whole trip.** A closed road that passes under or over the route (found on a real trip: Raubsville Rd/Canal Rd under I-78 near Easton, PA), or the other side of a divided highway, no longer counts as "your route is closed". A closure now has to run along the route in your direction.
- **Fixed: updates could install stale files.** For about 10 minutes after a new version went up, the offline copy could save the previous version's files from the browser's cache. Updates now always fetch fresh files.
- **Closures at your stop**: if a road is closed right at one of your stops (found on a real trip: a parade closure at Philadelphia City Hall), Clearway now shows the route with a warning, "Closed near your stop: you may have to stop short", instead of no route at all.


### 0.16 — the map turns with you
- **Heading up** while driving: the map turns so the road ahead always points up, like the big navigation apps. Labels and warning signs stay upright; the turn card, speed and buttons don't move.
- **Compass button** while driving: tap it to switch between heading up and north up (remembered). Settings → "Map while driving" has the same choice.
- Touching or dragging the map turns it back to north up so you can look around normally; ◎ Recenter goes back to following and turning.
- Built into Clearway itself (no outside rotation library), so it adds no new license terms. It works the same with the offline map pack.
- The turned map loads a few more map tiles (it covers the screen's diagonal), so it uses a little more data than north up.


### 0.15 — better driving: follow mode, lanes, lights, traffic, smarter reroutes
- **Big Start button**: "▶ Start navigation" under the trip summary, and a ▶ Start button on the map as soon as a route is planned.
- **Map follows the truck**: the truck is an arrow pointing the way you're going, placed so more of the road ahead is on screen. The map zooms in on city streets and before turns and zooms out on the highway. Move the map yourself and it stops following; tap ◎ Recenter to go back.
- **Wrong turns**: when the truck heads away from the route, Clearway reroutes after 2 GPS fixes instead of 3. The new route starts the way the truck is facing, so it keeps going instead of turning around. Truck routing (HERE) now avoids U-turns and tight turns; Clearway only says "Turn around when it's safe and legal" when there's no way ahead. If a reroute fails, it tries again in 10 seconds instead of 30.
- **Which lane**: lane arrows on the turn card, with the lanes to use lit up, and spoken with the turn ("Use the right 2 lanes"). From free routing's lane data, or for HERE routes from OpenStreetMap lane tags on the road before the turn. Shown only where the map has lane data.
- **"Then" preview**: when two turns come close together, the card shows the second one too.
- **Traffic lights and stop signs** from OpenStreetMap: on the map when zoomed in, on the turn card as they come up ("🚦 Traffic light in 400 ft"), and stop signs are spoken. Where the map has none recorded, none are shown, so don't rely on it.
- **Live traffic** (with HERE truck routing, from your key or the Clearway server): the summary says how much traffic adds ("Traffic adds about 12 min"), slow stretches are orange and jams red on the route, and the drive screen warns "Slow traffic ahead in 2 miles". Free routing has no live traffic, and the summary says so.
- Distances under 0.1 mi are shown in feet.


### 0.14 — truck routing for every driver, no key needed
- New **Clearway server**: holds the HERE key so every driver gets HERE truck routing without one. The key never reaches the app, the website, share links or GitHub.
- Stays inside HERE's free monthly allowance by default (each service stops at 95% of its free tier, counts saved across restarts), so the HERE bill is $0 unless you raise the caps. When a cap is reached, the app plans with free routing and tells the driver why.
- Settings: "Parking reports" is now "Clearway server", and shows where truck routing is coming from. Your own HERE key is optional and takes priority.
- Ready to deploy on Fly.io (`server/fly.toml`) or any Docker host.

### 0.13 — new name: Clearway Truck GPS
- The app is now **Clearway Truck GPS**: browser tab, header, installed-app name, trip summaries, GPX files, CarPlay and Android Auto screens, and location permission prompts. On phones the header shows "Clearway" with "TRUCK GPS" underneath so it fits.
- The label under the home-screen icon stays "Clearway" (a long name gets cut off there); the full name is used everywhere else, including the App Store and Google Play listings.
- Unchanged on purpose: the app's bundle id (`app.clearway.nav`), code and class names, and saved settings, so nothing breaks for anyone already using it.

### 0.12 — parking reports, bug fixes
- **Parking reports from other drivers.** "I'm parked here" on every rest area, truck parking lot and truck stop in Find along the route, with a 1–5 busy rating (5 = packed). Each place shows how many drivers are checked in now and the recent average, colored green to red. Update your rating while parked; Leaving (or driving off) checks you out. Server in `server/parking.py`; see "Parking reports server".
- **Fixed: turn directions weren't spoken while a warning was on screen** (within 2 miles of a low bridge, a grade or a crossing), so an exit right next to a warning could go unannounced. Turns are now always spoken; a warning can cut off a turn prompt, and a turn prompt waits for a warning to finish instead of cutting it off.
- **Fixed:** the fuel plan showed no fill-ups at all if a fuel setting was missing.
- **Added a README section on API keys and services**: which free services are fine for testing only, and what to switch to before many drivers use it.

### 0.11 — battery
- **Battery saver while driving.** Hides the map and shows big directions on a black screen (black pixels use no power on OLED phones), and downloads no map pieces. GPS, voice, turn prompts and every warning keep working. It turns on by itself when the battery drops to 20% and isn't charging (where the browser reports battery level, e.g. Android Chrome), can be set to Always or Off in Settings → Battery, and the 🔋 button on the drive bar switches it any time.
- **Less work per GPS update.** The warning list is built once per change instead of every second, the drive banner only repaints when its text changes, the position marker moves instead of being redrawn, and the map only pans when the truck has moved at least 3 pixels on screen.
- **Native app:** background GPS reports every 10 meters instead of every movement.

### 0.10 — what truck drivers ask for
Picked from driver reviews of Trucker Path, Hammer, TruckMap and Garmin dēzl, and from trucker forums:
- **Spoken turn directions, on time.** Late or missing turn prompts are one of the most common complaints. On highways Clearway now speaks each turn at 2 miles, ½ mile and at the turn; on slower roads at ¼ mile and at the turn. It can be switched off in Settings → Voice and alerts.
- **Exit numbers and sign text.** "Take exit 9 on the right toward Trenton, New Brunswick", with a green EXIT sign on the drive banner (free router; HERE's instructions already include them).
- **Steep grade, sharp curve and railroad crossing alerts**, like Garmin's driver alerts. Grades come from OpenStreetMap incline tags and are called uphill or downhill in the direction you drive ("Steep grade in one mile. 7 percent downhill. Gear down before the top."). Curves come from the shape of the road where there's no turn instruction. Railroad crossings carry a hazmat stop reminder for hazmat loads. They're listed under the warnings, marked on the map and spoken as you get close. They never block a route.
- **Weather along the route at the hour you get there**: wind gusts (with a warning for light or empty trailers from 40 mph), snow, freezing rain, rain near freezing, heavy rain, thunderstorms and fog, from Open-Meteo, plus National Weather Service alerts in effect where you'll be. Free, no key.
- **Fuel plan.** Set tank size, miles per gallon, fuel on board, the reserve you keep and the diesel price. Clearway shows how much fuel the trip burns, what it costs, and where you'll need to fill up; "Find diesel before here" searches the 150 miles before each fill-up.
- **Notes and truck entrances for your saved places.** Save gate codes, dock hours and check-in steps with a place, and tap the map to set where trucks go in. Trips there end at the truck entrance, the notes show with the route, and they appear on the drive banner in the last 2 miles.

### 0.9
- **Day and night looks.** Settings → Appearance: **Auto** (dark from sunset to sunrise where you are, worked out from the sun's position, and it switches by itself mid-drive), **Day** (always light) or **Always dark**. The map darkens too in the dark look. The choice is saved and applied before the page draws, so there's no white flash at night.
- **Cleaner layout.** Quieter header and cards, compact pill buttons for trip actions, a two-column action grid, tidy tool buttons instead of underlined links, grouped settings (Appearance, Routing, Saved places, Offline), and themed map controls and popups. Road-sign markers keep their real-world colors in both looks.
- Tests: both looks pass the WCAG 2.1 AA accessibility scan; sunrise/sunset is checked against almanac times (including polar night and midnight sun).

### 0.8
- **A route the truck can't use is never shown.** Clearway used to draw a blocked route in red when it found nothing better, and let you drive it after a second press. Now, if every way it finds passes a spot the truck can't fit under, is over the weight limit for, or isn't allowed on, no route is drawn or offered: the map marks the blocking spots and says what to try (a HERE key, other stops).
- **The free router now goes around blocked spots too.** It can't be told to avoid a place, so Clearway routes it through a point beside each blocked spot (1.5, 4 or 10 km off, on either side), on real roads, as one route with no extra stop. A detour that just goes out and back, or doubles the trip, is rejected.
- **"Local deliveries only" roads count as off limits** unless one of your stops is on that road (within about a mile).
- Tests: 76 unit tests; new end-to-end scenarios for a free-router detour and for the no-legal-route screen.

### 0.7
- **Phone driving view**: on phones the map fills the screen while driving, with the turn card on top, arrival
  time, miles and time left at the bottom, a big Stop button, and Find. Bigger zoom buttons and tap targets.
- **Find along the route**: diesel, truck parking, rest areas and food near the road ahead, in the order you'll
  reach them, with distance off the route; **Add stop** replans (from the truck's position while driving).
- **Saved places**: tap ☆ next to an address (depot, home, regular customers); saved places come first in
  suggestions, and Settings lists them.
- **🎤 Say destination** where the browser supports speech recognition.
- Typed addresses keep their coordinates, so replanning doesn't look them up again; the last instruction says
  "Arrive at your destination".
- **Phone simulations**: `tests/e2e/phone.py` drives the whole app by touch on iPhone 15, iPhone SE, Pixel 7,
  Galaxy S8 and iPhone landscape profiles, checking for sideways overflow, small tap targets and covered controls.

### 0.6
- **CarPlay and Android Auto** through a native app (`native/`, Capacitor 9): next turn with arrow and distance,
  the one after, arrival estimate, the route on the car map, warnings as car alerts, speed limit and speed, Stop.
  `js/carbridge.js` feeds the car screen once a second. Screen-off GPS with background location.
- **Speed limits**: HERE's legal maximum for your vehicle along the route (`spans=maxSpeed`), shown with your
  speed; red and spoken when you're more than 5 mph over for 5 seconds (at most every 2 minutes).
- **Turn arrows** in the drive banner, from one maneuver vocabulary for HERE, OpenRouteService and the free router.
- **Screen stays on** while navigating (Wake Lock).
- **Test on your phone**: `tools/serve.py --tunnel` (instant https link) and `--lan`; GitHub Pages workflow.
- Leaflet is bundled (no CDN), so the installed app opens with no connection at all.
- Fixed: some hidden panels (the speed box) could stay visible; the offline cache list is now checked by a test.


### 0.5
- **Automatic rerouting.** If the route passes a spot the truck can't (too low, too heavy, trucks banned),
  Clearway asks the router again avoiding those spots, checks the new route, and repeats (up to 4 tries, 20 spots)
  until it's clear. With a HERE or OpenRouteService key it uses avoid areas; with no key it picks among the free
  router's alternative routes (A→B trips only). The status line says how much longer the detour is, the blocked
  route is drawn dashed and the avoided spots crossed out. If no clear route exists, it says so in red: don't
  drive it as-is. Turn it off in Settings. Logic in `js/reroute.js`, tests in `tests/reroute.test.js`.
- **Rerouting while driving.** In GPS drive mode, if the truck leaves the route (3 GPS fixes in a row more than
  60 m off, ignoring vague fixes), Clearway announces "Off route", plans a new truck-safe route from the truck's
  position to the stops not yet reached (with the same automatic rerouting around low bridges and bans), and
  carries on with directions. It waits 30 s between reroutes, warns out loud if the new route still has a spot the
  truck can't pass, and keeps trying if the network drops. A lost GPS signal no longer shows as an error.
  Turn it off in Settings.
- **Live road closures (HERE key).** Every planned route is checked against HERE Traffic incidents for the first
  150 miles; a closed road on it is treated like a low bridge and routed around. Clearway also compares with the
  route HERE would take if every road were open, so it knows which closures you're detouring around even when HERE
  avoided them silently. While driving it rechecks every 3 minutes: a new closure ahead gets a spoken warning and a
  detour; when a closure you're detouring around is lifted and going back saves at least 3 minutes, it offers
  "Road reopened — take faster route / stay on detour" (the offer expires after 2 minutes; declined detours aren't
  offered again). Logic in `js/closures.js`. Turn it off in Settings.
- **Save for offline.** "Save for offline" under the route stores the trip (route, directions, warnings,
  weigh stations, break plan and truck stops) and a strip of map along it on the phone, for driving without
  service. Before downloading, a warning says plainly that offline Clearway **only follows the planned route**:
  no alternative routes, no rerouting after a missed turn or around a closure, no live closures or address search.
  GPS works without service, so directions and warnings keep working. If you go off route with no service, it tells
  you to head back to the planned route instead of trying to reroute. Opening the app with no service goes
  straight to the saved trip. One trip is saved at a time.
- **Offline map pack.** OpenStreetMap's tile server forbids prefetching and offline use, so the offline map comes
  from a map pack you host next to the app (see "Offline map pack" below). Only the strip along the route is copied
  to the phone, roughly 30–100 MB for a cross-country trip. Without a pack, only the trip is saved.
- `python3 tools/serve.py` replaces `python3 -m http.server`: map packs need HTTP range requests.
- **Tolls.** Trip card: *Allow tolls (fastest)* or *Avoid tolls (else cheapest)*. With a HERE key every route
  carries its toll price in USD (cheapest way to pay, e.g. E-ZPass vs cash, for the axle count in the truck profile).
  Avoid tolls asks HERE for a toll-free route; when there isn't one (HERE says so with `violatedAvoidTollRoad`, or
  finds nothing), Clearway picks the **cheapest toll route** among HERE's options and says what the fastest would
  cost. OpenRouteService can avoid tolls but not price them; the free router can do neither (its server refuses
  `exclude=toll`), which the status line says.
- **Route choices, like a car GPS.** Up to 3 real options (HERE alternatives or the free router's), each checked for
  height/weight/bans/closures, listed with time, miles, tolls and warnings and drawn gray on the map. Tap a card or
  a gray line to switch. Tags: Fastest, No tolls, Cheapest tolls, Shortest.
- **Roads the truck can't use are always avoided.** The on/off setting is gone. A route with a spot the truck can't
  pass is never preferred over one without; HERE's own critical restriction notices count as such spots (HERE may
  return a route that breaks a truck restriction when it can't avoid it, so Clearway reroutes around it). A banned
  road is avoided along its whole length, not just where it meets the route, with up to 6 retries. With the free
  router on a trip with stops, each leg's alternatives are tried separately. If no clear route exists, the route is
  shown in red and driving it needs a second, deliberate press.
- **Detours stay on real roads.** Every route and detour comes from the road router (HERE, OpenRouteService or
  OSRM), which only travels along mapped roads; Clearway never draws its own line around a problem. On top of that,
  a route is rejected if it uses a ferry or car train (HERE and OpenRouteService are told to avoid them) or has a
  straight jump of more than 15 km with no road under it. In live checks real road geometry never jumped more
  than ~5.5 km, even on straight Nevada interstate. A rejected alternative is skipped; a rejected detour is not taken.


**0.4 (Dec 22, 2026)**
- Split the app into tested modules and added 25 unit tests, data builder tests and an end-to-end browser test.
- Added offline OSM data (`tools/build_osm_data.py`). Routes are checked locally first, and live Overpass covers only the stretches outside your states.
- Address suggestions while typing (Photon or HERE), recent places, multi-stop trips, reverse, start from my location.
- Hours-of-service plan with arrival time and truck stops for each required break or rest, plus a next-break countdown in drive mode.
- GPX export, copyable trip summary, offline app shell and install support.
- Fixes: round-trip routes and closed state outlines no longer collapse when simplified. A failed live map check is reported as "didn't finish" instead of "no restrictions found". Truck-stop search failures are reported separately from "none found". Directions show route numbers (I-40, NJ-27).

**0.3:** HERE truck routing, weight limits and truck bans, NBI posted and closed bridges.
**0.2:** federal bridge clearances and widths.
**0.1:** first version.

## Roadmap

1. Run HERE live with a key and compare its notices with the offline OSM warnings on a few known low bridges.
2. Weigh stations (OSM `amenity=weighbridge` plus crowd status) and live 511 / WZDx work zones on the route.
3. State low-clearance lists (TxDMV, Caltrans, MDOT SHA…) as another offline source, to fill the rail-bridge gap.
4. Conflate NBI points onto the OSM road underneath, so federal records become confirmed on-route warnings.
5. Truck parking availability, fuel prices and IFTA mileage by state.
6. Wrap it with Capacitor for CarPlay / Android Auto.

Map data © OpenStreetMap contributors (ODbL). Bridge data: FHWA National Bridge Inventory, FRA. Not affiliated with any of them.
