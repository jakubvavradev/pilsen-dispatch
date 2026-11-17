/**
 * PmdpService — real data from the Pilsen city transport company (PMDP)
 * =====================================================================
 *
 * All endpoints below are public and send `Access-Control-Allow-Origin: *`,
 * so they are read straight from the browser without a proxy. Verified against live traffic.
 *
 *   GET  /zastavky/zastavky        → database of 325 stops: name, coordinates,
 *                                    accessibility, complete list of lines
 *                                    and their directions
 *   POST /odjezdy/vyhledat         → stop departure board with LIVE
 *                                    delay and the full route of each trip
 *   POST /provoz/linkovevedeni     → official line geometry (route sections
 *                                    + positions of stop markers)
 *   POST /provoz/trasaspoje        → route of a specific trip including stops
 *        /signalr (provozHub)      → LIVE vehicle positions (SignalR long-polling):
 *                                    position, bearing, delay, line, course,
 *                                    next stop, air conditioning
 *
 * Traction: 1 = tram, 2 = trolleybus, 3 = bus.
 */

import bus from '../core/EventBus.js';
import CONFIG from '../config.js';
import { cache, fetchWithTimeout, haversine } from '../core/utils.js';

const FEED_ID = 'transit';

/** TractionType from PMDP → transport mode in the app. */
export function tractionMode(t) {
  return { 1: 'tram', 2: 'trolleybus', 3: 'bus' }[t] ?? 'bus';
}

/**
 * POSTs are sent as `application/x-www-form-urlencoded` with dot
 * notation for nested fields (`Stop.StopId=46`). This is not arbitrary:
 * a JSON body would trigger a CORS preflight (OPTIONS) from the browser, which the
 * server answers with a redirect — and redirects on a preflight are forbidden.
 * A form-encoded POST, on the other hand, is a "simple request", passes without a preflight
 * and ASP.NET binds the nested objects on its own.
 */
const formHeaders = { 'Content-Type': 'application/x-www-form-urlencoded' };

