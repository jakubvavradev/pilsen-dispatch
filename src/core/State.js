/**
 * Shared dispatch state. Single source of truth for the HUD, map and planner.
 * Writes always go through `set*` methods, which emit an event on the bus.
 */
import bus from './EventBus.js';
import CONFIG from '../config.js';

const LAYER_DEFS = [
  { id: 'tram', label: 'Trams', hint: 'lines 1 · 2 · 4 (PMDP live)', color: 'tram', on: true },
  { id: 'trolleybus', label: 'Trolleybuses', hint: 'lines 10–22 (PMDP live)', color: 'trolleybus', on: true },
  { id: 'bus', label: 'Buses', hint: 'lines 20–42 + night N (PMDP live)', color: 'bus', on: true },
  { id: 'routes', label: 'Line routes', hint: 'official PMDP line routing', color: 'neon', on: true },
  { id: 'stops', label: 'Stops', hint: 'PMDP database · click = departures', color: 'neon', on: true },
  { id: 'bikes', label: 'Pilsen Bike', hint: 'stations, free bikes, battery', color: 'bike', on: true },
  { id: 'zones', label: 'Bike zones', hint: 'no-return zones + operating area', color: 'bike', on: true },
  { id: 'cams', label: 'Webcams', hint: 'live streams plzen.eu', color: 'cam', on: true },
  { id: 'poi', label: 'POI points', hint: 'shops, offices, ZČU…', color: 'poi', on: false },
  { id: 'heatmap', label: 'Density heatmap', hint: 'thermal traffic layer', color: 'amber', on: false },
  { id: 'predict', label: 'Prediction vectors', hint: '+30 / +60 / +120 s', color: 'cyan', on: true },
  { id: 'trails', label: 'Light trails', hint: 'movement history', color: 'cyan', on: true },
  { id: 'buildings', label: '3D buildings', hint: 'city development', color: 'neon', on: true },
];

export class AppState {
  constructor() {
    /** @type {Map<string, object>} live vehicles (id → vehicle) */
    this.vehicles = new Map();
    /** @type {Map<string, object>} shared bike stations */
    this.bikeStations = new Map();
    /** @type {Array} cameras */
    this.cameras = [];
    /** @type {Array} POIs from Overpass */
    this.pois = [];
    /** @type {Array} incidents / closures */
    this.alerts = [];
    /** network of lines and stops (static skeleton + OSM hydration) */
    this.network = null;

    this.layers = Object.fromEntries(LAYER_DEFS.map((d) => [d.id, d.on]));
    this.layerDefs = LAYER_DEFS;

    this.selection = null; // { kind, id }
    this.followVehicleId = null;
    /** @type {string[]} vehicles locked for simultaneous tracking (multi-lock) */
    this.lockedVehicles = [];
    this.openCams = []; // camera ids in PIP
    /** @type {Array} user alarms (see AlarmEngine) */
    this.alarms = [];
    /** Pilsen Bike zones and free bikes outside stations */
    this.bikeZones = [];
    this.freeBikes = [];
    /** own position from GPS tracking */
    this.myPosition = null;
    this.geoTracking = false;
    /** bike fleet summary including rider estimate */
    this.bikeFleet = null;

    this.feeds = new Map(); // id → { state, detail, count, latencyMs, ts }

    this.clock = { now: Date.now(), fps: 0, frame: 0 };
  }

  /* ------------------------------- layers ------------------------------- */
  setLayer(id, on) {
    if (this.layers[id] === on) return;
    this.layers[id] = on;
    bus.emit('layers:changed', { layers: this.layers, changed: id });
  }
  toggleLayer(id) {
    this.setLayer(id, !this.layers[id]);
  }

  /* ------------------------------ vehicles ------------------------------ */
  get vehicleList() {
    return [...this.vehicles.values()];
  }
  countByMode(mode) {
    let n = 0;
    for (const v of this.vehicles.values()) if (v.mode === mode) n++;
    return n;
  }

  /* ----------------------------- selection ------------------------------ */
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

  /** Adds/removes a vehicle from the list of simultaneously tracked targets. */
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

  /* ------------------------------- feeds -------------------------------- */
  setFeed(id, patch) {
    const prev = this.feeds.get(id) || {};
    const next = { ...prev, ...patch, ts: Date.now() };
    this.feeds.set(id, next);
    bus.emit('feed:status', { id, ...next });
  }
}

export const state = new AppState();
export default state;
