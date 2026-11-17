/**
 * PILSEN TACTICAL DISPATCH — entry point
 * ======================================
 * Builds the dispatch center on top of real data:
 *   PMDP        stops, departures, line geometry, live vehicle positions
 *   Pilsen Bike GBFS 3.0 with battery state and range of every e-bike
 *   plzen.eu    live HLS streams of city webcams
 *   OSM         POIs and base map
 */

import CONFIG from './config.js';
import bus from './core/EventBus.js';
import state from './core/State.js';

import NetworkModel from './engine/NetworkModel.js';
import Map3DController from './engine/Map3DController.js';
import VehicleInterpolator from './engine/VehicleInterpolator.js';

import PmdpService from './api/PmdpService.js';
import PilsenBikeService from './api/PilsenBikeService.js';
import WebcamService from './api/WebcamService.js';
import OverpassService from './api/OverpassService.js';
import GeocodeService from './api/GeocodeService.js';
import GeolocationService from './api/GeolocationService.js';

import AlarmEngine from './engine/AlarmEngine.js';
import HUDManager from './ui/HUDManager.js';
import AlarmPanel from './ui/AlarmPanel.js';
import DepartureBoard from './ui/DepartureBoard.js';
import TargetTracker from './ui/TargetTracker.js';
import SearchUI from './ui/SearchUI.js';
import WebcamViewer from './ui/WebcamViewer.js';
import audio from './ui/AudioFX.js';

import { escapeHtml } from './core/utils.js';

/* ============================ boot sequence =========================== */

const bootLog = document.getElementById('boot-log');
const bootBar = document.getElementById('boot-bar-fill');
const bootEnter = document.getElementById('boot-enter');
const bootRoot = document.getElementById('boot');
let bootProgress = 0;

function log(text, level = '') {
  if (!bootLog) return;
  const line = document.createElement('div');
  line.className = level;
  const stamp = new Date().toLocaleTimeString('en-GB', { hour12: false });
  line.innerHTML = `<span style="opacity:.45">[${stamp}]</span> ${escapeHtml(text)}`;
  bootLog.appendChild(line);
  while (bootLog.children.length > 12) bootLog.firstChild.remove();
}

function progress(pct) {
  bootProgress = Math.max(bootProgress, pct);
  if (bootBar) bootBar.style.width = `${bootProgress}%`;
}

bus.on('boot:log', ({ text, level }) => log(text, level));

/* =============================== start =============================== */

