/**
 * PILSEN TACTICAL DISPATCH — vstupní bod
 * ======================================
 * Sestaví dispečink nad reálnými daty:
 *   PMDP        zastávky, odjezdy, geometrie linek, živé polohy vozidel
 *   Pilsen Bike GBFS 3.0 se stavem baterie a dojezdem každého elektrokola
 *   plzen.eu    živé HLS streamy městských webkamer
 *   OSM         POI a podkladová mapa
 */

import CONFIG from './config.js';
import bus from './core/EventBus.js';
import state from './core/State.js';

import NetworkModel from './engine/NetworkModel.js';
import Map3DController from './engine/Map3DController.js';
import VehicleInterpolator from './engine/VehicleInterpolator.js';
import MultimodalRouter from './engine/MultimodalRouter.js';

import PmdpService from './api/PmdpService.js';
import PilsenBikeService from './api/PilsenBikeService.js';
import WebcamService from './api/WebcamService.js';
import OverpassService from './api/OverpassService.js';
import GeocodeService from './api/GeocodeService.js';
import RoutingService from './api/RoutingService.js';
import GeolocationService from './api/GeolocationService.js';

import AlarmEngine from './engine/AlarmEngine.js';
import HUDManager from './ui/HUDManager.js';
import AlarmPanel from './ui/AlarmPanel.js';
import DepartureBoard from './ui/DepartureBoard.js';
import TargetTracker from './ui/TargetTracker.js';
import RoutePlannerUI from './ui/RoutePlannerUI.js';
import WebcamViewer from './ui/WebcamViewer.js';
import audio from './ui/AudioFX.js';

import { escapeHtml } from './core/utils.js';

/* ============================ boot sekvence =========================== */

const bootLog = document.getElementById('boot-log');
const bootBar = document.getElementById('boot-bar-fill');
const bootEnter = document.getElementById('boot-enter');
const bootRoot = document.getElementById('boot');
let bootProgress = 0;

function log(text, level = '') {
  if (!bootLog) return;
  const line = document.createElement('div');
  line.className = level;
  const stamp = new Date().toLocaleTimeString('cs-CZ', { hour12: false });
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
  log('INICIALIZACE JÁDRA…', 'ok');
  if (CONFIG.fileMode) {
    log('SOUBOROVÝ REŽIM — POI A NAŠEPTÁVAČ ADRES NEJSOU K DISPOZICI', 'warn');
  }
  progress(4);

  /* --- 1. síť zastávek a linek z oficiální databáze PMDP --- */
  log('NAČÍTÁM DATABÁZI ZASTÁVEK PMDP…');
  const pmdp = new PmdpService();
  const network = new NetworkModel();
  try {
    await pmdp.loadStops();
    network.setFromPmdp(pmdp);
  } catch (err) {
    log(`ZASTÁVKY PMDP SELHALY: ${err.message}`, 'err');
    bus.emit('feed:status', { id: 'stops', state: 'err', detail: err.message });
  }
  state.network = network;
  progress(26);

  /* --- 2. 3D scéna --- */
  log('STARTUJI 3D SCÉNU (MapLibre + deck.gl)…');
  const map = new Map3DController(document.getElementById('map'));
  await map.init();
  map.setNetwork(network);
  progress(48);

  /* --- 3. moduly --- */
  const bikes = new PilsenBikeService();
  const webcams = new WebcamService();
  const overpass = new OverpassService();
  const geocoder = new GeocodeService(() => ({
    network: state.network,
    bikes: [...state.bikeStations.values()],
    pois: state.pois,
  }));
  const interpolator = new VehicleInterpolator();
  const routing = new RoutingService();
  const geo = new GeolocationService();
  const router = new MultimodalRouter({ network, pmdp, bikes, routing });
  progress(58);

  /* --- 4. HUD --- */
  log('SKLÁDÁM TAKTICKÉ ROZHRANÍ…');
  const hud = new HUDManager({ map });
  hud.mount();
  const tracker = new TargetTracker({ map, webcams, pmdp });
  const planner = new RoutePlannerUI({ router, geocoder, map, geo });
  const cctv = new WebcamViewer({ webcams, map });
  const alarmEngine = new AlarmEngine({ pmdp, bikes });
  const alarmPanel = new AlarmPanel({ engine: alarmEngine, map });
  const board = new DepartureBoard({ pmdp });
  progress(70);

  /* --- 5. propojení (dřív, než se rozjedou feedy) --- */
  wireEvents({ map, pmdp, bikes, webcams, overpass, interpolator, router, hud, tracker, planner, cctv, network, alarmEngine, alarmPanel, board, geo, routing });
  alarmEngine.start();

  /* --- 6. živé zdroje --- */
  log('PŘIPOJUJI ŽIVÉ ZDROJE…');
  await Promise.all([
    pmdp.startLiveTraffic().catch((err) => {
      log(`ŽIVÝ PROVOZ PMDP SELHAL: ${err.message}`, 'err');
      bus.emit('feed:status', { id: 'transit', state: 'err', detail: err.message });
    }),
    bikes.start(),
    webcams.start(),
  ]);
  progress(88);

  /* --- 7. geometrie linek na pozadí --- */
  if (CONFIG.api.pmdp.preloadLineGeometry && pmdp.lines.size) {
    loadGeometry(pmdp, network, map);
  }

  /* --- 8. smyčka --- */
  startLoop({ map, interpolator, hud, tracker });

  progress(100);
  log('SYSTÉM PŘIPRAVEN — DISPEČINK ONLINE', 'ok');
  if (bootEnter) bootEnter.hidden = false;

  if (new URLSearchParams(location.search).has('kiosk')) {
    setTimeout(() => bootEnter?.click(), 400);
  }

  window.PILSEN = { state, map, pmdp, bikes, webcams, overpass, router, interpolator, network, bus, alarms: alarmEngine, geo, routing };
}

