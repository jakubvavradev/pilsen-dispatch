/**
 * PilsenBikeService — reálná sdílená elektrokola Pilsen Bike
 * ==========================================================
 *
 * Systém provozují PMDP na platformě Freebike (spuštěn 17. 3. 2026,
 * ~300 elektrokol na ~150 stanovištích). Publikuje standardní **GBFS 3.0**
 * s hlavičkou `Access-Control-Allow-Origin: *`, takže se čte přímo
 * z prohlížeče bez proxy.
 *
 *   /gbfs/v30/gbfs                 → rozcestník feedů
 *   /gbfs/v30/system_information   → identita systému („Pilsen Bike“)
 *   /gbfs/v30/vehicle_types        → typ vozidla, max. dojezd
 *   /gbfs/v30/station_information  → stanoviště: název, souřadnice, kapacita
 *   /gbfs/v30/station_status       → obsazenost: kola, volné doky, provozní stav
 *   /gbfs/v30/vehicle_status       → JEDNOTLIVÁ KOLA: stav baterie a dojezd
 *
 * Právě `vehicle_status` dává to, co zadání požaduje: pro každé elektrokolo
 * `current_fuel_percent` (0–1) a `current_range_meters`.
 */

import CONFIG from '../config.js';
import bus from '../core/EventBus.js';
import { cache, clamp, fetchWithTimeout, haversine, pointInGeometry } from '../core/utils.js';

const FEED_ID = 'bikes';