async function boot() {
  log('INITIALIZING CORE…', 'ok');
  if (CONFIG.fileMode) {
    log('FILE MODE — POIS AND ADDRESS AUTOCOMPLETE UNAVAILABLE', 'warn');
  }
  progress(4);

  /* --- 1. network of stops and lines from the official PMDP database --- */
  log('LOADING PMDP STOP DATABASE…');
  const pmdp = new PmdpService();
  const network = new NetworkModel();
  try {
    await pmdp.loadStops();
    network.setFromPmdp(pmdp);
  } catch (err) {
    log(`PMDP STOPS FAILED: ${err.message}`, 'err');
    bus.emit('feed:status', { id: 'stops', state: 'err', detail: err.message });
  }
  state.network = network;
  progress(26);

  /* --- 2. 3D scene --- */
  log('STARTING 3D SCENE (MapLibre + deck.gl)…');
  const map = new Map3DController(document.getElementById('map'));
  await map.init();
  map.setNetwork(network);
  progress(48);

  /* --- 3. modules --- */
  const bikes = new PilsenBikeService();
  const webcams = new WebcamService();
  const overpass = new OverpassService();
  const geocoder = new GeocodeService(() => ({
    network: state.network,
    bikes: [...state.bikeStations.values()],
    pois: state.pois,
  }));
  const interpolator = new VehicleInterpolator();
  const geo = new GeolocationService();
  progress(58);

  /* --- 4. HUD --- */
  log('ASSEMBLING TACTICAL INTERFACE…');
  const hud = new HUDManager({ map });
  hud.mount();
  const tracker = new TargetTracker({ map, webcams, pmdp });
  new SearchUI({ geocoder, map });
  const cctv = new WebcamViewer({ webcams, map });
  const alarmEngine = new AlarmEngine({ pmdp, bikes });
  const alarmPanel = new AlarmPanel({ engine: alarmEngine, map });
  const board = new DepartureBoard({ pmdp });
  progress(70);

  /* --- 5. wiring (before the feeds start running) --- */
  wireEvents({ map, pmdp, bikes, webcams, overpass, interpolator, hud, tracker, cctv, network, alarmEngine, alarmPanel, board, geo });
  alarmEngine.start();

  /* --- 6. live sources --- */
  log('CONNECTING LIVE SOURCES…');
  await Promise.all([
    pmdp.startLiveTraffic().catch((err) => {
      log(`PMDP LIVE TRAFFIC FAILED: ${err.message}`, 'err');
      bus.emit('feed:status', { id: 'transit', state: 'err', detail: err.message });
    }),
    bikes.start(),
    webcams.start(),
  ]);
  progress(88);

  /* --- 7. line geometry in the background --- */
  if (CONFIG.api.pmdp.preloadLineGeometry && pmdp.lines.size) {
    loadGeometry(pmdp, network, map);
  }

  /* --- 8. loop --- */
  startLoop({ map, interpolator, hud, tracker });

  progress(100);
  log('SYSTEM READY — DISPATCH ONLINE', 'ok');
  if (bootEnter) bootEnter.hidden = false;

  if (new URLSearchParams(location.search).has('kiosk')) {
    setTimeout(() => bootEnter?.click(), 400);
  }

  window.PILSEN = { state, map, pmdp, bikes, webcams, overpass, interpolator, network, bus, alarms: alarmEngine, geo };
}

/** Official line routing is fetched gradually so the scene opens right away. */
async function loadGeometry(pmdp, network, map) {
  const numbers = [...pmdp.lines.keys()];
  let done = 0;
  for (const n of numbers) {
    try {
      const route = await pmdp.lineRoute(n);
      if (route) {
        network.setLineGeometry(route);
        done++;
        if (done % 6 === 0 || done === numbers.length) map.setNetwork(network);
      }
    } catch {
      /* one line more or less won't bring the scene down */
    }
  }
  map.setNetwork(network);
  bus.emit('feed:status', { id: 'routes', state: 'ok', count: done, detail: 'PMDP line routing' });
  bus.emit('ui:toast', { text: `LOADED ROUTING OF ${done} PMDP LINES`, level: 'ok' });
}

/* ============================= wiring ============================= */

