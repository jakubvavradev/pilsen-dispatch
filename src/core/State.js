/**
 * Sdílený stav dispečinku. Jedno místo pravdy pro HUD, mapu i plánovač.
 * Zápis jde vždy přes `set*` metody, které emitují událost na sběrnici.
 */
import bus from './EventBus.js';
import CONFIG from '../config.js';

const LAYER_DEFS = [
  { id: 'tram', label: 'Tramvaje', hint: 'linky 1 · 2 · 4 (PMDP live)', color: 'tram', on: true },
  { id: 'trolleybus', label: 'Trolejbusy', hint: 'linky 10–22 (PMDP live)', color: 'trolleybus', on: true },
  { id: 'bus', label: 'Autobusy', hint: 'linky 20–42 + noční N (PMDP live)', color: 'bus', on: true },
  { id: 'routes', label: 'Trasy linek', hint: 'oficiální vedení linek PMDP', color: 'neon', on: true },
  { id: 'stops', label: 'Zastávky', hint: 'databáze PMDP · klik = odjezdy', color: 'neon', on: true },
  { id: 'bikes', label: 'Pilsen Bike', hint: 'stanoviště, volná kola, baterie', color: 'bike', on: true },
  { id: 'zones', label: 'Zóny kol', hint: 'zákaz vrácení + provozní oblast', color: 'bike', on: true },
  { id: 'cams', label: 'Webkamery', hint: 'živé streamy plzen.eu', color: 'cam', on: true },
  { id: 'poi', label: 'POI body', hint: 'obchody, úřady, ZČU…', color: 'poi', on: false },
  { id: 'heatmap', label: 'Heatmapa hustoty', hint: 'termální vrstva provozu', color: 'amber', on: false },
  { id: 'predict', label: 'Predikční vektory', hint: '+30 / +60 / +120 s', color: 'cyan', on: true },
  { id: 'trails', label: 'Světelné stopy', hint: 'historie pohybu', color: 'cyan', on: true },
  { id: 'buildings', label: '3D budovy', hint: 'zástavba města', color: 'neon', on: true },
];

export class AppState {
  constructor() {
    /** @type {Map<string, object>} live vozidla (id → vehicle) */
    this.vehicles = new Map();
    /** @type {Map<string, object>} stanice sdílených kol */
    this.bikeStations = new Map();
    /** @type {Array} kamery */
    this.cameras = [];
    /** @type {Array} POI z Overpassu */
    this.pois = [];
    /** @type {Array} mimořádnosti / výluky */
    this.alerts = [];
    /** síť linek a zastávek (statická kostra + OSM hydratace) */
    this.network = null;

    this.layers = Object.fromEntries(LAYER_DEFS.map((d) => [d.id, d.on]));
    this.layerDefs = LAYER_DEFS;

    this.selection = null; // { kind, id }
    this.followVehicleId = null;
    /** @type {string[]} vozidla uzamčená pro současné sledování (multi-lock) */
    this.lockedVehicles = [];
    this.openCams = []; // ids kamer v PIP
    /** @type {Array} uživatelské alarmy (viz AlarmEngine) */
    this.alarms = [];
    /** zóny Pilsen Bike a volná kola mimo stanoviště */
    this.bikeZones = [];
    this.freeBikes = [];
    /** vlastní poloha ze sledování GPS */
    this.myPosition = null;
    this.geoTracking = false;
    /** souhrn flotily kol včetně odhadu jezdců */
    this.bikeFleet = null;

    this.feeds = new Map(); // id → { state, detail, count, latencyMs, ts }

    this.planner = {
      origin: null, // { name, lon, lat }
      destination: null,
      departAt: null, // ms; null = teď
      sprint: false,
      bikePolicy: 'chain15', // none | unlimited | single15 | chain15
      allowTransit: true,
      /** jízda na vlastním kole — bez stanovišť a bez limitu 15 minut */
      ownBike: false,
      maxWalkM: CONFIG.routing.maxWalkM,
      itineraries: [],
      selectedItinerary: null,
      pickRole: null, // origin | destination
      busy: false,
    };

    this.clock = { now: Date.now(), fps: 0, frame: 0 };
  }

  /* ------------------------------- vrstvy ------------------------------- */
  setLayer(id, on) {
    if (this.layers[id] === on) return;
    this.layers[id] = on;
    bus.emit('layers:changed', { layers: this.layers, changed: id });
  }
  toggleLayer(id) {
    this.setLayer(id, !this.layers[id]);
  }

  /* ------------------------------ vozidla ------------------------------- */
  get vehicleList() {
    return [...this.vehicles.values()];
  }
  countByMode(mode) {
    let n = 0;
    for (const v of this.vehicles.values()) if (v.mode === mode) n++;
    return n;
  }

  /* ------------------------------- výběr -------------------------------- */
  select(kind, id) {
    this.selection = { kind, id };
    bus.emit('target:select', this.selection);
  }
  clearSelection() {
    this.selection = null;
    this.followVehicleId = null;
    bus.emit('target:clear', {});
    bus.emit('camera:follow', null);
  }
  setFollow(vehicleId) {
    this.followVehicleId = vehicleId;
    bus.emit('camera:follow', vehicleId ? { vehicleId } : null);
  }

  /* ----------------------------- multi-lock ----------------------------- */

  /** Přidá/odebere vozidlo ze seznamu současně sledovaných cílů. */
  toggleLock(vehicleId) {
    const i = this.lockedVehicles.indexOf(vehicleId);
    if (i >= 0) this.lockedVehicles.splice(i, 1);
    else {
      this.lockedVehicles.push(vehicleId);
      if (this.lockedVehicles.length > 4) this.lockedVehicles.shift();
    }
    bus.emit('locks:changed', { locked: [...this.lockedVehicles] });
    return this.lockedVehicles.includes(vehicleId);
  }
  isLocked(vehicleId) {
    return this.lockedVehicles.includes(vehicleId);
  }
  clearLocks() {
    this.lockedVehicles = [];
    bus.emit('locks:changed', { locked: [] });
  }

  /* ------------------------------- feedy -------------------------------- */
  setFeed(id, patch) {
    const prev = this.feeds.get(id) || {};
    const next = { ...prev, ...patch, ts: Date.now() };
    this.feeds.set(id, next);
    bus.emit('feed:status', { id, ...next });
  }

  /* ------------------------------ plánovač ------------------------------ */
  patchPlanner(patch) {
    Object.assign(this.planner, patch);
    bus.emit('planner:changed', this.planner);
  }
}

export const state = new AppState();
export default state;
