/**
 * Central configuration of the dispatch center.
 *
 * Everything that can be reconfigured without touching the code lives here. Values can
 * be overridden via .env (see .env.example) or at runtime via `window.PILSEN_CONFIG`
 * (useful for deployments without a build step).
 */

const env = import.meta.env ?? {};

/**
 * Opened straight from a file (double-click on the HTML)? Then there's no point in
 * calling relative paths like `/proxy/...` — there is no server behind them. PMDP data,
 * Pilsen Bike, cameras and OSRM are loaded directly, because they send CORS headers.
 */
const FILE_MODE = typeof location !== 'undefined' && location.protocol === 'file:';
const runtime = typeof window !== 'undefined' ? window.PILSEN_CONFIG ?? {} : {};

const bool = (v, fallback) => {
  if (v === undefined || v === null || v === '') return fallback;
  return v === true || v === 'true' || v === '1';
};
const num = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

/** Plzeň — city center (nám. Republiky square) */
export const PLZEN_CENTER = [13.37759, 49.74747];

/** Working bounding box of the agglomeration: [w, s, e, n] */
export const PLZEN_BBOX = [13.2450, 49.6600, 13.4750, 49.8150];

export const CONFIG = {
  city: {
    name: 'PLZEŇ',
    codename: 'PLZ-01',
    center: PLZEN_CENTER,
    bbox: PLZEN_BBOX,
  },

  view: {
    longitude: PLZEN_CENTER[0],
    latitude: PLZEN_CENTER[1],
    zoom: 14.1,
    pitch: 56,
    bearing: -17,
    maxPitch: 78,
    minZoom: 10,
    maxZoom: 19.5,
  },

  map: {
    /** deck.gl draws into the same WebGL context as MapLibre (correct depth sorting with buildings) */
    interleaved: bool(env.VITE_MAP_INTERLEAVED, true),
    /** source of vector tiles in the OpenMapTiles schema (no API key) */
    tilesUrl: env.VITE_TILES_URL || 'https://tiles.openfreemap.org/planet',
    glyphsUrl: env.VITE_GLYPHS_URL || 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    /** emergency style used when the main tiles fail to load */
    fallbackStyleUrl: env.VITE_FALLBACK_STYLE_URL || '',
    buildings3d: true,
    terrain: false,
    /**
     * MSAA. Looks better on a GPU (smooth building edges), but in a software
     * renderer (SwiftShader, VM, remote desktop) a multisampled context
     * renders a black surface. 'auto' = enable only on a real GPU.
     */
    antialias: env.VITE_MAP_ANTIALIAS ?? 'auto',
    /** required if you want to read pixels from the map (screenshot export, automated test) */
    preserveDrawingBuffer: bool(env.VITE_MAP_PRESERVE_BUFFER, false),
  },

  /**
   * Data sources — all real and public.
   * Verified: each of them sends `Access-Control-Allow-Origin: *`,
   * so they are read directly from the browser without a proxy.
   */
  api: {
    // --- PMDP: stops, departures, line geometry, live vehicle positions -----
    pmdp: {
      base: env.VITE_PMDP_BASE || 'https://jizdnirady.pmdp.cz',
      /** how many departures to pull per stop in the board */
      departureLimit: num(env.VITE_PMDP_DEPARTURES, 12),
      /** line geometry is downloaded in the background after startup */
      preloadLineGeometry: bool(env.VITE_PMDP_LINE_GEOMETRY, true),
      /**
       * How many trip paths to download at once. A path is fetched for each vehicle
       * so that it moves along the real track on the map and not along a straight line.
       */
      pathConcurrency: num(env.VITE_PMDP_PATH_CONCURRENCY, 3),
      /** supplementary simulated traffic of trains and regional lines (not a public feed) */
      simulateRailRegional: bool(env.VITE_SIM_RAIL, false),
      maxVehicles: num(env.VITE_MAX_VEHICLES, 500),
    },

    // --- Pilsen Bike (PMDP / Freebike) — GBFS 3.0 -------------------------
    bikes: {
      gbfsBase:
        env.VITE_GBFS_BASE || 'https://pmdpbike.admin.freebike.com/api/gbfs/v30',
      pollMs: num(env.VITE_BIKES_POLL_MS, 45000),
      /**
       * The planner won't offer a bike with a smaller range.
       * We deliberately don't show battery anywhere: the vehicle type has max_range_meters
       * of 100 km, so the charge percentage and the kilometers of range are the same
       * number — showing both would be duplication. We work only with kilometers.
       */
      minRangeKm: num(env.VITE_BIKE_MIN_RANGE_KM, 15),
      preferredLanguage: 'cs',
    },

    // --- Pilsen city webcams (HLS) --------------------------------------
    webcams: {
      /** optional custom catalog; otherwise the built-in list from plzen.eu */
      catalogUrl: env.VITE_WEBCAM_CATALOG_URL || '',
      maxWindows: num(env.VITE_WEBCAM_WINDOWS, 4),
    },

    // --- OSM / Overpass (POI) ---------------------------------------------
    overpass: {
      endpoints: [
        env.VITE_OVERPASS_URL,
        FILE_MODE ? null : '/proxy/overpass/api/interpreter',
        'https://overpass.kumi.systems/api/interpreter',
      ].filter(Boolean),
      get endpoint() {
        return this.endpoints[0];
      },
      timeoutSec: 90,
      cacheHours: num(env.VITE_OVERPASS_CACHE_H, 72),
    },

    geocode: {
      /** without a proxy, only local search in stops, racks and POIs remains */
      available: !FILE_MODE || !!env.VITE_NOMINATIM_URL,
      endpoint: env.VITE_NOMINATIM_URL || (FILE_MODE ? '' : '/proxy/nominatim/search'),
      email: env.VITE_CONTACT_EMAIL || '',
    },
  },

  /** Vehicle movement smoothing */
  interpolation: {
    /** how many seconds ahead to extrapolate the position based on the last speed */
    extrapolateMaxSec: 25,
    /** stiffness of the P-controller for approaching the target position (1/s) */
    gain: 2.6,
    /** maximum correction speed (m/s) — prevents "teleports" */
    maxCorrectionSpeed: 55,
    /** how strongly the difference against the live position is caught up (1/s) */
    catchUpGain: 0.55,
    /** highest allowed overshoot of the reported speed (multiplier) */
    maxOvershoot: 2.3,
    /** minimum catch-up speed when the vehicle is stopped and has something to catch up on (m/s) */
    minCatchUpMps: 6,
    /** limits on acceleration and deceleration of the rendered vehicle (m/s²) */
    maxAccel: 1.6,
    maxDecel: 2.4,
    /** length of the glowing trail behind the vehicle (s) */
    trailSec: 42,
    /** prediction vectors (s) */
    predictSec: [30, 60, 120],
  },

  refresh: {
    poiMs: 15 * 60 * 1000,
    alertsMs: 60 * 1000,
  },

  colors: {
    tram: [255, 59, 92],
    trolleybus: [0, 255, 168],
    bus: [255, 176, 32],
    rail: [36, 215, 255],
    regional: [255, 138, 32],
    bike: [176, 107, 255],
    cam: [255, 138, 212],
    poi: [143, 166, 181],
    neon: [0, 255, 168],
    cyan: [36, 215, 255],
    red: [255, 59, 92],
    amber: [255, 176, 32],
  },

  ui: {
    audio: bool(env.VITE_AUDIO, true),
    /** rotating radar sweep across the whole scene — off by default */
    radar: bool(env.VITE_RADAR, false),
    locale: 'en-GB',
    timeZone: 'Europe/Prague',
  },

  fileMode: FILE_MODE,

  ...runtime,
};

/** Vehicle color by transport mode */
export function modeColor(mode) {
  return CONFIG.colors[mode] || CONFIG.colors.bus;
}

export default CONFIG;
