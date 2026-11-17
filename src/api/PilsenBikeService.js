/**
 * PilsenBikeService — real shared Pilsen Bike e-bikes
 * ==========================================================
 *
 * The system is operated by PMDP on the Freebike platform (launched 17 Mar 2026,
 * ~300 e-bikes at ~150 stations). It publishes a standard **GBFS 3.0**
 * with the `Access-Control-Allow-Origin: *` header, so it can be read directly
 * from the browser without a proxy.
 *
 *   /gbfs/v30/gbfs                 → feed index
 *   /gbfs/v30/system_information   → system identity ("Pilsen Bike")
 *   /gbfs/v30/vehicle_types        → vehicle type, max. range
 *   /gbfs/v30/station_information  → stations: name, coordinates, capacity
 *   /gbfs/v30/station_status       → occupancy: bikes, free docks, operating status
 *   /gbfs/v30/vehicle_status       → INDIVIDUAL BIKES: battery level and range
 *
 * It is `vehicle_status` that provides what the brief requires: for each e-bike
 * `current_fuel_percent` (0–1) and `current_range_meters`.
 */

import CONFIG from '../config.js';
import bus from '../core/EventBus.js';
import { cache, clamp, fetchWithTimeout, haversine, pointInGeometry } from '../core/utils.js';

const FEED_ID = 'bikes';

/** GBFS 3.0 sends localized texts as an array of { language, text }. */
function localized(value, lang = 'cs') {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return (value.find((v) => v.language === lang) ?? value[0])?.text ?? '';
}

export class PilsenBikeService {
  constructor() {
    this.base = CONFIG.api.bikes.gbfsBase;
    this.feeds = null;
    this.stationInfo = new Map();
    this.stations = new Map();
    /** @type {Map<string, object>} vehicle_id → bike with battery status */
    this.bikes = new Map();
    this.vehicleTypes = new Map();
    this.systemName = 'Pilsen Bike';
    this.timer = null;
    this.errors = 0;
    this.mode = null;
    /** @type {Array} zones from geofencing_zones — no-go areas and operating area */
    this.zones = [];
    /** @type {Array} bikes standing outside stations */
    this.freeBikes = [];
  }

  async start() {
    try {
      await this.discover();
      await this.loadStatic();
      this.mode = 'gbfs';
      bus.emit('boot:log', { text: `BIKES: ${this.systemName} — GBFS 3.0 (${this.stationInfo.size} stations)`, level: 'ok' });
    } catch (err) {
      this.mode = 'err';
      bus.emit('boot:log', { text: `BIKES: GBFS unavailable (${err.message})`, level: 'err' });
      bus.emit('feed:status', { id: FEED_ID, state: 'err', detail: err.message });
      return;
    }
    await this.tick();
    this.timer = setInterval(() => this.tick(), CONFIG.api.bikes.pollMs);
  }

  stop() {
    clearInterval(this.timer);
  }

  /* ------------------------------ static data ---------------------------- */

  async discover() {
    const res = await fetchWithTimeout(`${this.base}/gbfs`, { headers: { Accept: 'application/json' } }, 15000, 1);
    const json = await res.json();
    const feeds = json.data?.feeds ?? [];
    if (!feeds.length) throw new Error('index without feeds');
    this.feeds = Object.fromEntries(feeds.map((f) => [f.name, f.url]));
    this.gbfsVersion = json.version ?? '3.0';
  }

  url(name) {
    return this.feeds?.[name] ?? `${this.base}/${name}`;
  }

