# PILSEN TACTICAL DISPATCH

**▶ Live demo: https://jakubvavradev.github.io/pilsen-dispatch/** (single-file build; POI/address search needs the proxy, see below) · ⬇ [Download the single HTML file](https://github.com/jakubvavradev/pilsen-dispatch/releases/latest)

A 3D cyber-style dispatch center for the city of Pilsen (Czech Republic) running on **real, live public data**: vehicle positions of the city transit operator PMDP, the official stop database with live departure boards, Pilsen Bike shared e-bikes with battery range, live city webcams and place search.

```
MapLibre GL (3D buildings, vector tiles)
      + deck.gl (vehicles, trails, predictions, heatmap)
      + custom engine (smooth vehicle motion snapped to real routes)
```

No API keys, no backend, no build-time secrets: every data source is public and sends `Access-Control-Allow-Origin: *`.

---

## Quick start

```bash
npm install
npm run dev          # http://localhost:5173
```

Production build:

```bash
npm run build
npm run preview      # http://localhost:4173
npm test             # models, fleet table, tile cutting
```

Add `?kiosk=1` for a wall screen: it skips the intro screen.

---

## Data sources (all real and public)

| Source | Endpoint | What it gives |
|---|---|---|
| **PMDP live traffic** | `jizdnirady.pmdp.cz/signalr`, hub `provozHub` | positions of ~110–130 vehicles, heading, delay, line, last and next stop, low-floor, A/C |
| **PMDP stops** | `GET /zastavky/zastavky` | 325 stops: name, pole coordinates, accessibility, all lines and directions |
| **Departure board** | `POST /odjezdy/vyhledat` | live departures with **delay** and the full trip with all stop times |
| **Line geometry** | `POST /provoz/linkovevedeni` | official track geometry per section |
| **Trip path** | `POST /provoz/trasaspoje` | exact path of one vehicle's trip (used to snap motion to the route) |
| **Pilsen Bike** | `pmdpbike.admin.freebike.com/api/gbfs/v30` | **GBFS 3.0**: 151 stations, ~290 e-bikes, each with `current_range_meters` |
| **Bike zones** | `/gbfs/v30/geofencing_zones` | no-go zones and the service area |
| **Stop notices** | `POST /odjezdy/infotextyzastavky` | closures and temporary changes per stop |
| **Webcams** | `cdn.streaming.cesnet.cz` / `wowza2.plzen.eu` | 12 **live HLS streams** from the city camera system |
| **POI, search, basemap** | Overpass, Nominatim, OpenFreeMap | shops, offices, hospitals, addresses; vector tiles |

### Two things that had to be worked around

1. **CORS preflight.** The browser won't send JSON POSTs: the server answers `OPTIONS` with a redirect, which is forbidden on a preflight. Requests are sent as `application/x-www-form-urlencoded` with dot notation (`Stop.StopId=46`). That is a "simple request" with no preflight, and ASP.NET binds nested objects by itself.
2. **SignalR 2.x.** PMDP runs the old ASP.NET SignalR with no ESM client, so `PmdpService` contains a ~120-line long-polling client (`negotiate → connect → start → register → poll`) with a watchdog and auto-reconnect.

### What is not published

- **Vehicle occupancy**: PMDP doesn't publish it, so nothing is made up.
- **Vehicle speed**: not in the feed; computed from position changes and labelled as such.
- **Delay** comes in whole minutes.
- **Trains** (ČD, RegioJet, Arriva) have no public feed and are not shown.

---

## Features