function wireEvents(ctx) {
  const { map, pmdp, bikes, overpass, interpolator, hud } = ctx;

  /* --- vehicles --- */
  bus.on('vehicles:update', ({ vehicles, ts }) => {
    state.vehicles = new Map(vehicles.map((v) => [v.id, v]));
    interpolator.ingest(vehicles, ts);
    // trip paths for all vehicles — so they follow the track, not cut through buildings
    pmdp.prefetchPaths(vehicles, (vehicleId, path) => {
      const v = state.vehicles.get(vehicleId);
      interpolator.setPath(vehicleId, v?.connectionId ?? path.connectionId, path.geometry);
    });
  });

  /* --- bikes --- */
  bus.on('bikes:update', ({ stations, freeBikes, zones, fleet }) => {
    if (fleet) state.bikeFleet = fleet;
    state.bikeStations = new Map(stations.map((s) => [s.id, s]));
    state.freeBikes = freeBikes ?? [];
    if (zones) state.bikeZones = zones;
    map.setBikes(stations);
    map.setFreeBikes(state.freeBikes);
    map.setZones(state.bikeZones);
  });

  /* --- own position --- */
  bus.on('geo:update', ({ position }) => {
    state.myPosition = position;
    map.setMyPosition(position);
  });
  bus.on('geo:state', ({ tracking }) => {
    state.geoTracking = tracking;
    if (!tracking) map.setMyPosition(null);
  });
  bus.on('geo:toggle', () => ctx.geo.toggle());
  bus.on('geo:center', () => {
    if (state.myPosition) map.flyToPoint(state.myPosition.lon, state.myPosition.lat, 16.8);
  });

  /* --- cameras --- */
  bus.on('webcams:update', ({ cameras }) => {
    state.cameras = cameras;
    map.setCams(cameras);
  });

  /* --- POIs --- */
  bus.on('poi:update', ({ pois }) => {
    state.pois = pois;
    map.setPois(pois);
  });
  bus.on('poi:request', () => overpass.load());

  /* --- target selection --- */
  bus.on('target:select', ({ kind, id }) => {
    if (kind === 'vehicle') {
      const v = state.vehicles.get(id);
      if (v) {
        map.flyToPoint(v.lon, v.lat, Math.max(map.map.getZoom(), 15.6));
        requestVehiclePath(pmdp, interpolator, v);
      }
    }
  });

  /**
   * Path of the tracked trip: fetched from PMDP and handed to the interpolator
   * so the vehicle follows the actual route and not a straight line.
   */
  bus.on('vehicle:path-request', ({ vehicle }) => requestVehiclePath(pmdp, interpolator, vehicle));

  /* --- unlock audio after the first gesture --- */
  const unlock = () => {
    audio.unlock();
    audio.startAmbient();
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);

  /* --- entering the dispatch center --- */
  bootEnter?.addEventListener('click', () => {
    bootRoot.classList.add('done');
    setTimeout(() => {
      bootRoot.style.display = 'none';
    }, 700);
    audio.unlock();
    audio.boot();
    setTimeout(() => audio.startAmbient(), 600);
    hud.toast('PILSEN DISPATCH — LIVE DATA FROM PMDP, PILSEN BIKE AND CAMERAS', 'ok');
    if (state.layers.poi) overpass.load();
  });

  /* --- cleanup when the tab closes --- */
  window.addEventListener('beforeunload', () => {
    pmdp.stop();
    bikes.stop();
  });
}

/** Fetching the trip path (with protection against repeated requests). */
const pathRequests = new Set();
async function requestVehiclePath(pmdp, interpolator, vehicle) {
  if (vehicle?.connectionId == null) return;
  const key = `${vehicle.id}:${vehicle.connectionId}`;
  if (pathRequests.has(key)) return;
  pathRequests.add(key);
  try {
    const path = await pmdp.connectionPath(vehicle.connectionId);
    if (path?.geometry?.length > 1) {
      interpolator.setPath(vehicle.id, vehicle.connectionId, path.geometry);
    }
  } catch {
    /* the path is a bonus — without it we run on raw coordinates */
  } finally {
    setTimeout(() => pathRequests.delete(key), 60000);
  }
}

/* ============================== loop =============================== */

function startLoop({ map, interpolator, hud, tracker }) {
  let last = performance.now();

  const frame = (now) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const nowMs = Date.now();

    const vehicles = interpolator.sample(nowMs, {
      withTrails: state.layers.trails,
      withPredictions: state.layers.predict,
    });

    map.setVehicles(vehicles);
    map.render(nowMs, dt);

    hud.update(now);
    hud.updateStats(vehicles, [...state.bikeStations.values()]);
    tracker.tick(vehicles);

    state.clock.now = nowMs;
    state.clock.frame++;

    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

/* ============================== launch ============================= */

boot().catch((err) => {
  console.error(err);
  log(`FATAL ERROR: ${err.message}`, 'err');
  progress(100);
  if (bootEnter) {
    bootEnter.hidden = false;
    bootEnter.textContent = '>> CONTINUE DESPITE ERROR <<';
  }
});
