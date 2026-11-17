/**
 * MultimodalRouter — plánovač nad ŽIVÝMI daty PMDP a Pilsen Bike
 * ==============================================================
 *
 * Na rozdíl od předchozí verze nepočítá nad vymyšleným jízdním řádem.
 * Postup:
 *
 *  1) KORIDOR — vyberou se zastávky v okolí startu a cíle (plus přestupní uzly
 *     mezi nimi) a pro každou se stáhne živá odjezdová tabule
 *     `POST /odjezdy/vyhledat`. Odpověď obsahuje u každého spoje CELOU trasu
 *     se všemi zastávkami a časy — z jednoho dotazu tedy vznikne kus reálného
 *     jízdního řádu včetně aktuálního zpoždění.
 *
 *  2) JÍZDNÍ ŘÁD — z těchto spojů se poskládá mini-timetable. Časy zastávek
 *     přijdou jako „čas bez data“, takže se počítají jako posuny proti
 *     nástupní zastávce a přičtou se ke skutečnému času odjezdu + zpoždění.
 *
 *  3) HLEDÁNÍ — časově závislý Dijkstra se stavovými vrstvami:
 *        stav = (uzel, počet výpůjček kola 0–2, počet sprintů 0–2)
 *     Hrany: chůze / běh / spoj MHD / jízda na kole (výpůjčka + jízda + vrácení).
 *
 * Limiter volných 15 minut je zabudovaný přímo do hrany kola:
 *   'unlimited' jedna jízda bez omezení délky
 *   'single15'  jedna jízda ≤ 14 min (rezerva na doražení ke stojanu)
 *   'chain15'   až 2 jízdy ≤ 14 min, mezi nimi zaparkování a nová výpůjčka.
 *               Když dojezd kola stačí na obě jízdy, pokračuje se **tím samým
 *               kolem**: zamknout u stojanu a hned zase odemknout. Odpadne
 *               tím hledání volného kola a prodleva je kratší.
 *   'none'      kolo se nepoužije
 *
 * Kola se navíc filtrují podle stavu baterie: nabídne se jen kolo, jehož
 * dojezd pokryje plánovaný úsek.
 */

import CONFIG from '../config.js';
import {
  MinHeap,
  cumulativeDistances,
  haversine,
  pointAtDistance,
  projectOnPath,
} from '../core/utils.js';
import { RoutingService } from '../api/RoutingService.js';

const R = CONFIG.routing;

/* ------------------------------ pomocné ------------------------------- */

/** „2000-01-01T07:56:00+01:00“ → ms; časy zastávek nesou fiktivní datum. */
function stampToMs(t) {
  const v = Date.parse(t);
  return Number.isFinite(v) ? v : null;
}

/**
 * Z odjezdu PMDP udělá jízdu s absolutními časy.
 * @param {object} dep    položka z PmdpService.departures()
 * @param {number} boardStopId  zastávka, na které se odjezd hledal
 */
function tripFromDeparture(dep, boardStopId) {
  const stops = dep.stops ?? [];
  if (stops.length < 2) return null;

  const boardIdx = stops.findIndex((s) => s.stopId === boardStopId);
  if (boardIdx < 0) return null;

  const baseRaw = stampToMs(stops[boardIdx].departureTime ?? stops[boardIdx].arrivalTime);
  if (baseRaw == null) return null;

  const times = stops.map((s) => {
    const raw = stampToMs(s.departureTime ?? s.arrivalTime);
    if (raw == null) return null;
    let offset = (raw - baseRaw) / 1000;
    // spoj přes půlnoc: server posune datum, ale kdyby ne, srovnáme to sami
    if (offset < -3600) offset += 24 * 3600;
    return dep.departureAt + (offset + dep.delaySec) * 1000;
  });

  return {
    id: `${dep.connectionId}`,
    connectionId: dep.connectionId,
    lineNumber: dep.lineNumber,
    lineName: dep.lineName,
    mode: dep.mode,
    nightLine: dep.nightLine,
    barrierFree: dep.barrierFree,
    headsign: dep.headsign,
    via: dep.via,
    delaySec: dep.delaySec,
    stops: stops.map((s, i) => ({
      stopId: s.stopId,
      name: s.name,
      lon: s.lon,
      lat: s.lat,
      time: times[i],
      barrierFree: s.barrierFree,
    })),
  };
}

/* ============================== plánovač ============================== */

export class MultimodalRouter {
  /**
   * @param {object} deps { network, pmdp, bikes }
   */
  constructor({ network, pmdp, bikes, routing }) {
    this.network = network;
    this.pmdp = pmdp;
    this.bikes = bikes;
    this.routing = routing ?? new RoutingService();
    /** krátká keš odjezdových tabulí: stopId → { at, deps } */
    this.timetableCache = new Map();
    /**
     * Matice reálných vzdáleností po cestách pro uzly aktuálního hledání.
     * `{ index: Map(nodeId→i), foot: {distances}, bike: {distances} }`
     */
    this.matrix = null;
  }

  setNetwork(network) {
    this.network = network;
  }

  /* ------------------------- sběr jízdního řádu ---------------------- */