  async loadStatic() {
    const [sys, types, info, zones] = await Promise.all([
      fetchWithTimeout(this.url('system_information'), {}, 15000, 1).then((r) => r.json()).catch(() => null),
      fetchWithTimeout(this.url('vehicle_types'), {}, 15000, 1).then((r) => r.json()).catch(() => null),
      fetchWithTimeout(this.url('station_information'), {}, 20000, 1).then((r) => r.json()),
      fetchWithTimeout(this.url('geofencing_zones'), {}, 20000, 1).then((r) => r.json()).catch(() => null),
    ]);

    this.loadZones(zones);

    if (sys?.data) this.systemName = localized(sys.data.name) || this.systemName;

    for (const t of types?.data?.vehicle_types ?? []) {
      this.vehicleTypes.set(String(t.vehicle_type_id), {
        id: String(t.vehicle_type_id),
        name: localized(t.name),
        formFactor: t.form_factor,
        propulsion: t.propulsion_type,
        maxRangeM: t.max_range_meters ?? null,
        electric: /electric/.test(t.propulsion_type ?? ''),
      });
    }

    this.stationInfo.clear();
    for (const s of info?.data?.stations ?? []) {
      if (s.lat == null || s.lon == null) continue;
      this.stationInfo.set(String(s.station_id), {
        id: String(s.station_id),
        name: localized(s.name) || `Station ${s.station_id}`,
        shortName: localized(s.short_name),
        lon: s.lon,
        lat: s.lat,
        position: [s.lon, s.lat],
        capacity: s.capacity ?? null,
        virtual: !!s.is_virtual_station,
        radius: s.radius ?? null,
        address: s.address ?? null,
      });
    }
    if (!this.stationInfo.size) throw new Error('no stations');
  }

  /**
   * Geofencing zones. The feed distinguishes two kinds:
   *   • no-go islands (`ride_end_allowed: false`) — a bike must not be returned here,
   *     typically the area around the main railway station or the heating plant premises
   *   • operating area (`ride_end_allowed: true` + `station_parking`) —
   *     the boundary of the whole system
   */
  loadZones(payload) {
    const features = payload?.data?.geofencing_zones?.features ?? [];
    /**
     * Global rules apply EVERYWHERE no zone applies. Pilsen Bike
     * forbids everything, so outside the marked operating area you must not
     * even ride — not just park. This includes a 25 km/h limit.
     */
    const gr = (payload?.data?.global_rules ?? [])[0] ?? {};
    this.globalRules = gr;
    this.speedLimitKph = gr.maximum_speed_kph ?? null;
    this.rideAllowedOutside = gr.ride_through_allowed === true;
    this.zones = features.map((f, i) => {
      const rule = (f.properties?.rules ?? [])[0] ?? {};
      const name = localized(f.properties?.name) || `Zone ${i + 1}`;
      const forbidden = rule.ride_end_allowed === false;
      return {
        id: `zone-${i}`,
        name,
        geometry: f.geometry,
        rules: rule,
        forbidden,
        /** operating area = a large zone where riding is allowed */
        operatingArea: !forbidden && rule.ride_through_allowed !== false,
        stationParkingOnly: rule.station_parking === true,
      };
    });
    if (this.zones.length) {
      bus.emit('boot:log', {
        text: `BIKES: ${this.zones.filter((z) => z.forbidden).length} no-go zones + operating area`,
        level: 'ok',
      });
    }
  }

  /** Is a bike allowed to be parked at this location? */
  canPark(lon, lat) {
    return this.checkPoint(lon, lat, 'park');
  }

  /** Is riding allowed here at all? Outside the operating area the global ban applies. */
  canRide(lon, lat) {
    return this.checkPoint(lon, lat, 'ride');
  }

  /**
   * Common evaluation of a point against the zones.
   * @param {'ride'|'park'} what
   */
  checkPoint(lon, lat, what) {
    const p = [lon, lat];
    for (const z of this.zones) {
      if (!z.forbidden || !pointInGeometry(p, z.geometry)) continue;
      const blocks = what === 'ride' ? z.rules.ride_through_allowed === false : true;
      if (blocks) {
        return { ok: false, zone: z, reason: `no-go zone ${z.name}` };
      }
    }
    const area = this.zones.find((z) => z.operatingArea);
    if (area && !pointInGeometry(p, area.geometry) && !this.rideAllowedOutside) {
      return { ok: false, zone: area, reason: 'outside operating area' };
    }
    return { ok: true, zone: null };
  }