/** Oficiální vedení linek se dotahuje postupně, ať se scéna otevře hned. */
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
      /* jedna linka navíc nebo míň scénu nezboří */
    }
  }
  map.setNetwork(network);
  bus.emit('feed:status', { id: 'routes', state: 'ok', count: done, detail: 'vedení linek PMDP' });
  bus.emit('ui:toast', { text: `NAČTENO VEDENÍ ${done} LINEK PMDP`, level: 'ok' });
}

/* ============================= propojení ============================= */

function wireEvents(ctx) {
  const { map, pmdp, bikes, webcams, overpass, interpolator, hud, planner } = ctx;

  /* --- vozidla --- */
  bus.on('vehicles:update', ({ vehicles, ts }) => {
    state.vehicles = new Map(vehicles.map((v) => [v.id, v]));
    interpolator.ingest(vehicles, ts);
    // trasy spojů pro všechna vozidla — aby jela po trati, ne přes baráky
    pmdp.prefetchPaths(vehicles, (vehicleId, path) => {
      const v = state.vehicles.get(vehicleId);
      interpolator.setPath(vehicleId, v?.connectionId ?? path.connectionId, path.geometry);
    });
  });

  /* --- kola --- */
  bus.on('bikes:update', ({ stations, freeBikes, zones, fleet }) => {
    if (fleet) state.bikeFleet = fleet;
    state.bikeStations = new Map(stations.map((s) => [s.id, s]));
    state.freeBikes = freeBikes ?? [];
    if (zones) state.bikeZones = zones;
    map.setBikes(stations);
    map.setFreeBikes(state.freeBikes);
    map.setZones(state.bikeZones);
  });

  /* --- vlastní poloha --- */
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

  /* --- kamery --- */
  bus.on('webcams:update', ({ cameras }) => {
    state.cameras = cameras;
    map.setCams(cameras);
  });

  /* --- POI --- */
  bus.on('poi:update', ({ pois }) => {
    state.pois = pois;
    map.setPois(pois);
  });
  bus.on('poi:request', () => overpass.load());

  /* --- výběr cíle --- */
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
   * Trasa sledovaného spoje: dotáhne se z PMDP a předá interpolátoru,
   * aby vozidlo jelo po skutečné trase a ne po vzdušné čáře.
   */
  bus.on('vehicle:path-request', ({ vehicle }) => requestVehiclePath(pmdp, interpolator, vehicle));

  /* --- trasa --- */
  bus.on('route:selected', ({ itinerary }) => map.setItinerary(itinerary));

  /* --- odemknutí zvuku po prvním gestu --- */
  const unlock = () => {
    audio.unlock();
    audio.startAmbient();
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);

  /* --- vstup do dispečinku --- */
  bootEnter?.addEventListener('click', () => {
    bootRoot.classList.add('done');
    setTimeout(() => {
      bootRoot.style.display = 'none';
    }, 700);
    audio.unlock();
    audio.boot();
    setTimeout(() => audio.startAmbient(), 600);
    hud.toast('DISPEČINK PLZEŇ — ŽIVÁ DATA PMDP, PILSEN BIKE A KAMER', 'ok');
    if (state.layers.poi) overpass.load();
  });

  bus.on('map:picked', () => planner.toggle(true));

  /* --- úklid při zavření karty --- */
  window.addEventListener('beforeunload', () => {
    pmdp.stop();
    bikes.stop();
  });
}

/** Dotažení trasy spoje (s ochranou proti opakovaným dotazům). */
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
    /* trasa je bonus — bez ní se jede na syrových souřadnicích */
  } finally {
    setTimeout(() => pathRequests.delete(key), 60000);
  }
}

/* ============================== smyčka =============================== */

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

/* ============================== spuštění ============================= */

boot().catch((err) => {
  console.error(err);
  log(`FATÁLNÍ CHYBA: ${err.message}`, 'err');
  progress(100);
  if (bootEnter) {
    bootEnter.hidden = false;
    bootEnter.textContent = '>> POKRAČOVAT PŘES CHYBU <<';
  }
});
