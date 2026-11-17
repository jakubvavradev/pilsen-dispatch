/**
 * Centrální konfigurace dispečinku.
 *
 * Vše, co se dá přenastavit bez zásahu do kódu, žije tady. Hodnoty se dají
 * přebít přes .env (viz .env.example) nebo za běhu přes `window.PILSEN_CONFIG`
 * (užitečné při nasazení, kde není build krok).
 */

const env = import.meta.env ?? {};

/**
 * Otevreno rovnou ze souboru (dvojklik na HTML)? Pak nema smysl volat
 * relativni cesty typu `/proxy/...` — zadny server za nimi neni. Data PMDP,
 * Pilsen Bike, kamer i OSRM se nactou primo, protoze posilaji CORS.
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

/** Plzeň — střed města (nám. Republiky) */
export const PLZEN_CENTER = [13.37759, 49.74747];

/** Pracovní bounding box aglomerace: [w, s, e, n] */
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
    /** deck.gl kreslí do stejného WebGL kontextu jako MapLibre (správné hloubkové řazení s budovami) */
    interleaved: bool(env.VITE_MAP_INTERLEAVED, true),
    /** zdroj vektorových dlaždic OpenMapTiles schématu (bez API klíče) */
    tilesUrl: env.VITE_TILES_URL || 'https://tiles.openfreemap.org/planet',
    glyphsUrl: env.VITE_GLYPHS_URL || 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    /** nouzový styl, když se hlavní dlaždice nenačtou */
    fallbackStyleUrl: env.VITE_FALLBACK_STYLE_URL || '',
    buildings3d: true,
    terrain: false,
    /**
     * MSAA. Na GPU vypadá líp (hladké hrany budov), ale v softwarovém
     * rendereru (SwiftShader, VM, vzdálená plocha) multisamplovaný kontext
     * vykresluje černou plochu. 'auto' = zapnout jen na skutečné GPU.
     */
    antialias: env.VITE_MAP_ANTIALIAS ?? 'auto',
    /** nutné, když chceš z mapy číst pixely (export snímku, automatizovaný test) */
    preserveDrawingBuffer: bool(env.VITE_MAP_PRESERVE_BUFFER, false),
  },

  /**
   * Datové zdroje — všechny reálné a veřejné.
   * Ověřeno: každý z nich posílá `Access-Control-Allow-Origin: *`,
   * takže se čtou přímo z prohlížeče bez proxy.
   */
  api: {
    // --- PMDP: zastávky, odjezdy, geometrie linek, živé polohy vozidel -----
    pmdp: {
      base: env.VITE_PMDP_BASE || 'https://jizdnirady.pmdp.cz',
      /** kolik odjezdů tahat na jednu zastávku v tabuli */
      departureLimit: num(env.VITE_PMDP_DEPARTURES, 12),
      /** geometrie linek se stahuje po startu na pozadí */
      preloadLineGeometry: bool(env.VITE_PMDP_LINE_GEOMETRY, true),
      /**
       * Kolik tras spojů stahovat najednou. Trasa se tahá pro každé vozidlo,
       * aby se po mapě pohybovalo po skutečné trati a ne po vzdušné čáře.
       */
      pathConcurrency: num(env.VITE_PMDP_PATH_CONCURRENCY, 3),
      /** doplňkový simulovaný provoz vlaků a regionálních linek (není veřejný feed) */
      simulateRailRegional: bool(env.VITE_SIM_RAIL, false),
      maxVehicles: num(env.VITE_MAX_VEHICLES, 500),
    },

    // --- Pilsen Bike (PMDP / Freebike) — GBFS 3.0 -------------------------
    bikes: {
      gbfsBase:
        env.VITE_GBFS_BASE || 'https://pmdpbike.admin.freebike.com/api/gbfs/v30',
      pollMs: num(env.VITE_BIKES_POLL_MS, 45000),
      /**
       * Kolo s menším dojezdem plánovač nenabídne.
       * Baterii schválně nikde neuvádíme: typ vozidla má max_range_meters
       * 100 km, takže procento nabití a kilometr dojezdu jsou totéž číslo —
       * zobrazovat obojí by byla duplicita. Pracujeme jen s kilometry.
       */
      minRangeKm: num(env.VITE_BIKE_MIN_RANGE_KM, 15),
      preferredLanguage: 'cs',
    },

    // --- Webkamery města Plzně (HLS) --------------------------------------
    webcams: {
      /** volitelný vlastní katalog; jinak vestavěný seznam z plzen.eu */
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
      /** bez proxy zbyva jen lokalni hledani v zastavkach, stojanech a POI */
      available: !FILE_MODE || !!env.VITE_NOMINATIM_URL,
      endpoint: env.VITE_NOMINATIM_URL || (FILE_MODE ? '' : '/proxy/nominatim/search'),
      email: env.VITE_CONTACT_EMAIL || '',
    },
  },

  /** Vyhlazování pohybu vozidel */
  interpolation: {
    /** kolik sekund dopředu extrapolovat polohu podle poslední rychlosti */
    extrapolateMaxSec: 25,
    /** tuhost P-regulátoru pro dojezd k cílové poloze (1/s) */
    gain: 2.6,
    /** maximální rychlost dorovnání (m/s) — brání „teleportům“ */
    maxCorrectionSpeed: 55,
    /** jak silně se dohání rozdíl proti živé poloze (1/s) */
    catchUpGain: 0.55,
    /** nejvyšší povolené předběhnutí hlášené rychlosti (násobek) */
    maxOvershoot: 2.3,
    /** minimální dohánějící rychlost, když vůz stojí a má co dohánět (m/s) */
    minCatchUpMps: 6,
    /** omezení zrychlení a zpomalení vykreslovaného vozu (m/s²) */
    maxAccel: 1.6,
    maxDecel: 2.4,
    /** délka svítící stopy za vozidlem (s) */
    trailSec: 42,
    /** predikční vektory (s) */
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
    /** rotující radarový sweep přes celou scénu — ve výchozím stavu vypnutý */
    radar: bool(env.VITE_RADAR, false),
    locale: 'cs-CZ',
    timeZone: 'Europe/Prague',
  },

  fileMode: FILE_MODE,

  ...runtime,
};

/** Barva vozidla podle druhu dopravy */
export function modeColor(mode) {
  return CONFIG.colors[mode] || CONFIG.colors.bus;
}

export default CONFIG;