- **3D city** with extruded buildings and **procedural 3D vehicles** per mode: tram with pantograph, trolleybus with two poles, bus with roof A/C. True to scale from zoom 15.4.
- **Real tram types**: the fleet number from the live feed picks the model (Škoda 40T, EVO2, KT8D5-RN2P, Vario LF2/2 IN, Vario LFR.S / LF plus, T3R.PLF). Coupled cars run as pairs and articulated trams bend along the track.
- **Landmarks**: own models of the cathedral, Great Synagogue, town hall, J. K. Tyl Theatre, main station, Pilsner Urquell gate and Doosan Arena, simplified from OpenStreetMap footprints.
- **Target tracking**: click a vehicle for speed, heading, delay in seconds, upcoming stops with delay-shifted times, fleet number. `F` = third-person follow cam.
- **Stops with live boards** refreshing every 30 s, plus a **full-screen departure board** (`B`).
- **Place search** (`/` or `S`, or the ⌕ SEARCH button): stops, bike stations and loaded POIs are matched instantly offline, addresses come from Nominatim. Picking a result flies there and opens the detail or drops a pin.
- **Pilsen Bike**: battery range of every bike, free-floating bikes, no-go zones and the service-area boundary, and an estimate of bikes currently being ridden.
- **Multi-lock**: follow up to 4 vehicles at once (`M`).
- **Alarms** (`A`): "warn me 5 min before line 4 leaves", "when line 2 is 2 min away", "when the delay exceeds 5 min", "when a bike with 50+ km range appears". Time windows, weekdays, one-shot or repeating, toast + sound + system notification.
- **Webcams**: 12 live streams, up to 4 draggable windows.
- **My location** (`G`), works on https or localhost only.

### Keyboard shortcuts

| | |
|---|---|
| `1`–`3` | trams / trolleybuses / buses |
| `4` / `5` | Pilsen Bike / cameras |
| `H` / `T` | heatmap / light trails |
| `/` or `S` | place search · `F` follow target · `Esc` clear selection |
| `A` / `B` / `M` | alarms · stop board · multi-lock |
| `G` | track my location |
| `O` orbit · `L` / `R` hide panels | |

---

## Smooth motion

PMDP sends positions every 10–30 s. `VehicleInterpolator` keeps 60 FPS between them:

1. **Speed estimate** from the last two reports.
2. **Dead reckoning** along the reported heading, capped at 25 s.
3. **Snap to route**: the trip path is fetched for **every** vehicle, so vehicles move along the real track and never cut corners (median offset of reports from the path: 5 m).
4. **Forward only**: the rendered position never moves back. A vehicle that is ahead slows down and waits, one that is behind speeds up with an acceleration cap.

---

## Structure

```
src/
├── main.js                    # boot, wiring, render loop
├── config.js                  # config + .env overrides
├── core/                      # EventBus, State, utils
├── api/
│   ├── PmdpService.js         # SignalR provozHub, stops, departures, geometry
│   ├── PilsenBikeService.js   # GBFS 3.0: stations, battery, range
│   ├── WebcamService.js       # camera catalogue + HLS
│   ├── OverpassService.js     # POI from OSM
│   └── GeocodeService.js      # place search (local + Nominatim)
├── engine/
│   ├── NetworkModel.js        # network built from PMDP data
│   ├── VehicleInterpolator.js # smooth 60 FPS motion
│   ├── VehicleModels.js       # procedural 3D vehicle models
│   ├── TramModels.js         # real tram types, one mesh per body section
│   ├── Landmarks.js          # own models of well-known buildings
│   ├── BuildingCutter.js     # cuts the replaced buildings out of the map tiles
│   ├── MeshBuilder.js        # flat-shaded mesh helper
│   └── Map3DController.js     # MapLibre style + deck.gl layers
├── ui/
│   ├── HUDManager.js          # bars, layers, feeds, FX, shortcuts
│   ├── SearchUI.js            # place search panel
│   ├── TargetTracker.js       # target detail + departures + bike battery
│   ├── WebcamViewer.js        # camera PIP windows
│   ├── DepartureBoard.js      # full-screen stop board
│   ├── AlarmPanel.js          # alarm management
│   └── AudioFX.js             # WebAudio effects
└── styles/hud.css
```

No external assets: icons, 3D vehicle models and sounds are generated at runtime.

---

## Single-file build (no server)

```bash
npm run build:single
```

Produces **`dist-single/pilsen-dispatch.html`** (~2.3 MB) with all JS and CSS inlined. Copy it anywhere and double-click it. In this mode POI and address search are unavailable (Overpass and Nominatim need the proxy below); stop, bike and POI search still work.