/** Flattens an object into dot notation for the ASP.NET model binder. */
function toForm(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) continue;
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'object' && !Array.isArray(v)) toForm(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

/* ====================================================================== */
/*  SignalR 2.x (classic) — minimalist long-polling client                */
/* ====================================================================== */
/**
 * PMDP runs on the old ASP.NET SignalR, which has no official ESM client.
 * The protocol is simple, though, and fetch is enough for it:
 *
 *   negotiate → connect → start → send(Registrace) → poll → poll → …
 *
 * In response to a poll the server returns messages `{ H: hub, M: method, A: [arguments] }`.
 * We care about `updateTraffic` with the array of vehicles.
 */
class SignalRClient {
  constructor(baseUrl, hubName, { onMessage, onState }) {
    this.base = baseUrl.replace(/\/$/, '');
    this.hub = hubName;
    this.onMessage = onMessage;
    this.onState = onState ?? (() => {});
    this.connectionData = JSON.stringify([{ name: hubName.toLowerCase() }]);
    this.token = null;
    this.messageId = '';
    this.running = false;
    this.groupsToken = '';
    this.invocationId = 0;
    this.failures = 0;
    /** cancels the running long-poll on shutdown so nothing hangs around after leaving the page */
    this.abort = null;
  }

  qs(extra = {}) {
    return new URLSearchParams({
      transport: 'longPolling',
      clientProtocol: '2.1',
      connectionToken: this.token ?? '',
      connectionData: this.connectionData,
      ...extra,
    }).toString();
  }

  async start() {
    this.running = true;
    const neg = await fetchWithTimeout(
      `${this.base}/negotiate?clientProtocol=2.1&connectionData=${encodeURIComponent(this.connectionData)}`,
      { cache: 'no-store' },
      15000,
      1,
    ).then((r) => r.json());

    this.token = neg.ConnectionToken;
    this.keepAlive = (neg.KeepAliveTimeout ?? 20) * 1000;

    await fetchWithTimeout(`${this.base}/connect?${this.qs()}`, { cache: 'no-store' }, 20000, 0)
      .then((r) => r.json())
      .then((d) => {
        if (d.C) this.messageId = d.C;
      });
    await fetchWithTimeout(`${this.base}/start?${this.qs()}`, { cache: 'no-store' }, 15000, 0);

    this.onState('connected');
    this.pump();
  }

  /** Invokes a server-side hub method. */
  async invoke(method, args = []) {
    if (!this.token) throw new Error('SignalR is not connected');
    const body = new URLSearchParams({
      data: JSON.stringify({ H: this.hub.toLowerCase(), M: method, A: args, I: this.invocationId++ }),
    });
    const res = await fetchWithTimeout(
      `${this.base}/send?${this.qs()}`,
      {
        method: 'POST',
        body,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      },
      20000,
      1,
    );
    return res.json();
  }

  /** Infinite long-polling loop. */
  async pump() {
    while (this.running) {
      try {
        this.abort = new AbortController();
        const res = await fetchWithTimeout(
          `${this.base}/poll?${this.qs({ messageId: this.messageId, groupsToken: this.groupsToken })}`,
          { method: 'POST', cache: 'no-store', signal: this.abort.signal },
          125000, // the server holds the connection for up to ~110 s
          0,
        );
        const data = await res.json();
        if (data.C) this.messageId = data.C;
        if (data.G) this.groupsToken = data.G;
        for (const msg of data.M ?? []) {
          this.onMessage(msg.M, msg.A ?? []);
        }
        this.failures = 0;
      } catch (err) {
        if (!this.running) return;
        this.failures++;
        this.onState('error', err);
        if (this.failures >= 3) {
          // the connection is gone — rebuild it from negotiate
          this.onState('reconnecting');
          await new Promise((r) => setTimeout(r, 3000));
          try {
            await this.start();
            return;
          } catch {
            await new Promise((r) => setTimeout(r, 5000));
          }
        } else {
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
    }
  }

  stop() {
    this.running = false;
    try {
      this.abort?.abort();
    } catch {
      /* may have already finished */
    }
    if (this.token) {
      // the browser may not manage to send the request, hence keepalive
      fetch(`${this.base}/abort?${this.qs()}`, { method: 'POST', keepalive: true }).catch(() => {});
    }
  }
}

/* ====================================================================== */
/*  PmdpService                                                           */
/* ====================================================================== */

export class PmdpService {
  constructor() {
    this.base = CONFIG.api.pmdp.base;
    /** @type {Array} raw stop database */
    this.rawStops = [];
    /** @type {Map<number, object>} StopId → stop */
    this.stopById = new Map();
    /** @type {Map<number, object>} line number → { name, mode, nightLine, barrierFree } */
    this.lines = new Map();
    /** @type {Map<number, object>} line number → geometry from linkovevedeni */
    this.lineGeometry = new Map();
    /** @type {Map<number, object>} ConnectionId → trip route */
    this.pathCache = new Map();
    this.vehicles = [];
    this.hub = null;
    this.lastUpdate = 0;
    this.watchdog = null;
  }

  /* ----------------------------- stops ------------------------------- */

  /**
   * Official stop database. Contains everything the spec requires:
   * the real name (no "untitled"), accessibility, coordinates
   * of individual markers and a complete list of serving lines with directions.
   */
  async loadStops() {
    const key = 'pilsen.pmdp.stops.v1';
    let raw = cache.get(key, 12 * 3600 * 1000);
    if (!raw) {
      const res = await fetchWithTimeout(`${this.base}/zastavky/zastavky`, { headers: { Accept: 'application/json' } }, 25000, 1);
      raw = await res.json();
      cache.set(key, raw);
    }

    this.rawStops = raw;
    this.stopById.clear();
    this.lines.clear();

    for (const s of raw) {
      const p = s.Placement ?? {};
      if (p.Latitude == null || p.Longitude == null) continue;
      const lineList = (s.Lines ?? []).map((entry) => {
        const l = entry.Line ?? {};
        if (l.Number != null && !this.lines.has(l.Number)) {
          this.lines.set(l.Number, {
            number: l.Number,
            name: l.Name,
            mode: tractionMode(l.TractionType),
            tractionType: l.TractionType,
            nightLine: !!l.IsNightConnection,
            barrierFree: l.IsBarrierFree,
          });
        }
        return {
          number: l.Number,
          name: l.Name,
          mode: tractionMode(l.TractionType),
          nightLine: !!l.IsNightConnection,
          directions: (entry.Directions ?? []).map((d) => ({
            from: d.StartName,
            to: d.DestinationName,
            opposite: !!d.IsOppositeDirection,
            tariffNumber: d.TariffNumber,
          })),
        };
      });

      const stop = {
        id: `pmdp:${p.StopId}`,
        stopId: p.StopId,
        cisNumber: s.Number ?? p.CISJRNumber,
        name: s.Name,
        lon: p.Longitude,
        lat: p.Latitude,
        position: [p.Longitude, p.Latitude],
        barrierFree: !!s.IsBarrierFree,
        placement: p,
        /** individual markers (platforms) */
        markers: (s.Markers ?? [])
          .filter((m) => m.Latitude != null)
          .map((m) => ({ lon: m.Longitude, lat: m.Latitude, code: m.MarkerCode })),
        lines: lineList,
        lineNames: lineList.map((l) => l.name),
        modes: [...new Set(lineList.map((l) => l.mode))],
        source: 'pmdp',
      };
      this.stopById.set(p.StopId, stop);
    }

    const stops = [...this.stopById.values()];
    bus.emit('boot:log', {
      text: `PMDP: ${stops.length} stops, ${this.lines.size} lines (unnamed: ${stops.filter((s) => !s.name).length})`,
      level: 'ok',
    });
    bus.emit('feed:status', { id: 'stops', state: 'ok', count: stops.length, detail: 'jizdnirady.pmdp.cz' });
    return stops;
  }

  get stops() {
    return [...this.stopById.values()];
  }

  /** Nearest stops to a point. */
  nearestStops(lon, lat, limit = 6, maxM = 900) {
    return this.stops
      .map((s) => ({ stop: s, d: haversine([lon, lat], [s.lon, s.lat]) }))
      .filter((x) => x.d <= maxM)
      .sort((a, b) => a.d - b.d)
      .slice(0, limit);
  }

  /* ------------------------- departure board ------------------------- */

  /**
   * Live departure board of a stop. Also returns the full routes of trips, so
   * a single query yields both the board and the basis for the planner.
   */
  async departures(stop, { maxResults = 12, dateTime = null } = {}) {
    const placement = stop.placement ?? {
      StopId: stop.stopId,
      CISJRNumber: stop.cisNumber ?? null,
      MarkerCode: null,
      Latitude: stop.lat,
      Longitude: stop.lon,
      MapyCzPoiType: null,
    };
    const res = await fetchWithTimeout(
      `${this.base}/odjezdy/vyhledat`,
      {
        method: 'POST',
        headers: formHeaders,
        body: toForm({
          Stop: placement,
          DateAndTime: dateTime,
          MaxResults: maxResults,
          FullResults: true,
        }),
      },
      20000,
      1,
    );
    const data = await res.json();
    return (data ?? []).map((d) => ({
      connectionId: d.ConnectionId?.ConnectionId,
      connectionNumber: d.ConnectionId?.ConnectionNumber,
      inTraffic: d.ConnectionId?.InTraffic !== false,
      lineNumber: d.Line?.Number,
      lineName: d.Line?.Name,
      mode: tractionMode(d.Line?.TractionType),
      nightLine: !!d.Line?.IsNightConnection,
      barrierFree: d.Line?.IsBarrierFree,
      departureAt: Date.parse(d.DepartureTime),
      headsign: d.LastStopName,
      via: d.AdditionalInformation ?? '',
      /** PMDP publishes delay in minutes; it is converted to seconds right here */
      delaySec: (d.DelayMin ?? 0) * 60,
      delayMin: d.DelayMin ?? 0,
      leavingInMin: d.LeavingInMin,
      stops: (d.Stops ?? []).map((s) => ({
        stopId: s.Placement?.StopId,
        name: s.Name,
        lon: s.Placement?.Longitude,
        lat: s.Placement?.Latitude,
        arrivalTime: s.ArrivalTime,
        departureTime: s.DepartureTime,
        distanceM: s.DistanceM,
        barrierFree: !!s.IsBarrierFree,
        lines: (s.StopLines ?? []).map((l) => ({ name: l.Name, mode: tractionMode(l.TractionType) })),
      })),
    }));
  }

  /**
   * Information texts for a stop — closures, relocations, temporary changes.
   * PMDP publishes them separately from departures; when nothing is going on, it returns an empty array.
   */
  async stopInfoTexts(stop) {
    const placement = stop.placement ?? { StopId: stop.stopId, Latitude: stop.lat, Longitude: stop.lon };
    const res = await fetchWithTimeout(
      `${this.base}/odjezdy/infotextyzastavky`,
      { method: 'POST', headers: formHeaders, body: toForm({ Stop: placement }) },
      15000,
      1,
    );
    const data = await res.json();
    if (!Array.isArray(data)) return [];
    return data.map((t) => ({
      title: t.Title ?? t.Nadpis ?? null,
      text: t.Text ?? t.Message ?? (typeof t === 'string' ? t : JSON.stringify(t)),
      from: t.ValidFrom ? Date.parse(t.ValidFrom) : null,
      to: t.ValidTo ? Date.parse(t.ValidTo) : null,
    }));
  }

  /* --------------------------- geometry ------------------------------ */

  /** Official line route (sections + stop markers with direction). */
  async lineRoute(lineNumber, date = new Date()) {
    if (this.lineGeometry.has(lineNumber)) return this.lineGeometry.get(lineNumber);
    const day = date.toISOString().slice(0, 10);
    const key = `pilsen.pmdp.line.${lineNumber}.${day}`;
    let data = cache.get(key, 12 * 3600 * 1000);
    if (!data) {
      const res = await fetchWithTimeout(
        `${this.base}/provoz/linkovevedeni`,
        { method: 'POST', headers: formHeaders, body: toForm({ LineNumber: lineNumber, Date: day }) },
        25000,
        1,
      );
      data = await res.json();
      if (data?.LineSections?.length) cache.set(key, data);
    }
    if (!data?.LineSections?.length) return null;

    const route = {
      number: lineNumber,
      name: data.Line?.Name,
      mode: tractionMode(data.Line?.TractionType),
      nightLine: !!data.Line?.IsNightConnection,
      /** individual route sections as a polyline [lon,lat] */
      sections: data.LineSections.map((sec) => ({
        id: sec.Id,
        frequency: sec.AbsoluteFrequency,
        weight: sec.RelativeFrequency,
        path: (sec.DetailedPath ?? []).map((p) => [p.Longitude, p.Latitude]),
      })).filter((s) => s.path.length > 1),
      markers: (data.StopMarkers ?? []).map((m) => ({
        stopId: m.StopId,
        name: m.StopName,
        azimuth: m.Azimuth,
        lon: m.Longitude,
        lat: m.Latitude,
      })),
    };
    this.lineGeometry.set(lineNumber, route);
    return route;
  }

  /** Pulls in geometry for the given lines (in parallel, with limited concurrency). */
  async loadLineRoutes(lineNumbers, concurrency = 4) {
    const queue = [...lineNumbers];
    let loaded = 0;
    const worker = async () => {
      while (queue.length) {
        const n = queue.shift();
        try {
          if (await this.lineRoute(n)) loaded++;
        } catch {
          /* one line more or less won't bring the scene down */
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    bus.emit('boot:log', { text: `PMDP: geometry ${loaded}/${lineNumbers.length} lines`, level: 'ok' });
    return loaded;
  }

  /**
   * Gradually pulls in trip routes for all vehicles in the scene.
   * Without it, vehicles would move across the map in a straight line between reports
   * and would "cut corners" in turns. The queue has limited concurrency so that
   * 120 at once don't overwhelm the server or the browser.
   *
   * @param {Array} vehicles  vehicles from the latest snapshot
   * @param {(vehicleId:string, path:object)=>void} onPath
   */
  prefetchPaths(vehicles, onPath) {
    if (!this._pathQueue) {
      this._pathQueue = [];
      this._pathQueued = new Set();
      this._pathWorkers = 0;
    }
    for (const v of vehicles) {
      if (v.connectionId == null) continue;
      const key = `${v.id}:${v.connectionId}`;
      if (this._pathQueued.has(key)) continue;
      this._pathQueued.add(key);
      this._pathQueue.push({ key, vehicleId: v.id, connectionId: v.connectionId });
    }
    // the queue is kept at a reasonable length; off-screen vehicles will wait
    if (this._pathQueue.length > 400) this._pathQueue.splice(0, this._pathQueue.length - 400);

    const limit = CONFIG.api.pmdp.pathConcurrency;
    while (this._pathWorkers < limit && this._pathQueue.length) {
      this._pathWorkers++;
      (async () => {
        while (this._pathQueue.length) {
          const job = this._pathQueue.shift();
          try {
            const path = await this.connectionPath(job.connectionId);
            if (path?.geometry?.length > 1) onPath(job.vehicleId, path);
          } catch {
            // the trip could not be fetched — the vehicle will run on raw
            // coordinates and it will be retried once it shows up again
            this._pathQueued.delete(job.key);
          }
        }
        this._pathWorkers--;
      })();
    }
  }

  /** Route of a specific trip (for Target Tracking and snapping the vehicle to the route). */
  async connectionPath(connectionId) {
    if (this.pathCache.has(connectionId)) return this.pathCache.get(connectionId);
    const res = await fetchWithTimeout(
      `${this.base}/provoz/trasaspoje`,
      {
        method: 'POST',
        headers: formHeaders,
        body: toForm({ SegmentId: { ConnectionId: connectionId }, IncludeDetailedPath: true }),
      },
      20000,
      1,
    );
    const d = await res.json();
    if (!d?.Stops?.length) return null;
    const path = {
      connectionId,
      lineName: d.Line?.Name,
      mode: tractionMode(d.Line?.TractionType),
      headsign: d.LastStopName,
      distanceM: d.DistanceM,
      delaySec: (d.DelayMin ?? 0) * 60,
      airConditioned: d.IsAirConditioned,
      stops: d.Stops.map((s) => ({
        stopId: s.Placement?.StopId,
        name: s.Name,
        lon: s.Placement?.Longitude,
        lat: s.Placement?.Latitude,
        arrivalTime: s.ArrivalTime,
        departureTime: s.DepartureTime,
        barrierFree: !!s.IsBarrierFree,
      })),
      geometry: (d.DetailedPath ?? []).map((p) => [p.Longitude, p.Latitude]),
    };
    this.pathCache.set(connectionId, path);
    if (this.pathCache.size > 200) {
      this.pathCache.delete(this.pathCache.keys().next().value);
    }
    return path;
  }

  /* --------------------------- live traffic -------------------------- */

  async startLiveTraffic() {
    const lineNumbers = [...this.lines.keys()];
    if (!lineNumbers.length) throw new Error('stops need to be loaded first');

    this.hub = new SignalRClient(`${this.base}/signalr`, 'provozHub', {
      onMessage: (method, args) => {
        if (method !== 'updateTraffic') return;
        this.ingestTraffic(args[0] ?? []);
      },
      onState: (state, err) => {
        if (state === 'connected') {
          bus.emit('feed:status', { id: FEED_ID, state: 'ok', detail: 'SignalR provozHub' });
        } else if (state === 'reconnecting') {
          bus.emit('feed:status', { id: FEED_ID, state: 'err', detail: 'reconnecting…' });
          bus.emit('ui:toast', { text: 'LIVE PMDP FEED — RECONNECTING', level: 'warn' });
        } else if (state === 'error') {
          bus.emit('feed:status', { id: FEED_ID, state: 'err', detail: err?.message ?? 'poll error' });
        }
      },
    });

    await this.hub.start();
    await this.hub.invoke('Registrace', [lineNumbers]);
    bus.emit('boot:log', { text: `PMDP: live traffic registered (${lineNumbers.length} lines)`, level: 'ok' });

    // Watchdog: if no message arrives within 90 s, we restart the connection.
    clearInterval(this.watchdog);
    this.watchdog = setInterval(() => {
      if (this.lastUpdate && Date.now() - this.lastUpdate > 90000) {
        bus.emit('feed:status', { id: FEED_ID, state: 'err', detail: 'no data > 90 s' });
        this.restartLiveTraffic();
      }
    }, 30000);
  }

  async restartLiveTraffic() {
    try {
      this.hub?.stop();
    } catch {
      /* ignore */
    }
    this.lastUpdate = 0;
    try {
      await this.startLiveTraffic();
    } catch (err) {
      bus.emit('feed:status', { id: FEED_ID, state: 'err', detail: err.message });
    }
  }

  ingestTraffic(list) {
    const now = Date.now();
    this.lastUpdate = now;

    const vehicles = list
      .filter((v) => Number.isFinite(v.Latitude) && Number.isFinite(v.Longitude))
      .map((v) => {
        const line = v.Line ?? {};
        return {
          id: `pmdp-${v.VehicleNumber}`,
          vehicleNumber: String(v.VehicleNumber),
          connectionId: v.ConnectionId,
          lineId: line.Number,
          label: line.Name,
          mode: tractionMode(line.TractionType),
          operator: 'PMDP',
          headsign: v.DestinationName,
          startName: v.StartName,
          lon: v.Longitude,
          lat: v.Latitude,
          position: [v.Longitude, v.Latitude],
          bearing: v.Azimuth ?? null,
          delaySec: (v.DelayMin ?? 0) * 60,
          delayMin: v.DelayMin ?? 0,
          lastStopName: v.LastStopName,
          lastStopIndex: v.LastStopIndex,
          nextStopName: v.NextStopName,
          nextStopIndex: v.NextStopIndex,
          barrierFree: !!line.IsBarrierFree,
          airConditioned: !!v.IsAirConditioned,
          nightLine: !!line.IsNightConnection,
          quickMessages: v.QuickMessageIds ?? [],
          timestamp: Date.parse(v.Timestamp) || now,
          source: 'pmdp-live',
        };
      });

    this.vehicles = vehicles;
    bus.emit('vehicles:update', { vehicles, source: 'pmdp-live', ts: now });
    bus.emit('feed:status', {
      id: FEED_ID,
      state: 'ok',
      count: vehicles.length,
      detail: 'SignalR provozHub',
      latencyMs: Math.max(0, now - (Date.parse(list[0]?.Timestamp) || now)),
    });

    // anomalies for the ticker — vehicles delayed by more than 3 minutes
    const late = vehicles
      .filter((v) => v.delayMin >= 3)
      .sort((a, b) => b.delayMin - a.delayMin)
      .slice(0, 8)
      .map((v) => ({
        id: `late-${v.id}`,
        severity: v.delayMin >= 8 ? 'high' : 'medium',
        text: `Line ${v.label} (vehicle ${v.vehicleNumber}) — delay ${v.delayMin} min, direction ${v.headsign}`,
      }));
    bus.emit('alerts:update', { alerts: late });
  }

  stop() {
    clearInterval(this.watchdog);
    this.hub?.stop();
  }
}

export default PmdpService;