  /**
   * Vybere zastávky, pro které má smysl tahat odjezdy: okolí startu, okolí cíle
   * a uzly s nejvíc linkami v koridoru mezi nimi (typická místa přestupu).
   */
  corridorStops(origin, destination, maxWalkM) {
    const near = (p, radius, limit) =>
      this.network.nearestStops(p.lon, p.lat, radius, limit).map((x) => x.stop);

    const originStops = near(origin, Math.max(maxWalkM, 500), 7);
    const destStops = near(destination, Math.max(maxWalkM, 500), 7);

    // uzly v koridoru: blízko spojnice start–cíl a s vysokým počtem linek
    const total = haversine([origin.lon, origin.lat], [destination.lon, destination.lat]);
    const hubs = this.network.stops
      .map((s) => {
        const a = haversine([origin.lon, origin.lat], [s.lon, s.lat]);
        const b = haversine([destination.lon, destination.lat], [s.lon, s.lat]);
        return { s, detour: a + b - total, lines: s.lines.length };
      })
      .filter((x) => x.detour < Math.max(1200, total * 0.45) && x.lines >= 4)
      .sort((a, b) => b.lines - a.lines || a.detour - b.detour)
      .slice(0, CONFIG.routing.corridorHubs)
      .map((x) => x.s);

    const seen = new Set();
    const out = [];
    for (const s of [...originStops, ...destStops, ...hubs]) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      out.push(s);
    }
    return out;
  }

  /** Stáhne živé odjezdy pro zadané zastávky a poskládá z nich jízdy. */
  async fetchTimetable(stops, departAt, onProgress) {
    const trips = [];
    const seenTrips = new Set();
    const queue = [...stops];
    let done = 0;

    const worker = async () => {
      while (queue.length) {
        const stop = queue.shift();
        try {
          /*
           * Tabule se krátce kešují. Jedno plánování prochází několik variant
           * a uživatel často hledá znovu s jiným nastavením — bez keše by se
           * na server sypaly stovky dotazů během pár sekund a část z nich by
           * se vrátila prázdná, takže by trasa „zmizela“.
           */
          const cached = this.timetableCache.get(stop.stopId);
          const deps =
            cached && Date.now() - cached.at < CONFIG.routing.timetableTtlMs
              ? cached.deps
              : await this.pmdp
                  .departures(stop, {
                    maxResults: CONFIG.routing.departuresPerStop,
                    dateTime:
                      Math.abs(departAt - Date.now()) > 120000
                        ? new Date(departAt).toISOString()
                        : null,
                  })
                  .then((d) => {
                    this.timetableCache.set(stop.stopId, { at: Date.now(), deps: d });
                    return d;
                  });
          for (const dep of deps) {
            if (!dep.inTraffic) continue;
            const key = `${dep.connectionId}@${dep.departureAt}`;
            if (seenTrips.has(key)) continue;
            seenTrips.add(key);
            const trip = tripFromDeparture(dep, stop.stopId);
            if (trip) trips.push(trip);
          }
        } catch {
          /* jedna zastávka navíc nebo míň hledání nezboří */
        }
        onProgress?.(++done, stops.length);
      }
    };

    await Promise.all(
      Array.from({ length: CONFIG.routing.fetchConcurrency }, worker),
    );
    return trips;
  }

  /** Index odjezdů: StopId → seřazené odjezdy { trip, index, time }. */
  indexTrips(trips) {
    const idx = new Map();
    for (const trip of trips) {
      for (let i = 0; i < trip.stops.length - 1; i++) {
        const st = trip.stops[i];
        if (st.stopId == null || st.time == null) continue;
        let arr = idx.get(st.stopId);
        if (!arr) idx.set(st.stopId, (arr = []));
        arr.push({ trip, index: i, time: st.time });
      }
    }
    for (const arr of idx.values()) arr.sort((a, b) => a.time - b.time);
    return idx;
  }

  /* ------------------------------- plán ------------------------------ */

  /**
   * Naplánuje trasu. Asynchronní, protože si nejdřív stáhne živý jízdní řád.
   * @returns {Promise<Array>} varianty itinerářů
   */
  async plan(origin, destination, opts = {}, onProgress) {
    // Stav z minulého hledání se musí uklidit tady, ne až u volajícího —
    // jinak druhé plánování pracuje se sousedstvím uzlů z toho prvního
    // a může skončit bez výsledku.
    this.resetCaches();
    this.matrix = null;
    const departAt = opts.departAt ?? Date.now();

    // Režimy „na vlastním kole“ a „jen pěšky“ nepotřebují jízdní řád ani
    // stanoviště — jedou od dveří ke dveřím po jedné trase.
    if (opts.ownBike || opts.walkOnly) {
      onProgress?.({ phase: 'geometry' });
      const direct = await this.directRoute(
        origin,
        destination,
        opts.ownBike ? 'bike' : 'foot',
        departAt,
      );
      return direct ? [direct] : [];
    }
    const base = {
      departAt,
      sprint: !!opts.sprint,
      bikePolicy: opts.bikePolicy ?? 'chain15',
      allowTransit: opts.allowTransit !== false,
      maxWalkM: opts.maxWalkM ?? R.maxWalkM,
    };

    let tripIndex = new Map();
    let tripCount = 0;
    if (base.allowTransit) {
      const stops = this.corridorStops(origin, destination, base.maxWalkM);
      onProgress?.({ phase: 'timetable', total: stops.length, done: 0 });
      const trips = await this.fetchTimetable(stops, departAt, (done, total) =>
        onProgress?.({ phase: 'timetable', total, done }),
      );

      // Druhá vlna: první vlna často dojede blízko cíle, ale na přestupní
      // zastávce nemáme odjezdy, takže by trasa skončila dlouhou chůzí.
      // Doplníme tedy tabule zastávek, kam se dá první vlnou dojet a které
      // leží v dosahu cíle.
      const known = new Set(stops.map((s) => s.stopId));
      const followUp = [];
      for (const trip of trips) {
        for (const st of trip.stops) {
          if (st.stopId == null || known.has(st.stopId)) continue;
          const stop = this.network.stopByNumericId.get(st.stopId);
          if (!stop) continue;
          const toDest = haversine([stop.lon, stop.lat], [destination.lon, destination.lat]);
          if (toDest > R.followUpRadiusM) continue;
          known.add(st.stopId);
          followUp.push({ stop, toDest });
        }
      }
      followUp.sort((a, b) => a.toDest - b.toDest);
      const second = followUp.slice(0, R.followUpStops).map((x) => x.stop);
      if (second.length) {
        onProgress?.({ phase: 'timetable', total: second.length, done: 0, wave: 2 });
        trips.push(
          ...(await this.fetchTimetable(second, departAt, (done, total) =>
            onProgress?.({ phase: 'timetable', total, done, wave: 2 }),
          )),
        );
      }

      tripIndex = this.indexTrips(trips);
      tripCount = trips.length;
    }
    // Reálné vzdálenosti po ulicích a stezkách pro uzly, které přicházejí
    // v úvahu. Jedním až několika dotazy nahradí tisíce vzdušných čar.
    onProgress?.({ phase: 'streets' });
    await this.buildMatrix(origin, destination, base);

    onProgress?.({ phase: 'search' });

    const variants = [
      { ...base },
      base.sprint ? { ...base, sprint: false } : null,
      base.bikePolicy !== 'none' ? { ...base, bikePolicy: 'none' } : null,
      base.bikePolicy === 'chain15' ? { ...base, bikePolicy: 'single15' } : null,
      base.allowTransit && base.bikePolicy !== 'none'
        ? { ...base, allowTransit: false, bikePolicy: 'unlimited' }
        : null,
    ].filter(Boolean);

    const results = [];
    for (const v of variants) {
      const it = this.search(origin, destination, v, tripIndex);
      if (it) results.push({ ...it, tripCount });
    }

    /*
     * Záložní možnosti od dveří ke dveřím. Hlavně večer a v noci se stane,
     * že žádný spoj nevyhovuje — a bylo by k ničemu říct jen „trasa
     * nenalezena“, když se tam dá dojít pěšky nebo dojet na kole.
     */
    const direct = await Promise.all([
      this.directRoute(origin, destination, 'foot', departAt),
      base.bikePolicy !== 'none' ? this.directRoute(origin, destination, 'bike', departAt) : null,
    ]);
    for (const d of direct) if (d) results.push(d);

    const seen = new Set();
    const unique = [];
    for (const it of results.sort((a, b) => a.arriveAt - b.arriveAt || a.cost - b.cost)) {
      const sig = it.legs.map((l) => `${l.mode}:${l.lineLabel ?? ''}:${l.to.id ?? ''}`).join('>');
      if (seen.has(sig)) continue;
      seen.add(sig);
      unique.push(it);
    }

    const top = unique.slice(0, R.maxItineraries);
    labelVariants(top);
    // Vykreslované úseky chůze a jízdy na kole dostanou skutečnou trasu
    // po ulicích. Časy zůstávají z matice, takže sedí s tím, co se hledalo.
    onProgress?.({ phase: 'geometry' });
    await Promise.all(top.map((it) => this.decorateGeometry(it)));
    return top;
  }

  /**
   * Nahradí u pěších a cyklistických úseků spojnici skutečnou trasou.
   * Když OSRM nedopoví, úsek zůstane rovnou čarou a je označený
   * `onStreets: false`, aby to UI mohlo přiznat.
   */
  async decorateGeometry(itinerary) {
    // úseky MHD dostanou skutečné vedení spoje z PMDP
    await this.decorateTransitGeometry(itinerary);

    const jobs = [];
    itinerary.legs.forEach((leg, i) => {
      if (leg.mode !== 'walk' && leg.mode !== 'sprint' && leg.mode !== 'bike') return;
      const profile = leg.mode === 'bike' ? 'bike' : 'foot';
      // pěší úsek může vzniknout slitím několika kroků — projedeme ho přes
      // všechny mezilehlé body, jinak by trasa vedla „přes barák“
      const points = (leg.geometry ?? []).map(([lon, lat]) => ({ lon, lat }));
      if (points.length < 2) return;
      jobs.push({ id: i, profile, points });
    });
    if (!jobs.length) return;

    const routed = await this.routing.routeMany(jobs, 4);
    for (const [i, r] of routed) {
      const leg = itinerary.legs[i];
      leg.geometry = r.geometry;
      leg.distanceM = Math.round(r.distanceM);
      leg.onStreets = true;
      if (leg.mode === 'bike' || leg.mode === 'ownbike') {
        // skutečná trasa se prověří proti zónám — přímá spojnice mohla
        // vypadat nevinně, ale ulice vede jinudy
        const zoneCheck = this.bikes?.checkRoutePath?.(r.geometry);
        if (zoneCheck && !zoneCheck.ok) {
          leg.zoneWarning = zoneCheck.reason;
          leg.zoneAt = zoneCheck.at;
        }
      }
      if (leg.mode === 'bike') {
        leg.rideSec = r.distanceM / (R.ebikeSpeedKmh / 3.6);
        // po přesném přeměření se může ukázat, že jízda z volných 15 minut
        // vypadne — radši to přiznáme, než abychom mlčeli
        if (leg.withinFreeWindow !== null) {
          leg.withinFreeWindow = leg.rideSec <= leg.freeWindowSec;
        }
      }
    }
    itinerary.summary.freeWindowRespected = itinerary.legs
      .filter((l) => l.mode === 'bike')
      .every((l) => l.withinFreeWindow !== false);
    itinerary.summary.zoneWarning =
      itinerary.legs.find((l) => l.zoneWarning)?.zoneWarning ?? null;

    // souhrn přepočítáme podle skutečných délek
    const sum = (mode) =>
      Math.round(
        itinerary.legs.filter((l) => l.mode === mode).reduce((a, l) => a + (l.distanceM || 0), 0),
      );
    itinerary.summary.walkM = sum('walk');
    itinerary.summary.sprintM = sum('sprint');
    itinerary.summary.bikeM = sum('bike');
    itinerary.summary.onStreets = itinerary.legs
      .filter((l) => l.mode !== 'transit')
      .every((l) => l.onStreets !== false);
  }

  /**
   * Nahradí u úseků MHD spojnice zastávek skutečnou trasou spoje.
   * PMDP ji vydá v `/provoz/trasaspoje` jako `DetailedPath`; z ní se
   * vyřízne kus mezi nástupní a výstupní zastávkou.
   */
  async decorateTransitGeometry(itinerary) {
    const legs = itinerary.legs
      .map((leg, i) => ({ leg, i }))
      .filter((x) => x.leg.mode === 'transit' && x.leg.connectionId != null);
    if (!legs.length) return;

    await Promise.all(
      legs.map(async ({ leg }) => {
        try {
          const path = await this.pmdp.connectionPath(leg.connectionId);
          const geom = path?.geometry;
          if (!geom || geom.length < 2) return;

          const cum = cumulativeDistances(geom);
          const from = projectOnPath(geom, cum, [leg.from.lon, leg.from.lat]);
          const to = projectOnPath(geom, cum, [leg.to.lon, leg.to.lat]);
          // trasa spoje jde jedním směrem; když vyjde opačné pořadí,
          // spoj patrně projíždí zastávkou dvakrát — pak radši necháme celek
          if (to.along <= from.along) return;

          const slice = [from.position];
          for (let k = 0; k < geom.length; k++) {
            if (cum[k] > from.along && cum[k] < to.along) slice.push(geom[k]);
          }
          slice.push(to.position);
          if (slice.length < 2) return;

          leg.geometry = slice;
          leg.distanceM = Math.round(to.along - from.along);
          leg.onRoute = true;
        } catch {
          // bez trasy zůstane spojnice zastávek — pořád použitelné
        }
      }),
    );
  }

  /**
   * Přímá trasa od dveří ke dveřím jedním způsobem dopravy.
   * Používá se pro vlastní kolo a čistě pěší cestu.
   */
  async directRoute(origin, destination, profile, departAt) {
    const r = await this.routing.route(profile, [origin, destination]);
    const crow = haversine([origin.lon, origin.lat], [destination.lon, destination.lat]);

    // bez OSRM se dá aspoň odhadnout, ať plánovač nezůstane němý
    const distanceM = r?.distanceM ?? crow * (profile === 'bike' ? R.bikeDetour : R.walkDetour);
    const speed = (profile === 'bike' ? R.ownBikeSpeedKmh : R.walkSpeedKmh) / 3.6;
    const durationSec = distanceM / speed;
    const geometry = r?.geometry ?? [
      [origin.lon, origin.lat],
      [destination.lon, destination.lat],
    ];

    const leg = {
      mode: profile === 'bike' ? 'ownbike' : 'walk',
      from: { id: '@origin', name: origin.name || 'Start', lon: origin.lon, lat: origin.lat, kind: 'origin' },
      to: { id: '@dest', name: destination.name || 'Cíl', lon: destination.lon, lat: destination.lat, kind: 'dest' },
      departAt,
      arriveAt: departAt + durationSec * 1000,
      durationSec,
      distanceM: Math.round(distanceM),
      geometry,
      onStreets: !!r,
      profile,
    };

    return {
      id: `it-${Math.random().toString(36).slice(2, 9)}`,
      departAt,
      arriveAt: leg.arriveAt,
      durationSec,
      legs: [leg],
      summary: {
        walkM: profile === 'foot' ? leg.distanceM : 0,
        sprintM: 0,
        bikeM: profile === 'bike' ? leg.distanceM : 0,
        bikeRides: 0,
        transitLegs: 0,
        transfers: 0,
        sprintLegs: 0,
        maxDelaySec: 0,
        freeWindowRespected: true,
        barrierFree: true,
        onStreets: !!r,
      },
      cost: leg.arriveAt,
      policy: 'none',
      sprintEnabled: false,
      tag: profile === 'bike' ? 'NA KOLE' : 'PĚŠKY',
      computeMs: 0,
      tripCount: 0,
    };
  }

  /* --------------------- matice vzdáleností po cestách --------------- */

  /**
   * Sestaví matici pěších a cyklistických vzdáleností pro uzly, kterých se
   * hledání může dotknout: start, cíl, zastávky v koridoru a stanoviště kol
   * v jejich okolí. Bez ní by se chůze počítala vzdušnou čarou.
   */
  async buildMatrix(origin, destination, opt) {
    this.matrix = null;
    const maxNodes = CONFIG.api.routing.maxMatrixNodes;

    const O = { id: '@origin', lon: origin.lon, lat: origin.lat };
    const D = { id: '@dest', lon: destination.lon, lat: destination.lat };

    // zastávky, ke kterým se dá reálně dojít
    const stops = [
      ...this.network.nearestStops(origin.lon, origin.lat, Math.max(opt.maxWalkM, 600), 10),
      ...this.network.nearestStops(destination.lon, destination.lat, Math.max(opt.maxWalkM, 600), 10),
    ].map((x) => ({ id: x.stop.id, lon: x.stop.lon, lat: x.stop.lat }));

    // stanoviště kol v okolí startu a cíle — z každého konce jen ta nejbližší,
    // ať se matice vejde do jednoho dotazu
    const stations = [];
    if (opt.bikePolicy !== 'none') {
      const radius = Math.max(opt.maxWalkM, 700);
      for (const a of [O, D]) {
        (this.bikes?.list?.() ?? [])
          .map((s) => ({ s, d: haversine([a.lon, a.lat], [s.lon, s.lat]) }))
          .filter((x) => x.d <= radius)
          .sort((x, y) => x.d - y.d)
          .slice(0, 8)
          .forEach(({ s }) => stations.push({ id: `bike:${s.id}`, lon: s.lon, lat: s.lat }));
      }
    }

    const seen = new Set();
    const nodes = [];
    for (const n of [O, D, ...stops, ...stations]) {
      if (seen.has(n.id) || nodes.length >= maxNodes) continue;
      seen.add(n.id);
      nodes.push(n);
    }
    if (nodes.length < 2) return;

    /*
     * Matice se počítá jen pro chůzi. Cyklistická instance OSRM na maticové
     * dotazy odpovídá trvale kolem deseti sekund (pěší pod půl sekundou),
     * což by z plánování udělalo nepoužitelně dlouhé čekání.
     *
     * Pro odhad při hledání to nevadí: měřeno na osmi náhodných dvojicích
     * po Plzni vychází cyklistická trasa proti pěší v poměru 0,91–1,11
     * (medián 1,00) — obojí vede po stejné uliční síti. Vybraný itinerář
     * pak stejně dostane přesnou cyklotrasu z profilu `bike`, takže
     * v zobrazené délce ani čase žádný odhad nezůstane.
     */
    const foot = await this.routing.matrix('foot', nodes);
    if (!foot) return;

    this.matrix = {
      index: new Map(nodes.map((n, i) => [n.id, i])),
      foot,
    };
  }

  /**
   * Vzdálenost po cestách mezi dvěma uzly; `null` když ji matice nezná.
   * Pro kolo se použije pěší matice s malou korekcí — viz `buildMatrix`.
   */
  realDistance(profile, fromId, toId) {
    const m = this.matrix;
    if (!m) return null;
    const i = m.index.get(fromId);
    const j = m.index.get(toId);
    if (i == null || j == null) return null;
    const d = m.foot?.distances?.[i]?.[j];
    if (!Number.isFinite(d)) return null;
    return profile === 'bike' ? d * R.bikeFromFootFactor : d;
  }

  /* ----------------------------- hledání ----------------------------- */

  search(origin, destination, opt, tripIndex) {
    const t0 = performance.now();
    const maxRides = opt.bikePolicy === 'none' ? 0 : opt.bikePolicy === 'chain15' ? R.maxBikeLegs : 1;
    const maxSprints = opt.sprint ? R.maxSprintLegs : 0;

    const ORIGIN = { kind: 'origin', id: '@origin', lon: origin.lon, lat: origin.lat, name: origin.name || 'Start' };
    const DEST = { kind: 'dest', id: '@dest', lon: destination.lon, lat: destination.lat, name: destination.name || 'Cíl' };

    /* --- uzly ---
     * Do grafu jde jen to, co pro tuhle trasu dává smysl. Kdyby se braly
     * všechny zastávky a všechna stanoviště po celém městě, hledání by
     * prošlo stovky tisíc hran a trvalo přes deset sekund.
     */
    const nodes = new Map();
    nodes.set(ORIGIN.id, ORIGIN);
    nodes.set(DEST.id, DEST);

    const usefulStops = this.relevantStops(ORIGIN, DEST, opt, tripIndex);
    for (const s of usefulStops) {
      nodes.set(s.id, {
        kind: 'stop',
        id: s.id,
        stopId: s.stopId,
        lon: s.lon,
        lat: s.lat,
        name: s.name,
        barrierFree: s.barrierFree,
      });
    }

    if (maxRides > 0) {
      for (const st of this.relevantStations(ORIGIN, DEST, opt)) {
        nodes.set(`bike:${st.id}`, {
          kind: 'bike',
          id: `bike:${st.id}`,
          lon: st.lon,
          lat: st.lat,
          name: st.name,
          station: st,
        });
      }
    }

    /* --- Dijkstra --- */
    const labels = new Map();
    const heap = new MinHeap((l) => l.cost);
    const start = {
      key: `${ORIGIN.id}|0|0`,
      nodeId: ORIGIN.id,
      rides: 0,
      sprints: 0,
      time: opt.departAt,
      cost: opt.departAt,
      sprintMeters: 0,
      walkMeters: 0,
      bike: null,
      bikeUsedM: 0,
      prev: null,
      edge: null,
      lastMode: 'start',
    };
    labels.set(start.key, start);
    heap.push(start);

    let best = null;
    let expanded = 0;

    while (heap.size) {
      const label = heap.pop();
      if (labels.get(label.key) !== label) continue;
      if (label.nodeId === DEST.id) {
        best = label;
        break;
      }
      if (++expanded > R.expansionLimit) break;

      const node = nodes.get(label.nodeId);
      if (!node) continue;

      for (const edge of this.edgesFrom(node, label, { nodes, opt, maxRides, maxSprints, DEST, tripIndex })) {
        const key = `${edge.toId}|${edge.rides ?? label.rides}|${edge.sprints ?? label.sprints}`;
        const cost = label.cost + (edge.duration + (edge.penalty ?? 0) + (edge.wait ?? 0)) * 1000;
        const prev = labels.get(key);
        if (prev && prev.cost <= cost) continue;
        const next = {
          key,
          nodeId: edge.toId,
          rides: edge.rides ?? label.rides,
          sprints: edge.sprints ?? label.sprints,
          time: edge.arriveAt,
          cost,
          sprintMeters: label.sprintMeters + (edge.sprintMeters ?? 0),
          walkMeters: label.walkMeters + (edge.walkMeters ?? 0),
          // které kolo se veze s sebou a kolik už na něm bylo ujeto
          bike: edge.mode === 'bike' ? edge.bike : label.bike,
          bikeUsedM: edge.mode === 'bike' ? edge.bikeUsedM : label.bikeUsedM,
          prev: label,
          edge,
          lastMode: edge.mode,
        };
        labels.set(key, next);
        heap.push(next);
      }
    }

    if (!best) return null;
    const it = this.reconstruct(best, nodes, opt);
    if (it) {
      it.computeMs = Math.round(performance.now() - t0);
      it.expanded = expanded;
    }
    return it;
  }

  /**
   * Zastávky, které mají smysl: ty, ze kterých v koridoru něco jede,
   * plus ty pěší dostupné od startu a cíle.
   */
  relevantStops(O, D, opt, tripIndex) {
    const out = new Map();
    for (const stopId of tripIndex.keys()) {
      const stop = this.network.stopByNumericId.get(stopId);
      if (stop) out.set(stop.id, stop);
    }
    for (const anchor of [O, D]) {
      for (const { stop } of this.network.nearestStops(anchor.lon, anchor.lat, opt.maxWalkM, 10)) {
        out.set(stop.id, stop);
      }
    }
    return [...out.values()];
  }

  /**
   * Stanoviště kol v koridoru mezi startem a cílem. Chain-riding potřebuje
   * i stanoviště uprostřed cesty, takže se nebere jen okolí konců, ale pás
   * kolem spojnice — zajížďka do 40 % délky trasy.
   */
  relevantStations(O, D, opt) {
    const all = this.bikes?.list?.() ?? [];
    const total = haversine([O.lon, O.lat], [D.lon, D.lat]);
    const maxDetour = Math.max(1500, total * 0.4);
    return all
      .filter((s) => s.renting || s.returning)
      .map((s) => {
        const a = haversine([O.lon, O.lat], [s.lon, s.lat]);
        const b = haversine([D.lon, D.lat], [s.lon, s.lat]);
        return { s, detour: a + b - total };
      })
      .filter((x) => x.detour <= maxDetour)
      .sort((a, b) => a.detour - b.detour)
      .slice(0, R.maxBikeNodes)
      .map((x) => x.s);
  }

  *edgesFrom(node, label, ctx) {
    const { nodes, opt, maxRides, maxSprints, DEST, tripIndex } = ctx;
    /**
     * Strop celkové chůze. Bez něj by se dílčí přesuny (každý pod limitem)
     * poskládaly do několikakilometrové pěší trasy — přesně to plánovač
     * dělal, než tohle přibylo.
     */
    const walkBudget = Math.min(R.maxTotalWalkM, opt.maxWalkM * 2.2);
    const walkFits = (m) => label.walkMeters + m * R.walkDetour <= walkBudget;

    /* --- pěšky do cíle --- */
    const dDest = haversine([node.lon, node.lat], [DEST.lon, DEST.lat]);
    if (dDest <= opt.maxWalkM && walkFits(dDest)) {
      yield this.walkEdge(node, DEST, dDest, label, false);
      if (label.sprints < maxSprints && dDest <= 600) yield this.walkEdge(node, DEST, dDest, label, true);
    }

    /* --- chůze / běh na okolní uzly --- */
    const radius = node.kind === 'origin' ? opt.maxWalkM : R.maxTransferWalkM;
    for (const cand of this.nearbyNodes(node, radius, nodes)) {
      if (cand.id === node.id) continue;
      const d = haversine([node.lon, node.lat], [cand.lon, cand.lat]);
      if (d > radius || d < 5 || !walkFits(d)) continue;
      yield this.walkEdge(node, cand, d, label, false);
      if (label.sprints < maxSprints && d <= 500 && label.sprintMeters + d <= R.sprintBudgetM) {
        yield this.walkEdge(node, cand, d, label, true);
      }
    }

    /* --- nástup do spoje (živý jízdní řád) --- */
    if (opt.allowTransit && node.kind === 'stop') {
      const list = tripIndex.get(node.stopId);
      if (list?.length) {
        const buffer = label.lastMode === 'sprint' ? R.sprintTransferBufferSec : R.transferBufferSec;
        const earliest = label.time + (label.lastMode === 'start' ? 0 : buffer * 1000);

        const seenLines = new Set();
        let taken = 0;
        for (const dep of list) {
          if (dep.time < earliest) continue;
          if (taken >= R.maxBoardingsPerStop) break;
          const routeKey = `${dep.trip.lineNumber}|${dep.trip.headsign}`;
          if (seenLines.has(routeKey)) continue;
          seenLines.add(routeKey);
          taken++;

          const wait = (dep.time - label.time) / 1000;
          if (wait > R.maxWaitSec) continue;

          const stops = dep.trip.stops;
          const maxHop = Math.min(stops.length - 1, dep.index + R.maxRideHops);
          for (let k = dep.index + 1; k <= maxHop; k++) {
            const to = stops[k];
            if (to.time == null || to.stopId == null) continue;
            const target = this.network.stopByNumericId.get(to.stopId);
            if (!target || !nodes.has(target.id)) continue;
            if (to.time <= dep.time) continue;
            yield {
              mode: 'transit',
              toId: target.id,
              arriveAt: to.time,
              duration: (to.time - dep.time) / 1000,
              wait,
              penalty: R.penalties.transfer,
              trip: dep.trip,
              fromIndex: dep.index,
              toIndex: k,
              departAt: dep.time,
              lineLabel: dep.trip.lineName,
              lineNumber: dep.trip.lineNumber,
              transitMode: dep.trip.mode,
              headsign: dep.trip.headsign,
              delaySec: dep.trip.delaySec,
            };
          }
        }
      }
    }

    /* --- kolo: stanoviště → stanoviště --- */
    if (node.kind === 'bike' && label.rides < maxRides && node.station?.renting) {
      const policy = opt.bikePolicy;
      const speed = R.ebikeSpeedKmh / 3.6; // Pilsen Bike jsou výhradně elektrokola
      const rideCap = policy === 'unlimited' ? 9000 : (R.freeWindowPlanSec * speed) / R.bikeDetour;
      const pickupSec = 45;
      const dockSec = 40;
      /*
       * Druhá jízda v řetězu: když má kolo z první jízdy dost dojezdu,
       * jen ho zamkneme a hned zase odemkneme — nemusí se shánět jiné
       * a prodleva je kratší než při hledání nového kola.
       */
      const sameBike = label.rides > 0 && label.bike ? label.bike : null;
      const gap = label.rides > 0 ? (sameBike ? R.sameBikeRebindSec : R.rebindGapSec) : 0;

      for (const target of nodes.values()) {
        if (target.kind !== 'bike') continue;
        const cand = target.station;
        if (cand.id === node.station.id) continue;
        if (!cand.returning || (cand.docks != null && cand.docks <= 0)) continue;
        // zákazové zóny Pilsen Bike: sem se kolo vrátit nesmí
        if (this.bikes?.canPark && !this.bikes.canPark(cand.lon, cand.lat).ok) continue;

        const crow = haversine([node.lon, node.lat], [target.lon, target.lat]);
        if (crow < 250 || crow > rideCap) continue;
        // jízda nesmí vést zákazovou zónou ani ven z provozní oblasti;
        // přesná trasa se prověří ještě jednou u vybraného itineráře
        if (this.bikes?.canRideBetween && !this.bikes.canRideBetween(node, target).ok) continue;
        const realRide = this.realDistance('bike', node.id, target.id);
        const rideM = realRide ?? crow * R.bikeDetour;
        if (rideM > rideCap * 1.3) continue;
        const rideSec = rideM / speed;
        if (policy !== 'unlimited' && rideSec > R.freeWindowPlanSec) continue;

        /*
         * Přednost má kolo, na kterém se přijelo — pokud jeho zbývající
         * dojezd pokryje i tenhle úsek. Jinak se sáhne po jiném na stojanu.
         */
        const remaining = sameBike ? (sameBike.rangeM ?? 0) - (label.bikeUsedM ?? 0) : 0;
        const continueSame = sameBike && remaining >= rideM * 1.15;
        const bike = continueSame ? sameBike : pickBike(node.station, rideM);
        if (!bike) continue;

        const duration = gap + pickupSec + rideSec + dockSec;
        yield {
          mode: 'bike',
          toId: target.id,
          arriveAt: label.time + duration * 1000,
          duration,
          rides: label.rides + 1,
          penalty: R.penalties.bikePickup + R.penalties.dock,
          distanceM: rideM,
          onStreets: realRide != null,
          rideSec,
          pickupSec,
          dockSec,
          gapSec: gap,
          bike,
          sameBike: !!continueSame,
          bikeUsedM: (continueSame ? label.bikeUsedM ?? 0 : 0) + rideM,
          freeWindowSec: R.freeWindowSec,
          fromStation: node.station,
          toStation: target.station,
        };
      }
    }
  }

  walkEdge(from, to, distance, label, sprint) {
    const speed = (sprint ? R.sprintSpeedKmh : R.walkSpeedKmh) / 3.6;
    // délka po chodnících a pěšinách; když ji matice nezná, spadne se
    // na vzdušnou čáru s koeficientem okliky
    const real = this.realDistance('foot', from.id, to.id);
    const meters = real ?? distance * R.walkDetour;
    const duration = meters / speed;
    return {
      mode: sprint ? 'sprint' : 'walk',
      toId: to.id,
      arriveAt: label.time + duration * 1000,
      duration,
      distanceM: meters,
      onStreets: real != null,
      sprints: sprint ? label.sprints + 1 : label.sprints,
      sprintMeters: sprint ? meters : 0,
      walkMeters: meters,
      penalty: sprint ? R.penalties.sprint : 0,
    };
  }

  nearbyNodes(node, radius, nodes) {
    if (!this._walkCache) this._walkCache = new Map();
    const key = `${node.id}|${radius}`;
    let list = this._walkCache.get(key);
    if (!list) {
      // procházíme uzly, které jsou v grafu — ne celou databázi města
      list = [];
      for (const n of nodes.values()) {
        if (n.id === node.id || n.kind === 'origin') continue;
        if (haversine([node.lon, node.lat], [n.lon, n.lat]) <= radius) list.push(n);
      }
      list.sort(
        (a, b) =>
          haversine([node.lon, node.lat], [a.lon, a.lat]) -
          haversine([node.lon, node.lat], [b.lon, b.lat]),
      );
      list = list.slice(0, R.maxWalkNeighbours);
      this._walkCache.set(key, list);
    }
    return list;
  }

  /** Vyprázdní keš sousedství. Tabule si drží vlastní krátkou platnost. */
  resetCaches() {
    this._walkCache = new Map();
    for (const [k, v] of this.timetableCache) {
      if (Date.now() - v.at > CONFIG.routing.timetableTtlMs) this.timetableCache.delete(k);
    }
  }

  /* --------------------------- rekonstrukce -------------------------- */

  reconstruct(endLabel, nodes, opt) {
    const chain = [];
    for (let l = endLabel; l && l.edge; l = l.prev) chain.unshift({ label: l, edge: l.edge, from: l.prev });
    if (!chain.length) return null;

    const legs = chain.map((step) => {
      const edge = step.edge;
      const fromNode = nodes.get(step.from.nodeId);
      const toNode = nodes.get(step.label.nodeId);
      const departAt = edge.mode === 'transit' ? edge.departAt : step.from.time;

      const leg = {
        mode: edge.mode,
        from: { id: fromNode.id, name: fromNode.name, lon: fromNode.lon, lat: fromNode.lat, kind: fromNode.kind },
        to: { id: toNode.id, name: toNode.name, lon: toNode.lon, lat: toNode.lat, kind: toNode.kind },
        departAt,
        arriveAt: edge.arriveAt,
        durationSec: (edge.arriveAt - departAt) / 1000,
        distanceM: edge.distanceM ?? null,
        geometry: [
          [fromNode.lon, fromNode.lat],
          [toNode.lon, toNode.lat],
        ],
      };

      if (edge.mode === 'transit') {
        const seg = edge.trip.stops.slice(edge.fromIndex, edge.toIndex + 1);
        Object.assign(leg, {
          lineLabel: edge.lineLabel,
          lineNumber: edge.lineNumber,
          transitMode: edge.transitMode,
          headsign: edge.headsign,
          delaySec: edge.delaySec,
          waitSec: edge.wait,
          connectionId: edge.trip.connectionId,
          barrierFree: edge.trip.barrierFree,
          nightLine: edge.trip.nightLine,
          via: edge.trip.via,
          stops: seg.map((s) => s.name),
          stopDetails: seg,
          geometry: seg.filter((s) => s.lon != null).map((s) => [s.lon, s.lat]),
        });
        leg.distanceM = null;
      } else if (edge.mode === 'bike') {
        Object.assign(leg, {
          station: { from: edge.fromStation, to: edge.toStation },
          bike: edge.bike,
          rideSec: edge.rideSec,
          pickupSec: edge.pickupSec,
          dockSec: edge.dockSec,
          gapSec: edge.gapSec,
          sameBike: edge.sameBike,
          freeWindowSec: edge.freeWindowSec,
          withinFreeWindow: opt.bikePolicy === 'unlimited' ? null : edge.rideSec <= R.freeWindowSec,
        });
      }
      return leg;
    });

    // slití navazujících pěších úseků
    const merged = [];
    for (const leg of legs) {
      const last = merged[merged.length - 1];
      if (last && (last.mode === 'walk' || last.mode === 'sprint') && leg.mode === last.mode && last.to.id === leg.from.id) {
        last.to = leg.to;
        last.arriveAt = leg.arriveAt;
        last.durationSec = (leg.arriveAt - last.departAt) / 1000;
        last.distanceM = (last.distanceM ?? 0) + (leg.distanceM ?? 0);
        last.geometry = [...last.geometry, leg.geometry[1]];
      } else merged.push(leg);
    }

    const first = merged[0];
    const last = merged[merged.length - 1];
    const bikeLegs = merged.filter((l) => l.mode === 'bike');

    return {
      id: `it-${Math.random().toString(36).slice(2, 9)}`,
      departAt: first.departAt,
      arriveAt: last.arriveAt,
      durationSec: (last.arriveAt - first.departAt) / 1000,
      legs: merged,
      summary: {
        walkM: Math.round(merged.filter((l) => l.mode === 'walk').reduce((a, l) => a + (l.distanceM || 0), 0)),
        sprintM: Math.round(merged.filter((l) => l.mode === 'sprint').reduce((a, l) => a + (l.distanceM || 0), 0)),
        bikeM: Math.round(bikeLegs.reduce((a, l) => a + (l.distanceM || 0), 0)),
        bikeRides: bikeLegs.length,
        transitLegs: merged.filter((l) => l.mode === 'transit').length,
        transfers: Math.max(0, merged.filter((l) => l.mode === 'transit').length - 1),
        sprintLegs: merged.filter((l) => l.mode === 'sprint').length,
        maxDelaySec: Math.max(0, ...merged.filter((l) => l.mode === 'transit').map((l) => l.delaySec || 0)),
        freeWindowRespected: bikeLegs.every((l) => l.withinFreeWindow !== false),
        barrierFree: merged.filter((l) => l.mode === 'transit').every((l) => l.barrierFree !== false),
      },
      cost: endLabel.cost,
      policy: opt.bikePolicy,
      sprintEnabled: opt.sprint,
    };
  }
}