---

## Docker

```bash
git clone https://github.com/jakubvavradev/pilsen-dispatch && cd pilsen-dispatch
docker compose up -d --build     # http://localhost:8088
```

Two-stage image: Node builds the static files, nginx serves them and proxies Overpass and Nominatim (they don't send CORS headers). ~60 MB image, ~32 MB RAM idle, health check at `/healthz`.

Without Docker, serve `dist/` from any static host and add the proxy from `deploy/nginx.conf`:

```nginx
location ~ ^/proxy/overpass/(.*)$  { proxy_pass https://overpass-api.de/$1$is_args$args; }
location ~ ^/proxy/nominatim/(.*)$ { proxy_pass https://nominatim.openstreetmap.org/$1$is_args$args; }
```

System notifications and geolocation need https (or localhost).

---

## Debug console

```js
PILSEN.state.vehicles                       // live vehicles
PILSEN.pmdp.departures(PILSEN.network.stopByName('U Práce'))
PILSEN.bikes.fleetSummary()                 // bike fleet status
```

---

## Known limits

- Camera coordinates are placed by station name (the operator doesn't publish them), accurate to tens of metres.
- Needs WebGL2. Software rendering runs at ~3 FPS; MSAA is disabled there because a multisampled context renders black.

---

## Build your own with Claude Code or Codex

Want this for your city? Paste the prompt below into [Claude Code](https://claude.com/claude-code) or [Codex](https://openai.com/codex) in an empty folder and replace the city. The agent does the research, so expect it to spend the first part probing endpoints.

```text
Build a single-page web app: a 3D "tactical dispatch" view of public transport in <CITY>, using only real, live, public data. No API keys, no backend of my own.

Stack: Vite + vanilla JS (ES modules), MapLibre GL with OpenFreeMap vector tiles and 3D extruded buildings, deck.gl for vehicles, trails and heatmap. Dark neon HUD look (scanlines, corner brackets, monospace).

Step 1 – data research (do this first, report before coding):
- Find the city transit operator's live vehicle positions (GTFS-Realtime, SIRI, a SignalR/websocket hub behind their web map, or a JSON endpoint). Open their public live map in the browser and inspect network requests.
- Find stops, departures with delays, and route/trip geometry.
- Find shared bikes/scooters via GBFS (check https://github.com/MobilityData/gbfs/blob/master/systems.csv).
- Find public webcams (HLS streams) if any.
- For each source: test it from the browser, note CORS. If a POST with JSON triggers a preflight that fails, try application/x-www-form-urlencoded. Anything without CORS goes through an nginx proxy in Docker.
- Never invent data. If something isn't published (occupancy, speed), say so in the UI.

Step 2 – app:
- Boot screen with a log of loaded feeds, then the 3D map centred on the city.
- Vehicles as simple procedural 3D models per mode, interpolated at 60 FPS between reports: dead reckoning, snapped to the trip path, never moving backwards.
- Click a vehicle: telemetry panel (line, delay, next stops). Click a stop: live departure board. Bike stations: bikes and battery range.
- Place search: one input matching stops, bike stations and POIs locally, plus Nominatim for addresses, limited to the city bbox. Selecting a result flies the camera there.
- Layer toggles and keyboard shortcuts, feed status panel, toasts.

Step 3 – ship:
- README with every data source and endpoint, Dockerfile + docker-compose (nginx serving dist/ and proxying Overpass/Nominatim), and a single-file build option.
- Verify in a real browser that every feed loads with no CORS errors and report the counts (vehicles, stops, bikes, cameras).
```

---

## Credits and license

Code: MIT, see [LICENSE](LICENSE).
Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL), tiles by [OpenFreeMap](https://openfreemap.org). Transit data © PMDP, bike data © Pilsen Bike / Freebike, camera streams © City of Pilsen. This is an unofficial project, not affiliated with PMDP or the City of Pilsen.

Made by **@jakubvavradev** with Claude Code 🤖