  /* ------------------------------- operation ---------------------------- */

  async tick() {
    const t0 = performance.now();
    try {
      const [status, vehicles] = await Promise.all([
        fetchWithTimeout(this.url('station_status'), { cache: 'no-store' }, 20000, 1).then((r) => r.json()),
        fetchWithTimeout(this.url('vehicle_status'), { cache: 'no-store' }, 20000, 1)
          .then((r) => r.json())
          .catch(() => null),
      ]);

      /* --- individual bikes: battery and range --- */
      this.bikes.clear();
      const byStation = new Map();
      for (const v of vehicles?.data?.vehicles ?? []) {
        const type = this.vehicleTypes.get(String(v.vehicle_type_id));
        const maxRange = type?.maxRangeM ?? 100000;
        const pct = v.current_fuel_percent;
        const bike = {
          id: String(v.vehicle_id),
          /** readable label — the full GBFS id is a random string */
          label: String(v.vehicle_id).replace(/[^A-Za-z0-9]/g, '').slice(-4).toUpperCase(),
          typeId: String(v.vehicle_type_id),
          typeName: type?.name ?? 'Freebike',
          electric: type?.electric ?? true,
          lon: v.lon,
          lat: v.lat,
          /**
           * We keep the charge level only as a raw value from the feed.
           * It is not shown anywhere in the UI: the vehicle type has a max_range_meters
           * of 100 km, so the percentage and the kilometres are the same number
           * and showing both would be duplication. We show the user the range.
           */
          batteryPct: pct == null ? null : clamp(Math.round(pct * 100), 0, 100),
          rangeM: v.current_range_meters ?? (pct == null ? null : Math.round(pct * maxRange)),
          maxRangeM: maxRange,
          stationId: v.station_id == null ? null : String(v.station_id),
          reserved: !!v.is_reserved,
          disabled: !!v.is_disabled,
          reportedProblem: !!v.is_reported_problem,
        };
        this.bikes.set(bike.id, bike);
        const key = bike.stationId ?? '@free';
        if (!byStation.has(key)) byStation.set(key, []);
        byStation.get(key).push(bike);
      }

      /* --- stations --- */
      const statusById = new Map(
        (status?.data?.stations ?? []).map((s) => [String(s.station_id), s]),
      );

      const stations = [];
      for (const [id, info] of this.stationInfo) {
        const st = statusById.get(id) ?? {};
        const parked = (byStation.get(id) ?? []).filter((b) => !b.disabled && !b.reserved);
        const usable = parked.filter((b) => (b.rangeM ?? 0) / 1000 >= CONFIG.api.bikes.minRangeKm);
        const ranges = usable.map((b) => b.rangeM ?? 0);

        stations.push({
          id,
          name: info.name,
          lon: info.lon,
          lat: info.lat,
          position: info.position,
          capacity: info.capacity,
          virtual: info.virtual,
          bikes: st.num_vehicles_available ?? parked.length,
          /** all Pilsen Bike bikes are electric */
          ebikes: parked.length,
          disabled: st.num_vehicles_disabled ?? 0,
          docks: st.num_docks_available ?? null,
          renting: st.is_renting !== false,
          returning: st.is_returning !== false,
          installed: st.is_installed !== false,
          /** detail of individual bikes at the station, from the longest range */
          bikeList: parked.sort((a, b) => (b.rangeM ?? 0) - (a.rangeM ?? 0)),
          bestRangeM: parked.length ? Math.max(...parked.map((b) => b.rangeM ?? 0)) : 0,
          usableBikes: usable.length,
          updatedAt: Date.parse(st.last_reported ?? '') || Date.now(),
          source: 'gbfs30',
        });
      }

      this.stations = new Map(stations.map((s) => [s.id, s]));
      this.freeBikes = (byStation.get('@free') ?? [])
        .filter((b) => !b.disabled)
        .map((b) => ({ ...b, parking: this.canPark(b.lon, b.lat) }));
      this.updateRidersEstimate(this.bikes.size);
      this.errors = 0;

      bus.emit('bikes:update', {
        stations,
        bikes: [...this.bikes.values()],
        freeBikes: this.freeBikes,
        zones: this.zones,
        fleet: this.fleetSummary(),
        source: 'gbfs30',
        ts: Date.now(),
      });
      bus.emit('feed:status', {
        id: FEED_ID,
        state: 'ok',
        count: stations.length,
        latencyMs: Math.round(performance.now() - t0),
        detail: `${this.systemName} · ${this.bikes.size} bikes · ${this.freeBikes.length} free-standing`,
      });
    } catch (err) {
      this.errors++;
      bus.emit('feed:status', { id: FEED_ID, state: 'err', detail: err.message });
      if (this.errors === 3) {
        bus.emit('ui:toast', { text: 'PILSEN BIKE: FEED NOT RESPONDING', level: 'warn' });
      }
    }
  }