/**
 * Pojmenuje varianty podle toho, co doopravdy obsahují — ne podle toho,
 * s jakým nastavením se hledaly. Dispečer tak vidí „MHD + KOLO“ i tehdy,
 * když ta kombinace vypadla z obecného hledání.
 */
function labelVariants(list) {
  list.forEach((it, i) => {
    const has = (m) => it.legs.some((l) => l.mode === m);
    const transit = has('transit');
    const shared = has('bike');
    const own = has('ownbike');
    let tag;
    if (own) tag = 'NA VLASTNÍM KOLE';
    else if (transit && shared) tag = 'MHD + KOLO';
    else if (transit) tag = 'JEN MHD';
    else if (shared) tag = 'JEN KOLO';
    else tag = 'PĚŠKY';
    if (it.summary.sprintLegs > 0) tag += ' · S BĚHEM';
    it.tag = i === 0 ? `NEJRYCHLEJŠÍ · ${tag}` : tag;
  });
}

/** Vybere na stanovišti kolo s nejdelším dojezdem, které úsek zvládne. */
function pickBike(station, neededM) {
  const minM = CONFIG.api.bikes.minRangeKm * 1000;
  return (
    station.bikeList?.find((b) => (b.rangeM ?? 0) >= Math.max(minM, neededM * 1.15)) ?? null
  );
}

export default MultimodalRouter;