/** GBFS 3.0 posílá lokalizované texty jako pole { language, text }. */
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
    /** @type {Map<string, object>} vehicle_id → kolo se stavem baterie */
    this.bikes = new Map();
    this.vehicleTypes = new Map();
    this.systemName = 'Pilsen Bike';
    this.timer = null;
    this.errors = 0;
    this.mode = null;
    /** @type {Array} zóny z geofencing_zones — zákazy a provozní oblast */
    this.zones = [];
    /** @type {Array} kola stojící mimo stanoviště */
    this.freeBikes = [];
  }

  async start() {
    try {
      await this.discover();
      await this.loadStatic();
      this.mode = 'gbfs';
      bus.emit('boot:log', { text: `KOLA: ${this.systemName} — GBFS 3.0 (${this.stationInfo.size} stanovišť)`, level: 'ok' });
    } catch (err) {
      this.mode = 'err';
      bus.emit('boot:log', { text: `KOLA: GBFS nedostupné (${err.message})`, level: 'err' });
      bus.emit('feed:status', { id: FEED_ID, state: 'err', detail: err.message });
      return;
    }
    await this.tick();
    this.timer = setInterval(() => this.tick(), CONFIG.api.bikes.pollMs);
  }

  stop() {
    clearInterval(this.timer);
  }

  /* ------------------------------ statika ---------------------------- */

  async discover() {
    const res = await fetchWithTimeout(`${this.base}/gbfs`, { headers: { Accept: 'application/json' } }, 15000, 1);
    const json = await res.json();
    const feeds = json.data?.feeds ?? [];
    if (!feeds.length) throw new Error('rozcestník bez feedů');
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
        name: localized(s.name) || `Stanoviště ${s.station_id}`,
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
    if (!this.stationInfo.size) throw new Error('žádná stanoviště');
  }

  /**
   * Geofencing zóny. Feed rozlišuje dva druhy:
   *   • zákazové ostrůvky (`ride_end_allowed: false`) — sem se kolo nesmí vrátit,
   *     typicky okolí hlavního nádraží nebo areál teplárny
   *   • provozní oblast (`ride_end_allowed: true` + `station_parking`) —
   *     ohraničení celého systému
   */
  loadZones(payload) {
    const features = payload?.data?.geofencing_zones?.features ?? [];
    /**
     * Globální pravidla platí VŠUDE, kde nezasahuje žádná zóna. U Pilsen Bike
     * mají všechno zakázané, takže mimo vyznačenou provozní oblast se nesmí
     * ani jet — nejen zaparkovat. Součástí je i limit 25 km/h.
     */
    const gr = (payload?.data?.global_rules ?? [])[0] ?? {};
    this.globalRules = gr;
    this.speedLimitKph = gr.maximum_speed_kph ?? null;
    this.rideAllowedOutside = gr.ride_through_allowed === true;
    this.zones = features.map((f, i) => {
      const rule = (f.properties?.rules ?? [])[0] ?? {};
      const name = localized(f.properties?.name) || `Zóna ${i + 1}`;
      const forbidden = rule.ride_end_allowed === false;
      return {
        id: `zone-${i}`,
        name,
        geometry: f.geometry,
        rules: rule,
        forbidden,
        /** provozní oblast = velká zóna, kde je jízda povolená */
        operatingArea: !forbidden && rule.ride_through_allowed !== false,
        stationParkingOnly: rule.station_parking === true,
      };
    });
    if (this.zones.length) {
      bus.emit('boot:log', {
        text: `KOLA: ${this.zones.filter((z) => z.forbidden).length} zákazových zón + provozní oblast`,
        level: 'ok',
      });
    }
  }

  /** Smí se na tomhle místě kolo zaparkovat? */
  canPark(lon, lat) {
    return this.checkPoint(lon, lat, 'park');
  }

  /** Smí se tudy vůbec jet? Mimo provozní oblast platí globální zákaz. */
  canRide(lon, lat) {
    return this.checkPoint(lon, lat, 'ride');
  }

  /**
   * Společné vyhodnocení bodu proti zónám.
   * @param {'ride'|'park'} what
   */
  checkPoint(lon, lat, what) {
    const p = [lon, lat];
    for (const z of this.zones) {
      if (!z.forbidden || !pointInGeometry(p, z.geometry)) continue;
      const blocks = what === 'ride' ? z.rules.ride_through_allowed === false : true;
      if (blocks) {
        return { ok: false, zone: z, reason: `zákazová zóna ${z.name}` };
      }
    }
    const area = this.zones.find((z) => z.operatingArea);
    if (area && !pointInGeometry(p, area.geometry) && !this.rideAllowedOutside) {
      return { ok: false, zone: area, reason: 'mimo provozní oblast' };
    }
    return { ok: true, zone: null };
  }

  /**
   * Ověří celou trasu, ne jen její konce. Vzorkuje polyline a hlásí první
   * místo, kde by se jelo tam, kam se nesmí.
   * @param {Array<[number,number]>} coords
   * @param {number} everyM  hustota vzorkování v metrech
   */
  checkRoutePath(coords, everyM = 120) {
    if (!coords?.length || !this.zones.length) return { ok: true };
    let acc = 0;
    for (let i = 0; i < coords.length; i++) {
      if (i > 0) acc += haversine(coords[i - 1], coords[i]);
      const isEnd = i === 0 || i === coords.length - 1;
      if (!isEnd && acc < everyM) continue;
      acc = 0;
      const r = this.canRide(coords[i][0], coords[i][1]);
      if (!r.ok) return { ok: false, at: coords[i], zone: r.zone, reason: r.reason };
    }
    return { ok: true };
  }

  /**
   * Rychlá kontrola pro hledání: vzorkuje přímou spojnici mezi dvěma body.
   * Přesná trasa se prověří až u vybraného itineráře.
   */
  canRideBetween(a, b, samples = 6) {
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const r = this.canRide(a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t);
      if (!r.ok) return r;
    }
    return { ok: true };
  }

  /* ------------------------------- provoz ---------------------------- */

  async tick() {
    const t0 = performance.now();
    try {
      const [status, vehicles] = await Promise.all([
        fetchWithTimeout(this.url('station_status'), { cache: 'no-store' }, 20000, 1).then((r) => r.json()),
        fetchWithTimeout(this.url('vehicle_status'), { cache: 'no-store' }, 20000, 1)
          .then((r) => r.json())
          .catch(() => null),
      ]);

      /* --- jednotlivá kola: baterie a dojezd --- */
      this.bikes.clear();
      const byStation = new Map();
      for (const v of vehicles?.data?.vehicles ?? []) {
        const type = this.vehicleTypes.get(String(v.vehicle_type_id));
        const maxRange = type?.maxRangeM ?? 100000;
        const pct = v.current_fuel_percent;
        const bike = {
          id: String(v.vehicle_id),
          /** čitelné označení — celé GBFS id je náhodný řetězec */
          label: String(v.vehicle_id).replace(/[^A-Za-z0-9]/g, '').slice(-4).toUpperCase(),
          typeId: String(v.vehicle_type_id),
          typeName: type?.name ?? 'Freebike',
          electric: type?.electric ?? true,
          lon: v.lon,
          lat: v.lat,
          /**
           * Stav nabití si necháváme jen jako surovou hodnotu z feedu.
           * V UI se nikde nezobrazuje: typ vozidla má max_range_meters
           * 100 km, takže procento a kilometr jsou totéž číslo a psát obojí
           * by byla duplicita. Uživateli ukazujeme dojezd.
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

      /* --- stanoviště --- */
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
          /** všechna kola Pilsen Bike jsou elektrická */
          ebikes: parked.length,
          disabled: st.num_vehicles_disabled ?? 0,
          docks: st.num_docks_available ?? null,
          renting: st.is_renting !== false,
          returning: st.is_returning !== false,
          installed: st.is_installed !== false,
          /** detail jednotlivých kol na stanovišti, od nejdelšího dojezdu */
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
        detail: `${this.systemName} · ${this.bikes.size} kol · ${this.freeBikes.length} volně`,
      });
    } catch (err) {
      this.errors++;
      bus.emit('feed:status', { id: FEED_ID, state: 'err', detail: err.message });
      if (this.errors === 3) {
        bus.emit('ui:toast', { text: 'PILSEN BIKE: FEED NEODPOVÍDÁ', level: 'warn' });
      }
    }
  }

  /* ------------------------------ dotazy ----------------------------- */

  list() {
    return [...this.stations.values()];
  }

  byId(id) {
    return this.stations.get(String(id));
  }

  /**
   * Odhad počtu právě jedoucích kol.
   *
   * GBFS `vehicle_status` uvádí jen kola, která jsou k dispozici — vypůjčené
   * z feedu zmizí. Počet výpůjček se tedy nedá přečíst přímo. Bereme proto
   * nejvyšší počet, jaký jsme kdy ve feedu viděli, jako odhad velikosti
   * flotily a rozdíl proti aktuálnímu stavu považujeme za kola v pohybu.
   * Je to odhad, ne měření — a tak je i popsaný v UI.
   */
  updateRidersEstimate(listed) {
    const key = 'pilsen.bike.fleetPeak';
    const stored = Number(cache.get(key)) || 0;
    this.fleetPeak = Math.max(stored, listed, this.fleetPeak ?? 0);
    if (this.fleetPeak > stored) cache.set(key, this.fleetPeak);
    /*
     * Dokud jsme nezažili stav s víc koly, než je právě ve feedu, nemáme
     * z čeho odhad udělat — a tvrdit „nikdo nejede“ by bylo horší než
     * přiznat, že to zatím nevíme. Hodnota se zpřesňuje, jak aplikace běží
     * (vrchol se drží v localStorage napříč sezeními).
     */
    this.ridersEstimate = this.fleetPeak > listed ? this.fleetPeak - listed : null;
    return this.ridersEstimate;
  }

  /** Celkový stav flotily pro HUD. */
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
      /** odhad kol právě v pohybu (null = zatím není z čeho odhadovat) */
      riders: this.ridersEstimate,
      fleetPeak: this.fleetPeak ?? bikes.length,
      stations: this.stations.size,
    };
  }

  /**
   * Nejbližší stanoviště s použitelným kolem.
   * Kolo je použitelné, když má baterii nad prahem a dojezd pokryje plánovanou jízdu.
   */
  nearestWithBike(lon, lat, { limit = 5, neededM = 0 } = {}) {
    return this.list()
      .filter((s) => s.renting && s.bikeList.some((b) => (b.rangeM ?? 0) >= Math.max(neededM, CONFIG.api.bikes.minRangeKm * 1000)))
      .map((s) => ({ station: s, d: haversine([lon, lat], [s.lon, s.lat]) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, limit);
  }

  /** Nejbližší stanoviště, kam jde kolo vrátit. */
  nearestWithDock(lon, lat, limit = 5) {
    return this.list()
      .filter((s) => s.returning && (s.docks == null || s.docks > 0) && this.canPark(s.lon, s.lat).ok)
      .map((s) => ({ station: s, d: haversine([lon, lat], [s.lon, s.lat]) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, limit);
  }
}

export default PilsenBikeService;