  /* ------------------------------ queries ----------------------------- */

  list() {
    return [...this.stations.values()];
  }

  byId(id) {
    return this.stations.get(String(id));
  }

  /**
   * Estimate of the number of bikes currently being ridden.
   *
   * GBFS `vehicle_status` lists only bikes that are available — rented ones
   * disappear from the feed. The number of rentals therefore cannot be read
   * directly. So we take the highest count we have ever seen in the feed as an
   * estimate of the fleet size and treat the difference against the current state
   * as bikes in motion. It is an estimate, not a measurement — and it is
   * described as such in the UI.
   */
  updateRidersEstimate(listed) {
    const key = 'pilsen.bike.fleetPeak';
    const stored = Number(cache.get(key)) || 0;
    this.fleetPeak = Math.max(stored, listed, this.fleetPeak ?? 0);
    if (this.fleetPeak > stored) cache.set(key, this.fleetPeak);
    /*
     * Until we have seen a state with more bikes than are currently in the feed,
     * we have nothing to base an estimate on — and claiming "nobody is riding"
     * would be worse than admitting we don't know yet. The value gets refined
     * as the app runs (the peak is kept in localStorage across sessions).
     */
    this.ridersEstimate = this.fleetPeak > listed ? this.fleetPeak - listed : null;
    return this.ridersEstimate;
  }

  /** Overall fleet status for the HUD. */
  fleetSummary() {
    const bikes = [...this.bikes.values()];
    const avail = bikes.filter((b) => !b.disabled && !b.reserved);
    const km = avail.map((b) => (b.rangeM ?? 0) / 1000);
    return {
      total: bikes.length,
      available: avail.length,
      avgRangeKm: km.length ? Math.round(km.reduce((a, b) => a + b, 0) / km.length) : 0,
      totalRangeKm: Math.round(km.reduce((a, b) => a + b, 0)),
      disabled: bikes.filter((b) => b.disabled).length,
      /** estimate of bikes currently in motion (null = nothing to base an estimate on yet) */
      riders: this.ridersEstimate,
      fleetPeak: this.fleetPeak ?? bikes.length,
      stations: this.stations.size,
    };
  }

  /**
   * Nearest station with a usable bike.
   * A bike is usable when its battery is above the threshold and its range covers the planned ride.
   */
  nearestWithBike(lon, lat, { limit = 5, neededM = 0 } = {}) {
    return this.list()
      .filter((s) => s.renting && s.bikeList.some((b) => (b.rangeM ?? 0) >= Math.max(neededM, CONFIG.api.bikes.minRangeKm * 1000)))
      .map((s) => ({ station: s, d: haversine([lon, lat], [s.lon, s.lat]) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, limit);
  }

  /** Nearest station where a bike can be returned. */
  nearestWithDock(lon, lat, limit = 5) {
    return this.list()
      .filter((s) => s.returning && (s.docks == null || s.docks > 0) && this.canPark(s.lon, s.lat).ok)
      .map((s) => ({ station: s, d: haversine([lon, lat], [s.lon, s.lat]) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, limit);
  }
}

export default PilsenBikeService;
